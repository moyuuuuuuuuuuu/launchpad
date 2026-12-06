import Foundation
import CryptoKit
import CoreFoundation

enum LocalFileRules {
    static let limit: Int64 = 8 * 1024 * 1024 * 1024
    static let chunkSize = 512 * 1024
    static func validID(_ value: String) -> Bool { value.count == 24 && value.allSatisfy { "0123456789abcdef".contains($0) } }
    static func validDigest(_ value: String) -> Bool { value.count == 64 && value.allSatisfy { "0123456789abcdef".contains($0) } }
    static func validName(_ name: String) -> Bool { !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && name.count <= 240 && name != "." && name != ".." && !name.contains("/") && !name.contains("\\") && !name.contains("\0") }
    static func number(_ value: Any?) -> Int64? {
        guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(), value.doubleValue.isFinite,
              value.doubleValue.rounded() == value.doubleValue, value.doubleValue >= 0, value.doubleValue <= Double(limit) else { return nil }
        return value.int64Value
    }
}

/// All disk operations run on the controller's serial IO queue. The epoch lock also
/// invalidates already queued writes when the app leaves the foreground.
final class TransferShelf {
    let root: URL
    private let files = FileManager.default
    private let lock = NSRecursiveLock()
    private var active = true
    private var epoch = 0
    var ticket: Int { lock.lock(); defer { lock.unlock() }; return epoch }

