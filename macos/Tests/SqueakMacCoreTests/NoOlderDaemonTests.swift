import Foundation
import Testing
@testable import SqueakMacCore

/// The Mac app is shipped with the daemon it talks to (`DaemonInstaller` updates it at launch, never downgrades), so no
/// comment anywhere under Sources explains a behaviour by an "older daemon" (06.6c, widened to all of Sources in 06.6d). What the
/// daemon always sends is required in decoding; what it sends only sometimes says that real reason.
@Suite struct NoOlderDaemonTests {
    @Test func noCommentBlamesAnOlderDaemon() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        let files = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        var offenders: [String] = []
        var scanned = 0
        for case let url as URL in files where url.pathExtension == "swift" {
            scanned += 1
            for (n, line) in try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n").enumerated()
            where line.contains(/(?i)\b(older|old) (daemons?|hosts?)\b/) {
                offenders.append("\(url.lastPathComponent):\(n + 1)")
            }
        }
        #expect(scanned > 150)
        #expect(offenders.isEmpty, "Older-daemon wording: \(offenders)")
    }

    /// 06.6d: the daemon's `/state` row always carries `chatStatus` (src/fleet/runtime.ts), so a row without it is not read.
    @Test func stateRowWithoutChatStatusIsNotRead() throws {
        let row = #"{"key":"k","chatStatus":{"activity":"working","working":true,"busy":true,"recent":true}}"#
        let ok = try JSONDecoder().decode(DaemonSession.self, from: Data(row.utf8))
        #expect(ok.chatStatus.working && ok.chatStatus.busy)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(DaemonSession.self, from: Data(#"{"key":"k"}"#.utf8)) }
        #expect(DaemonAdapter.map(ok).chatStatus == ok.chatStatus)
    }

    @Test func accountAnswerAlwaysSaysWhetherItIsLinked() throws {
        let linked = try JSONDecoder().decode(AccountState.self, from: Data(#"{"linked":true,"email":"a@b.c","askOwnDevices":false}"#.utf8))
        #expect(linked.linked && linked.askOwnDevices == false)
        // `askOwnDevices`, `avatarAt`, `keepHistoryInCloud` and `signInUrl` come and go with the account and the cloud.
        let unlinked = try JSONDecoder().decode(AccountState.self, from: Data(#"{"linked":false}"#.utf8))
        #expect(!unlinked.linked && unlinked.askOwnDevices == nil && unlinked.keepHistoryInCloud == nil)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(AccountState.self, from: Data(#"{"email":"a@b.c"}"#.utf8)) }
    }

    @Test func voiceAnswerWithoutAnAlwaysSentKeyIsNotRead() throws {
        for key in ["pin", "pause", "enabled", "persona", "hold", "offerWaitingChat", "menusByVoice", "favorites", "workspaces", "natural", "chatModels"] {
            #expect(throws: DecodingError.self, "\(key)") { try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data("{}", drop: [key])) }
        }
        // Genuinely optional: the add-on's PIN policy, the newest test call, a chat model chosen for calls.
        let v = try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data("{}", drop: ["policy", "lastTest", "newChatModel", "callee", "defaultCallee"]))
        #expect(v.policy == nil && v.lastTest == nil && v.newChatModel == nil && v.pauseKnown)
    }
}
