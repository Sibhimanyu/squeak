import Foundation
import Testing
@testable import SqueakMacCore

/// Regression pins for a chat that opened blank (Codex "Greeting Exchange Start", 22 turns): the real recorded log, fed through
/// the app's own ChatSync, TurnTimeline and TimelinePresentation.
///
/// A scripted host serving the real log of a Codex chat (recorded from the session host) the way
/// `TimelineLog` does: `since`, the newest `turns`, the `turns` before a seq. `visible` is how much of the log exists.
private final class RealLogSource: ChatSyncSource, @unchecked Sendable {
    let all: [TimelineEvent]
    var visible: Int
    init(visible: Int? = nil) throws {
        let url = try #require(Bundle.module.url(forResource: "timeline-codex-full", withExtension: "json", subdirectory: "native"))
        all = try JSONDecoder().decode(TimelinePage.self, from: Data(contentsOf: url)).events
        self.visible = visible ?? all.count
    }
    var log: [TimelineEvent] { all.filter { $0.seq <= visible } }
    func timeline(since: Int?, turns: Int?, before: Int?) async throws -> TimelinePage {
        let l = log
        let last = l.last?.seq ?? 0
        if let since { return TimelinePage(events: l.filter { $0.seq > since }.prefix(1000).map { $0 }, lastSeq: last, hasEarlier: false) }
        let starts = l.filter { if case .turnStarted = $0.body { true } else { false } }.map(\.seq).filter { $0 < (before ?? .max) }
        let picked = Array(starts.suffix(turns ?? 12))
        guard let from = picked.first else { return TimelinePage(events: [], lastSeq: last, hasEarlier: false) }
        let events = l.filter { $0.seq >= from && $0.seq < (before ?? .max) }
        return TimelinePage(events: events, lastSeq: last, hasEarlier: starts.contains { $0 < from })
    }
    func details(fromPromptSeq: Int) async -> [String: ToolDetail]? { nil }
}

@MainActor struct BlankChatTests {
    private func shows(_ s: ChatSync) -> Bool { !s.presentation(now: Date()).messages.isEmpty }

    @Test func realNewestPageShowsMessages() async throws {
        let source = try RealLogSource()
        let s = ChatSync(key: SessionKey(provider: "codex-squeak", workspaceId: nil, hostSessionId: "squeak-native:x"), source: source, clock: FakeClock(maxTicks: .max))
        await s.open()
        await s.settled()
        #expect(shows(s))
        // Every turn of the page is drawn, the agent's closing reply included, and an older page is offered above.
        #expect(s.timeline.turns.count == 12 && s.timeline.hasEarlier)
        #expect(ChatFeed(s.timeline).rowIds().count == 75)
        #expect(s.presentation(now: Date()).messages.last?.role == .assistant)
    }

    /// Whatever this Mac held of the chat from an earlier visit (the log was shorter then), reopening shows the chat.
    @Test func everyEarlierVisitStillShowsTheChatOnReopen() async throws {
        let key = SessionKey(provider: "codex-squeak", workspaceId: nil, hostSessionId: "squeak-native:x")
        var blank: [Int] = []
        for held in stride(from: 1, through: 610, by: 3) {
            let cache = ChatTimelineCache()
            let source = try RealLogSource(visible: held)
            let first = ChatSync(key: key, source: source, clock: FakeClock(maxTicks: .max), cache: cache)
            await first.open()
            await first.settled()
            first.close()
            source.visible = 610
            let again = ChatSync(key: key, source: source, clock: FakeClock(maxTicks: .max), cache: cache)
            await again.open()
            await again.settled()
            if !shows(again) { blank.append(held) }
        }
        #expect(blank.isEmpty, "blank after reopening from a cache held at seq \(blank.prefix(20))")
    }
}
