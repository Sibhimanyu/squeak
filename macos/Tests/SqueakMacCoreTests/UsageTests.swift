import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Usage")
struct UsageTests {
    let now = Date(timeIntervalSince1970: 1_790_000_000)

    @Test func resetsInHoursAndMinutes() {
        #expect(UsageFormat.resets(now.addingTimeInterval(2 * 3600 + 10 * 60), now: now) == "resets in 2h 10m")
        #expect(UsageFormat.resets(now.addingTimeInterval(3 * 3600), now: now) == "resets in 3h")
        #expect(UsageFormat.resets(now.addingTimeInterval(25 * 60), now: now) == "resets in 25m")
        #expect(UsageFormat.resets(now.addingTimeInterval(5 * 86400 + 3 * 3600), now: now) == "resets in 5d 3h")
    }

    @Test func aWindowThatHasResetIsNotShownAsCurrent() {
        #expect(UsageFormat.resets(now.addingTimeInterval(-60), now: now) == "has reset since")
    }

    @Test func theBarShowsWhatIsLeftAndIsFullOnceTheWindowResets() {
        #expect(UsageFormat.left(76, resetsAt: now.addingTimeInterval(-60), now: now) == "Reset")
        #expect(UsageFormat.remaining(76, resetsAt: now.addingTimeInterval(-60), now: now) == 1)
        #expect(UsageFormat.left(76, resetsAt: now.addingTimeInterval(3600), now: now) == "24% left")
        #expect(abs(UsageFormat.remaining(76, resetsAt: now.addingTimeInterval(3600), now: now) - 0.24) < 0.0001)
    }

    @Test func ageAppearsOnlyOnceAReadingIsStale() {
        #expect(UsageFormat.asOf(now.addingTimeInterval(-1800), now: now) == nil)
        #expect(UsageFormat.asOf(now.addingTimeInterval(-3 * 3600), now: now) == "as of 3 hours ago")
        #expect(UsageFormat.asOf(now.addingTimeInterval(-86400 * 3), now: now) == "as of 3 days ago")
        #expect(UsageFormat.asOf(nil, now: now) == nil)
    }

    @Test func aDaemonWithoutTheRouteIsNilNotAnError() async throws {
        let t = FakeTransport()
        let client = DaemonClient(baseURL: URL(string: "http://127.0.0.1:1")!, transport: t, tokenProvider: { "tok" })
        await t.route("POST", "/control/usage/claude-refresh", .success(HTTPResponse(status: 404)))
        #expect(try await client.refreshClaudeUsage() == nil)
    }
}