    init(root: URL) throws {
        self.root = root
        try files.createDirectory(at: root, withIntermediateDirectories: true)
        var directory = root
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        try purgeIncomplete()
    }
    func setActive(_ value: Bool) {
        lock.lock(); defer { lock.unlock() }
        if active != value { epoch += 1 }; active = value
    }
    private func guarded<T>(_ ticket: Int, _ action: () throws -> T) throws -> T {
        lock.lock(); defer { lock.unlock() }
        guard active && ticket == epoch else { throw ClientError.message("启动台进入后台，未完成分片已清理") }
        return try action()
    }
    private func url(_ id: String, _ suffix: String) throws -> URL {
        guard LocalFileRules.validID(id) else { throw ClientError.message("文件编号无效") }
        return root.appendingPathComponent(id + suffix)
    }
    func metadata(_ id: String) throws -> [String:Any] {
        let data = try Data(contentsOf: url(id, ".json"))
        guard data.count <= 16_384, let record = try JSONSerialization.jsonObject(with: data) as? [String:Any],
              record["id"] as? String == id, let name = record["name"] as? String, LocalFileRules.validName(name),
              let size = LocalFileRules.number(record["size"]), let offset = LocalFileRules.number(record["offset"]), offset <= size else { throw ClientError.message("暂存记录无效") }
        return record
    }
    private func save(_ record: [String:Any]) throws {
        let destination = try url(record["id"] as? String ?? "", ".json")
        try JSONSerialization.data(withJSONObject: record).write(to: destination, options: .atomic)
    }
    func remove(_ id: String) throws {
        for suffix in [".bin", ".json", ".tmp"] {
            let file = try url(id, suffix)
            if files.fileExists(atPath: file.path) { try files.removeItem(at: file) }
        }
    }
    func purgeIncomplete() throws {
        let contents = try files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
        let ids = Set(contents.map { $0.deletingPathExtension().lastPathComponent }.filter(LocalFileRules.validID))
        for id in ids {
            if let record = try? metadata(id), record["complete"] as? Bool == true { continue }
            try remove(id)
        }
    }
    func exportFile(_ id: String) throws -> (URL, String) {
        let record = try metadata(id)
        guard record["complete"] as? Bool == true else { throw ClientError.message("文件尚未校验完成") }
        let data = try url(id, ".bin")
        let size = try files.attributesOfItem(atPath: data.path)[.size] as? NSNumber
        guard size?.int64Value == LocalFileRules.number(record["size"]) else { throw ClientError.message("已保存文件不完整") }
        return (data, record["name"] as! String)
    }
    func execute(_ operation: String, _ input: [String:Any], ticket: Int) throws -> [String:Any] {
        if operation == "purge" { try purgeIncomplete(); return ["ok": true] }
        if operation == "list" {
            let contents = try files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            var records: [[String:Any]] = []
            for file in contents where file.pathExtension == "json" && LocalFileRules.validID(file.deletingPathExtension().lastPathComponent) {
                if let record = try? metadata(file.deletingPathExtension().lastPathComponent), record["complete"] as? Bool == true { records.append(record) }
            }
            return ["files": records.sorted { ($0["at"] as? Double ?? 0) > ($1["at"] as? Double ?? 0) }]
        }
        let id = input["id"] as? String ?? (operation == "begin" ? String(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(24)) : "")
        if operation == "begin" {
            return try guarded(ticket) {
                guard let name = input["name"] as? String, LocalFileRules.validName(name), let size = LocalFileRules.number(input["size"]) else { throw ClientError.message("文件信息无效，单文件支持至 8 GB") }
                let digest = input["sha256"] as? String ?? ""
                guard digest.isEmpty || LocalFileRules.validDigest(digest) else { throw ClientError.message("文件校验信息无效") }
                if files.fileExists(atPath: try url(id, ".json").path) {
                    let old = try metadata(id)
                    guard old["name"] as? String == name, LocalFileRules.number(old["size"]) == size, old["sha256"] as? String == digest else { throw ClientError.message("暂存任务不一致") }
                    return old
                }
                var reserved: Int64 = 0
                for file in try files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) where file.pathExtension == "json" && LocalFileRules.validID(file.deletingPathExtension().lastPathComponent) {
                    let record = try metadata(file.deletingPathExtension().lastPathComponent)
                    if record["complete"] as? Bool != true { reserved += (LocalFileRules.number(record["size"]) ?? 0) - (LocalFileRules.number(record["offset"]) ?? 0) }
                }
                let free = try files.attributesOfFileSystem(forPath: root.path)[.systemFreeSize] as? NSNumber
                guard let available = free?.int64Value, available >= size + reserved + 64 * 1024 * 1024 else { throw ClientError.message("本机可用存储空间不足") }
                let record: [String:Any] = ["id": id, "name": name, "size": size, "offset": 0, "sha256": digest, "complete": false, "at": Date().timeIntervalSince1970 * 1000]
                try Data().write(to: url(id, ".bin"), options: .atomic)
                do { try save(record) } catch { try? remove(id); throw error }
                return record
            }
        }
        if operation == "remove" { try remove(id); return ["ok": true] }
        var record = try metadata(id)
        let dataURL = try url(id, ".bin")
        let offset = LocalFileRules.number(record["offset"])!, size = LocalFileRules.number(record["size"])!
        if operation == "append" {
            return try guarded(ticket) {
                guard record["complete"] as? Bool != true, let position = LocalFileRules.number(input["offset"]), position == offset,
                      let encoded = input["data"] as? String, encoded.count <= 699_052, let data = Data(base64Encoded: encoded),
                      !data.isEmpty, data.count <= LocalFileRules.chunkSize, offset + Int64(data.count) <= size else { throw ClientError.message("暂存分片顺序无效") }
                let file = try FileHandle(forWritingTo: dataURL); defer { try? file.close() }
                try file.seek(toOffset: UInt64(offset)); try file.write(contentsOf: data); try file.truncate(atOffset: UInt64(offset + Int64(data.count))); try file.synchronize()
                record["offset"] = offset + Int64(data.count)
                try save(record)
                return ["offset": offset + Int64(data.count)]
            }
        }
        if operation == "chunk" {
            guard let position = LocalFileRules.number(input["offset"]), position < offset else { throw ClientError.message("读取位置无效") }
            let limit = min(LocalFileRules.chunkSize, max(1, (input["limit"] as? NSNumber)?.intValue ?? LocalFileRules.chunkSize))
            let file = try FileHandle(forReadingFrom: dataURL); defer { try? file.close() }
            try file.seek(toOffset: UInt64(position))
            let count = Int(min(Int64(limit), offset - position)), data = try file.read(upToCount: count) ?? Data()
            guard data.count == count else { throw ClientError.message("暂存文件不完整") }
            return ["data": data.base64EncodedString(), "offset": position + Int64(data.count)]
        }
        if operation == "finish" {
            guard offset == size, let digest = input["sha256"] as? String, LocalFileRules.validDigest(digest) else { throw ClientError.message("文件尚未传完或校验信息无效") }
            let file = try FileHandle(forReadingFrom: dataURL); defer { try? file.close() }
            guard try file.seekToEnd() == UInt64(size) else { throw ClientError.message("文件尚未传完") }
            try file.seek(toOffset: 0)
            var hash = SHA256()
            while let data = try file.read(upToCount: LocalFileRules.chunkSize), !data.isEmpty {
                try guarded(ticket) {}; hash.update(data: data)
            }
            let actual = hash.finalize().map { String(format: "%02x", $0) }.joined()
            guard digest == actual, (record["sha256"] as? String ?? "").isEmpty || record["sha256"] as? String == actual else { throw ClientError.message("暂存文件校验失败") }
            return try guarded(ticket) { record["sha256"] = actual; record["complete"] = true; try save(record); return record }
        }
        throw ClientError.message("不支持的暂存操作")
    }
}

