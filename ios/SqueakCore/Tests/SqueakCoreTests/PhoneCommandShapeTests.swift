import Foundation
import SqueakCore
import XCTest
@testable import SqueakCore

final class AnswerCommandTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()

    func testAnAnswerCarriesOnlyTheKeysTheMacAccepts() throws {
        let pairing = PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac")
        let channel = Channel(pairing: pairing, deviceId: "phone-1", transport: FakeTransport())
        let (_, document) = try channel.answerDocument(
            sessionId: "s1", toolUseId: "toolu_1",
            answers: [.init(question: 0, picked: ["Red"]), .init(question: 1, picked: [], other: "Neither")],
            signer: SoftwareSigner())
        XCTAssertEqual(document.device, "phone-1")
        XCTAssertNotNil(document.sig)
        let json = try ChannelCrypto.open([String: AnyCodable].self, box: document.box, key: key)
        // The Mac refuses anything else (answer-command.ts COMMAND_KEYS).
        XCTAssertEqual(Set(json.keys), ["v", "kind", "sessionId", "toolUseId", "answers", "nonce", "expiresAt"])
        let command = try ChannelCrypto.open(AnswerCommand.self, box: document.box, key: key)
        XCTAssertEqual(command.kind, "answer")
        XCTAssertEqual(command.answers?[0].other, nil)
        XCTAssertEqual(command.answers?[1].other, "Neither")
    }

}

/// Just enough to read a command's top-level keys.
struct AnyCodable: Codable {
    init(from decoder: Decoder) throws { _ = try? decoder.singleValueContainer() }
    func encode(to encoder: Encoder) throws {}
}

