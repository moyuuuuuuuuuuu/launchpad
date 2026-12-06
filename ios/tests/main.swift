import Foundation
import CryptoKit

func check(_ value: @autoclosure () throws -> Bool, _ message: String) throws {
    if try !value() { throw ClientError.message("TEST FAILED: " + message) }
}
func rejected(_ message: String, _ operation: () throws -> Void) throws {
    do { try operation() } catch { return }
    throw ClientError.message("TEST FAILED: accepted " + message)
}
func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
let directory = FileManager.default.temporaryDirectory.appendingPathComponent("launchpad-core-test-" + UUID().uuidString)
defer { try? FileManager.default.removeItem(at: directory) }
let shelf = try TransferShelf(root: directory.appendingPathComponent("files"))
var tests = 0
func passed(_ label: String) { tests += 1; FileHandle.standardError.write(Data("PASS \(label)\n".utf8)) }

try check(LAN.apiURL("http://192.168.1.2:43120/api/info") != nil, "private LAN URL")
for address in ["https://example.com/api/info", "http://8.8.8.8/api/info", "http://user:pass@192.168.1.2/api/info", "file:///api/info", "http://192.168.1.2/other", "http://192.168.1.2/api/info#fragment"] {
    try check(LAN.apiURL(address) == nil, "reject non-LAN URL \(address)")
}
passed("LAN request boundaries")

let pageRoot = directory.appendingPathComponent("pages")
try FileManager.default.createDirectory(at: pageRoot, withIntermediateDirectories: true)
let page = pageRoot.appendingPathComponent("index.html"), alias = pageRoot.appendingPathComponent("linked.html")
try Data("test".utf8).write(to: page)
try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: page)
try check(ClientPage.trusted(alias, index: page), "canonical bundle resource alias")
try check(!ClientPage.trusted(URL(string: "https://example.com/index.html"), index: page), "remote page cannot invoke native bridge")
try check(!ClientPage.trusted(pageRoot.appendingPathComponent("other.html"), index: page), "other local page cannot invoke native bridge")
try check(ClientPage.trustedMessage(frame: nil, current: page, index: page), "missing frame request uses the committed local page")
try check(!ClientPage.trustedMessage(frame: nil, current: URL(string: "https://example.com"), index: page), "missing frame URL cannot trust a remote WebView")
try check(!ClientPage.trustedMessage(frame: URL(string: "https://example.com"), current: page, index: page), "known remote frame cannot inherit local page trust")
passed("canonical local page identity")

do {
    var raw: Data?, writes = 0
    let records = ClientStateRecords(read: { raw }, write: { raw = $0; writes += 1 })
    try rejected("configuration write before successful read") { try records.save("{}") }
    try check(try records.load() == "{}", "only a missing record is new configuration")
    let original = "{\"devices\":[],\"configurationSchema\":1,\"futureOptional\":\"保留\"}"
    try records.save(original)
    try check(try records.load() == original && raw == Data(original.utf8) && writes == 1, "confirmed configuration retains exact UTF-8 bytes")
    raw = nil
    try rejected("missing previously loaded record cannot be recreated silently") { try records.save("{}") }
    try check(writes == 1, "missing existing state is never overwritten")
}
passed("configuration missing-record and confirmed-write boundaries")

for raw in [Data([0xff]), Data(), Data("{broken".utf8), Data("[]".utf8), Data("null".utf8), Data("{\"configurationSchema\":true}".utf8), Data("{\"configurationSchema\":2}".utf8), Data("{\"configurationSchema\":1.5}".utf8), Data(repeating: 32, count: 2_000_001)] {
    var writes = 0
    let records = ClientStateRecords(read: { raw }, write: { _ in writes += 1 })
    try rejected("unreadable, future or oversized existing configuration") { _ = try records.load() }
    try rejected("replacement after failed configuration read") { try records.save("{}") }
    try check(writes == 0, "bad original configuration remains untouched")
}
passed("configuration corrupt bytes and future schema preservation")

