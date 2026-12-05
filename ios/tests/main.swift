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
func storePicture(_ store: LocalMediaStore, name: String, data: Data) throws {
    let f = try store.execute("begin", ["key": "background", "name": name, "size": data.count, "type": "image/png"], ticket: store.shelf.ticket)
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

print("\(tests) iOS native core suites passed")
