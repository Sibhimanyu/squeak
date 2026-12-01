import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct VoiceSettingsTests {
    @Test func onlyAnInternalExtensionIsAnExtension() {
        for ok in ["10", "101", "35217", "123456"] { #expect(VoiceSettings.isExtension(ok)) }
        for bad in ["", "1", "1234567", "+919876543210", "10 1", "10a", "١٠١"] { #expect(!VoiceSettings.isExtension(bad)) }
    }

    @Test func emptyTextClearsTheSetting() {
        #expect(VoiceSettings.normalized("  ") == nil)
        #expect(VoiceSettings.normalized(" 101 ") == "101")
    }

    @Test func requestBodyIsOneKey() throws {
        let set = try JSONSerialization.jsonObject(with: VoiceSettings.requestBody(callee: "101")) as? [String: Any]
        #expect(set?.count == 1 && set?["callee"] as? String == "101")
        let cleared = try JSONSerialization.jsonObject(with: VoiceSettings.requestBody(callee: nil)) as? [String: Any]
        #expect(cleared?.count == 1 && cleared?["callee"] is NSNull)
    }

    @Test func testCallWordsMatchThePhone() throws {
        func line(_ status: String, letter: String? = nil, reason: String? = nil) -> String? {
            VoiceSettings.testLine(.init(status: status, letter: letter, reason: reason))
        }
        #expect(VoiceSettings.testLine(nil) == nil)
        #expect(line("ringing") == "Ringing your phone…")
        #expect(line("answered", letter: "A") == "You answered and pressed A. Nothing was sent anywhere.")
        #expect(line("answered") == "You answered. No key was pressed.")
        #expect(VoiceSettings.testLine(.init(status: "answered", letter: "A", quality: .init(verdict: "good")))
            == "You answered and pressed A. Nothing was sent anywhere. Line quality: good.")
        let json = Data(#"{"at":1,"status":"answered","quality":{"verdict":"poor","jitterMs":70}}"#.utf8)
        #expect((try? JSONDecoder().decode(VoiceSettings.LastTest.self, from: json))?.quality?.verdict == "poor")
        #expect(line("unanswered") == "Nobody picked up.")
        #expect(line("failed", reason: "busy") == "The call failed: busy")
        #expect(line("failed") == "The call failed: no reason given")
        #expect(line("other") == nil)
    }

    @Test func testCallIsBlockedUntilThereIsSomeoneToRing() throws {
        #expect(VoiceSettings(mode: "off").testBlockedReason == "Phone calls are not set up on this Mac.")
        #expect(VoiceSettings(mode: "direct").testBlockedReason == "No extension is set yet, so no call can be placed.")
        #expect(VoiceSettings(mode: "direct", callee: "101").testBlockedReason == nil)
        #expect(VoiceSettings(mode: "gateway", defaultCallee: "102").testBlockedReason == nil)
        let v = try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"direct","callee":"101","lastTest":{"at":5,"status":"ringing"}}"#))
        #expect(v.isRinging && v.lastTest?.at == 5)
        let body = try JSONSerialization.jsonObject(with: VoiceSettings.testRequestBody()) as? [String: Any]
        #expect(body?.count == 1 && body?["test"] as? Bool == true)
    }

    @Test func decodesTheDaemonsAnswer() throws {
        let body = try VoiceJSON.data(#"{"mode":"gateway","callee":"101","defaultCallee":null}"#)
        let v = try JSONDecoder().decode(VoiceSettings.self, from: body)
        #expect(v.mode == "gateway" && v.callee == "101" && v.defaultCallee == nil && v.isOn)
    }

    @Test func voiceIsLinkableAndGrouped() {
        #expect(SettingsSection(link: "calls") == .voice)
        #expect(SettingsSection.groups().flatMap { $0 }.contains(.voice))
    }
}

@Suite struct PinControlTests {
    private func json(_ a: PinAction) throws -> [String: Any] {
        let o = try JSONSerialization.jsonObject(with: a.requestBody()) as? [String: Any]
        return try #require(o?["pin"] as? [String: Any])
    }

    @Test func everyActionHasExactlyItsKeys() throws {
        let c = try json(.change(current: "1111", next: "2222"))
        #expect(c.count == 3 && c["action"] as? String == "change" && c["current"] as? String == "1111" && c["next"] as? String == "2222")
        let d = try json(.disable(current: "1111"))
        #expect(d.count == 2 && d["action"] as? String == "disable" && d["current"] as? String == "1111")
        let e = try json(.enable(next: "2222"))
        #expect(e.count == 2 && e["action"] as? String == "enable" && e["next"] as? String == "2222")
        let r = try json(.reset(next: "3333"))
        #expect(r.count == 2 && r["action"] as? String == "reset" && r["next"] as? String == "3333")
        let off = try json(.reset(next: nil))
        #expect(off.count == 2 && off["action"] as? String == "reset" && off["next"] is NSNull)
    }

    @Test func validationIsFourToTwelveDigits() {
        for ok in ["1234", "123456789012"] { #expect(PinRules.isValid(ok)) }
        for bad in ["", "123", "1234567890123", "12a4", "12 34", "١٢٣٤"] { #expect(!PinRules.isValid(bad)) }
        #expect(PinRules.problem(new: "1234", repeated: "1234") == nil)
        #expect(PinRules.problem(new: "1234", repeated: "1235") != nil)
        #expect(PinRules.problem(new: "12", repeated: "12") != nil)
    }

    @Test func decodesThePinFieldAndItsAbsence() throws {
        for (raw, state) in [("set", PinState.set), ("off", .off), ("none", .none), ("unknown", .unknown)] {
            let v = try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"direct","pin":"\#(raw)"}"#))
            #expect(v.pinState == state)
        }
        // The daemon always sends `pin`: a body without it is not read.
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"direct"}"#, drop: ["pin"])) }
    }

    @Test func effectivePolicyFollowsPinStateWithoutChangingSavedChoices() throws {
        for mode in ["direct", "gateway"] {
            for choice in PinPolicyChoice.allCases {
                for incoming in [false, true] {
                    let policy = PinPolicy(outgoing: choice, incoming: choice)
                    var view = VoiceSettings(mode: mode, pin: "set", policy: policy)
                    #expect(PinPolicyText.effective(state: view.pinState, choice: choice, incoming: incoming)
                            == (choice == .ask ? "Ask for the PIN" : "Don't ask"))
                    view.pin = "off"
                    #expect(PinPolicyText.effective(state: view.pinState, choice: choice, incoming: incoming)
                            == "No PIN required (PIN is off)")
                    view.pin = "none"
                    let withoutPin = choice == .skip ? "No PIN required"
                        : (incoming ? "Unavailable until a PIN is set" : "Read-only until a PIN is set")
                    #expect(PinPolicyText.effective(state: view.pinState, choice: choice, incoming: incoming) == withoutPin)
                    for unknown in ["unknown", "future-status", nil] {
                        view.pin = unknown
                        #expect(PinPolicyText.effective(state: view.pinState, choice: choice, incoming: incoming)
                                == "PIN status unavailable")
                    }
                    view.pin = "set"
                    #expect(view.policy == policy)
                    #expect(PinPolicyText.effective(state: view.pinState, choice: choice, incoming: incoming)
                            == (choice == .ask ? "Ask for the PIN" : "Don't ask"))
                }
            }
        }
    }

    @Test func refusalReasonComesFromTheError() {
        #expect(PinOutcome.reason(from: Data(#"{"error":"That is not your PIN."}"#.utf8)) == "That is not your PIN.")
        #expect(PinOutcome.reason(from: Data("nope".utf8)) == "Squeak could not do that.")
    }

    @Test func policyBodyIsByteExactWithSortedKeys() {
        let b = PinAction.policy(outgoing: .skip, incoming: .ask).requestBody()
        #expect(String(decoding: b, as: UTF8.self) == #"{"pin":{"action":"policy","incoming":"ask","outgoing":"skip"}}"#)
    }

    @Test func decodesPolicyAndToleratesUnknown() throws {
        let d = JSONDecoder()
        let v = try d.decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"direct","policy":{"outgoing":"skip","incoming":"ask"}}"#))
        #expect(v.policy == PinPolicy(outgoing: .skip, incoming: .ask))
        let odd = try d.decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"direct","policy":{"outgoing":"maybe","incoming":7}}"#))
        #expect(odd.policy == PinPolicy(outgoing: .ask, incoming: .ask))
        let none = try d.decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"direct"}"#))
        #expect(none.policy == nil)
    }
}