do {
    var locked = true, writes = 0
    var raw = Data("{\"devices\":[]}".utf8)
    let records = ClientStateRecords(read: { if locked { throw ClientError.message("locked fixture") }; return raw }, write: { raw = $0; writes += 1 })
    try rejected("temporary Keychain read failure") { _ = try records.load() }
    try rejected("save after temporary read failure") { try records.save("{}") }
    locked = false
    try check(try records.load() == "{\"devices\":[]}", "explicit reread recovers original configuration")
    try records.save("{\"devices\":[],\"theme\":\"dark\"}")
    try check(writes == 1, "unlock permits confirmed saving after successful reread")
    let peer = ClientStateRecords(read: { raw }, write: { raw = $0; writes += 1 })
    _ = try peer.load()
    try records.save("{\"theme\":\"light\"}")
    try rejected("stale page overwrites newer configuration") { try peer.save("{}") }
    try check(raw == Data("{\"theme\":\"light\"}".utf8) && writes == 2, "stale page preserves newest bytes")
}
passed("configuration lock recovery and stale-page protection")

for failure in ["write", "readback", "mismatch"] {
    let shared = ClientStateObservation()
    var raw = Data("{}".utf8), writing = false, writes = 0
    let read: () throws -> Data? = { if writing && failure == "readback" { throw ClientError.message("unconfirmed read") }; return raw }
    let write: (Data) throws -> Void = { value in
        writes += 1; writing = true
        if failure == "write" { throw ClientError.message("write fixture failed") }
        raw = failure == "mismatch" ? Data("{}".utf8) : value
    }
    let records = ClientStateRecords(read: read, write: write, observation: shared)
    _ = try records.load()
    try rejected("unconfirmed configuration write " + failure) { try records.save("{\"theme\":\"dark\"}") }
    writing = false
    try rejected("failed write cannot become acknowledged on same page") { _ = try records.load() }
    let nextPage = ClientStateRecords(read: read, write: write, observation: shared)
    try rejected("failed write cannot become acknowledged by another page in this process") { _ = try nextPage.load() }
    try check(writes == 1, "failed save never retries or replaces bytes automatically")
}
passed("unconfirmed configuration writes stop all pages until process restart")

let bytes = Data((0..<(1024 * 1024 + 17)).map { UInt8($0 % 251) })
let hash = digest(bytes)
let record = try shelf.execute("begin", ["name": "跨设备文件.bin", "size": bytes.count, "sha256": hash], ticket: shelf.ticket)
let id = record["id"] as! String
try check(LocalFileRules.validID(id), "generated ID")
try rejected("path traversal") { _ = try shelf.execute("begin", ["id": "../escape", "name": "file", "size": 0], ticket: shelf.ticket) }
try rejected("unsafe filename") { _ = try shelf.execute("begin", ["name": "../escape", "size": 0], ticket: shelf.ticket) }
try rejected("file over 8 GB") { _ = try shelf.execute("begin", ["name": "large", "size": LocalFileRules.limit + 1], ticket: shelf.ticket) }
try rejected("boolean as size") { _ = try shelf.execute("begin", ["name": "bad", "size": true], ticket: shelf.ticket) }
try rejected("mismatched retry") { _ = try shelf.execute("begin", ["id": id, "name": "different", "size": bytes.count, "sha256": hash], ticket: shelf.ticket) }
passed("file metadata and retry validation")

for offset in stride(from: 0, to: bytes.count, by: LocalFileRules.chunkSize) {
    let end = min(bytes.count, offset + LocalFileRules.chunkSize)
    let result = try shelf.execute("append", ["id": id, "offset": offset, "data": bytes.subdata(in: offset..<end).base64EncodedString()], ticket: shelf.ticket)
    try check(LocalFileRules.number(result["offset"]) == Int64(end), "sequential chunk receipt")
}
try rejected("out-of-order chunk") { _ = try shelf.execute("append", ["id": id, "offset": 0, "data": Data([1]).base64EncodedString()], ticket: shelf.ticket) }
try rejected("unverified export") { _ = try shelf.exportFile(id) }
try rejected("digest mismatch") { _ = try shelf.execute("finish", ["id": id, "sha256": String(repeating: "0", count: 64)], ticket: shelf.ticket) }
let finished = try shelf.execute("finish", ["id": id, "sha256": hash], ticket: shelf.ticket)
try check(finished["complete"] as? Bool == true, "verified completion")
let exported = try shelf.exportFile(id)
try check(try Data(contentsOf: exported.0) == bytes, "export retains exact bytes")
try check(exported.1 == "跨设备文件.bin", "export retains original name")
let chunk = try shelf.execute("chunk", ["id": id, "offset": 7, "limit": 97], ticket: shelf.ticket)
try check(Data(base64Encoded: chunk["data"] as! String) == bytes.subdata(in: 7..<104), "arbitrary chunk read")
try rejected("write to completed file") { _ = try shelf.execute("append", ["id": id, "offset": bytes.count, "data": "AQ=="], ticket: shelf.ticket) }
passed("streamed chunks, SHA-256 and export")

