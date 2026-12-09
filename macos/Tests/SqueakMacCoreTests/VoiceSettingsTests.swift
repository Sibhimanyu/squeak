import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct VoiceSettingsTests {
    @Test func decodesTheDaemonsAnswer() throws {
        let body = try VoiceJSON.data(#"{"mode":"gateway","callee":"101","defaultCallee":null}"#)
        let v = try JSONDecoder().decode(VoiceSettings.self, from: body)
        #expect(v.mode == "gateway" && v.callee == "101" && v.defaultCallee == nil && v.isOn)
    }

}

@Suite struct PinControlTests {
    private func json(_ a: PinAction) throws -> [String: Any] {
        let o = try JSONSerialization.jsonObject(with: a.requestBody()) as? [String: Any]
        return try #require(o?["pin"] as? [String: Any])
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

    @Test func requestBodyCarriesEngineAndEmotion() throws {
        let outer = try JSONSerialization.jsonObject(with: NaturalVoice.requestBody(voice: "Ryan", engine: "qwen3", emotion: .off)) as? [String: Any]
        let inner = try #require(outer?["natural"] as? [String: String])
        #expect(inner == ["voice": "Ryan", "engine": "qwen3", "emotion": "off"])
    }

}

@Suite struct QuickWorkspacesTests {
    @Test func requestBodyBytes() {
        let body = QuickWorkspaces.requestBody([FavoriteWorkspace(n: 1, workspace: "a", label: "A"), FavoriteWorkspace(n: 2, workspace: "b")])
        #expect(String(decoding: body, as: UTF8.self) == #"{"favorites":[{"n":1,"workspace":"a"},{"n":2,"workspace":"b"}]}"#)
    }

}

private actor PreviewTransport: HTTPTransport {
    var requests: [HTTPRequest] = []
    var pending: CheckedContinuation<HTTPResponse, Never>?
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        return await withCheckedContinuation { pending = $0 }
    }
    func finish(_ status: Int = 200, body: Data = Data()) {
        pending?.resume(returning: HTTPResponse(status: status, body: body))
        pending = nil
    }
    func count() -> Int { requests.count }
    func first() -> HTTPRequest? { requests.first }
}

@Suite @MainActor struct VoicePreviewTests {
    private func waitForRequest(_ transport: PreviewTransport) async {
        for _ in 0..<1000 {
            if await transport.count() > 0 { return }
            await Task.yield()
        }
    }

    @Test func stoppedRequestsCannotPlayOrShowALateError() async {
        let transport = PreviewTransport()
        let client = DaemonClient(baseURL: URL(string: "http://127.0.0.1:8477")!, transport: transport, tokenProvider: { "test-token" })
        let preview = VoicePreview()
        preview.play(voice: "am_michael", client: client)
        #expect(preview.loading && preview.active)
        await waitForRequest(transport)
        let request = await transport.first()
        #expect(request?.method == "POST")
        #expect(request?.url.path == "/control/voice/preview")
        #expect(request?.headers["x-squeak-token"] == "test-token")
        let body = request?.body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: String]
        #expect(body == ["voice": "am_michael"])
        preview.stop()
        await transport.finish(503)
        for _ in 0..<20 { await Task.yield() }
        #expect(!preview.active && preview.error == nil)
    }

}
