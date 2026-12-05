import Foundation
import Network
import CryptoKit
import Security

enum ClientPage {
    static func trusted(_ source: URL?, index: URL?) -> Bool {
        guard let source = source, let index = index, source.isFileURL, index.isFileURL else { return false }
        return source.standardizedFileURL.resolvingSymlinksInPath() == index.standardizedFileURL.resolvingSymlinksInPath()
    }
    static func trustedMessage(frame: URL?, current: URL?, index: URL?) -> Bool {
        guard trusted(current, index: index) else { return false }
        // WKFrameInfo.request.url can be absent for script-evaluation callbacks.
        // The controller separately requires its own WebView and its main frame.
        return frame == nil || trusted(frame, index: index)
    }
}

// Shared, native-only operations. This file also type-checks against the macOS SDK.
enum LAN {
    static func privateIPv4(_ host: String) -> Bool {
        let p = host.split(separator: ".", omittingEmptySubsequences: false)
        guard p.count == 4, p.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) }),
              let a = Int(p[0]), let b = Int(p[1]), p.allSatisfy({ (0...255).contains(Int($0) ?? -1) }) else { return false }
        return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b)) || (a == 169 && b == 254)
    }
    static func apiURL(_ value: String) -> URL? {
        guard let u = URL(string: value), ["http", "https"].contains(u.scheme ?? ""), u.user == nil, u.password == nil,
              let host = u.host, privateIPv4(host), u.path.hasPrefix("/api/"), u.fragment == nil else { return nil }
        return u
    }
}

enum ComputerProof {
    static func decode(_ value: String) -> Data? {
        var text = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while text.count % 4 != 0 { text += "=" }
        return Data(base64Encoded: text)
    }
    static func verify(key: [String:Any], id: String, challenge: String, response: [String:Any]) -> Bool {
        guard response["id"] as? String == id, challenge.count == 64, challenge.allSatisfy({ "0123456789abcdef".contains($0) }),
              key["kty"] as? String == "EC", key["crv"] as? String == "P-256",
              let xs = key["x"] as? String, let ys = key["y"] as? String, let x = decode(xs), let y = decode(ys), x.count == 32, y.count == 32,
              let proof = response["proof"] as? String, let raw = Data(base64Encoded: proof), raw.count == 64 else { return false }
        do {
            let publicKey = try P256.Signing.PublicKey(x963Representation: Data([4]) + x + y)
            let signature = try P256.Signing.ECDSASignature(rawRepresentation: raw)
            return publicKey.isValidSignature(signature, for: Data("launchpad:\(id):\(challenge)".utf8))
        } catch { return false }
    }
}

enum ClientState {
    private static let query: [String:Any] = [kSecClass as String:kSecClassGenericPassword, kSecAttrService as String:"com.moyuu.launchpad.client-state", kSecAttrAccount as String:"primary"]
    static func load() -> String {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &value) == errSecSuccess, let data = value as? Data else { return "{}" }
        return String(data:data,encoding:.utf8) ?? "{}"
    }
    static func save(_ value: String) throws {
        guard let data = value.data(using:.utf8), data.count <= 2_000_000,
              (try? JSONSerialization.jsonObject(with:data)) is [String:Any] else { throw ClientError.message("配置格式无效或过大") }
        let fields: [String:Any] = [kSecValueData as String:data, kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(fields) { _,new in new } as CFDictionary,nil) }
        if status != errSecSuccess { throw ClientError.message("无法保存本机配置，请检查设备可用空间") }
    }
}

enum ClientError: LocalizedError {
    case message(String)
    var errorDescription: String? { if case .message(let value) = self { return value }; return nil }
}

