import UIKit
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey:Any]?) -> Bool { true }
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration { UISceneConfiguration(name: "Main", sessionRole: session.role) }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = ClientController(); window.makeKeyAndVisible(); self.window = window
    }
}

private final class MessageProxy: NSObject, WKScriptMessageHandler {
    weak var owner: ClientController?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) { owner?.receive(message) }
}

final class ClientController: UIViewController, WKNavigationDelegate, WKUIDelegate, UIDocumentPickerDelegate {
    private var web: WKWebView!
    private let proxy = MessageProxy()
    private let transport = LANTransport()
    private let discovery = ComputerDiscovery()
    private let licenseIdentity = LicenseDeviceIdentity()
    private let clientState = ClientState.records()
    private var licenseCloud: LANTransport?
    private var releaseCloud: LANTransport?
    private var releaseTrust: ReleaseCatalogTrust?
    private let io = DispatchQueue(label: "com.moyuu.launchpad.local-files", qos: .utility)
    private var shelf: TransferShelf!
    private var mediaStore: LocalMediaStore!
    private var indexURL: URL!
    private var bridgeSource: String?
    private var pageReloadNeeded = false
    private var foreground = true
    private var awake = true
    private var originalBrightness: CGFloat?
    private var dim: CGFloat?
    private var directions: UIInterfaceOrientationMask = .all
    private var direction = "auto"
    private var pendingExport: (id: String, directory: URL)?
    private let integrationTesting: Bool = {
        #if DEBUG
        return ProcessInfo.processInfo.environment["LAUNCHPAD_UI_TESTING"] == "1"
        #else
        return false
        #endif
    }()
    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { directions }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.035, green: 0.04, blue: 0.05, alpha: 1)
        do {
            let support: URL
            if integrationTesting { support = FileManager.default.temporaryDirectory.appendingPathComponent("launchpad-integration-" + UUID().uuidString, isDirectory: true) }
            else { support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true) }
            shelf = try TransferShelf(root: support.appendingPathComponent("transfer-shelf", isDirectory: true))
            mediaStore = try LocalMediaStore(root: support.appendingPathComponent("local-media", isDirectory: true))
        } catch { showError("无法打开本机文件存储：" + error.localizedDescription); return }
        guard let index = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "web"),
              let bridgeURL = Bundle.main.url(forResource: "IOSBridge", withExtension: "js"),
              let bridge = try? String(contentsOf: bridgeURL, encoding: .utf8) else { showError("缺少界面资源，请重新构建 iOS 工程"); return }
        indexURL = index.standardizedFileURL
        bridgeSource = bridge
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        proxy.owner = self; configuration.userContentController.add(proxy, name: "launchpad")
        configuration.userContentController.addUserScript(bridgeScript(bridge))
        web = WKWebView(frame: .zero, configuration: configuration); web.translatesAutoresizingMaskIntoConstraints = false
        web.navigationDelegate = self; web.uiDelegate = self; web.isOpaque = false
        web.backgroundColor = view.backgroundColor; web.scrollView.backgroundColor = view.backgroundColor
        web.scrollView.contentInsetAdjustmentBehavior = .never; web.allowsLinkPreview = false
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        view.addSubview(web)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([web.leadingAnchor.constraint(equalTo: safe.leadingAnchor), web.trailingAnchor.constraint(equalTo: safe.trailingAnchor), web.topAnchor.constraint(equalTo: safe.topAnchor), web.bottomAnchor.constraint(equalTo: safe.bottomAnchor)])
        web.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
        NotificationCenter.default.addObserver(self, selector: #selector(background), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        UIApplication.shared.isIdleTimerDisabled = awake
    }
    override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); setDirection(direction, force: true) }
    deinit { NotificationCenter.default.removeObserver(self); transport.stop(); licenseCloud?.stop();releaseCloud?.stop() }
    private func bridgeScript(_ bridge: String) -> WKUserScript {
        let deviceName = UIDevice.current.userInterfaceIdiom == .pad ? "iPad 启动台" : "iPhone 启动台"
        let stateStatus: [String:Any]
        if integrationTesting { stateStatus = ["schema":1,"ready":true,"state":"{\"autoDiscover\":false,\"autoConnect\":false,\"motion\":false,\"idle\":0}"] }
        else {
            do { stateStatus = ["schema":1,"ready":true,"state":try clientState.load()] }
            catch { stateStatus = ["schema":1,"ready":false] }
        }
        let injected = "window.__launchpadStateStatus = \(Self.arguments([stateStatus]))[0];\nwindow.__launchpadDeviceName = \(Self.arguments([deviceName]))[0];\nwindow.__launchpadIntegrationTesting = \(integrationTesting);\n"
        return WKUserScript(source: injected + bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }
    private func reloadStatePage() {
        guard foreground else { pageReloadNeeded = true; return }
        guard let bridge = bridgeSource else { return }
        pageReloadNeeded = false
        discovery.stop(); transport.cancelPending(); licenseCloud?.cancelPending(); releaseCloud?.cancelPending()
        web.configuration.userContentController.removeAllUserScripts()
        web.configuration.userContentController.addUserScript(bridgeScript(bridge))
        web.loadFileURL(indexURL, allowingReadAccessTo: indexURL.deletingLastPathComponent())
    }
    private static func arguments(_ values: [Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: values, options: [.fragmentsAllowed]), let json = String(data: data, encoding: .utf8) else { return "[]" }
        return json
    }
    private func reply(_ id: String, value: [String:Any]? = nil, error: String? = nil, local: Bool = false) {
        let args: [Any] = [id, value.map { $0 as Any } ?? NSNull(), error.map { $0 as Any } ?? NSNull()]
        let target = local ? "window.IOSLocal" : "window.NativeTransport"
        let script = "\(target)?.resolve(...\(Self.arguments(args)));"
        #if DEBUG
        web?.evaluateJavaScript(script) { _, error in
            if let error = error { NSLog("Launchpad native callback %@: %@", id, error.localizedDescription) }
        }
        #else
        web?.evaluateJavaScript(script, completionHandler: nil)
        #endif
    }
    private func notice(_ message: String) {
        web?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('launchpad-native-error',{detail:\(Self.arguments([message]))[0]}));", completionHandler: nil)
    }
    func receive(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.webView === web,
              ClientPage.trustedMessage(frame: message.frameInfo.request.url, current: web?.url, index: indexURL) else {
            #if DEBUG
            if integrationTesting { NSLog("Launchpad ignored native message origin: %@", message.frameInfo.request.url?.path ?? "missing URL") }
            #endif
            return
        }
        guard let data = message.body as? [String:Any], let operation = data["op"] as? String else { return }
        let id = data["id"] as? String ?? ""
        guard id.count <= 100 else { return }
        switch operation {
        case "reloadState":
            reloadStatePage()
        case "releaseCatalog":
            guard !id.isEmpty,foreground,let action=data["operation"] as? String,(!integrationTesting || action == "config"),let json=data["json"] as? String,json.utf8.count<=270000,
                  let input=(try? JSONSerialization.jsonObject(with:Data(json.utf8))) as? [String:Any] else {reply(id,error:"请返回启动台后查看版本",local:true);return}
            do {
                guard let configURL=Bundle.main.url(forResource:"release-client",withExtension:"json",subdirectory:"web"),let keysURL=Bundle.main.url(forResource:"release-public-keys",withExtension:"json",subdirectory:"web") else {throw ClientError.message("缺少版本发布配置")}
                let settings=try ReleaseConfiguration(data:Data(contentsOf:configURL),publicKeys:Data(contentsOf:keysURL))
                if releaseTrust==nil {releaseTrust=ReleaseCatalogTrust(settings:settings,read:ReleaseCatalogRecord.read,write:ReleaseCatalogRecord.write)}
                if action=="config" {
                    reply(id,value:["schema":1,"minimumRevision":settings.minimumRevision,"configured":settings.configured,"serviceOrigin":settings.origin.map{$0 as Any} ?? NSNull(),"allowedDownloadOrigins":settings.allowedOrigins,"platform":"ios-arm64","version":Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "","build":Int(Bundle.main.object(forInfoDictionaryKey:"CFBundleVersion") as? String ?? "") ?? 0,"signerSha256":NSNull(),"downloadSupported":false,"canInstallPackages":false],local:true)
                } else if action=="cancel",input.isEmpty {releaseCloud?.cancelPending();reply(id,value:["ok":true],local:true)}
                else if action=="read" {reply(id,value:["record":try releaseTrust!.read().map{$0 as Any} ?? NSNull()],local:true)}
                else if action=="accept",Set(input.keys)==Set(["catalog"]),let token=input["catalog"] as? String {reply(id,value:["record":try releaseTrust!.accept(token,permitted:{self.foreground})],local:true)}
                else if action=="fetch",input.isEmpty,settings.configured,let origin=settings.origin {
                    if releaseCloud==nil {releaseCloud=LANTransport(urlPolicy:settings.transportURL,maximumResponseBytes:350000,wrapHTTPStatus:true,systemTLS:true)}
                    let ticket=shelf.ticket
                    releaseCloud!.request(method:"GET",address:origin+"/v1/releases",token:"",body:"") { [weak self] result in
                        DispatchQueue.main.async {guard let self=self,self.foreground,self.shelf.ticket==ticket else {self?.reply(id,error:"版本请求已暂停",local:true);return};switch result{case .success(let value):self.reply(id,value:value,local:true);case .failure:self.reply(id,error:"版本目录连接未确认，原记录已保留",local:true)}}
                    }
                } else {throw ClientError.message("版本交付尚未配置或操作无效")}
            } catch {reply(id,error:"版本目录未确认，请检查配置、系统时间与存储后重试；已有许可和配对未改变",local:true)}
        case "licenseAccount":
            guard !id.isEmpty, foreground, !integrationTesting, let action = data["operation"] as? String, let json = data["json"] as? String, json.utf8.count <= 270000,
                  let input = (try? JSONSerialization.jsonObject(with:Data(json.utf8))) as? [String:Any] else { reply(id,error:"请返回启动台后操作真实授权账户",local:true); return }
            do {
                guard let location = Bundle.main.url(forResource:"license-client",withExtension:"json",subdirectory:"web") else { throw ClientError.message("缺少官方授权配置") }
                let settings = try LicenseConfiguration(data:Data(contentsOf:location))
                if action == "config" { reply(id,value:settings.view,local:true) }
                else if action == "read" { reply(id,value:try LicenseSecureRecord.snapshot(),local:true) }
                else if action == "write", let record = input["record"] as? [String:Any], let tag = input["expectedTag"] as? String { let saved = try LicenseSecureRecord.save(record,expectedTag:tag);reply(id,value:["ok":true,"etag":saved],local:true) }
                else if action == "verify", let token = input["credential"] as? String { reply(id,value:["valid":settings.verify(token)],local:true) }
                else if action == "request", let method = input["method"] as? String, let path = input["route"] as? String {
                    let token = input["token"] as? String ?? "", body = input["body"] as? String ?? ""
                    guard let url = settings.requestURL(method:method,path:path,token:token,body:body) else { throw ClientError.message("官方授权服务未配置或请求无效") }
                    if licenseCloud == nil { licenseCloud = LANTransport(urlPolicy:settings.transportURL,maximumResponseBytes:1_048_576,wrapHTTPStatus:true,systemTLS:true) }
                    licenseCloud!.request(method:method,address:url.absoluteString,token:token,body:body) { [weak self] result in
                        DispatchQueue.main.async { switch result { case .success(let value):self?.reply(id,value:value,local:true);case .failure:self?.reply(id,error:"授权服务连接未确认，请检查网络后重试；原有授权未删除",local:true) } }
                    }
                } else { throw ClientError.message("授权账户操作无效") }
            } catch { reply(id,error:"授权账户操作未完成，请检查配置与安全存储后重试；原有授权未删除",local:true) }
        case "licenseIdentity":
            guard !id.isEmpty, foreground, !integrationTesting, let action = data["operation"] as? String else { reply(id, error: "请返回启动台后验证真实设备身份", local: true); return }
            let json = data["json"] as? String ?? ""
            guard json.utf8.count <= 4096 else { reply(id, error: "设备挑战过大", local: true); return }
            let ticket = shelf.ticket
            io.async { [weak self] in
                guard let self = self else { return }
                do {
                    guard self.shelf.ticket == ticket else { throw ClientError.message("应用状态已改变，请重新验证设备身份") }
                    let result: [String:Any]
                    if action == "public" { result = try self.licenseIdentity.publicIdentity() }
                    else if action == "sign", let input = (try JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String:Any] { result = try self.licenseIdentity.sign(input) }
                    else { throw ClientError.message("授权身份操作无效") }
                    DispatchQueue.main.async { self.reply(id, value: result, local: true) }
                } catch { DispatchQueue.main.async { self.reply(id, error: "无法验证本机授权身份，请检查系统时间并保持设备解锁后重试", local: true) } }
            }
        case "save":
            if integrationTesting { return }
            if let value = data["value"] as? String { do { try clientState.save(value) } catch { notice(error.localizedDescription) } }
        case "saveConfirmed":
            guard !id.isEmpty, let value = data["value"] as? String else { return }
            guard !integrationTesting else { reply(id, error: "集成测试环境不保存真实任务记录", local: true); return }
            do { try clientState.save(value); reply(id, value: ["ok": true], local: true) }
            catch { reply(id, error: error.localizedDescription, local: true) }
        case "request", "secureRequest":
            guard !id.isEmpty, let method = data["method"] as? String, let address = data["address"] as? String else { return }
            guard foreground else { reply(id, error: "启动台已进入后台，操作已暂停"); return }
            let completion: (Result<[String:Any],Error>) -> Void = { [weak self] result in
                DispatchQueue.main.async {
                    switch result { case .success(let json): self?.reply(id, value: json); case .failure(let error): self?.reply(id, error: error.localizedDescription) }
                }
            }
            if operation == "secureRequest" {
                guard let keyJSON = data["publicKey"] as? String, keyJSON.utf8.count <= 4096, let key = (try? JSONSerialization.jsonObject(with:Data(keyJSON.utf8))) as? [String:Any], let hostID = data["hostID"] as? String else { reply(id, error:"缺少有效的已配对电脑身份"); return }
                transport.secureRequest(method:method,address:address,token:data["token"] as? String ?? "",body:data["body"] as? String ?? "",hostID:hostID,publicKey:key,done:completion)
            } else {
                transport.request(method:method,address:address,token:data["token"] as? String ?? "",body:data["body"] as? String ?? "",done:completion)
            }
        case "discover":
            guard !id.isEmpty else { return }
            guard foreground else { reply(id, error: "请返回启动台后搜索电脑"); return }
            discovery.discover { [weak self] result, error in self?.reply(id, value: result, error: error) }
        case "verify":
            let valid = ComputerProof.verify(key: data["key"] as? [String:Any] ?? [:], id: data["computer"] as? String ?? "", challenge: data["challenge"] as? String ?? "", response: data["response"] as? [String:Any] ?? [:])
            reply(id, value: ["valid": valid], local: true)
        case "readLocalClipboard":
            guard foreground else { reply(id, error: "请返回启动台后读取剪贴板"); return }
            let text = UIPasteboard.general.string ?? ""
            guard text.utf8.count <= 200_000 else { reply(id, error: "本机剪贴板文字超过 200 KB"); return }
            reply(id, value: ["text": text])
        case "writeLocalClipboard":
            guard foreground, let text = data["text"] as? String, text.utf8.count <= 200_000 else { reply(id, error: "文字超过 200 KB 或启动台不在前台"); return }
            UIPasteboard.general.string = text; reply(id, value: ["ok": true])
        case "shelf", "media":
            guard !id.isEmpty, let op = data["operation"] as? String, let json = data["json"] as? String, json.utf8.count <= 800_000,
                  let input = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String:Any] else { reply(id, error: "本机操作参数无效", local: operation == "media"); return }
            let local = operation == "media", ticket = local ? mediaStore.shelf.ticket : shelf.ticket
            io.async { [weak self] in
                guard let self = self else { return }
                do {
                    if !local && op == "export" {
                        let source = try self.shelf.exportFile(input["id"] as? String ?? "")
                        DispatchQueue.main.async { self.exportFile(source.0, name: source.1, id: id) }; return
                    }
                    let result: [String:Any]
                    if local { result = try self.mediaStore.execute(op, input, ticket: ticket) }
                    else { result = try self.shelf.execute(op, input, ticket: ticket) }
                    DispatchQueue.main.async { self.reply(id, value: result, local: local) }
                } catch { DispatchQueue.main.async { self.reply(id, error: error.localizedDescription, local: local) } }
            }
        case "saveFile":
            guard let name = data["name"] as? String, LocalFileRules.validName(name), let encoded = data["data"] as? String,
                  encoded.count <= 27_962_028, let bytes = Data(base64Encoded: encoded), bytes.count <= 20 * 1024 * 1024 else { reply(id, error: "文件信息无效或超过 20 MB"); return }
            do {
                let directory = try exportDirectory(), url = directory.appendingPathComponent(name)
                try bytes.write(to: url, options: .atomic)
                presentExport(url, id: id, directory: directory)
            } catch { reply(id, error: error.localizedDescription) }
        case "theme":
            let light = data["theme"] as? String == "light"
            overrideUserInterfaceStyle = data["mode"] as? String == "system" ? .unspecified : (light ? .light : .dark)
            view.backgroundColor = light ? UIColor(red: 0.96, green: 0.965, blue: 0.98, alpha: 1) : UIColor(red: 0.035, green: 0.04, blue: 0.05, alpha: 1)
            web.backgroundColor = view.backgroundColor; web.scrollView.backgroundColor = view.backgroundColor
        case "screen":
            awake = data["awake"] as? Bool ?? true; UIApplication.shared.isIdleTimerDisabled = foreground && awake
            let value = data["dim"] as? Double ?? -1
            if value.isFinite && value >= 0 {
                if dim == nil { originalBrightness = UIScreen.main.brightness }
                dim = CGFloat(max(0.01, min(1, value))); if foreground { UIScreen.main.brightness = dim! }
            } else if dim != nil {
                if foreground, let brightness = originalBrightness { UIScreen.main.brightness = brightness }
                dim = nil; originalBrightness = nil
            }
            setDirection(data["direction"] as? String ?? "auto")
        default: reply(id, error: "当前客户端不支持此操作")
        }
    }
    private func setDirection(_ value: String, force: Bool = false) {
        let mask: UIInterfaceOrientationMask
        switch value { case "landscape": mask = .landscapeLeft; case "reverseLandscape": mask = .landscapeRight; case "portrait": mask = .portrait; case "reversePortrait": mask = .portraitUpsideDown; default: mask = .all }
        guard force || mask != directions else { return }; directions = mask; direction = value
        setNeedsUpdateOfSupportedInterfaceOrientations()
        if let scene = view.window?.windowScene { scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { [weak self] _ in self?.notice("系统未允许这次旋转，请检查方向锁定或使用自动方向") } }
    }
    @objc private func background() {
        guard foreground else { return }; foreground = false
        web?.evaluateJavaScript("window.launchpadSuspend?.()", completionHandler: nil)
        UIApplication.shared.isIdleTimerDisabled = false
        if let brightness = originalBrightness { UIScreen.main.brightness = brightness }
        discovery.stop(); transport.cancelPending(); licenseCloud?.cancelPending();releaseCloud?.cancelPending()
        shelf?.setActive(false); mediaStore?.shelf.setActive(false)
        io.async { [weak self] in try? self?.shelf?.purgeIncomplete(); try? self?.mediaStore?.purgeIncomplete() }
    }
    @objc private func resume() {
        guard !foreground else { return }; foreground = true
        shelf?.setActive(true); mediaStore?.shelf.setActive(true)
        UIApplication.shared.isIdleTimerDisabled = awake
        if let dim = dim { originalBrightness = UIScreen.main.brightness; UIScreen.main.brightness = dim }
        if pageReloadNeeded { reloadStatePage(); return }
        web?.evaluateJavaScript("window.launchpadResume?.()", completionHandler: nil)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === web else { return }
        reloadStatePage()
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if !foreground { webView.evaluateJavaScript("window.launchpadSuspend?.()", completionHandler: nil) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard ClientPage.trusted(navigationAction.request.url, index: indexURL) else { decisionHandler(.cancel); return }
        if navigationAction.navigationType == .reload, let bridge = bridgeSource {
            webView.configuration.userContentController.removeAllUserScripts()
            webView.configuration.userContentController.addUserScript(bridgeScript(bridge))
        }
        decisionHandler(.allow)
    }
    private func exportDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("launchpad-export-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions:0o700,.protectionKey:FileProtectionType.complete]); return directory
    }
    private func exportFile(_ source: URL, name: String, id: String) {
        guard foreground && presentedViewController == nil && pendingExport == nil else { reply(id, error: "请先完成当前弹窗或文件保存操作"); return }
        do {
            let directory = try exportDirectory(), destination = directory.appendingPathComponent(name)
            do { try FileManager.default.linkItem(at: source, to: destination) }
            catch { try FileManager.default.copyItem(at: source, to: destination) }
            presentExport(destination, id: id, directory: directory)
        } catch { reply(id, error: "无法准备导出文件：" + error.localizedDescription) }
    }
    private func presentExport(_ file: URL, id: String, directory: URL) {
        guard foreground && presentedViewController == nil && pendingExport == nil else { try? FileManager.default.removeItem(at: directory); reply(id, error: "请先完成当前弹窗或文件保存操作"); return }
        pendingExport = (id, directory)
        let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        picker.delegate = self; present(picker, animated: true)
    }
    private func finishExport(cancelled: Bool) {
        guard let pending = pendingExport else { return }; pendingExport = nil
        try? FileManager.default.removeItem(at: pending.directory)
        reply(pending.id, value: cancelled ? nil : ["ok": true], error: cancelled ? "已取消保存" : nil)
    }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finishExport(cancelled: true) }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { finishExport(cancelled: urls.isEmpty) }
    private func showError(_ message: String) {
        DispatchQueue.main.async { [weak self] in guard let self = self, self.presentedViewController == nil else { return }; let alert = UIAlertController(title: "启动台", message: message, preferredStyle: .alert); alert.addAction(UIAlertAction(title: "好", style: .default)); self.present(alert, animated: true) }
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard presentedViewController == nil else { completionHandler(); return }
        let alert = UIAlertController(title: "启动台", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() }); present(alert, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard presentedViewController == nil else { completionHandler(false); return }
        let alert = UIAlertController(title: "请确认", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) }); alert.addAction(UIAlertAction(title: "确认", style: .destructive) { _ in completionHandler(true) }); present(alert, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard presentedViewController == nil else { completionHandler(nil); return }
        let alert = UIAlertController(title: prompt, message: nil, preferredStyle: .alert); alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) }); alert.addAction(UIAlertAction(title: "保存", style: .default) { _ in completionHandler(alert.textFields?.first?.text) }); present(alert, animated: true)
    }
}