@Suite struct NaturalVoiceTests {
    @Test func decodesTheDaemonsNaturalVoiceAndHidesWhenAbsent() throws {
        let d = JSONDecoder()
        let on = try d.decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"gateway","natural":{"installed":true,"enabled":true,"voice":"af_heart","engine":"kokoro","emotion":"off","speed":1,"engines":[],"voices":[]}}"#))
        #expect(on.natural == NaturalVoice(installed: true, enabled: true, voice: "af_heart", engine: "kokoro", emotion: "off", speed: 1))
        // The daemon always sends `natural`, and in it `engine`, `emotion`, `speed`, `engines` and `voices`.
        #expect(throws: DecodingError.self) { try d.decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"gateway"}"#, drop: ["natural"])) }
        for key in ["engine", "emotion", "speed", "engines", "voices"] {
            var natural = try #require(VoiceJSON.defaults["natural"] as? [String: Any])
            natural[key] = nil
            let body = try VoiceJSON.data(natural: natural)
            #expect(throws: DecodingError.self) { try d.decode(VoiceSettings.self, from: body) }
        }
    }

    @Test func requestsCarryOnlyWhatChanged() throws {
        func keys(_ data: Data) throws -> [String: Any] {
            let outer = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            return try #require(outer?["natural"] as? [String: Any])
        }
        let toggled = try keys(NaturalVoice.requestBody(enabled: false))
        #expect(toggled.count == 1 && toggled["enabled"] as? Bool == false)
        let picked = try keys(NaturalVoice.requestBody(voice: "am_michael"))
        #expect(picked.count == 1 && picked["voice"] as? String == "am_michael")
    }
}