final class LANTransport: NSObject, URLSessionDataDelegate {
    private final class Pending {
        var bytes = Data()
        var response: HTTPURLResponse?
        var failure: Error?
        let done: (Result<[String:Any],Error>) -> Void
        init(_ done: @escaping (Result<[String:Any],Error>) -> Void) { self.done = done }
    }
    private let lock = NSLock()
    private var pending: [Int:Pending] = [:]
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 16; configuration.timeoutIntervalForResource = 300
        configuration.httpShouldSetCookies = false; configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration:configuration,delegate:self,delegateQueue:nil)
    }()
    func request(method: String, address: String, token: String, body: String, done: @escaping (Result<[String:Any],Error>) -> Void) {
        guard let url = LAN.apiURL(address), ["GET","POST","DELETE"].contains(method), body.utf8.count <= 800000, token.count <= 1024 else { done(.failure(ClientError.message("请使用有效的局域网电脑地址"))); return }
        var request = URLRequest(url:url); request.httpMethod = method
        let operation = (try? JSONSerialization.jsonObject(with:Data(body.utf8))) as? [String:Any]
        if url.path == "/api/execute" { request.timeoutInterval = 30 }
        if url.path == "/api/info" && url.query?.hasPrefix("challenge=") == true { request.timeoutInterval = 2 }
        if url.path.hasSuffix("/finish") || url.path.hasSuffix("/prefix") || (url.path == "/api/files" && method == "POST") || (url.path == "/api/file-mesh/relay" && ["begin","finish"].contains(operation?["op"] as? String ?? "")) { request.timeoutInterval = 300 }
        request.setValue("application/json",forHTTPHeaderField:"Accept")
        if !token.isEmpty { request.setValue("Bearer " + token,forHTTPHeaderField:"Authorization") }
        if !body.isEmpty { request.httpBody = Data(body.utf8); request.setValue("application/json",forHTTPHeaderField:"Content-Type") }
        let task = session.dataTask(with: request)
        lock.lock(); pending[task.taskIdentifier] = Pending(done); lock.unlock()
        task.resume()
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        lock.lock()
        let item = pending[dataTask.taskIdentifier]
        item?.response = response as? HTTPURLResponse
        let oversized = response.expectedContentLength > 4_000_000
        if oversized { item?.failure = ClientError.message("电脑响应过大") }
        lock.unlock()
        completionHandler(oversized ? .cancel : .allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        guard let item = pending[dataTask.taskIdentifier] else { lock.unlock(); dataTask.cancel(); return }
        if item.bytes.count + data.count > 4_000_000 {
            item.failure = ClientError.message("电脑响应过大"); lock.unlock(); dataTask.cancel(); return
        }
        item.bytes.append(data); lock.unlock()
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock(); let item = pending.removeValue(forKey: task.taskIdentifier); lock.unlock()
        guard let item = item else { return }
        if let failure = item.failure { item.done(.failure(failure)); return }
        if let error = error {
            item.done(.failure(ClientError.message((error as NSError).code == NSURLErrorCancelled ? "操作已中止" : "无法连接电脑，请检查局域网权限、Wi-Fi 和电脑控制端（\((error as NSError).code)）"))); return
        }
        guard let http = item.response, let json = (try? JSONSerialization.jsonObject(with: item.bytes)) as? [String:Any] else { item.done(.failure(ClientError.message("电脑响应格式异常，请检查控制端版本"))); return }
        guard (200...299).contains(http.statusCode) else { item.done(.failure(ClientError.message(json["error"] as? String ?? "电脑拒绝了操作"))); return }
        item.done(.success(json))
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    func cancelPending() { session.getAllTasks { tasks in tasks.forEach { $0.cancel() } } }
    func stop() { session.invalidateAndCancel() }
}

final class ComputerDiscovery {
    private var browser: NWBrowser?
    private var connections: [NWConnection] = []
    private var resolvingIDs: Set<String> = []
    private var completion: (([String:Any],String?) -> Void)?
    private var computers: [String:[String:Any]] = [:]
    private var generation = UUID()
    private var timeout: DispatchWorkItem?
    func discover(done: @escaping ([String:Any],String?) -> Void) {
        if completion != nil { done([:],"正在搜索电脑，请稍后重试"); return }
        generation = UUID(); let scan = generation; completion = done; computers = [:]; resolvingIDs = []
        let browser = NWBrowser(for:.bonjourWithTXTRecord(type:"_launchpad._tcp",domain:nil),using:NWParameters()); self.browser = browser
        browser.stateUpdateHandler = { [weak self] state in
            guard let self = self, self.generation == scan else { return }
            if case .failed = state { self.finish("搜索失败，请在系统设置中允许启动台访问本地网络") }
            if case .waiting(let error) = state, case .dns(let code) = error, code == -65570 { self.finish("请在系统设置中允许启动台访问本地网络") }
        }
        browser.browseResultsChangedHandler = { [weak self] results,_ in
            guard let self = self, self.generation == scan, self.completion != nil else { return }
            for result in results {
                guard case .bonjour(let txt) = result.metadata else { continue }
                let values = txt.dictionary
                guard let id = values["id"], id.count == 24, id.allSatisfy({"0123456789abcdef".contains($0)}), self.computers[id] == nil, self.resolvingIDs.count < 32, self.resolvingIDs.insert(id).inserted else { continue }
                self.resolve(result.endpoint,values:values,scan:scan)
            }
        }
        browser.start(queue:.main)
        let timer = DispatchWorkItem { [weak self] in if self?.generation == scan { self?.finish(nil) } }; timeout = timer
        DispatchQueue.main.asyncAfter(deadline:.now()+6.5,execute:timer)
    }
    private func resolve(_ endpoint: NWEndpoint, values: [String:String], scan: UUID) {
        let parameters = NWParameters.tcp
        if let ip = parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options { ip.version = .v4 }
        let connection = NWConnection(to:endpoint,using:parameters); connections.append(connection)
        connection.stateUpdateHandler = { [weak self,weak connection] state in
            guard let self = self, let connection = connection, self.generation == scan, self.completion != nil else { return }
            if case .ready = state {
                if case .hostPort(let host,let port)? = connection.currentPath?.remoteEndpoint {
                    let address = String(describing:host).components(separatedBy:"%")[0]
                    if LAN.privateIPv4(address), let id = values["id"] {
                        self.computers[id] = ["id":id,"name":values["name"] ?? "电脑","os":values["os"] ?? "mac","version":values["version"] ?? "","address":"http://\(address):\(port.rawValue)"]
                    }
                }
                connection.cancel()
            }
        }
        connection.start(queue:.main)
    }
    private func finish(_ error: String?) {
        guard let done = completion else { return }; completion = nil; generation = UUID(); timeout?.cancel(); timeout = nil
        browser?.cancel(); browser = nil; connections.forEach{$0.cancel()}; connections = []
        done(["computers":Array(computers.values)],error)
    }
    func stop() { finish(nil) }
}
