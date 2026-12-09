import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct CallHistoryTests {
    private func view(_ json: String) throws -> CallsView {
        try JSONDecoder().decode(CallsView.self, from: Data(json.utf8))
    }

    @Test func decodesEveryOutcome() throws {
        for o in ["answered", "unanswered", "failed", "moved_on"] {
            let v = try view(#"{"calls":[{"id":"a","at":1000,"kind":"agent","outcome":"\#(o)","durationMs":5000}],"gatewayLog":null}"#)
            #expect(v.calls.first?.outcome.rawValue == o)
        }
        let v = try view(#"{"calls":[{"id":"a","at":1,"kind":"test","outcome":"answered","letter":"2","sent":true,"durationMs":42000,"reason":"blocked_approval","label":"x"}],"gatewayLog":{"at":5,"lines":[{"at":1,"level":"warn","text":"slow"},{"at":2,"level":"info","text":"ok"}]}}"#)
        #expect(v.calls[0].kind == .test && v.calls[0].letter == "2" && v.calls[0].sent == true)
        #expect(v.gatewayLog?.lines.map(\.level) == [.warn, .info])
    }

    @Test func toleratesUnknownAndMissing() throws {
        let v = try view(#"{"calls":[{"id":"a","at":1,"kind":"x","outcome":"mystery"},{}],"gatewayLog":{"lines":[{"level":"loud","text":"t"}]}}"#)
        #expect(v.calls[0].kind == .agent && v.calls[0].outcome == .unanswered && v.calls[0].durationMs == 0)
        #expect(v.calls.count == 2)
        #expect(v.gatewayLog?.lines.first?.level == .info)
        let empty = try view("{}")
        #expect(empty.calls.isEmpty && empty.gatewayLog == nil)
    }

    private var cal: Calendar {
        var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c
    }

}

@Suite struct CallEventsTests {
    private func view(_ json: String) throws -> CallsView { try JSONDecoder().decode(CallsView.self, from: Data(json.utf8)) }

    @Test func decodesEventsAndIncoming() throws {
        let v = try view(#"{"calls":[{"id":"a","at":1,"kind":"incoming","label":"w · c","outcome":"answered","sent":true,"events":[{"at":1000,"source":"add-on","kind":"heard","text":"hi","ms":812},{"at":2000,"source":"x","kind":"zzz","text":"t"},{}]}]}"#)
        let c = v.calls[0]
        #expect(c.kind == .incoming && c.events.count == 3)
        #expect(c.events[0].source == .addOn && c.events[0].kind == .heard && c.events[0].ms == 812)
        #expect(c.events[1].source == .mac && c.events[1].kind == .step && c.events[1].ms == nil)
        #expect(CallText.what(c) == "You called Squeak \u{00B7} w \u{00B7} c")
        #expect(CallText.outcomeSentence(c) == "Message taken \u{00B7} sent to the chat")
        #expect(try view(#"{"calls":[{"id":"a"}]}"#).calls[0].events.isEmpty)
    }

}
