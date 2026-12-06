import Foundation

@main
struct LicenseProofFixture {
    static func main() throws {
        let identity = LicenseDeviceIdentity(persistent: false), view = try identity.publicIdentity(), deviceID = view["deviceId"] as! String
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let expiration = formatter.string(from: Date().addingTimeInterval(300))
        let central: [String:Any] = ["schema":1, "purpose":"launchpad-license-device", "issuer":"https://license.example.test", "id":"proof_" + String(repeating:"a",count:32), "action":"refresh", "deviceId":deviceID, "accountId":NSNull(), "nonce":String(repeating:"A",count:43), "expiresAt":expiration]
        let activation: [String:Any] = ["schema":1, "purpose":"launchpad-license-activation", "issuer":String(repeating:"a",count:24), "id":"activation_" + String(repeating:"a",count:32), "action":"restore", "deviceId":deviceID, "pairingId":String(repeating:"b",count:16), "credentialHash":String(repeating:"c",count:64), "nonce":String(repeating:"A",count:43), "expiresAt":expiration]
        for (key, value) in [("purpose", "arbitrary-signing" as Any), ("schema", true as Any), ("deviceId", "d_wrong" as Any), ("accountId", "not-null" as Any), ("issuer", "http://license.example.test" as Any), ("expiresAt", "2000-01-01T00:00:00.000Z" as Any), ("unexpected", "field" as Any)] {
            var invalid = central; invalid[key] = value
            do { _ = try identity.sign(invalid); fatalError("Malformed challenge accepted") } catch {}
        }
        let session: [String:Any] = ["schema":1, "purpose":"launchpad-license-session", "issuer":String(repeating:"a",count:24), "id":"session-proof_" + String(repeating:"a",count:32), "action":"connect", "deviceId":deviceID, "pairingId":String(repeating:"b",count:16), "nonce":String(repeating:"A",count:43), "expiresAt":expiration]
        let request: [String:Any] = ["schema":1, "purpose":"launchpad-license-request", "issuer":String(repeating:"a",count:24), "sessionId":"session_" + String(repeating:"a",count:32), "method":"POST", "route":"/api/scene-jobs", "deviceId":deviceID, "pairingId":String(repeating:"b",count:16), "bodyHash":String(repeating:"c",count:64), "nonce":String(repeating:"A",count:43), "expiresAt":expiration]
        var wrongRoute = request; wrongRoute["route"] = "/api/action"
        do { _ = try identity.sign(wrongRoute); fatalError("Free control route was signed as Pro") } catch {}
        var output: [[String:Any]] = []
        for payload in [central, activation, session, request] {
            let signed = try identity.sign(payload)
            output.append(["publicKey":view["publicKey"]!, "payload":payload, "signature":signed["signature"]!])
        }
        guard (try identity.publicIdentity())["deviceId"] as? String == deviceID else { fatalError("Ephemeral identity unexpectedly changed") }
        let data = try JSONSerialization.data(withJSONObject: output, options:[.sortedKeys,.withoutEscapingSlashes]); print(String(data:data,encoding:.utf8)!)
    }
}