@Suite struct NaturalEnginesTests {
    private static let payload = #"""
    {"mode":"gateway","natural":{"installed":true,"enabled":true,"voice":"Ryan","voices":[{"id":"Ryan","label":"Ryan"},{"id":"Aiden","label":"Aiden"}],
     "engine":"qwen3","emotion":"strong",
     "engines":[{"id":"kokoro","label":"Kokoro (fast, plain)","summary":"Fast","size":"about 350 MB","installed":true,"emotion":false,"voices":[{"id":"af_heart","label":"Heart"}],"voice":"af_heart","licence":"Apache-2.0"},
                {"id":"qwen3","label":"Qwen3-TTS (expressive)","summary":"Expressive","size":"about 3 GB","installed":true,"emotion":true,"voices":[{"id":"Ryan","label":"Ryan"}],"voice":"Ryan","licence":"Apache-2.0"},
                {"id":"ming","label":"Ming","summary":"Slow","installed":false,"emotion":true,"voices":[]}]}}
    """#

    @Test func kokoroAloneHasNoEngineList() throws {
        let v = try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"gateway","natural":{"installed":true,"enabled":true,"voice":"bf_emma","engine":"kokoro","emotion":"off","speed":1,"engines":[],"voices":[]}}"#))
        let n = try #require(v.natural)
        #expect(!n.hasEngines && n.engine == "kokoro" && n.emotion == "off")
        #expect(n.currentEngineID == "kokoro" && !n.hasEmotion("kokoro"))
        #expect(n.voiceOptions(for: "kokoro").map(\.id) == NaturalVoice.voices.map(\.id))
        #expect(n.emotionLevel == .off)
    }

    @Test func newPayloadCarriesEnginesVoicesAndEmotion() throws {
        let n = try #require(try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(Self.payload)).natural)
        #expect(n.hasEngines && n.engines.count == 3 && n.currentEngineID == "qwen3")
        #expect(n.currentEngine?.label == "Qwen3-TTS (expressive)" && n.currentEngine?.size == "about 3 GB")
        #expect(n.voiceOptions(for: "qwen3").first == NaturalVoiceOption(id: "Ryan", label: "Ryan"))
        #expect(n.voice(for: "qwen3") == "Ryan" && n.voice(for: "kokoro") == "af_heart")
        #expect(n.emotionLevel == .strong && n.hasEmotion("qwen3") && !n.hasEmotion("kokoro"))
        #expect(n.engine("ming")?.installed == false && n.engine("ming")?.licence == nil)
        #expect(n.voiceOptions(for: "ming").isEmpty)
    }

    @Test func aVoiceIsAnIdAndALabel() throws {
        let n = try #require(try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"natural":{"installed":true,"enabled":false,"voice":"a","engine":"kokoro","emotion":"off","speed":1,"engines":[],"voices":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}}"#)).natural)
        #expect(n.voiceOptions(for: "kokoro").map(\.id) == ["a", "b"])
        // A bare string is not a voice: the daemon sends `{ id, label }` for each.
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"natural":{"installed":true,"enabled":false,"voice":"a","engine":"kokoro","emotion":"off","speed":1,"engines":[],"voices":["a","b"]}}"#)) }
    }

    @Test func requestBodyCarriesEngineAndEmotion() throws {
        let outer = try JSONSerialization.jsonObject(with: NaturalVoice.requestBody(voice: "Ryan", engine: "qwen3", emotion: .off)) as? [String: Any]
        let inner = try #require(outer?["natural"] as? [String: String])
        #expect(inner == ["voice": "Ryan", "engine": "qwen3", "emotion": "off"])
    }

    @Test func setupBodyAndStatusNameTheEngine() throws {
        #expect(String(decoding: NaturalSetup.requestBody(engine: nil), as: UTF8.self) == "{}")
        #expect(String(decoding: NaturalSetup.requestBody(engine: "kokoro"), as: UTF8.self) == "{}")
        #expect(String(decoding: NaturalSetup.requestBody(engine: "ming"), as: UTF8.self) == #"{"engine":"ming"}"#)
        #expect(String(decoding: NaturalSetup.removeBody(engine: "ming"), as: UTF8.self) == #"{"engine":"ming"}"#)
        let s = try JSONDecoder().decode(NaturalSetupStatus.self, from: Data(#"{"state":"running","engine":"ming","percent":40}"#.utf8))
        #expect(s.concerns("ming") && !s.concerns("kokoro"))
        let old = try JSONDecoder().decode(NaturalSetupStatus.self, from: Data(#"{"state":"running"}"#.utf8))
        #expect(old.concerns("kokoro"))
    }
}

@Suite struct QuickWorkspacesTests {
    @Test func decodesPresentAndAbsent() throws {
        let v = try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"direct","favorites":[{"n":1,"workspace":"k","label":"L"}],"workspaces":[{"key":"k","label":"L"}]}"#))
        #expect(v.favorites == [FavoriteWorkspace(n: 1, workspace: "k", label: "L")])
        #expect(v.workspaces == [WorkspaceChoice(key: "k", label: "L")])
        for key in ["favorites", "workspaces"] {
            #expect(throws: DecodingError.self) { try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"mode":"direct"}"#, drop: [key])) }
        }
    }

    @Test func requestBodyBytes() {
        let body = QuickWorkspaces.requestBody([FavoriteWorkspace(n: 1, workspace: "a", label: "A"), FavoriteWorkspace(n: 2, workspace: "b")])
        #expect(String(decoding: body, as: UTF8.self) == #"{"favorites":[{"n":1,"workspace":"a"},{"n":2,"workspace":"b"}]}"#)
    }

    @Test func duplicateNumberGuard() {
        let list = [FavoriteWorkspace(n: 1, workspace: "a"), FavoriteWorkspace(n: 2, workspace: "b")]
        #expect(QuickWorkspaces.renumbered(list, from: 1, to: 2) == nil)
        #expect(QuickWorkspaces.renumbered(list, from: 1, to: 3)?.map(\.n) == [2, 3])
        #expect(QuickWorkspaces.availableNumbers(for: 1, in: list) == [1, 3, 4, 5, 6, 7, 8, 9])
        let full = (1...9).map { FavoriteWorkspace(n: $0, workspace: "w\($0)") }
        #expect(QuickWorkspaces.added(full, candidates: [WorkspaceChoice(key: "z", label: "Z")]) == nil)
        #expect(QuickWorkspaces.added(list, candidates: [WorkspaceChoice(key: "a", label: "A")]) == nil)
        #expect(QuickWorkspaces.added(list, candidates: [WorkspaceChoice(key: "c", label: "C")])?.last?.n == 3)
    }
}
