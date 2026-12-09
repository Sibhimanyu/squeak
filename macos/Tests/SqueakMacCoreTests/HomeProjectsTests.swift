import Foundation
import Testing
@testable import SqueakMacCore

private func s(_ id: String, _ title: String, repo: String? = nil, cwd: String? = nil, state: SessionState = .finished,
               ago: TimeInterval? = 60, now: Date) -> HostSession {
    HostSession(key: SessionKey(provider: "conductor", hostSessionId: id), title: title, repoName: repo, cwd: cwd,
                state: state, lastActivityAt: ago.map { now.addingTimeInterval(-$0) }, alive: true)
}

@Suite("Home projects")
struct HomeProjectsTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func newestProjectFirstAndBlockedDoesNotJump() {
        let list = [
            s("1", "old blocked", repo: "alpha", state: .blocked, ago: 3000, now: now),
            s("2", "fresh", repo: "beta", ago: 10, now: now),
            s("3", "mid", repo: "alpha", ago: 500, now: now),
        ]
        let p = HomeProjects.build(list, now: now)
        #expect(p.map(\.name) == ["beta", "alpha"])
        #expect(p[1].sessions.map(\.title) == ["mid", "old blocked"])
    }

    @Test func statusStrip() {
        #expect(MacStatusStrip.items(awake: nil, power: nil, connected: true).isEmpty)
        let off = MacStatusStrip.items(awake: nil, power: DaemonPower(mode: "low"), connected: false)
        #expect(off.map(\.text) == ["Offline", "Low Power"])
        let on = MacStatusStrip.items(awake: DaemonAwake(until: nil, lid: true, lowPower: false), power: DaemonPower(mode: "auto"), connected: true)
        #expect(on.map(\.text) == ["Awake until you end it · lid closed"])
    }
}