final class AwakeCommandTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()

    func testAFlipCarriesTheShapeTheMacReads() throws {
        let pairing = PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac")
        let channel = Channel(pairing: pairing, deviceId: "phone-1", transport: FakeTransport())
        let (_, document) = try channel.awakeDocument(on: true, signer: SoftwareSigner())
        XCTAssertEqual(document.device, "phone-1")
        XCTAssertNotNil(document.sig)
        let command = try ChannelCrypto.open(AwakeCommand.self, box: document.box, key: key)
        XCTAssertEqual(command.v, 1)
        XCTAssertEqual(command.kind, "awake")
        XCTAssertTrue(command.on)
        XCTAssertNil(command.minutes)
        XCTAssertGreaterThanOrEqual(command.nonce.count, 16)
        // An untimed start carries only `on`: the shape the first Macs read.
        let json = try ChannelCrypto.open([String: AnyJSONValue].self, box: document.box, key: key)
        XCTAssertEqual(Set(json.keys), ["v", "kind", "on", "nonce", "expiresAt"])
    }


    func testTheSwitchIsOptionalInTheSnapshot() throws {
        let base = #"{"v":1,"mac":"Mac","generatedAt":"2026-10-19T00:00:00Z","duck":{"blockedCount":0,"workingCount":0},"sessions":[]"#
        let older = try JSONDecoder().decode(PhoneSnapshot.self, from: Data((base + "}").utf8))
        XCTAssertNil(older.keepAwake)
        let newer = try JSONDecoder().decode(PhoneSnapshot.self, from: Data((base + #","keepAwake":true}"#).utf8))
        XCTAssertEqual(newer.keepAwake, true)
        XCTAssertNil(newer.awakeUntil)
        let timed = try JSONDecoder().decode(
            PhoneSnapshot.self, from: Data((base + #","keepAwake":true,"awakeUntil":"2026-10-19T11:00:00.000Z"}"#).utf8))
        XCTAssertEqual(timed.awakeUntil, "2026-10-19T11:00:00.000Z")
    }
}


/// Any JSON value, just to read a document's top-level keys.
private struct AnyJSONValue: Codable {
    init(from decoder: Decoder) throws { _ = try? decoder.singleValueContainer() }
    func encode(to encoder: Encoder) throws {}
}


/// Pins the `notify` view and command to docs/remote-channel.md, "Notification settings".
final class NotifyCommandTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()

    private indirect enum J: Codable, Equatable {
        case null, bool(Bool), string(String), int(Int64), object([String: J])
        init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if c.decodeNil() { self = .null }
            else if let v = try? c.decode(Bool.self) { self = .bool(v) }
            else if let v = try? c.decode(Int64.self) { self = .int(v) }
            else if let v = try? c.decode(String.self) { self = .string(v) }
            else { self = .object(try c.decode([String: J].self)) }
        }
        func encode(to encoder: Encoder) throws { fatalError() }
    }

    private func open(_ channel: String, _ change: NotifyChange) throws -> [String: J] {
        let pairing = PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac")
        let ch = Channel(pairing: pairing, deviceId: "phone-1", transport: FakeTransport())
        let (_, doc) = try ch.notifyDocument(channel: channel, change, signer: SoftwareSigner())
        XCTAssertNotNil(doc.sig)
        return try ChannelCrypto.open([String: J].self, box: doc.box, key: key)
    }

    func testEnvelopeHasExactlyTheKeysTheMacReads() throws {
        let json = try open("cliq", .finished("off"))
        XCTAssertEqual(Set(json.keys), ["v", "kind", "channel", "change", "nonce", "expiresAt"])
        XCTAssertEqual(json["kind"], .string("notify"))
        XCTAssertEqual(json["channel"], .string("cliq"))
        XCTAssertEqual(json["v"], .int(1))
        XCTAssertEqual(json["change"], .object(["finished": .string("off")]))
    }


    func testDecodesTheDocumentedView() throws {
        let text = """
        {"telegram":{"muted":false,"approval":true,"question":true,"stalled":true,"quota":true,"finished":"conductor","quiet":null},
         "cliq":{"muted":true,"approval":true,"question":false,"stalled":true,"quota":true,"finished":"all","quiet":{"from":"22:00","to":"07:00"}},
         "channels":{"telegram":true,"cliq":false}}
        """
        let notify = try JSONDecoder().decode(NotifySettings.self, from: Data(text.utf8))
        XCTAssertEqual(notify.telegram, NotifySettings.ChannelSettings())
        XCTAssertEqual(notify.cliq?.quiet, .init(from: "22:00", to: "07:00"))
        XCTAssertEqual(notify.cliq?.finished, "all")
        XCTAssertEqual(notify.cliq?.muted, true)
        XCTAssertTrue(notify.configured("telegram"))
        XCTAssertFalse(notify.configured("cliq"))
    }



}

/// Pins the `sendDefault` command and view field to docs/remote-channel.md, "Faster queue, and the send default".
final class SendDefaultCommandTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()

    private func channel() -> Channel {
        let pairing = PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac")
        return Channel(pairing: pairing, deviceId: "phone-1", transport: FakeTransport())
    }

    private struct Anyish: Decodable {
        let value: Any
        init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let v = try? c.decode(Int64.self) { value = Int(v) }
            else if let v = try? c.decode(String.self) { value = v }
            else if c.decodeNil() { value = NSNull() }
            else { value = true }
        }
    }

    private func open(_ document: ChannelDocument) throws -> [String: Any] {
        try ChannelCrypto.open([String: Anyish].self, box: document.box, key: key).mapValues(\.value)
    }

    func testCommandHasExactlyTheKeysTheMacReads() throws {
        for mode in [ReplyMode.queue, .steer] {
            let (_, doc) = try channel().sendDefaultDocument(mode: mode, signer: SoftwareSigner())
            XCTAssertNotNil(doc.sig)
            let json = try open(doc)
            XCTAssertEqual(Set(json.keys), ["v", "kind", "mode", "nonce", "expiresAt"])
            XCTAssertEqual(json["kind"] as? String, "sendDefault")
            XCTAssertEqual(json["mode"] as? String, mode.rawValue)
            XCTAssertEqual(json["v"] as? Int, 1)
        }
    }


    private struct Probe: Decodable { var sendDefault: ReplyMode? }

}

/// Pins the `telegramAvatar` view flag and command to docs/remote-channel.md, "Telegram avatar".
final class TelegramAvatarCommandTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()

    private indirect enum J: Codable, Equatable {
        case string(String), int(Int64)
        init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let v = try? c.decode(Int64.self) { self = .int(v) } else { self = .string(try c.decode(String.self)) }
        }
        func encode(to encoder: Encoder) throws { fatalError() }
    }

    func testEnvelopeHasExactlyTheKeysTheMacReads() throws {
        let pairing = PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac")
        let ch = Channel(pairing: pairing, deviceId: "phone-1", transport: FakeTransport())
        let (_, doc) = try ch.telegramAvatarDocument(signer: SoftwareSigner())
        XCTAssertNotNil(doc.sig)
        let json = try ChannelCrypto.open([String: J].self, box: doc.box, key: key)
        XCTAssertEqual(Set(json.keys), ["v", "kind", "nonce", "expiresAt"])
        XCTAssertEqual(json["kind"], .string("telegramAvatar"))
        XCTAssertEqual(json["v"], .int(1))
    }


}

