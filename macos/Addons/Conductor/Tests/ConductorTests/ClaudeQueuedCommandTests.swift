import Foundation
import Testing
@testable import Conductor
@testable import SqueakMacCore

@Suite("Claude steps for messages queued mid-turn")
struct ClaudeQueuedCommandTests {
    func tool(_ id: String) -> [String: Any] {
        ["type": "assistant", "timestamp": "2026-09-26T03:00:00.000Z",
         "message": ["id": id, "content": [["type": "tool_use", "id": "t-\(id)", "name": "Bash", "input": ["description": "Step"]]]]]
    }
    func user(_ text: Any, at: String = "2026-09-26T02:59:00.000Z", uuid: String? = nil) -> [String: Any] {
        var e: [String: Any] = ["type": "user", "timestamp": at, "message": ["content": text]]
        if let uuid { e["uuid"] = uuid }
        return e
    }
    func attach(_ extra: [String: Any], uuid: String, at: String = "2026-09-26T03:00:05.000Z") -> [String: Any] {
        var a: [String: Any] = ["type": "queued_command", "prompt": "x"]
        for (k, v) in extra { a[k] = v }
        return ["type": "attachment", "uuid": uuid, "timestamp": at, "attachment": a]
    }
    func you(_ entries: [[String: Any]]) -> [String] { kinds(entries).filter { $0.hasPrefix("you:") } }
    func queued(_ prompt: String, mode: String = "prompt") -> [String: Any] {
        ["type": "attachment", "timestamp": "2026-09-26T03:00:05.000Z",
         "attachment": ["type": "queued_command", "prompt": prompt, "commandMode": mode]]
    }
    func kinds(_ entries: [[String: Any]]) -> [String] {
        ClaudeActivityReader.claudeSteps(entries).map { "\($0.kind):\($0.text)" }
    }

    @Test func queuedCommandIsAYouStepInPlace() {
        #expect(kinds([user("go"), tool("m1"), queued("also X"), tool("m2")]) == ["tool:Step", "you:also X", "tool:Step"])
    }

    @Test func notificationsAndOtherModesAreNotYou() {
        #expect(kinds([user("go"), tool("m1"),
                       queued("<task-notification><summary>x</summary></task-notification>", mode: "task-notification"),
                       queued("other", mode: "bash")]) == ["tool:Step"])
    }


    var base: [[String: Any]] { [user("go"), tool("m1")] }


    @Test func identicalMessagesStayTwoSteps() {
        let e = base + [attach(["prompt": "again", "commandMode": "prompt"], uuid: "u1"), tool("m2"),
                        attach(["prompt": "again", "commandMode": "prompt"], uuid: "u2", at: "2026-09-26T03:00:40.000Z")]
        #expect(kinds(e) == ["tool:Step", "you:again", "tool:Step", "you:again"])
        let noUuid = base + [queued("again"), queued("again").merging(["timestamp": "2026-09-26T03:00:40.000Z"]) { $1 }]
        #expect(you(noUuid) == ["you:again", "you:again"])
    }


}
