import Foundation
import Testing
@testable import SqueakMacCore

/// The rows the detail read asks the host to leave out change nothing `map` makes, and mapping a long read stays cheap.
struct NativeUnreadKindsTests {
    private func rows(withNoise: Bool, turns: Int) -> [NativeMessage] {
        var out: [NativeMessage] = []
        var seq = 1
        func add(_ kind: String, _ payload: NativeJSON) {
            out.append(NativeMessage(seq: seq, role: kind == "user/text" ? "user" : "agent", kind: kind, payload: payload, createdAt: Date(timeIntervalSince1970: Double(seq))))
            seq += 1
        }
        for t in 0..<turns {
            add("user/text", .object(["text": .string("question \(t)")]))
            if withNoise {
                add("system/init", .object(["blob": .string(String(repeating: "x", count: 27_000))]))
                for _ in 0..<20 { add("system/task_progress", .object(["n": .number(1)])) }
            }
            add("assistant", .object(["message": .object(["content": .array([.object(["type": .string("text"), "text": .string("answer \(t)")])])])]))
            add("result/success", .object([:]))
        }
        return out
    }

    @Test func skippedKindsChangeNothingTheTranscriptMakes() {
        let noisy = NativeTranscript.map(rows(withNoise: true, turns: 30))
        let lean = NativeTranscript.map(rows(withNoise: false, turns: 30))
        #expect(noisy.messages.map(\.text) == lean.messages.map(\.text))
        #expect(noisy.steps.map(\.text) == lean.steps.map(\.text))
        #expect(NativeTranscript.unreadKinds.contains("system/init"))
    }

    @Test func mappingALongReadStaysUnderBudget() {
        let all = rows(withNoise: true, turns: 600)
        let started = ContinuousClock.now
        let mapped = NativeTranscript.map(all)
        let ms = Double((ContinuousClock.now - started).components.attoseconds) / 1e15
        #expect(mapped.messages.count >= 1200)
        #expect(ms < 2000)
    }
}