/// Pins the `voice` view and command to docs/remote-channel.md, "Phone calls".
final class VoiceCommandTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()

    private indirect enum J: Codable, Equatable {
        case null, bool(Bool), string(String), int(Int64), object([String: J])
        init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if c.decodeNil() { self = .null }
            else if let v = try? c.decode(Bool.self) { self = .bool(v) }
            else if let v = try? c.decode(Int64.self) { self = .int(v) }
            else if let v = try? c.decode(String.self) { self = .string(v) }
            else { self = .object(try c.decode([String: J].self)) }
        }
        func encode(to encoder: Encoder) throws { fatalError() }
    }

    private func open(_ change: VoiceChange) throws -> [String: J] {
        let pairing = PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac")
        let ch = Channel(pairing: pairing, deviceId: "phone-1", transport: FakeTransport())
        let (_, doc) = try ch.voiceDocument(change, signer: SoftwareSigner())
        XCTAssertNotNil(doc.sig)
        return try ChannelCrypto.open([String: J].self, box: doc.box, key: key)
    }

    func testEnvelopeHasExactlyTheKeysTheMacReads() throws {
        let json = try open(.callee("35210"))
        XCTAssertEqual(Set(json.keys), ["v", "kind", "change", "nonce", "expiresAt"])
        XCTAssertEqual(json["kind"], .string("voice"))
        XCTAssertEqual(json["v"], .int(1))
    }


    func testPinActionsHaveExactlyTheContractKeys() throws {
        func action(_ a: PinAction) throws -> J { try open(.pinAction(a))["change"]! }
        XCTAssertEqual(try action(.change(current: "4821", next: "135790")),
            .object(["pinAction": .object(["action": .string("change"), "current": .string("4821"), "next": .string("135790")])]))
        XCTAssertEqual(try action(.disable(current: "4821")),
            .object(["pinAction": .object(["action": .string("disable"), "current": .string("4821")])]))
        XCTAssertEqual(try action(.enable(next: "135790")),
            .object(["pinAction": .object(["action": .string("enable"), "next": .string("135790")])]))
        XCTAssertEqual(try action(.reset(next: "135790")),
            .object(["pinAction": .object(["action": .string("reset"), "next": .string("135790")])]))
        // Reset to off is an explicit null, not a missing key.
        XCTAssertEqual(try action(.reset(next: nil)),
            .object(["pinAction": .object(["action": .string("reset"), "next": .null])]))
    }






    func testPolicyAndPauseHaveExactlyTheContractKeys() throws {
        XCTAssertEqual(try open(.pinAction(.policy(outgoing: .skip, incoming: .ask)))["change"],
            .object(["pinAction": .object(["action": .string("policy"), "incoming": .string("ask"), "outgoing": .string("skip")])]))
        XCTAssertEqual(try open(.pinAction(.policy(outgoing: .ask, incoming: .skip)))["change"],
            .object(["pinAction": .object(["action": .string("policy"), "incoming": .string("skip"), "outgoing": .string("ask")])]))
        for (c, w) in [(PauseChoice.hour, "1h"), (.fourHours, "4h"), (.tomorrow, "tomorrow"), (.forever, "forever"), (.resume, "resume")] {
            XCTAssertEqual(try open(.pause(c))["change"], .object(["pause": .string(w)]))
        }
    }


}


