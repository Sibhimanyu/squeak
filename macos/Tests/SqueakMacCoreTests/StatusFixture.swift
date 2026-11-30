import Foundation
import XCTest
@testable import SqueakMacCore

/// Rows as the daemon wrote them (`Fixtures/native/status-*.json`, produced by `src/native/status-fixtures.test.ts`), so a
/// test decodes the daemon's `chatStatus` instead of deriving one.
enum StatusFixture {
    static func data(_ name: String) throws -> Data {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "status-\(name)", withExtension: "json", subdirectory: "native"))
        return try Data(contentsOf: url)
    }

    /// The fixture as the Mac's row for it (the adapter's mapping, the daemon's `chatStatus` untouched).
    static func session(_ name: String) throws -> HostSession {
        NativeAdapter.map(try JSONDecoder().decode(NativeSession.self, from: try data(name)), overlay: nil)
    }
}

extension ChatStatus {
    /// What the daemon sends for a chat doing nothing (recent), and for one working.
    static let quiet = ChatStatus(working: false, busy: false, needsYou: nil, recent: true)
    static let workingNow = ChatStatus(working: true, busy: true, needsYou: nil, recent: true)
    static func needs(_ reason: Reason) -> ChatStatus {
        ChatStatus(working: false, busy: true, needsYou: .init(reason: reason), recent: true)
    }
}

extension HostSession {
    /// A hand-built row that carries the daemon's word for it (for tests about layout and lists, not about the rule: the
    /// rule is the daemon's, tested there, and the fixtures above carry its answers).
    func saying(_ status: ChatStatus?) -> HostSession {
        var s = self
        s.chatStatus = status
        return s
    }
}

extension HostSession {
    /// A hand-built row given the word the daemon would send for a row in its `state` (a test builder for layout and list
    /// tests; the rule is the daemon's, so rule tests decode the fixtures instead).
    func asTheDaemonWouldSay() -> HostSession {
        switch state {
        case .working: return saying(.workingNow)
        case .blocked: return saying(.needs(awaitingApproval == true ? .approval : (pendingQuestion == PendingQuestion.planDetail ? .plan : .question)))
        case .error: return saying(errorSeenAt == nil ? .needs(.failed) : .quiet)
        default: return saying(helpersKeepWorking ? .workingNow : .quiet)
        }
    }
}
