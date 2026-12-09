import Foundation
import Testing
@testable import SqueakMacCore

/// 01.8: the Mac shows the daemon's notices and decides nothing. Quiet when the daemon is down, when `/state` has no
/// `notices` (an older daemon during an update), and for anything older than the app.
@Suite("Broker notices")
struct BrokerNoticeTests {
    let start = Date(timeIntervalSince1970: 1_800_000_000)

    func notice(_ id: String, _ session: String = "c1", _ kind: String, after seconds: TimeInterval = 5) -> DaemonNotice {
        DaemonNotice(id: id, sessionKey: session, kind: kind, at: start.addingTimeInterval(seconds))
    }

    /// Refreshes once per step and returns every notification the broker posted.
    func shown(
        sessions: [HostSession] = [makeSession("c1", provider: "claude-squeak")], _ steps: [[DaemonNotice]?]
    ) async -> [NotificationEvent] {
        let a = FakeAdapter(sessions: sessions)
        let broker = Broker(adapters: [a], clock: FakeClock(start: start))
        for step in steps {
            await a.setNotices(step)
            await broker.refresh()
        }
        await broker.finish()
        var out: [NotificationEvent] = []
        for await e in broker.events { if case .notify(let n) = e { out.append(n) } }
        return out
    }

    @Test func oneEventPerNewNoticeId() async {
        let n = [notice("c1|approval|1", "c1", "approval"), notice("c2|finished|1", "c2", "finished")]
        let sessions = [makeSession("c1", provider: "claude-squeak"), makeSession("c2", provider: "claude-squeak")]
        let out = await shown(sessions: sessions, [n, n, n])
        // The daemon lists newest first; the banners go oldest first.
        #expect(out.map(\.id) == ["c2|finished|1", "c1|approval|1"])
        #expect(out.map(\.kind) == [.finished, .blocked])
    }

    @Test func aStateWithoutNoticesIsQuietEvenWhenAChatChangesState() async {
        // Version skew: the old detector must not come back. A chat going working -> blocked used to announce itself.
        let a = FakeAdapter(sessions: [makeSession("c1", provider: "claude-squeak", state: .working)])
        let broker = Broker(adapters: [a], clock: FakeClock(start: start))
        await a.setNotices(nil)
        await broker.refresh()
        await a.setSessions([makeSession("c1", provider: "claude-squeak", state: .blocked)])
        await broker.refresh()
        await a.setSessions([makeSession("c1", provider: "claude-squeak", state: .finished)])
        await broker.refresh()
        await broker.finish()
        var out: [NotificationEvent] = []
        for await e in broker.events { if case .notify(let n) = e { out.append(n) } }
        #expect(out.isEmpty)
    }

    @Test func noticesOlderThanTheAppAreNotReplayedOnLaunch() async {
        let out = await shown([[
            notice("c1|approval|old", "c1", "approval", after: -300),
            DaemonNotice(id: "c1|plan|none", sessionKey: "c1", kind: "plan", at: nil),
            notice("c1|question|new", "c1", "question", after: 2),
        ]])
        #expect(out.map(\.id) == ["c1|question|new"])
    }

    @Test func aNoticeForAChatTheMacDoesNotKnowIsKeptForLater() async {
        let a = FakeAdapter(sessions: [])
        let broker = Broker(adapters: [a], clock: FakeClock(start: start))
        await a.setNotices([notice("c1|approval|1", "c1", "approval")])
        await broker.refresh()
        await a.setSessions([makeSession("c1", provider: "claude-squeak")])
        await broker.refresh()
        await broker.finish()
        var out: [NotificationEvent] = []
        for await e in broker.events { if case .notify(let n) = e { out.append(n) } }
        #expect(out.map(\.id) == ["c1|approval|1"])
    }

    @Test func anUnknownKindIsNotShown() async {
        #expect(await shown([[notice("c1|teleport|1", "c1", "teleport")]]).isEmpty)
    }

    // MARK: kind -> today's text

    // MARK: the decoder

    @Test func stateDecodesNoticesLeniently() throws {
        let json = """
        {"generatedAt":"2030-01-02T03:04:05Z","active":[],"notices":[
          {"id":"a|approval|1","sessionKey":"a","kind":"approval","since":"2030-01-02T03:00:00Z","at":"2030-01-02T03:04:00.500Z"},
          {"id":"b|finished|2","sessionKey":"b","kind":"finished"},
          {"sessionKey":"no id","kind":"plan"},
          "garbage"]}
        """
        let s = try JSONDecoder().decode(DaemonState.self, from: Data(json.utf8))
        #expect(s.notices?.map(\.id) == ["a|approval|1", "b|finished|2"])
        #expect(s.notices?[0].since != nil && s.notices?[0].at != nil && s.notices?[1].at == nil)
    }

}