/// The `voiceSample` command: exactly five keys, and the view flag that offers it.
final class VoiceSampleCommandTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()

    private struct AnyKey: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { return nil }
    }
    private struct KeySet: Decodable {
        let names: Set<String>
        init(from decoder: Decoder) throws {
            names = Set(try decoder.container(keyedBy: AnyKey.self).allKeys.map(\.stringValue))
        }
    }
    private struct Fields: Decodable { let v: Int; let kind: String; let voice: String }

    func testEnvelopeHasExactlyTheKeysTheMacReads() throws {
        let pairing = PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac")
        let ch = Channel(pairing: pairing, deviceId: "phone-1", transport: FakeTransport())
        let (_, doc) = try ch.voiceSampleDocument(voice: "am_adam", signer: SoftwareSigner())
        XCTAssertNotNil(doc.sig)
        let keys = try ChannelCrypto.open(KeySet.self, box: doc.box, key: key)
        XCTAssertEqual(keys.names, ["v", "kind", "voice", "nonce", "expiresAt"])
        let fields = try ChannelCrypto.open(Fields.self, box: doc.box, key: key)
        XCTAssertEqual(fields.v, 1)
        XCTAssertEqual(fields.kind, "voiceSample")
        XCTAssertEqual(fields.voice, "am_adam")
    }

}


/// Pins the `native` command and the view fields to docs/remote-channel.md, "Squeak's own chats from the phone".
final class NativeChatsTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()

    private func channel() -> Channel {
        Channel(pairing: PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac"), deviceId: "phone-1", transport: FakeTransport())
    }

    private func open(_ doc: ChannelDocument) throws -> [String: Any] {
        let value = try ChannelCrypto.open(JSONValue.self, box: doc.box, key: key)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
    }

    func testRespondCarriesExactlyTheKeysTheMacReads() throws {
        let (_, doc) = try channel().nativeRespondDocument(
            sessionKey: "squeak-native:n1", requestId: "r1", decision: .allowForChat, signer: SoftwareSigner())
        XCTAssertNotNil(doc.sig)
        let json = try open(doc)
        XCTAssertEqual(Set(json.keys), ["v", "kind", "action", "sessionKey", "requestId", "decision", "scope", "nonce", "expiresAt"])
        XCTAssertEqual(json["kind"] as? String, "native")
        XCTAssertEqual(json["action"] as? String, "respond")
        XCTAssertEqual(json["decision"] as? String, "allow")
        XCTAssertEqual(json["scope"] as? String, "session")
    }


    func testAnswerCarriesQuestionIndexAndLabel() throws {
        let json = try open(try channel().nativeRespondDocument(
            sessionKey: "k", requestId: "r", decision: .answer([.init(question: 1, picked: "Blue")]),
            signer: SoftwareSigner()).document)
        let picks = try XCTUnwrap(json["answers"] as? [[String: Any]])
        XCTAssertEqual(picks.count, 1)
        XCTAssertEqual(picks[0]["question"] as? Int, 1)
        XCTAssertEqual(picks[0]["picked"] as? String, "Blue")
        XCTAssertEqual(json["decision"] as? String, "allow")
    }

    func testStartCarriesExactlyTheKeysTheMacReads() throws {
        let start = NativeStart(projectId: "p1", where: .newWorkspace, workspaceId: "ignored", agent: .codex, model: "gpt-5.6",
                                effort: nil, permissionMode: "plan", text: "Add a timer")
        let json = try open(try channel().nativeStartDocument(start, signer: SoftwareSigner()).document)
        // A workspace id rides only with `where: workspace`; no effort is no key.
        XCTAssertEqual(Set(json.keys), ["v", "kind", "action", "projectId", "where", "agent", "model", "permissionMode", "text", "nonce", "expiresAt"])
        XCTAssertEqual(json["where"] as? String, "newWorkspace")
        XCTAssertEqual(json["agent"] as? String, "codex")
        let inWorkspace = try open(try channel().nativeStartDocument(
            NativeStart(projectId: "p1", where: .workspace, workspaceId: "w1", agent: .claude, model: "m", effort: "high",
                        permissionMode: "default", text: "x"), signer: SoftwareSigner()).document)
        XCTAssertEqual(inWorkspace["workspaceId"] as? String, "w1")
        XCTAssertEqual(inWorkspace["effort"] as? String, "high")
    }




}

