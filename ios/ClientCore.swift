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

final class ClientStateObservation {
    let lock = NSLock()
    var unconfirmed = false
}

/// One page's confirmed snapshot. Read failures never become a new empty configuration.
final class ClientStateRecords {
    private let readStorage: () throws -> Data?
    private let writeStorage: (Data) throws -> Void
    private let observation: ClientStateObservation
    private var loaded = false
    private var baseline: Data?
    init(read: @escaping () throws -> Data?, write: @escaping (Data) throws -> Void, observation: ClientStateObservation = ClientStateObservation()) {
        readStorage = read; writeStorage = write; self.observation = observation
    }
    private func decode(_ data: Data?) throws -> String {
        guard let data = data else { return "{}" }
        guard data.count <= 2_000_000, let text = String(data: data, encoding: .utf8),
              let object = try JSONSerialization.jsonObject(with: data) as? [String:Any] else {
            throw ClientError.message("本机配置格式无法读取，原数据已保留")
        }
        if let schema = object["configurationSchema"] {
            guard let number = schema as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue == 1 else {
                throw ClientError.message("本机配置需要兼容版本，原数据已保留")
            }
        }
        return text
    }
    private func healthy() throws {
        if observation.unconfirmed { throw ClientError.message("配置写入尚未确认，请重新启动应用核查存储") }
    }
    func load() throws -> String {
        observation.lock.lock(); defer { observation.lock.unlock() }
        loaded = false
        try healthy()
        let raw = try readStorage(), value = try decode(raw)
        baseline = raw; loaded = true
        return value
    }
    func save(_ value: String) throws {
        observation.lock.lock(); defer { observation.lock.unlock() }
        try healthy()
        guard loaded else { throw ClientError.message("请先重新读取本机配置，原数据已保留") }
        let data = Data(value.utf8); _ = try decode(data)
        do {
            let current = try readStorage(); _ = try decode(current)
            guard current == baseline else { throw ClientError.message("本机配置已在其他页面变化，请重新读取") }
        } catch { loaded = false; throw error }
        do {
            try writeStorage(data)
            let confirmed = try readStorage()
            guard confirmed == data else { throw ClientError.message("本机配置保存尚未确认") }
            _ = try decode(confirmed)
            baseline = data
        } catch { observation.unconfirmed = true; loaded = false; throw error }
    }
}

enum ClientState {
    private static let query: [String:Any] = [kSecClass as String:kSecClassGenericPassword, kSecAttrService as String:"com.moyuu.launchpad.client-state", kSecAttrAccount as String:"primary"]
    private static let observation = ClientStateObservation()
    static func records() -> ClientStateRecords { ClientStateRecords(read: read, write: write, observation: observation) }
    private static func read() throws -> Data? {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = value as? Data else {
            throw ClientError.message("本机配置暂时无法读取，请解锁设备后重试；不要卸载或清除数据")
        }
        return data
    }
    private static func write(_ data: Data) throws {
        let fields: [String:Any] = [kSecValueData as String:data, kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(fields) { _,new in new } as CFDictionary,nil) }
        if status != errSecSuccess { throw ClientError.message("无法保存本机配置，请检查设备可用空间") }
    }
}