let incomplete = try shelf.execute("begin", ["name": "interrupted", "size": 10], ticket: shelf.ticket)
let stale = shelf.ticket
shelf.setActive(false)
try rejected("background write") { _ = try shelf.execute("append", ["id": incomplete["id"]!, "offset": 0, "data": "AQ=="], ticket: stale) }
shelf.setActive(true)
try rejected("stale queued write after resume") { _ = try shelf.execute("append", ["id": incomplete["id"]!, "offset": 0, "data": "AQ=="], ticket: stale) }
try shelf.purgeIncomplete()
try check((try shelf.execute("list", [:], ticket: shelf.ticket)["files"] as? [[String:Any]])?.count == 1, "keep only complete intentional files")
try rejected("purged incomplete metadata") { _ = try shelf.metadata(incomplete["id"] as! String) }
let restarted = try TransferShelf(root: shelf.root)
try check(try Data(contentsOf: restarted.exportFile(id).0) == bytes, "verified file survives restart")
passed("background epochs, cleanup and restart")

let empty = try shelf.execute("begin", ["name": "empty", "size": 0], ticket: shelf.ticket)
_ = try shelf.execute("finish", ["id": empty["id"]!, "sha256": digest(Data())], ticket: shelf.ticket)
try check(try Data(contentsOf: shelf.exportFile(empty["id"] as! String).0).isEmpty, "empty file")
passed("empty file integrity")

let mediaRoot = directory.appendingPathComponent("media")
var media = try LocalMediaStore(root: mediaRoot)
let picture = Data([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])
func storePicture(_ store: LocalMediaStore, name: String, data: Data, key: String = "background") throws {
    let f = try store.execute("begin", ["key": key, "name": name, "size": data.count, "type": "image/png"], ticket: store.shelf.ticket)
    _ = try store.execute("append", ["id": f["id"]!, "offset": 0, "data": data.base64EncodedString()], ticket: store.shelf.ticket)
    _ = try store.execute("finish", ["id": f["id"]!, "sha256": digest(data)], ticket: store.shelf.ticket)
}
try storePicture(media, name: "first.png", data: picture)
media = try LocalMediaStore(root: mediaRoot)
let saved = try media.execute("get", ["key": "background"], ticket: media.shelf.ticket)["asset"] as! [String:Any]
try check(saved["name"] as? String == "first.png", "media survives restart")
try rejected("oversized media") { _ = try media.execute("begin", ["key": "screensaver", "name": "too-large.mp4", "size": 65 * 1024 * 1024, "type": "video/mp4"], ticket: media.shelf.ticket) }
try rejected("video as background") { _ = try media.execute("begin", ["key": "background", "name": "video.mp4", "size": 10, "type": "video/mp4"], ticket: media.shelf.ticket) }
let replace = try media.execute("begin", ["key": "background", "name": "replacement.png", "size": 10, "type": "image/png"], ticket: media.shelf.ticket)
_ = try media.execute("abort", ["id": replace["id"]!], ticket: media.shelf.ticket)
let preserved = try media.execute("get", ["key": "background"], ticket: media.shelf.ticket)["asset"] as! [String:Any]
try check(preserved["id"] as? String == saved["id"] as? String, "failed replacement preserves previous background")
try storePicture(media, name: "second.png", data: picture + Data([4]))
try check((try media.shelf.execute("list", [:], ticket: media.shelf.ticket)["files"] as! [[String:Any]]).count == 1, "old media cleaned after replacement")
_ = try media.execute("remove", ["key": "background"], ticket: media.shelf.ticket)
try check(try media.execute("get", ["key": "background"], ticket: media.shelf.ticket)["asset"] is NSNull, "media delete")
passed("persistent media and safe replacement")