/// Pins the shared `presets` view, how a preset resolves from it, and the signed `presets` command to
/// docs/remote-channel.md, "New chat presets".
final class SharedPresetsTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()
    private let levels = ["low", "medium", "high"]
    private var models: [PhoneSnapshot.ChatModel] {
        [.init(id: "sonnet-5-5-1m", agent: "claude", label: "Sonnet 5.5 · 1M", levels: levels, defaultLevel: "medium", favorite: true),
         .init(id: "opus-5-5-1m", agent: "claude", label: "Opus 5.5 · 1M", levels: levels, defaultLevel: "medium", favorite: true),
         .init(id: "haiku-4-5", agent: "claude", label: "Haiku 4.5", levels: []),
         .init(id: "gpt-6.1-sol", agent: "codex", label: "GPT 6.1 Sol", levels: ["low", "high"], defaultLevel: "high", favorite: true)]
    }
    private let workers: [PhoneSnapshot.SplitWorker] = [.init(id: "sonnet", label: "Sonnet"), .init(id: "haiku", label: "Haiku")]

    private func decode(_ text: String) throws -> ChatPresetsDocument {
        try JSONDecoder().decode(ChatPresetsDocument.self, from: Data(text.utf8))
    }

    /* ---------- view ---------- */

    func testDecodesTheSharedView() throws {
        let doc = try decode("""
        {"names":{"save":"Cheap"},
         "presets":{"save":{"modelId":"opus-5-5-1m","level":"low","code":"sonnet","run":"haiku","planFirst":true}},
         "setups":{"claude":{"save":{"modelId":"stale","level":null,"code":null,"run":null,"planFirst":false}}}}
        """)
        XCTAssertEqual(doc.names, ["save": "Cheap"])
        XCTAssertEqual(doc.presets["save"], ChatSetup(modelId: "opus-5-5-1m", level: "low", code: "sonnet", run: "haiku", planFirst: true))
    }



    /* ---------- resolution ---------- */







    /* ---------- command ---------- */

    private indirect enum J: Codable, Equatable {
        case null, bool(Bool), string(String), int(Int64), object([String: J])
        init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if c.decodeNil() { self = .null }
            else if let v = try? c.decode(Bool.self) { self = .bool(v) }
            else if let v = try? c.decode(Int64.self) { self = .int(v) }
            else if let v = try? c.decode(String.self) { self = .string(v) }
            else { self = .object(try c.decode([String: J].self)) }
        }
        func encode(to encoder: Encoder) throws { fatalError() }
    }

    private func open(_ change: PresetsChange) throws -> [String: J] {
        let pairing = PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac")
        let ch = Channel(pairing: pairing, deviceId: "phone-1", transport: FakeTransport())
        let (_, doc) = try ch.presetsDocument(change, signer: SoftwareSigner())
        XCTAssertNotNil(doc.sig)
        return try ChannelCrypto.open([String: J].self, box: doc.box, key: key)
    }

    func testSetupCommandIsOneWholeSetup() throws {
        let json = try open(.setup(preset: .save, ChatSetup(modelId: "opus-5-5-1m", level: "low", code: "sonnet", run: "haiku", planFirst: true)))
        XCTAssertEqual(Set(json.keys), ["v", "kind", "agent", "preset", "change", "nonce", "expiresAt"])
        XCTAssertEqual(json["kind"], .string("presets"))
        XCTAssertEqual(json["v"], .int(1))
        XCTAssertEqual(json["agent"], .string("claude"))
        XCTAssertEqual(json["preset"], .string("save"))
        XCTAssertEqual(json["change"], .object(["setup": .object([
            "modelId": .string("opus-5-5-1m"), "level": .string("low"), "code": .string("sonnet"),
            "run": .string("haiku"), "planFirst": .bool(true)])]))
    }


    func testNameCommandHasNoAgent() throws {
        let json = try open(.name(preset: .save, "Cheap"))
        XCTAssertEqual(Set(json.keys), ["v", "kind", "preset", "change", "nonce", "expiresAt"])
        XCTAssertEqual(json["change"], .object(["name": .string("Cheap")]))
        let cleared = try open(.name(preset: .save, nil))
        XCTAssertEqual(cleared["change"], .object(["name": .null]))
    }


    /* ---------- optimistic overlay ---------- */

}