/// Persistent legacy and workspace media slots. Failed replacement keeps the previous asset.
final class LocalMediaStore {
    let shelf: TransferShelf
    private let indexURL: URL
    private var index: [String:[String:Any]] = [:]
    private var pending: [String:[String:String]] = [:]
    init(root: URL) throws {
        shelf = try TransferShelf(root: root); indexURL = root.appendingPathComponent("media-index.json")
        if let data = try? Data(contentsOf: indexURL), let saved = try JSONSerialization.jsonObject(with: data) as? [String:[String:Any]] { index = saved }
        let retained = Set(index.values.compactMap { $0["id"] as? String })
        let records = try shelf.execute("list", [:], ticket: shelf.ticket)["files"] as? [[String:Any]] ?? []
        for record in records { if let id = record["id"] as? String, !retained.contains(id) { try shelf.remove(id) } }
    }
    func execute(_ operation: String, _ input: [String:Any], ticket: Int) throws -> [String:Any] {
        if operation == "get" || operation == "remove" || operation == "begin" {
            guard let key = input["key"] as? String,
                  ["background", "screensaver"].contains(key) || key.range(of: "^workspace-[a-f0-9]{32}-(background|screensaver)$", options: .regularExpression) != nil else { throw ClientError.message("媒体类型无效") }
            if operation == "get" {
                guard let record = index[key], let id = record["id"] as? String else { return ["asset": NSNull()] }
                _ = try shelf.exportFile(id); return ["asset": record]
            }
            if operation == "remove" {
                let old = index[key]; var updated = index; updated.removeValue(forKey: key)
                try JSONSerialization.data(withJSONObject: updated).write(to: indexURL, options: .atomic); index = updated
                if let id = old?["id"] as? String { try shelf.remove(id) }; return ["ok": true]
            }
            guard index[key] != nil || index.count + pending.count < 42 else { throw ClientError.message("本机工作区媒体数量已达上限") }
            guard !pending.values.contains(where: { $0["key"] == key }), let size = LocalFileRules.number(input["size"]), size > 0, size <= 64 * 1024 * 1024,
                  let type = input["type"] as? String, ["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/webm"].contains(type), !(key == "background" || key.hasSuffix("-background")) || type.hasPrefix("image/") else { throw ClientError.message("请选择支持的图片或视频，最大 64 MB") }
            let record = try shelf.execute("begin", input, ticket: ticket), id = record["id"] as! String
            pending[id] = ["key": key, "type": type]; return record
        }
        let id = input["id"] as? String ?? ""
        if operation == "chunk" {
            guard index.values.contains(where: { $0["id"] as? String == id }) else { throw ClientError.message("媒体不存在") }
            return try shelf.execute(operation, input, ticket: ticket)
        }
        guard let slot = pending[id] else { throw ClientError.message("媒体保存已中断，请重新选择") }
        if operation == "abort" { pending.removeValue(forKey: id); try shelf.remove(id); return ["ok": true] }
        if operation == "append" { return try shelf.execute(operation, input, ticket: ticket) }
        if operation == "finish" {
            var record = try shelf.execute(operation, input, ticket: ticket)
            let key = slot["key"]!, previous = index[key]
            record["type"] = slot["type"]!; var updated = index; updated[key] = record
            do { try JSONSerialization.data(withJSONObject: updated).write(to: indexURL, options: .atomic) }
            catch { try? shelf.remove(id); pending.removeValue(forKey: id); throw error }
            index = updated; pending.removeValue(forKey: id)
            if let old = previous?["id"] as? String { try? shelf.remove(old) }
            return record
        }
        throw ClientError.message("不支持的媒体操作")
    }
    func purgeIncomplete() throws { pending.removeAll(); try shelf.purgeIncomplete() }
}
