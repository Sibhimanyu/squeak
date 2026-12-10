import Foundation
import Testing
@testable import SqueakMacCore

private func tempEnvURL(_ content: String? = nil) -> URL {
    let dir = FileManager.default.temporaryDirectory.appending(path: "squeak-env-\(UUID().uuidString)")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let url = dir.appending(path: ".env")
    if let content { try? content.write(to: url, atomically: true, encoding: .utf8) }
    return url
}

private func perms(_ url: URL) -> Int {
    ((try? FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions]) as? Int) ?? -1
}

@Suite("EnvFile")
struct EnvFileTests {
    static let sample = """
    # Squeak settings
    SQUEAK_BOT_TOKEN=111:old-token

    # who may talk to the bot
    SQUEAK_ALLOWED_CHAT_IDS=1,2
    SOMETHING_ELSE="keep me"   # inline note
    export EXPORTED=yes
    #SQUEAK_CLIQ_OWNER_ID=commented
    """ + "\n"

    @Test func roundTripPreservesCommentsOrderAndUnknownKeys() throws {
        let url = tempEnvURL(Self.sample)
        let env = EnvFile(url: url)
        try env.set("SQUEAK_BOT_TOKEN", "222:new-token")
        let text = try String(contentsOf: url, encoding: .utf8)
        #expect(text == Self.sample.replacingOccurrences(of: "111:old-token", with: "222:new-token"))
        #expect(env.value("SOMETHING_ELSE") == "keep me")
        #expect(env.value("EXPORTED") == "yes")
        #expect(env.value("SQUEAK_CLIQ_OWNER_ID") == nil) // a comment is not a value
        #expect(perms(url) == 0o600)
    }

    @Test func createsMissingFileWithOwnerOnlyMode() throws {
        let url = tempEnvURL()
        try EnvFile(url: url).set("A", "1")
        #expect(perms(url) == 0o600)
        #expect(try String(contentsOf: url, encoding: .utf8) == "A=1\n")
    }

    @Test func noTempFilesLeftBehind() throws {
        let url = tempEnvURL("A=1\n")
        try EnvFile(url: url).set("B", "2")
        let names = try FileManager.default.contentsOfDirectory(atPath: url.deletingLastPathComponent().path)
        #expect(names == [".env"])
    }

    @Test func duplicateKeysCollapseToOne() throws {
        let url = tempEnvURL("A=1\nB=2\nA=3\n")
        try EnvFile(url: url).set("A", "9")
        #expect(try String(contentsOf: url, encoding: .utf8) == "A=9\nB=2\n")
    }
}

@Suite("Channel routes")
struct ChannelRouteTests {
    private func client(_ t: FakeTransport, token: String? = "tok") -> DaemonClient {
        DaemonClient(baseURL: URL(string: "http://127.0.0.1:1")!, transport: t, tokenProvider: { token })
    }

    @Test func decodesChannelsAndSendsTheToken() async throws {
        let t = FakeTransport()
        await t.json("GET", "/control/channels", """
        {"telegram":{"configured":true,"polling":"ok","lastError":null,"botUsername":"squeak_bot","allowedChatIds":[42,-100],"open":false,"future":1},
         "cliq":{"oneWay":true,"twoWay":false},"phone":{"enabled":true},"extra":{}}
        """)
        let c = try #require(try await client(t).channels())
        #expect(c.telegram.polling == .ok && c.telegram.botUsername == "squeak_bot" && c.telegram.allowedChatIds == [42, -100])
        #expect(c.cliq.oneWay && !c.cliq.twoWay && c.phone.enabled)
        #expect(await t.requests.first?.headers["x-squeak-token"] == "tok")
    }

    @Test func olderDaemonAnswers404AsNil() async throws {
        let t = FakeTransport() // unrouted paths are 404
        let c = client(t)
        #expect(try await c.channels() == nil)
        #expect(try await c.telegramCandidates() == nil)
        #expect(try await c.telegramTest() == nil)
    }

    @Test func actionsUseTheDaemonsPaths() async throws {
        let t = FakeTransport()
        await t.json("POST", "/control/remote/approve/d3", #"{"ok":true}"#)
        await t.json("POST", "/control/remote/reject/d3", #"{"ok":false}"#)
        await t.json("POST", "/control/remote/revoke/d1", #"{"ok":true}"#)
        let c = client(t)
        #expect(try await c.remoteApprove(deviceId: "d3"))
        #expect(try await c.remoteReject(deviceId: "d3") == false)
        #expect(try await c.remoteRevoke(deviceId: "d1"))
        #expect(await t.requests.allSatisfy { $0.method == "POST" && $0.headers["x-squeak-token"] == "tok" })
    }
}

@Suite("DaemonService")
struct DaemonServiceTests {
    actor Recorder { var calls: [(String, [String])] = []; func add(_ e: String, _ a: [String]) { calls.append((e, a)) } }

    @Test func kickstartsTheLaunchAgent() async throws {
        let rec = Recorder()
        let svc = DaemonService(uid: 501) { exe, args in await rec.add(exe, args); return 0 }
        try await svc.restart()
        let call = try #require(await rec.calls.first)
        #expect(call.0 == "/bin/launchctl")
        #expect(call.1 == ["kickstart", "-k", "gui/501/com.squeak.daemon"])
    }

    @Test func nonZeroExitThrows() async {
        let svc = DaemonService(uid: 501) { _, _ in 113 }
        await #expect(throws: DaemonService.RestartError.failed(113)) { try await svc.restart() }
    }
}