/// The subagent feed's shapes, from docs/remote-channel.md "Subagent feed" (src/remote/subagent-feed.ts).
final class SubagentFeedTests: XCTestCase {
    func testDocIsTheLiveHandlePlusS() {
        XCTAssertEqual(SubagentFeed.doc(for: "claude-transcript:5f0c/abc"), "3L87aiI9mm-5nwW-Vr6HYr-s")
    }



    func testCommandHasExactlyTheDocumentedKeysAndNullStops() throws {
        func keys(_ taskId: String?) throws -> [String: Any] {
            let data = try JSONEncoder().encode(SubagentCommand(key: "k", taskId: taskId, nonce: "ab", expiresAt: 5))
            return try JSONSerialization.jsonObject(with: data) as! [String: Any]
        }
        let pick = try keys("toolu_01abcdef")
        XCTAssertEqual(Set(pick.keys), ["v", "kind", "key", "taskId", "nonce", "expiresAt"])
        XCTAssertEqual(pick["kind"] as? String, "subagent")
        let stop = try keys(nil)
        XCTAssertEqual(Set(stop.keys), ["v", "kind", "key", "taskId", "nonce", "expiresAt"])
        XCTAssertTrue(stop["taskId"] is NSNull)
    }

}

/// Pins the `telegram` / `cliq` commands and the `channelsSetup` view to .context/channels-setup-protocol.md.
final class ChannelsSetupTests: XCTestCase {
    let key = Data(repeating: 7, count: 32).base64EncodedString()
    let fakeToken = "123456789:FAKE_unit-test_TokenAbcdefghij"
    let fakeWebhook = "https://cliq.zoho.in/api/v2/bots/x/incoming?zapikey=FAKE-unit-test-key"

    private func channel() -> Channel {
        Channel(pairing: PairingPayload(v: 1, p: "p", c: "AAAAAAAAAAAAAAAAAAAAAA", k: key, n: "Mac"), deviceId: "phone-1", transport: FakeTransport())
    }

    private func opened(_ doc: ChannelDocument) throws -> [String: Any] {
        let plain = try ChannelCrypto.open(AnyJSON.self, box: doc.box, key: key)
        return plain.value as! [String: Any]
    }

    /// Reads any JSON, integers staying integers.
    private struct AnyJSON: Decodable {
        let value: Any
        init(from decoder: Decoder) throws {
            if let c = try? decoder.container(keyedBy: K.self) {
                var out: [String: Any] = [:]
                for k in c.allKeys { out[k.stringValue] = try c.decode(AnyJSON.self, forKey: k).value }
                value = out
            } else if let s = try? decoder.singleValueContainer() {
                if s.decodeNil() { value = NSNull() }
                else if let b = try? s.decode(Bool.self) { value = b }
                else if let i = try? s.decode(Int64.self) { value = i }
                else { value = try s.decode(String.self) }
            } else { value = NSNull() }
        }
        struct K: CodingKey {
            var stringValue: String; var intValue: Int? { nil }
            init?(stringValue: String) { self.stringValue = stringValue }
            init?(intValue: Int) { nil }
        }
    }

    private func change(_ c: TelegramChange) throws -> ([String: Any], [String: Any]) {
        let (_, doc) = try channel().telegramDocument(change: c, signer: SoftwareSigner())
        XCTAssertNotNil(doc.sig)
        let json = try opened(doc)
        return (json, json["change"] as! [String: Any])
    }