let workspaceBackground = "workspace-" + String(repeating: "a", count: 32) + "-background"
try storePicture(media, name: "workspace.png", data: picture, key: workspaceBackground)
media = try LocalMediaStore(root: mediaRoot)
let workspaceAsset = try media.execute("get", ["key": workspaceBackground], ticket: media.shelf.ticket)["asset"] as! [String:Any]
try check(workspaceAsset["name"] as? String == "workspace.png", "workspace media survives restart")
try check(try media.execute("get", ["key": "background"], ticket: media.shelf.ticket)["asset"] is NSNull, "workspace media does not replace default")
try rejected("workspace background video") { _ = try media.execute("begin", ["key": workspaceBackground, "name": "video.mp4", "size": 10, "type": "video/mp4"], ticket: media.shelf.ticket) }
try rejected("workspace media path escape") { _ = try media.execute("get", ["key": "workspace-../private-background"], ticket: media.shelf.ticket) }
_ = try media.execute("remove", ["key": workspaceBackground], ticket: media.shelf.ticket)
passed("workspace media isolation and key validation")

let signingRoot = P256.Signing.PrivateKey()
let licenseSettingsData = try JSONSerialization.data(withJSONObject:["schema":1,"serviceOrigin":"https://license.example.test","version":"1.0.0","publicKeys":["fixture":signingRoot.publicKey.pemRepresentation]])
let licenseSettings = try LicenseConfiguration(data:licenseSettingsData)
try check(licenseSettings.configured, "configured pinned issuer")
let accountOnly = try LicenseConfiguration(data:JSONSerialization.data(withJSONObject:["schema":1,"serviceOrigin":"https://launchpad-api.moyuu.ink","version":"0.4.6-beta.1","publicKeys":[:] as [String:String]]))
try check(accountOnly.accountConfigured && !accountOnly.configured, "account-only configuration never trusts a development signing key")
try check(accountOnly.requestURL(method:"POST",path:"/v1/auth/register",token:"",body:"{}") != nil, "account-only registration enabled")
try check(accountOnly.requestURL(method:"GET",path:"/v1/account/export",token:String(repeating:"A",count:43),body:"") != nil, "account export is available without Pro")
try check(accountOnly.requestURL(method:"POST",path:"/v1/account/export",token:"",body:"{}") == nil, "account export remains read only")
try check(accountOnly.requestURL(method:"POST",path:"/v1/trial/start",token:"",body:"{}") == nil, "account-only trial blocked natively")
try check(accountOnly.requestURL(method:"DELETE",path:"/v1/devices/d_"+String(repeating:"a",count:64),token:"",body:"") == nil, "account-only signing operations blocked")
let signedMessage = "lp2.fixture." + LicenseChallenge.encoded(Data("{}".utf8))
let signedCredential = signedMessage + "." + LicenseChallenge.encoded(try signingRoot.signature(for:Data(signedMessage.utf8)).rawRepresentation)
try check(licenseSettings.verify(signedCredential), "native pinned license signature")
try check(!licenseSettings.verify(signedCredential.replacingOccurrences(of:"lp2.",with:"lp1.")), "protocol prefix is signed")
try check(!licenseSettings.verify(signedCredential.replacingOccurrences(of:"fixture",with:"unknown")), "untrusted key cannot be imported from response")
try check(licenseSettings.requestURL(method:"GET",path:"/v1/account",token:String(repeating:"A",count:43),body:"") != nil, "account transport accepts fixed origin")
for path in ["//evil.test/v1/account","/v1/account?token=secret","/v1/billing","/v1/admin","/api/action"] {
    try check(licenseSettings.requestURL(method:"POST",path:path,token:"",body:"{}") == nil, "cloud route boundary")
}
try check(licenseSettings.requestURL(method:"GET",path:"/v1/account",token:"",body:"{}") == nil, "GET body cannot change effective method")
for address in ["https://evil.test/v1/account","http://license.example.test/v1/account","https://license.example.test/v1/account?token=x","https://user:pass@license.example.test/v1/account"] {
    try check(licenseSettings.transportURL(address) == nil, "fixed issuer and no URL credentials")
}
for value: [String:Any] in [
    ["schema":1,"serviceOrigin":"http://license.example.test","version":"1.0.0","publicKeys":[:]],
    ["schema":1.5,"serviceOrigin":NSNull(),"version":"1.0.0","publicKeys":[:]],
    ["schema":1,"serviceOrigin":"https://license.example.test/path","version":"1.0.0","publicKeys":[:]]
] { try rejected("malformed native licensing config") { _ = try LicenseConfiguration(data:JSONSerialization.data(withJSONObject:value)) } }
passed("pinned license signatures and fixed cloud request boundaries")

print("\(tests) iOS native core suites passed")
