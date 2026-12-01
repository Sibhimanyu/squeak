import Foundation
@testable import SqueakMacCore

/// Test input for `VoiceSettings`: a short hand-written JSON is laid over the keys `GET /control/voice` always sends
/// (`voiceView` in src/squeak/app.ts), so a test says only what it is about. `VoiceSettingsTests` decodes with the plain
/// decoder to pin that a body missing one of them fails.
enum VoiceJSON {
    static var defaults: [String: Any] {
        [
            "mode": "off", "callee": NSNull(), "defaultCallee": NSNull(), "pin": "unknown", "pause": NSNull(), "enabled": true,
            "persona": ["style": "terse"], "offerWaitingChat": false, "menusByVoice": true,
            "hold": ["holdAtMac": true, "graceSeconds": 45, "awayAfterSeconds": 90, "sawItAwayAfterSeconds": 180, "maxHoldMinutes": 15],
            "newChatModel": NSNull(), "chatModels": [Any](), "favorites": [Any](), "workspaces": [Any](),
            "natural": ["installed": false, "enabled": false, "voice": "af_heart", "engine": "kokoro", "emotion": "off", "speed": 1.0,
                        "engines": [Any](), "voices": [Any]()],
        ]
    }

    /// The defaults with `json`'s keys laid over them; `drop` removes keys after, to build a body that lacks one.
    static func data(_ json: String, drop: [String] = []) throws -> Data {
        let given = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] ?? [:]
        var body = defaults.merging(given) { _, new in new }
        // `natural` is merged key by key, so a test names only the keys it is about.
        if let natural = given["natural"] as? [String: Any], let base = defaults["natural"] as? [String: Any] {
            body["natural"] = base.merging(natural) { _, new in new }
        }
        for key in drop { body[key] = nil }
        return try JSONSerialization.data(withJSONObject: body)
    }

    /// The defaults with `natural` replaced whole, to build a `natural` block that lacks a key.
    static func data(natural: [String: Any]) throws -> Data {
        var body = defaults
        body["natural"] = natural
        return try JSONSerialization.data(withJSONObject: body)
    }
}