    func testTelegramEnvelopeAndChanges() throws {
        let (json, ch) = try change(.token(fakeToken))
        XCTAssertEqual(Set(json.keys), ["v", "kind", "change", "nonce", "expiresAt"])
        XCTAssertEqual(json["kind"] as? String, "telegram")
        XCTAssertEqual(json["v"] as? Int64, 1)
        XCTAssertEqual(ch as NSDictionary, ["token": fakeToken] as NSDictionary)
        for (c, k) in [(TelegramChange.off, "off"), (.startLink, "startLink"), (.stopLink, "stopLink"), (.test, "test")] {
            let (_, one) = try change(c)
            XCTAssertEqual(Set(one.keys), [k]); XCTAssertEqual(one[k] as? Bool, true)
        }
        let (_, link) = try change(.link(-1001234567890))
        XCTAssertEqual(link["link"] as? Int64, -1001234567890)
        let (_, unlink) = try change(.unlink(987654321))
        XCTAssertEqual(unlink["unlink"] as? Int64, 987654321)
    }

    func testCliqEnvelopeAndChanges() throws {
        func go(_ c: CliqChange) throws -> ([String: Any], [String: Any]) {
            let (_, doc) = try channel().cliqDocument(change: c, signer: SoftwareSigner())
            let json = try opened(doc)
            return (json, json["change"] as! [String: Any])
        }
        let (json, hook) = try go(.webhook(fakeWebhook))
        XCTAssertEqual(Set(json.keys), ["v", "kind", "change", "nonce", "expiresAt"])
        XCTAssertEqual(json["kind"] as? String, "cliq")
        XCTAssertEqual(hook as NSDictionary, ["webhook": fakeWebhook] as NSDictionary)
        let (_, rm) = try go(.removeWebhook)
        XCTAssertEqual(rm as NSDictionary, ["removeWebhook": true] as NSDictionary)
        let (_, owner) = try go(.owner(email: "a@b.co", id: nil))
        let inner = owner["owner"] as! [String: Any]
        XCTAssertEqual(Set(inner.keys), ["email", "id"])
        XCTAssertEqual(inner["email"] as? String, "a@b.co")
        XCTAssertTrue(inner["id"] is NSNull)
    }




    func testNoSecretEverAppearsInWhatTheCodePrints() throws {
        let t = TelegramChange.token(fakeToken), c = CliqChange.webhook(fakeWebhook)
        let (_, tdoc) = try channel().telegramDocument(change: t, signer: SoftwareSigner())
        let (_, cdoc) = try channel().cliqDocument(change: c, signer: SoftwareSigner())
        var strings = ["\(t)", String(reflecting: t), t.description, t.ownerReason, "\(c)", String(reflecting: c), c.description, c.ownerReason,
                       tdoc.box, cdoc.box]
        let tcmd = TelegramSetupCommand(v: 1, kind: "telegram", change: t, nonce: "n", expiresAt: 1)
        strings += ["\(tcmd)", String(describing: tcmd)]
        let ok = try JSONDecoder().decode(CommandResult.self, from: Data(#"{"id":"a","status":"sent"}"#.utf8))
        strings += [ChannelsSetupFormat.refusal(for: ok) ?? "", ChannelsSetupFormat.badToken, ChannelsSetupFormat.badWebhook, ChannelsSetupFormat.restartNote]
        for s in strings {
            XCTAssertFalse(s.contains("FAKE"), s)
            XCTAssertFalse(s.contains("zapikey"), s)
        }
    }

}

final class DiffResultTests: XCTestCase {
    /// The Mac's answer to a diff request (remote-bridge.ts handleDiff), decoded as the phone reads it.
    func testDecodesTheMacsDiffAnswer() throws {
        let json = #"""
        {"id":"c1","status":"sent","diff":{"baseRef":"origin/main","files":[{"path":"src/a.ts","insertions":3,"deletions":1,"binary":false,"untracked":false}],"insertions":3,"deletions":1,"truncated":false},"patch":{"index":0,"path":"src/a.ts","text":"@@ -1 +1 @@\n-a\n+b"}}
        """#
        let result = try JSONDecoder().decode(CommandResult.self, from: Data(json.utf8))
        XCTAssertTrue(result.sent)
        XCTAssertEqual(result.diff?.files.first?.path, "src/a.ts")
        XCTAssertEqual(result.diff?.insertions, 3)
        XCTAssertEqual(result.patch?.text, "@@ -1 +1 @@\n-a\n+b")
    }

}

