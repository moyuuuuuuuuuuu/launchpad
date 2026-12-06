import Foundation
import Security

@main struct Fixture {
    static func main() throws {
        let input = try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1]))) as! [String:Any]
        let transport = LANTransport(), semaphore = DispatchSemaphore(value:0)
        var success = false
        let completion: (Result<[String:Any],Error>) -> Void = { result in
            if case .success(let json) = result { success = json["ok"] as? Bool == true }
            semaphore.signal()
        }
        if input["legacy"] as? Bool == true {
            transport.request(method:"POST",address:input["address"] as! String,token:"native-tls-secret-token",body:"{}",done:completion)
        } else {
            transport.secureRequest(method:"POST",address:input["address"] as! String,token:"native-tls-secret-token",body:"{\"action\":\"native-tls-secret-action\"}",hostID:input["hostID"] as! String,publicKey:input["key"] as! [String:Any],done:completion)
        }
        if input["cancel"] as? Bool == true { DispatchQueue.global().asyncAfter(deadline:.now()+0.2) { transport.cancelPending() } }
        guard semaphore.wait(timeout:.now()+12) == .success else { fatalError("TLS request did not finish or cancel") }
        if let changedKey = input["secondKey"] as? [String:Any] {
            var secondAccepted = false
            transport.secureRequest(method:"POST",address:input["address"] as! String,token:"must-not-reach-wrong-trust",body:"{}",hostID:input["hostID"] as! String,publicKey:changedKey) { result in
                if case .success = result { secondAccepted = true }; semaphore.signal()
            }
            guard semaphore.wait(timeout:.now()+12) == .success else { fatalError("second TLS request did not finish") }
            transport.stop(); print(success && !secondAccepted ? "accepted-then-rejected" : "trust-reuse-failure"); return
        }
        transport.stop()
        print(success ? "accepted" : "rejected")
    }
}
