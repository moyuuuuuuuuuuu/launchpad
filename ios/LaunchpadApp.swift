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
    private let io = DispatchQueue(label: "com.moyuu.launchpad.local-files", qos: .utility)
    private var shelf: TransferShelf!
    private var mediaStore: LocalMediaStore!
    private var indexURL: URL!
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
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        proxy.owner = self; configuration.userContentController.add(proxy, name: "launchpad")
        let deviceName = UIDevice.current.userInterfaceIdiom == .pad ? "iPad 启动台" : "iPhone 启动台"
        let initialState = integrationTesting ? "{\"autoDiscover\":false,\"autoConnect\":false,\"motion\":false,\"idle\":0}" : ClientState.load()
        let injected = "window.__launchpadInitialState = \(Self.arguments([initialState]))[0];\nwindow.__launchpadDeviceName = \(Self.arguments([deviceName]))[0];\nwindow.__launchpadIntegrationTesting = \(integrationTesting);\n"
        configuration.userContentController.addUserScript(WKUserScript(source: injected + bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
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
    deinit { NotificationCenter.default.removeObserver(self); transport.stop() }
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
        case "save":
            if integrationTesting { return }
            if let value = data["value"] as? String { do { try ClientState.save(value) } catch { notice(error.localizedDescription) } }
        case "request":
            guard !id.isEmpty, let method = data["method"] as? String, let address = data["address"] as? String else { return }
            guard foreground else { reply(id, error: "启动台已进入后台，操作已暂停"); return }
            transport.request(method: method, address: address, token: data["token"] as? String ?? "", body: data["body"] as? String ?? "") { [weak self] result in
                DispatchQueue.main.async {
                    switch result { case .success(let json): self?.reply(id, value: json); case .failure(let error): self?.reply(id, error: error.localizedDescription) }
                }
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
        discovery.stop(); transport.cancelPending()
        shelf?.setActive(false); mediaStore?.shelf.setActive(false)
        io.async { [weak self] in try? self?.shelf?.purgeIncomplete(); try? self?.mediaStore?.purgeIncomplete() }
    }
    @objc private func resume() {
        guard !foreground else { return }; foreground = true
        shelf?.setActive(true); mediaStore?.shelf.setActive(true)
        UIApplication.shared.isIdleTimerDisabled = awake
        if let dim = dim { originalBrightness = UIScreen.main.brightness; UIScreen.main.brightness = dim }
        web?.evaluateJavaScript("window.launchpadResume?.()", completionHandler: nil)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if !foreground { webView.evaluateJavaScript("window.launchpadSuspend?.()", completionHandler: nil) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard ClientPage.trusted(navigationAction.request.url, index: indexURL) else { decisionHandler(.cancel); return }
        decisionHandler(.allow)
    }
    private func exportDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("launchpad-export-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true); return directory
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