enum LicenseChallenge {
    static func canonical(_ value: [String:Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
    }
    static func encoded(_ value: Data) -> String { value.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
    static func validate(_ value: [String:Any], deviceID: String, now: Date = Date()) throws {
        let restore = value["purpose"] as? String == "launchpad-license-activation"
        let session = value["purpose"] as? String == "launchpad-license-session", request = value["purpose"] as? String == "launchpad-license-request"
        let expected = Set(["schema", "purpose", "issuer", "deviceId", "nonce", "expiresAt"] + (request ? ["sessionId", "pairingId", "method", "route", "bodyHash"] : ["id", "action"] + (restore ? ["pairingId", "credentialHash"] : session ? ["pairingId"] : ["accountId"])))
        func matches(_ key: String, _ pattern: String) -> Bool { (value[key] as? String)?.range(of: pattern, options: .regularExpression) != nil }
        guard Set(value.keys) == expected, let schema = value["schema"] as? NSNumber, CFGetTypeID(schema) != CFBooleanGetTypeID(), schema.doubleValue == 1,
              value["deviceId"] as? String == deviceID, matches("nonce", "^[A-Za-z0-9_-]{43}$"),
              value.values.allSatisfy({ !($0 is String) || ($0 as! String).range(of: "^[\\x21-\\x7e]{1,200}$", options: .regularExpression) != nil }) else { throw ClientError.message("设备挑战身份或格式无效") }
        let action = value["action"] as? String ?? "", issuer = value["issuer"] as? String ?? ""
        if request {
            let method = value["method"] as? String ?? "", route = value["route"] as? String ?? ""
            guard matches("issuer", "^[a-f0-9]{24}$"), matches("sessionId", "^session_[a-f0-9]{32}$"), matches("pairingId", "^[a-f0-9]{16}$"), matches("bodyHash", "^[a-f0-9]{64}$"),
                  method == "GET" && route == "/api/license" || method == "POST" && (["/api/scene-jobs", "/api/scene-grants"].contains(route) || matches("route", "^/api/scene-jobs/[a-f0-9]{32}$")) else { throw ClientError.message("Pro 操作挑战无效") }
        } else if session {
            guard action == "connect", matches("issuer", "^[a-f0-9]{24}$"), matches("id", "^session-proof_[a-f0-9]{32}$"), matches("pairingId", "^[a-f0-9]{16}$") else { throw ClientError.message("设备会话挑战无效") }
        } else if restore {
            guard action == "restore", matches("issuer", "^[a-f0-9]{24}$"), matches("id", "^activation_[a-f0-9]{32}$"), matches("pairingId", "^[a-f0-9]{16}$"), matches("credentialHash", "^[a-f0-9]{64}$") else { throw ClientError.message("电脑授权挑战无效") }
        } else {
            guard value["purpose"] as? String == "launchpad-license-device", ["activate", "trial", "refresh"].contains(action),
                  let origin = URLComponents(string: issuer), origin.scheme == "https", origin.host != nil, origin.user == nil, origin.password == nil,
                  origin.path.isEmpty, origin.query == nil, origin.fragment == nil, matches("id", "^proof_[a-f0-9]{32}$"),
                  action == "refresh" ? value["accountId"] is NSNull : matches("accountId", "^acct_[a-f0-9]{32}$") else { throw ClientError.message("授权服务挑战无效") }
        }
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let text = value["expiresAt"] as? String, let expires = formatter.date(from: text), expires > now, expires.timeIntervalSince(now) <= 360 else { throw ClientError.message("设备挑战已过期或系统时间异常") }
    }
}

/// A dedicated, non-migrating Keychain key. No method exports the private key.
final class LicenseDeviceIdentity {
    private let persistent: Bool
    private let tag: Data
    private var cached: SecKey?
    private let lock = NSLock()
    init(persistent: Bool = true, tag: String = "com.moyuu.launchpad.license-device-v1") { self.persistent = persistent; self.tag = Data(tag.utf8) }
    private func key() throws -> SecKey {
        if let key = cached { return key }
        let query: [String:Any] = [kSecClass as String:kSecClassKey, kSecAttrApplicationTag as String:tag,
                                  kSecAttrKeyType as String:kSecAttrKeyTypeECSECPrimeRandom, kSecReturnRef as String:true]
        if persistent {
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            if status == errSecSuccess, let item = item { let key = item as! SecKey; cached = key; return key }
            guard status == errSecItemNotFound else { throw ClientError.message("无法读取设备授权身份，原密钥未更改") }
        }
        var fields: [String:Any] = [kSecAttrIsPermanent as String:persistent, kSecAttrAccessible as String:kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        if persistent { fields[kSecAttrApplicationTag as String] = tag }
        let attributes: [String:Any] = [kSecAttrKeyType as String:kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String:256, kSecPrivateKeyAttrs as String:fields]
        var failure: Unmanaged<CFError>?
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &failure) else { throw ClientError.message("无法保存设备授权身份，请保持设备解锁后重试") }
        cached = key; return key
    }
    private func view(_ key: SecKey) throws -> [String:Any] {
        guard let publicKey = SecKeyCopyPublicKey(key), let raw = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?, raw.count == 65, raw.first == 4 else { throw ClientError.message("设备公钥无效") }
        let jwk = ["kty":"EC", "crv":"P-256", "x":LicenseChallenge.encoded(raw.subdata(in: 1..<33)), "y":LicenseChallenge.encoded(raw.subdata(in: 33..<65))]
        let digest = SHA256.hash(data: try LicenseChallenge.canonical(jwk)).map { String(format:"%02x", $0) }.joined()
        return ["publicKey":jwk, "deviceId":"d_" + digest]
    }
    func publicIdentity() throws -> [String:Any] { lock.lock(); defer { lock.unlock() }; return try view(key()) }
    func sign(_ challenge: [String:Any]) throws -> [String:Any] {
        lock.lock(); defer { lock.unlock() }
        let key = try key(), identity = try view(key)
        try LicenseChallenge.validate(challenge, deviceID: identity["deviceId"] as! String)
        let json = try LicenseChallenge.canonical(challenge)
        guard json.count <= 4096 else { throw ClientError.message("设备挑战过大") }
        let bytes = Data("launchpad-license-device/v1\n".utf8) + json
        var failure: Unmanaged<CFError>?
        guard let signature = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, bytes as CFData, &failure) as Data? else { throw ClientError.message("无法验证设备身份，请保持设备解锁后重试") }
        let raw = try P256.Signing.ECDSASignature(derRepresentation: signature).rawRepresentation
        return ["signature":LicenseChallenge.encoded(raw)]
    }
}

enum ClientError: LocalizedError {
    case message(String)
    var errorDescription: String? { if case .message(let value) = self { return value }; return nil }
}

struct LicenseConfiguration {
    let origin: String?
    let version: String
    let keys: [String:String]
    var configured: Bool { origin != nil && !keys.isEmpty }
    var accountConfigured: Bool { origin != nil }
    init(data: Data) throws {
        guard data.count <= 65536, let value = try JSONSerialization.jsonObject(with:data) as? [String:Any],
              Set(value.keys) == Set(["schema","serviceOrigin","version","publicKeys"]), let schema = value["schema"] as? NSNumber,
              CFGetTypeID(schema) != CFBooleanGetTypeID(), schema.doubleValue == 1, let version = value["version"] as? String,
              let keys = value["publicKeys"] as? [String:String], keys.count <= 10,
              keys.allSatisfy({ $0.key.range(of:"^[A-Za-z0-9_-]{1,64}$",options:.regularExpression) != nil && $0.value.utf8.count <= 8192 }) else { throw ClientError.message("授权配置无效") }
        var origin: String?
        if !(value["serviceOrigin"] is NSNull) {
            guard let text = value["serviceOrigin"] as? String, let components = URLComponents(string:text), components.scheme == "https", components.host != nil,
                  components.user == nil, components.password == nil, components.path.isEmpty, components.query == nil, components.fragment == nil else { throw ClientError.message("授权服务需要固定 HTTPS 地址") }
            origin = text
        }
        self.origin = origin; self.version = version; self.keys = keys
    }
    var view: [String:Any] { ["schema":1,"serviceOrigin":origin.map { $0 as Any } ?? NSNull(),"version":version,"publicKeys":keys,"configured":configured,"accountConfigured":accountConfigured] }
    static func route(_ method: String, _ path: String) -> Bool {
        if method == "GET" { return ["/v1/metadata","/v1/account","/v1/account/export"].contains(path) }
        if method == "DELETE" { return path.range(of:"^/v1/devices/d_[a-f0-9]{64}$",options:.regularExpression) != nil }
        return method == "POST" && ["/v1/auth/code","/v1/auth/register","/v1/auth/login","/v1/auth/recover","/v1/auth/logout","/v1/devices/challenge","/v1/devices/activate","/v1/devices/refresh","/v1/trial/start"].contains(path)
    }
    func requestURL(method: String, path: String, token: String, body: String) -> URL? {
        guard accountConfigured, let origin = origin, Self.route(method,path),
              configured || (method == "GET" && ["/v1/metadata","/v1/account","/v1/account/export"].contains(path)) || (method == "POST" && path.hasPrefix("/v1/auth/")), body.utf8.count <= 16384, method == "POST" || body.isEmpty,
              token.isEmpty || token.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else { return nil }
        return URL(string:origin + path)
    }
    func transportURL(_ text: String) -> URL? {
        guard let origin = origin, let base = URLComponents(string:origin), let value = URLComponents(string:text), value.scheme == "https", value.host == base.host, value.port == base.port,
              value.user == nil, value.password == nil, value.query == nil, value.fragment == nil,
              ["GET","POST","DELETE"].contains(where:{ Self.route($0,value.path) }) else { return nil }
        return value.url
    }
    func verify(_ credential: String) -> Bool {
        guard credential.utf8.count <= 16384 else { return false }
        let parts = credential.split(separator:".",omittingEmptySubsequences:false).map(String.init)
        guard parts.count == 4, ["lp1","lp2"].contains(parts[0]), let pem = keys[parts[1]],
              parts[1].range(of:"^[A-Za-z0-9_-]{1,64}$",options:.regularExpression) != nil,
              parts[2].range(of:"^[A-Za-z0-9_-]+$",options:.regularExpression) != nil,
              parts[3].range(of:"^[A-Za-z0-9_-]{86}$",options:.regularExpression) != nil,
              let raw = ComputerProof.decode(parts[3]), raw.count == 64, LicenseChallenge.encoded(raw) == parts[3] else { return false }
        do {
            let key = try P256.Signing.PublicKey(pemRepresentation:pem), signature = try P256.Signing.ECDSASignature(rawRepresentation:raw)
            return key.isValidSignature(signature,for:Data(parts.prefix(3).joined(separator:".").utf8))
        } catch { return false }
    }
}

struct ReleaseConfiguration {
    let origin: String?
    let minimumRevision: Int
    let allowedOrigins: [String]
    let keys: [String:String]
    var configured: Bool { origin != nil && !keys.isEmpty && !allowedOrigins.isEmpty }
    init(data: Data, publicKeys: Data) throws {
        guard data.count <= 65536, publicKeys.count <= 65536,
              let value = try JSONSerialization.jsonObject(with:data) as? [String:Any],
              Set(value.keys) == Set(["schema","minimumRevision","serviceOrigin","allowedDownloadOrigins"]),
              try ReleaseCatalogTrust.integer(value["schema"]) == 1,
              let origins = value["allowedDownloadOrigins"] as? [String], origins.count <= 20,
              let keys = try JSONSerialization.jsonObject(with:publicKeys) as? [String:String], keys.count <= 10 else { throw ClientError.message("版本服务配置无效") }
        for (name,pem) in keys {
            guard name.range(of:"^[A-Za-z0-9_-]{1,64}$",options:.regularExpression) != nil, pem.utf8.count <= 8192,
                  pem.hasPrefix("-----BEGIN PUBLIC KEY-----"), !pem.contains("PRIVATE KEY") else { throw ClientError.message("发布公钥无效") }
            _ = try P256.Signing.PublicKey(pemRepresentation:pem)
        }
        var source: String?
        if !(value["serviceOrigin"] is NSNull) { guard let text = value["serviceOrigin"] as? String, Self.validOrigin(text) else { throw ClientError.message("版本服务需要固定 HTTPS 来源") };source=text }
        guard origins.allSatisfy(Self.validOrigin) else { throw ClientError.message("下载来源无效") }
        minimumRevision=try ReleaseCatalogTrust.integer(value["minimumRevision"]);origin=source;allowedOrigins=origins;self.keys=keys
    }
    static func validOrigin(_ text: String) -> Bool {
        guard let value=URLComponents(string:text),value.scheme=="https",let host=value.host,value.user==nil,value.password==nil,value.path.isEmpty,value.query==nil,value.fragment==nil,
              let url=value.url,url.absoluteString==text,host.contains("."),!host.contains(":"),!host.hasSuffix("."),host.range(of:"^[0-9.]+$",options:.regularExpression)==nil,
              host.range(of:"(^|\\.)(localhost|local|internal|home|lan)$",options:.regularExpression)==nil else { return false };return true
    }
    func transportURL(_ text: String) -> URL? { guard let origin=origin,text==origin+"/v1/releases" else {return nil};return URL(string:text) }
}

final class ReleaseCatalogTrust {
    final class Observation { let lock=NSRecursiveLock();var revision=0,hash="",time:TimeInterval=0 }
    private static let sharedObservation=Observation()
    private let settings: ReleaseConfiguration, readStore: () throws -> [String:Any]?, writeStore: ([String:Any]) throws -> Void
    private let observation: Observation
    init(settings: ReleaseConfiguration, observation: Observation?=nil, read: @escaping () throws -> [String:Any]?, write: @escaping ([String:Any]) throws -> Void) { self.settings=settings;self.observation=observation ?? Self.sharedObservation;readStore=read;writeStore=write }
    static func integer(_ value: Any?) throws -> Int {
        guard let number=value as? NSNumber,CFGetTypeID(number) != CFBooleanGetTypeID(),number.doubleValue.rounded()==number.doubleValue,number.doubleValue>=1,number.doubleValue<=2147483647 else {throw ClientError.message("版本修订无效")};return number.intValue
    }
    static func time(_ value: Any?) throws -> TimeInterval {
        guard let text=value as? String,text.range(of:"^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z$",options:.regularExpression) != nil else { throw ClientError.message("版本目录时间无效") }
        let format=ISO8601DateFormatter();format.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        guard let date=format.date(from:text),format.string(from:date)==text else {throw ClientError.message("版本目录时间无效")};return date.timeIntervalSince1970
    }
    private func payload(_ token: String, verify: Bool) throws -> (value:[String:Any],hash:String) {
        let parts=token.split(separator:".",omittingEmptySubsequences:false).map(String.init)
        guard token.utf8.count<=262144,parts.count==4,parts[0]=="lpr1",parts[1].range(of:"^[A-Za-z0-9_-]{1,64}$",options:.regularExpression) != nil,
              let raw=ComputerProof.decode(parts[3]),raw.count==64,LicenseChallenge.encoded(raw)==parts[3],let bytes=ComputerProof.decode(parts[2]),LicenseChallenge.encoded(bytes)==parts[2] else {throw ClientError.message("版本目录编码无效")}
        if verify { guard let pem=settings.keys[parts[1]],let key=try? P256.Signing.PublicKey(pemRepresentation:pem),let signature=try? P256.Signing.ECDSASignature(rawRepresentation:raw),key.isValidSignature(signature,for:Data(parts.prefix(3).joined(separator:".").utf8)) else {throw ClientError.message("版本目录签名无效")} }
        guard String(data:bytes,encoding:.utf8) != nil,let value=try JSONSerialization.jsonObject(with:bytes) as? [String:Any],Set(value.keys)==Set(["schema","product","revision","generatedAt","expiresAt","releases"]),try Self.integer(value["schema"])==1,value["product"] as? String=="launchpad-releases",let releases=value["releases"] as? [Any],releases.count<=100 else {throw ClientError.message("版本目录协议无效")}
        _ = try Self.integer(value["revision"]);let generated=try Self.time(value["generatedAt"]),expires=try Self.time(value["expiresAt"])
        guard expires>generated,expires-generated<=30*86400 else {throw ClientError.message("版本目录有效期无效")}
        return (value,SHA256.hash(data:bytes).map{String(format:"%02x",$0)}.joined())
    }
    func read() throws -> [String:Any]? {
        observation.lock.lock();defer{observation.lock.unlock()};guard let record=try readStore() else{return nil}
        guard Set(record.keys)==Set(["schema","revision","contentHash","generatedAt","clockFloor","catalog"]),try Self.integer(record["schema"])==1,let token=record["catalog"] as? String else {throw ClientError.message("原版本记录损坏，已保留")}
        let checked=try payload(token,verify:false)
        guard try Self.integer(record["revision"])==Self.integer(checked.value["revision"]),record["contentHash"] as? String==checked.hash,record["generatedAt"] as? String==checked.value["generatedAt"] as? String,try Self.time(record["clockFloor"])>=Self.time(record["generatedAt"]) else {throw ClientError.message("原版本记录损坏，已保留")}
        return record
    }
    func accept(_ token: String, now: Date=Date(), permitted: () -> Bool = {true}) throws -> [String:Any] {
        observation.lock.lock();defer{observation.lock.unlock()};let previous=try read(),checked=try payload(token,verify:true),revision=try Self.integer(checked.value["revision"])
        let priorRevision=try previous.map{try Self.integer($0["revision"])} ?? 0,effective=max(now.timeIntervalSince1970,max(observation.time,try previous.map{try Self.time($0["clockFloor"])} ?? 0))
        let generated=try Self.time(checked.value["generatedAt"]),expires=try Self.time(checked.value["expiresAt"])
        guard generated<=effective,effective<expires,revision>=max(settings.minimumRevision,max(priorRevision,observation.revision)),revision != observation.revision || observation.hash.isEmpty || checked.hash==observation.hash,revision != priorRevision || previous?["contentHash"] as? String==checked.hash else {throw ClientError.message("版本目录过期、回退或修订冲突；已有许可不受影响")}
        observation.revision=revision;observation.hash=checked.hash;observation.time=effective
        let format=ISO8601DateFormatter();format.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        let record:[String:Any]=["schema":1,"revision":revision,"contentHash":checked.hash,"generatedAt":checked.value["generatedAt"]!,"clockFloor":format.string(from:Date(timeIntervalSince1970:effective)),"catalog":token]
        guard permitted() else {throw ClientError.message("版本目录未确认保存")};try writeStore(record);return record
    }
}

enum ReleaseCatalogRecord {
    private static let query:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"com.moyuu.launchpad.release-catalog-v1",kSecAttrAccount as String:"primary"]
    static func read() throws -> [String:Any]? {
        var fields=query;fields[kSecReturnData as String]=true;fields[kSecMatchLimit as String]=kSecMatchLimitOne;var item:CFTypeRef?
        let status=SecItemCopyMatching(fields as CFDictionary,&item);if status==errSecItemNotFound{return nil}
        guard status==errSecSuccess,let bytes=item as? Data,bytes.count<=400000,let value=try JSONSerialization.jsonObject(with:bytes) as? [String:Any] else {throw ClientError.message("原版本记录无法读取，已保留")};return value
    }
    static func write(_ record:[String:Any]) throws {
        _ = try read();let bytes=try JSONSerialization.data(withJSONObject:record);guard bytes.count<=400000 else {throw ClientError.message("版本记录过大")}
        let fields:[String:Any]=[kSecValueData as String:bytes,kSecAttrAccessible as String:kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status=SecItemUpdate(query as CFDictionary,fields as CFDictionary)
        if status==errSecItemNotFound {var added=query;fields.forEach{added[$0.key]=$0.value};guard SecItemAdd(added as CFDictionary,nil)==errSecSuccess else{throw ClientError.message("版本记录未确认保存")}}
        else if status != errSecSuccess {throw ClientError.message("版本记录未确认保存")}
    }
}

enum LicenseSecureRecord {
    private static let lock = NSRecursiveLock()
    private static let query: [String:Any] = [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"com.moyuu.launchpad.license-vault-v1",kSecAttrAccount as String:"primary"]
    static func read() throws -> [String:Any]? {
        var fields = query; fields[kSecReturnData as String] = true; fields[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?; let status = SecItemCopyMatching(fields as CFDictionary,&item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data, data.count <= 262144, let record = (try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else { throw ClientError.message("无法读取安全授权存储，原数据已保留") }
        return record
    }
    private static func tag() throws -> String {
        guard let record = try read() else { return "empty" }
        let data = try JSONSerialization.data(withJSONObject:record,options:[.sortedKeys,.withoutEscapingSlashes])
        return SHA256.hash(data:data).map { String(format:"%02x",$0) }.joined()
    }
    static func snapshot() throws -> [String:Any] {
        lock.lock();defer{lock.unlock()}
        return ["record":try read().map { $0 as Any } ?? NSNull(),"etag":try tag()]
    }
    static func save(_ record: [String:Any], expectedTag: String) throws -> String {
        lock.lock();defer{lock.unlock()}
        guard try tag() == expectedTag else { throw ClientError.message("授权记录已由其他窗口更新，请刷新后重试") }
        _ = try read()
        let bytes = try JSONSerialization.data(withJSONObject:record)
        guard bytes.count <= 262144 else { throw ClientError.message("安全授权记录过大") }
        let fields: [String:Any] = [kSecValueData as String:bytes,kSecAttrAccessible as String:kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary,fields as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(fields) { _,new in new } as CFDictionary,nil) }
        guard status == errSecSuccess else { throw ClientError.message("授权记录未能安全保存，请保持设备解锁并检查存储后重试") }
        return try tag()
    }
}

/// Immutable trust for a previously paired P-256 identity, not trust-on-first-use.
struct ComputerTLS {
    let name: String
    let key: P256.Signing.PublicKey
    init(hostID: String, publicKey: [String:Any]) throws {
        guard hostID.range(of:"^[a-f0-9]{24}$",options:.regularExpression) != nil,
              publicKey["kty"] as? String == "EC", publicKey["crv"] as? String == "P-256", publicKey["d"] == nil,
              let xs = publicKey["x"] as? String, let ys = publicKey["y"] as? String,
              xs.count == 43, ys.count == 43, let x = ComputerProof.decode(xs), let y = ComputerProof.decode(ys), x.count == 32, y.count == 32,
              LicenseChallenge.encoded(x) == xs, LicenseChallenge.encoded(y) == ys else { throw ClientError.message("缺少有效的已配对电脑身份") }
        key = try P256.Signing.PublicKey(x963Representation: Data([4]) + x + y)
        name = "launchpad-" + hostID + ".local"
    }
    // Only the certificate envelope/validity/extensions need decoding. Security validates SSL policy.
    private struct DER {
        let tag: UInt8, value: Data, encoded: Data
        static func nodes(_ data: Data) throws -> [DER] {
            let bytes = [UInt8](data); var offset = 0; var result: [DER] = []
            while offset < bytes.count {
                let start = offset
                guard bytes.count - offset >= 2 else { throw ClientError.message("证书格式无效") }
                let tag = bytes[offset]; offset += 1; let first = bytes[offset]; offset += 1
                var length = Int(first)
                if first >= 128 {
                    let count = Int(first & 127)
                    guard (1...3).contains(count), bytes.count - offset >= count, bytes[offset] != 0 else { throw ClientError.message("证书长度无效") }
                    length = 0; for _ in 0..<count { length = length * 256 + Int(bytes[offset]); offset += 1 }
                    guard length >= 128 else { throw ClientError.message("证书长度编码无效") }
                }
                guard length <= bytes.count - offset else { throw ClientError.message("证书不完整") }
                let end = offset + length
                result.append(DER(tag:tag,value:Data(bytes[offset..<end]),encoded:Data(bytes[start..<end]))); offset = end
            }
            return result
        }
        func children() throws -> [DER] { try DER.nodes(value) }
        func date() throws -> Date {
            guard let text = String(data:value,encoding:.ascii), (tag == 23 && text.range(of:"^[0-9]{12}Z$",options:.regularExpression) != nil) || (tag == 24 && text.range(of:"^[0-9]{14}Z$",options:.regularExpression) != nil) else { throw ClientError.message("证书日期格式无效") }
            let expanded = tag == 23 ? ((Int(text.prefix(2)) ?? 0) >= 50 ? "19" : "20") + text : text
            let format = DateFormatter(); format.locale = Locale(identifier:"en_US_POSIX"); format.calendar = Calendar(identifier:.gregorian); format.timeZone = TimeZone(secondsFromGMT:0); format.dateFormat = "yyyyMMddHHmmss'Z'"; format.isLenient = false
            guard let date = format.date(from:expanded), format.string(from:date) == expanded else { throw ClientError.message("证书日期无效") }
            return date
        }
    }
    func validate(_ certificate: SecCertificate, now: Date = Date()) throws {
        let raw = SecCertificateCopyData(certificate) as Data
        guard raw.count <= 16384, let actual = SecCertificateCopyKey(certificate), let bytes = SecKeyCopyExternalRepresentation(actual,nil) as Data?, bytes == key.x963Representation else { throw ClientError.message("电脑安全身份不匹配，连接未降级") }
        let outer = try DER.nodes(raw)
        guard outer.count == 1, outer[0].tag == 48 else { throw ClientError.message("证书格式无效") }
        let parts = try outer[0].children(), algorithm = Data([48,10,6,8,42,134,72,206,61,4,3,2])
        guard parts.count == 3, parts[0].tag == 48, parts[1].encoded == algorithm, parts[2].tag == 3, parts[2].value.first == 0 else { throw ClientError.message("证书签名格式无效") }
        let signature = try P256.Signing.ECDSASignature(derRepresentation:parts[2].value.dropFirst())
        guard key.isValidSignature(signature,for:parts[0].encoded) else { throw ClientError.message("证书签名无效") }
        let fields = try parts[0].children(), start = fields.first?.tag == 160 ? 1 : 0
        guard fields.count >= start + 6, fields[start+1].encoded == algorithm, fields[start+2].encoded == fields[start+4].encoded, fields[start+3].tag == 48 else { throw ClientError.message("证书身份格式无效") }
        let dates = try fields[start+3].children()
        guard dates.count == 2, try dates[0].date() <= now, try now < dates[1].date() else { throw ClientError.message("电脑证书尚未生效或已过期，请检查系统时间") }
        guard let wrapper = fields.first(where:{$0.tag == 163}) else { throw ClientError.message("证书用途无效") }
        let containers = try wrapper.children()
        guard containers.count == 1, containers[0].tag == 48 else { throw ClientError.message("证书用途格式无效") }
        var extensions: [Data:Data] = [:]
        for entry in try containers[0].children() {
            let values = try entry.children()
            guard entry.tag == 48, (2...3).contains(values.count), values[0].tag == 6, values.last?.tag == 4, extensions[values[0].value] == nil else { throw ClientError.message("证书扩展无效") }
            extensions[values[0].value] = values.last!.value
        }
        guard [Data([48,0]),Data([48,3,1,1,0])].contains(extensions[Data([85,29,19])] ?? Data()),
              extensions[Data([85,29,15])] == Data([3,2,7,128]),
              extensions[Data([85,29,37])] == Data([48,10,6,8,43,6,1,5,5,7,3,1]) else { throw ClientError.message("电脑证书用途不匹配") }
    }
    func accepts(_ trust: SecTrust) -> Bool {
        guard let certificates = SecTrustCopyCertificateChain(trust) as? [SecCertificate], certificates.count == 1, let leaf = certificates.first, (try? validate(leaf)) != nil else { return false }
        guard SecTrustSetPolicies(trust,SecPolicyCreateSSL(true,name as CFString)) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust,[leaf] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust,true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust,false) == errSecSuccess else { return false }
        return SecTrustEvaluateWithError(trust,nil)
    }
}

final class LANTransport: NSObject, URLSessionDataDelegate {
    private let urlPolicy: (String) -> URL?
    private let maximumResponseBytes: Int
    private let wrapHTTPStatus: Bool
    private let computerIdentity: ComputerTLS?
    private let systemTLS: Bool
    init(urlPolicy: @escaping (String) -> URL? = LAN.apiURL, maximumResponseBytes: Int = 4_000_000, wrapHTTPStatus: Bool = false, computerIdentity: ComputerTLS? = nil, systemTLS: Bool = false) {
        self.urlPolicy = urlPolicy; self.maximumResponseBytes = maximumResponseBytes; self.wrapHTTPStatus = wrapHTTPStatus; self.computerIdentity = computerIdentity; self.systemTLS = systemTLS; super.init()
    }
    private final class Pending {
        var bytes = Data()
        var response: HTTPURLResponse?
        var failure: Error?
        let done: (Result<[String:Any],Error>) -> Void
        init(_ done: @escaping (Result<[String:Any],Error>) -> Void) { self.done = done }
    }
    private let lock = NSLock()
    private var pending: [Int:Pending] = [:]
    private var pinned: [UUID:LANTransport] = [:]
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 16; configuration.timeoutIntervalForResource = 300
        configuration.httpShouldSetCookies = false; configuration.urlCredentialStorage = nil; configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.tlsMinimumSupportedProtocolVersion = .TLSv12
        return URLSession(configuration:configuration,delegate:self,delegateQueue:nil)
    }()
    func request(method: String, address: String, token: String, body: String, done: @escaping (Result<[String:Any],Error>) -> Void) {
        guard let url = urlPolicy(address), ["GET","POST","DELETE"].contains(method), body.utf8.count <= 800000, token.count <= 1024 else { done(.failure(ClientError.message("请求地址或参数无效"))); return }
        guard computerIdentity == nil || url.scheme == "https" else { done(.failure(ClientError.message("安全连接不能降级为 HTTP"))); return }
        guard url.scheme != "https" || computerIdentity != nil || systemTLS else { done(.failure(ClientError.message("安全连接需要已配对的电脑公钥，请更新客户端连接方式"))); return }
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
    func secureRequest(method: String, address: String, token: String, body: String, hostID: String, publicKey: [String:Any], done: @escaping (Result<[String:Any],Error>) -> Void) {
        do {
            let identity = try ComputerTLS(hostID:hostID,publicKey:publicKey), id = UUID()
            let isolated = LANTransport(computerIdentity:identity)
            lock.lock(); pinned[id] = isolated; lock.unlock()
            isolated.request(method:method,address:address,token:token,body:body) { [weak self, weak isolated] result in
                if let owner = self { owner.lock.lock(); owner.pinned.removeValue(forKey:id); owner.lock.unlock() }
                isolated?.stop(); done(result)
            }
        } catch { done(.failure(error)) }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard let identity = computerIdentity else { completionHandler(.performDefaultHandling,nil); return }
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = challenge.protectionSpace.serverTrust, identity.accepts(trust) {
            completionHandler(.useCredential,URLCredential(trust:trust))
        } else {
            lock.lock(); pending[task.taskIdentifier]?.failure = ClientError.message("电脑安全身份不匹配或证书无效，连接未降级"); lock.unlock()
            completionHandler(.cancelAuthenticationChallenge,nil)
        }
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        lock.lock()
        let item = pending[dataTask.taskIdentifier]
        item?.response = response as? HTTPURLResponse
        let oversized = response.expectedContentLength > maximumResponseBytes
        if oversized { item?.failure = ClientError.message("电脑响应过大") }
        lock.unlock()
        completionHandler(oversized ? .cancel : .allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        guard let item = pending[dataTask.taskIdentifier] else { lock.unlock(); dataTask.cancel(); return }
        if item.bytes.count + data.count > maximumResponseBytes {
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
        if wrapHTTPStatus { item.done(.success(["status":http.statusCode,"body":json])); return }
        guard (200...299).contains(http.statusCode) else { item.done(.failure(ClientError.message(json["error"] as? String ?? "电脑拒绝了操作"))); return }
        item.done(.success(json))
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    func cancelPending() {
        session.getAllTasks { tasks in tasks.forEach { $0.cancel() } }
        lock.lock(); let children = Array(pinned.values); lock.unlock(); children.forEach { $0.cancelPending() }
    }
    func stop() {
        session.invalidateAndCancel()
        lock.lock(); let children = Array(pinned.values); lock.unlock(); children.forEach { $0.stop() }
    }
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
        let scheme = values["scheme"] ?? "http"
        guard ["http","https"].contains(scheme) else { return }
        let parameters = NWParameters.tcp
        if let ip = parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options { ip.version = .v4 }
        let connection = NWConnection(to:endpoint,using:parameters); connections.append(connection)
        connection.stateUpdateHandler = { [weak self,weak connection] state in
            guard let self = self, let connection = connection, self.generation == scan, self.completion != nil else { return }
            if case .ready = state {
                if case .hostPort(let host,let port)? = connection.currentPath?.remoteEndpoint {
                    let address = String(describing:host).components(separatedBy:"%")[0]
                    if LAN.privateIPv4(address), let id = values["id"] {
                        self.computers[id] = ["id":id,"name":values["name"] ?? "电脑","os":values["os"] ?? "mac","version":values["version"] ?? "","address":"\(scheme)://\(address):\(port.rawValue)"]
                        if scheme == "https", let x = values["keyx"], let y = values["keyy"], x.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil, y.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil {
                            self.computers[id]?["unverifiedIdentity"] = ["id":id,"publicKey":["kty":"EC","crv":"P-256","x":x,"y":y]]
                        }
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
