import Foundation
import Testing

/// Views draw the daemon's `chatStatus` and decide nothing (docs/specs/01-chat-status.md). This scans the app target
/// (`Sources/SqueakMac/**`) for the old way: a view comparing a chat's state or status word to work out what it is doing.
/// `allowlist` is every view file that still does it today; slices 01.7a to 01.7e move each file to `session.chatStatus`
/// and delete its line here. A file that no longer matches must leave the list (so the list only ever shrinks), and a new
/// match in any other file fails the test.
@Suite struct ChatStatusScanTests {
    /// A chat session's receiver, as the views name it (`$0`, `s`, `chat`, `session`, `target?`, ...). Setup steps, voice
    /// models, Room tasks and Pond threads have their own `state` enums with some of the same case names, so a bare
    /// `state == .working` is not enough: the receiver must be a chat.
    static let chat = #"(?:\$\d|\b(?:s|c|chat|session|target|selectedSession|current|raw|host|sess))\??"#
    static let cases = #"(?:working|blocked|error|finished|idle|unknown)"#

    static let patterns: [String] = [
        #"\bliveState\s*[!=]=\s*\."#,
        #"\beffectiveState\([^)]*\)\s*[!=]=\s*\."#,
        chat + #"\.state\s*[!=]=\s*\."# + cases + #"\b"#,
        #"\bswitch\s+"# + chat + #"\.state\s*\{"#,
        #"\b(?:info|session|chat|native)\??\.status\s*[!=]=\s*""#,
    ]

    /// Today's view files that still compare a chat's state. Slices 01.7a to 01.7e empty it.
    static let allowlist: Set<String> = [
        "AppModel+Setup.swift", "AppModel.swift", "ChatExtrasViews.swift", "CommandPaletteView.swift", "DashboardCapture.swift",
        "HistoryViews.swift", "HomePage.swift", "PopupHome.swift", "PopupSession.swift", "QuickComposer.swift",
        "SessionDetailView.swift", "SetupSteps.swift", "ThreadPanel.swift", "TipsModel.swift", "WorkbenchCentre.swift",
        "WorkbenchSidebar.swift",
    ]

    static func matches(_ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("//") { return false }
        return patterns.contains { line.range(of: $0, options: .regularExpression) != nil }
    }

    /// Files (path relative to `Sources/SqueakMac`) with at least one matching line.
    static func filesWithMatches() throws -> Set<String> {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let walker = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        var found: Set<String> = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            if text.split(separator: "\n", omittingEmptySubsequences: false).contains(where: { matches(String($0)) }) {
                found.insert(url.path.replacingOccurrences(of: root.path + "/", with: ""))
            }
        }
        return found
    }

    @Test func noViewOutsideTheAllowlistComparesAChatsState() throws {
        let found = try Self.filesWithMatches()
        #expect(found.subtracting(Self.allowlist).isEmpty, "Read `session.chatStatus` instead of comparing state: \(found.subtracting(Self.allowlist).sorted())")
    }

    @Test func theAllowlistOnlyShrinks() throws {
        let found = try Self.filesWithMatches()
        #expect(Self.allowlist.subtracting(found).isEmpty, "These files no longer compare a chat's state: delete them from the allowlist: \(Self.allowlist.subtracting(found).sorted())")
    }

    @Test func thePatternsCatchChatComparisonsAndLeaveOtherEnumsAlone() {
        for hit in [
            "if chat.state == .working {", "sessions.filter { $0.state == .blocked }", "guard liveState != .working else {",
            "let m = effectiveState($0) == .working", "target?.state == .working ? a : b", "switch session.state {",
            #"if native.info?.status == "working" {"#,
        ] { #expect(Self.matches(hit), "\(hit)") }
        for miss in [
            "row.state == .working ? \"Starting\" : \"Background\"", "step.state == .done", "switch p?.state {", "card.state == .blocked",
            "item.state == .running", #"task.status != "running""#, "// chat.state == .working", "model.state == .idle",
        ] { #expect(!Self.matches(miss), "\(miss)") }
    }
}
