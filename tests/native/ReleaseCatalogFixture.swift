import Foundation
import CryptoKit

@main struct ReleaseCatalogFixture {
    static func main() throws {
        let input=try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1]))) as! [String:Any]
        let config=try JSONSerialization.data(withJSONObject:input["config"]!),roots=try JSONSerialization.data(withJSONObject:input["keys"]!),settings=try ReleaseConfiguration(data:config,publicKeys:roots)
        let tokens=input["tokens"] as! [String:String],now=ISO8601DateFormatter().date(from:"2027-01-25T00:00:00Z")!
        var saved:[String:Any]?,fail=false,writes=0,checks=0
        let observation=ReleaseCatalogTrust.Observation()
        func trust(_ config:ReleaseConfiguration=settings,_ observed:ReleaseCatalogTrust.Observation?=nil)->ReleaseCatalogTrust {ReleaseCatalogTrust(settings:config,observation:observed ?? observation,read:{saved},write:{record in if fail{throw ClientError.message("fixture storage failure")};saved=record;writes+=1})}
        func check(_ value:Bool) throws {guard value else {throw ClientError.message("native release assertion failed")};checks+=1}
        func rejects(_ operation:() throws->Void) throws {do{try operation()}catch{checks+=1;return};throw ClientError.message("accepted invalid native release operation")}
        let first=trust();_ = try first.accept(tokens["valid"]!,now:now);try check(saved?["revision"] as? Int==7);try check(writes==1)
        let reloaded=trust(settings,ReleaseCatalogTrust.Observation());try check(try reloaded.read()?["revision"] as? Int==7)
        try rejects{_ = try reloaded.accept(tokens["older"]!,now:now)}
        try rejects{_ = try reloaded.accept(tokens["conflict"]!,now:now)}
        for name in ["wrong","unknown","license-prefix","boolean","fraction","extra"] {try rejects{_ = try first.accept(tokens[name]!,now:now)}}
        try rejects{_ = try first.accept(tokens["valid"]!,now:now.addingTimeInterval(30*86400))}
        fail=true;try rejects{_ = try first.accept(tokens["newer"]!,now:now)};try check(saved?["revision"] as? Int==7)
        let otherWindow=trust();try rejects{_ = try otherWindow.accept(tokens["valid"]!,now:now)}
        fail=false;_ = try otherWindow.accept(tokens["newer"]!,now:now);try check(saved?["revision"] as? Int==8)
        _ = try otherWindow.accept(tokens["newer"]!,now:now.addingTimeInterval(3600));let floor=saved?["clockFloor"] as? String
        _ = try otherWindow.accept(tokens["newer"]!,now:now);try check(saved?["clockFloor"] as? String==floor)
        let prior=saved;saved?["contentHash"]="damaged";try rejects{_ = try first.read()};try rejects{_ = try first.accept(tokens["higher"]!,now:now)};saved=prior
        let before=writes;try rejects{_ = try first.accept(tokens["higher"]!,now:now,permitted:{false})};try check(writes==before)
        try rejects{_ = try otherWindow.accept(tokens["newer"]!,now:now)};_ = try first.accept(tokens["higher"]!,now:now);try check(saved?["revision"] as? Int==9)
        let rotatedKeys=try JSONSerialization.data(withJSONObject:input["rotatedKeys"]!),rotated=try ReleaseConfiguration(data:config,publicKeys:rotatedKeys),afterRotation=trust(rotated)
        try check(try afterRotation.read()?["revision"] as? Int==9);try rejects{_ = try afterRotation.accept(tokens["higher"]!,now:now)}
        _ = try afterRotation.accept(tokens["rotated"]!,now:now);try check(saved?["revision"] as? Int==10)
        var minimumConfig=input["config"] as! [String:Any];minimumConfig["minimumRevision"]=11
        let minimumSettings=try ReleaseConfiguration(data:JSONSerialization.data(withJSONObject:minimumConfig),publicKeys:rotatedKeys),minimumTrust=trust(minimumSettings)
        try rejects{_ = try minimumTrust.accept(tokens["rotated"]!,now:now)};try check(saved?["revision"] as? Int==10)
        _ = try minimumTrust.accept(tokens["floor"]!,now:now);try check(saved?["revision"] as? Int==11)
        let output:[String:Any]=["checks":checks,"revision":saved?["revision"] as Any,"writes":writes]
        print(String(data:try JSONSerialization.data(withJSONObject:output),encoding:.utf8)!)
    }
}
