import UIKit
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey:Any]?) -> Bool { true }
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration { UISceneConfiguration(name:"Main",sessionRole:session.role) }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene:scene); window.rootViewController = ClientController(); window.makeKeyAndVisible(); self.window = window
    }
}

private final class MessageProxy: NSObject, WKScriptMessageHandler {
    weak var owner: ClientController?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) { owner?.receive(message) }
}

final class ClientController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var web: WKWebView!
    private let proxy = MessageProxy()
    private let transport = LANTransport()
    private let discovery = ComputerDiscovery()
    private var webRoot: URL!
    private var awake = true
    private var originalBrightness = UIScreen.main.brightness
    private var dim: CGFloat?
    private var directions: UIInterfaceOrientationMask = .all
    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { directions }

    override func viewDidLoad() {
        super.viewDidLoad(); view.backgroundColor = UIColor(red:0.04,green:0.04,blue:0.05,alpha:1)
        guard let index = Bundle.main.url(forResource:"index",withExtension:"html",subdirectory:"web"),
              let bridgeURL = Bundle.main.url(forResource:"IOSBridge",withExtension:"js"),
              let bridge = try? String(contentsOf:bridgeURL,encoding:.utf8) else { showError("缺少界面资源，请重新构建 iOS 工程"); return }
        webRoot = index.deletingLastPathComponent().standardizedFileURL
        let configuration = WKWebViewConfiguration(); configuration.websiteDataStore = .default(); configuration.allowsInlineMediaPlayback = true; configuration.mediaTypesRequiringUserActionForPlayback = []
        proxy.owner = self; configuration.userContentController.add(proxy,name:"launchpad")
        let stateJSON = Self.javascriptArguments([ClientState.load()])
        configuration.userContentController.addUserScript(WKUserScript(source:"window.__launchpadInitialState = \(stateJSON)[0];\n" + bridge,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        web = WKWebView(frame:.zero,configuration:configuration); web.translatesAutoresizingMaskIntoConstraints = false
        web.navigationDelegate = self; web.uiDelegate = self; web.isOpaque = false; web.backgroundColor = view.backgroundColor; web.scrollView.backgroundColor = view.backgroundColor; web.allowsLinkPreview = false
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        view.addSubview(web); NSLayoutConstraint.activate([web.leadingAnchor.constraint(equalTo:view.leadingAnchor),web.trailingAnchor.constraint(equalTo:view.trailingAnchor),web.topAnchor.constraint(equalTo:view.topAnchor),web.bottomAnchor.constraint(equalTo:view.bottomAnchor)])
        web.loadFileURL(index,allowingReadAccessTo:webRoot)
        NotificationCenter.default.addObserver(self,selector:#selector(background),name:UIApplication.didEnterBackgroundNotification,object:nil)
        NotificationCenter.default.addObserver(self,selector:#selector(foreground),name:UIApplication.didBecomeActiveNotification,object:nil)
    }
    deinit { NotificationCenter.default.removeObserver(self) }
    private static func javascriptArguments(_ values: [Any]) -> String { guard let data = try? JSONSerialization.data(withJSONObject:values,options:[.fragmentsAllowed]), let json = String(data:data,encoding:.utf8) else { return "[]" }; return json }
    private func reply(_ id: String, data: [String:Any]?, error: String?, proof: Bool = false) {
        var values: [Any] = [id]
        if let data = data { values.append(data) } else { values.append(NSNull()) }
        if let error = error { values.append(error) } else { values.append(NSNull()) }
        let arguments = Self.javascriptArguments(values)
        let target = proof ? "window.IOSProof" : "window.NativeTransport"
        web?.evaluateJavaScript("\(target)?.resolve(...\(arguments));",completionHandler:nil)
    }
    func receive(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let source = message.frameInfo.request.url?.standardizedFileURL, source.isFileURL,
              source.path.hasPrefix(webRoot.path + "/"), let data = message.body as? [String:Any], let operation = data["op"] as? String else { return }
        let id = data["id"] as? String ?? ""
        if id.count > 100 { return }
        switch operation {
        case "save":
            if let value = data["value"] as? String { do { try ClientState.save(value) } catch { showError(error.localizedDescription) } }
        case "request":
            guard !id.isEmpty, let method = data["method"] as? String, let address = data["address"] as? String else { return }
            transport.request(method:method,address:address,token:data["token"] as? String ?? "",body:data["body"] as? String ?? "") { [weak self] result in
                DispatchQueue.main.async { switch result { case .success(let json): self?.reply(id,data:json,error:nil); case .failure(let error): self?.reply(id,data:nil,error:error.localizedDescription) } }
            }
        case "discover":
            guard !id.isEmpty else { return }; discovery.discover { [weak self] result,error in self?.reply(id,data:result,error:error) }
        case "verify":
            let valid = ComputerProof.verify(key:data["key"] as? [String:Any] ?? [:],id:data["computer"] as? String ?? "",challenge:data["challenge"] as? String ?? "",response:data["response"] as? [String:Any] ?? [:])
            reply(id,data:["valid":valid],error:nil,proof:true)
        case "theme":
            let light = data["theme"] as? String == "light"; overrideUserInterfaceStyle = light ? .light : .dark
            view.backgroundColor = light ? UIColor(red:0.95,green:0.95,blue:0.97,alpha:1) : UIColor(red:0.04,green:0.04,blue:0.05,alpha:1); web.backgroundColor = view.backgroundColor; web.scrollView.backgroundColor = view.backgroundColor
        case "screen":
            awake = data["awake"] as? Bool ?? true; UIApplication.shared.isIdleTimerDisabled = awake
            let value = data["dim"] as? Double ?? -1
            if value >= 0 {
                if dim == nil { originalBrightness = UIScreen.main.brightness }
                dim = CGFloat(max(0.01,min(1,value)))
                UIScreen.main.brightness = dim!
            } else if dim != nil {
                dim = nil; UIScreen.main.brightness = originalBrightness
            }
            setDirection(data["direction"] as? String ?? "auto")
        default: break
        }
    }
    private func setDirection(_ direction: String) {
        let mask: UIInterfaceOrientationMask
        switch direction { case "landscape":mask = .landscapeLeft;case "reverseLandscape":mask = .landscapeRight;case "portrait":mask = .portrait;case "reversePortrait":mask = .portraitUpsideDown;default:mask = .all }
        guard mask != directions else { return }; directions = mask
        if #available(iOS 16.0, *), let scene = view.window?.windowScene { setNeedsUpdateOfSupportedInterfaceOrientations(); scene.requestGeometryUpdate(.iOS(interfaceOrientations:mask)) { _ in } }
    }
    @objc private func background() { UIApplication.shared.isIdleTimerDisabled = false; UIScreen.main.brightness = originalBrightness; discovery.stop() }
    @objc private func foreground() { UIApplication.shared.isIdleTimerDisabled = awake; if let dim = dim { UIScreen.main.brightness = dim } }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url?.standardizedFileURL, url.isFileURL, url.path.hasPrefix(webRoot.path + "/") else { decisionHandler(.cancel); return }
        decisionHandler(.allow)
    }
    private func showError(_ message: String) { guard presentedViewController == nil else { return }; let alert = UIAlertController(title:"启动台",message:message,preferredStyle:.alert); alert.addAction(UIAlertAction(title:"好",style:.default)); present(alert,animated:true) }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title:"启动台",message:message,preferredStyle:.alert); alert.addAction(UIAlertAction(title:"好",style:.default){_ in completionHandler()}); present(alert,animated:true)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title:"请确认",message:message,preferredStyle:.alert); alert.addAction(UIAlertAction(title:"取消",style:.cancel){_ in completionHandler(false)}); alert.addAction(UIAlertAction(title:"确认",style:.destructive){_ in completionHandler(true)}); present(alert,animated:true)
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title:prompt,message:nil,preferredStyle:.alert); alert.addTextField{$0.text = defaultText}; alert.addAction(UIAlertAction(title:"取消",style:.cancel){_ in completionHandler(nil)}); alert.addAction(UIAlertAction(title:"保存",style:.default){_ in completionHandler(alert.textFields?.first?.text)}); present(alert,animated:true)
    }
}
