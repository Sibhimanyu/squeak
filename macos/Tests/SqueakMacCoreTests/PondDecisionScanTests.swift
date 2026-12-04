import Foundation
import Testing
@testable import SqueakMacCore

/// #144 / #142: Pond permissions and local-versus-shared are the daemon's decisions (`me.can`, `endOffer`, `sharing`, a member's
/// `fixed`). Pond code in SqueakMacCore and the Pond views compare no role and no `local` flag to decide what is offered. A
/// comparison that only picks words to draw is listed here with its reason; a new one fails until it is classified.
@Suite struct PondDecisionScanTests {
    /// "File.swift: text of the line" -> why it is display, not a decision.
    static let allowed: [String: String] = [
        "PondModels.swift: self.endOffer = endOffer ?? (role == .owner ? .placeholderOwner : .placeholder)":
            "the default of a hand-built row (tests); the daemon always sends the real offer",
        "ThreadGlance.swift: let word = role == .owner ? \"Owner\" : role == .tookPart ? \"Took part\" : \"Watching\"":
            "a person's part in one thread (ThreadRole), drawn as a word; not a Pond role",
    ]

    private static let banned = [
        #"(myRole|[rR]ole)\s*[!=]=\s*\.(owner|viewer|member)\b"#,
        #"\.(myRole|role)\s*[!=]=\s*\."#,
        #"(^|[^A-Za-z0-9_])(pond|p|\$0)\.local\b"#,
    ]

    private func scan(_ dirs: [String]) throws -> (hits: [String], scanned: Int, used: Set<String>) {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        var hits: [String] = [], scanned = 0
        var used = Set<String>()
        for dir in dirs {
            let files = try #require(FileManager.default.enumerator(at: sources.appendingPathComponent(dir), includingPropertiesForKeys: nil))
            for case let url as URL in files where url.pathExtension == "swift" {
                scanned += 1
                for (i, line) in try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n").enumerated() {
                    let code = line.components(separatedBy: "//").first ?? line
                    guard Self.banned.contains(where: { code.range(of: $0, options: .regularExpression) != nil }) else { continue }
                    let key = "\(url.lastPathComponent): \(code.trimmingCharacters(in: .whitespaces))"
                    if Self.allowed[key] != nil { used.insert(key) } else { hits.append("\(url.lastPathComponent):\(i + 1) \(code.trimmingCharacters(in: .whitespaces))") }
                }
            }
        }
        return (hits, scanned, used)
    }

    @Test func pondCodeComparesNoRoleAndNoLocalFlag() throws {
        let r = try scan(["SqueakMacCore/Ponds", "SqueakMac/Ponds"])
        #expect(r.scanned > 40)
        #expect(r.hits.isEmpty, "decide through `can`, `endOffer`, `sharingState` or the member's `fixed`, or list it in `allowed`: \(r.hits)")
        #expect(r.used == Set(Self.allowed.keys), "an allowlist entry matches no line any more: remove it")
    }

    /// What was a role check now reads the daemon's words: the end offer (own Pond versus someone else's) and the member's `fixed`.
    @Test func decisionsReadTheDaemonsFields() throws {
        let mine = PondSummary(id: "a", name: "A", memberCount: 3, endOffer: PondEndOffer(primary: .delete, words: PondEndWords(menu: "", title: "", message: "", button: "")))
        let theirs = PondSummary(id: "b", name: "B", endOffer: .placeholder)
        // The role no longer decides: a row whose offer says Leave is someone else's whatever its role reads.
        var lying = theirs; lying.role = .owner
        #expect(PondSharing.isSharedOut(mine) && !PondSharing.isSharedWithMe(mine))
        #expect(PondSharing.isSharedWithMe(lying) && !PondSharing.isSharedOut(lying))
        #expect(PondChrome(access: .owner, ownerName: nil, pond: mine, detail: nil).ownsPond)
        #expect(!PondChrome(access: .owner, ownerName: nil, pond: lying, detail: nil).ownsPond)
        let rows = try JSONDecoder().decode([FlockMember].self, from: Data(#"[{"id":"o","role":"owner","fixed":true},{"id":"m","role":"member"}]"#.utf8))
        #expect(rows.map(\.fixed) == [true, false])
        #expect(PondMembers.rolesToChangeTo(rows[0], can: .daemon(.owner)).isEmpty)
        #expect(PondMembers.rolesToChangeTo(rows[1], can: .daemon(.owner)) == [.viewer])
    }

    /// The scan finds what it is meant to: a role comparison, a `local` read.
    @Test func theScanPatternsMatch() {
        for line in ["if f.role == .owner && x", "pond.role != .owner", "guard !pond.local else", "filter { !$0.local }", "m.myRole == .viewer"] {
            #expect(Self.banned.contains { line.range(of: $0, options: .regularExpression) != nil }, "\(line)")
        }
        for line in ["row.local?.stringValue", "let owner = role.word", "pond.sharingState != .local"] {
            #expect(!Self.banned.contains { line.range(of: $0, options: .regularExpression) != nil }, "\(line)")
        }
    }
}

/// #862: the daemon makes the one start decision (`start` on each Pond row). The Mac keeps no copy of it.
@Suite struct StartDecisionScanTests {
    private func sources(_ sub: String) throws -> [(name: String, text: String)] {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        let files = try #require(FileManager.default.enumerator(at: root.appendingPathComponent(sub), includingPropertiesForKeys: nil))
        return try files.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }.map { ($0.lastPathComponent, try String(contentsOf: $0, encoding: .utf8)) }
    }

    @Test func noMacSideStartFallbackOrRecomputation() throws {
        let all = try sources("SqueakMacCore") + sources("SqueakMac")
        #expect(all.count > 50)
        for f in all {
            #expect(!f.text.contains("derived(canStartHere"), Comment(rawValue: "\(f.name) re-derives the start answer"))
            #expect(!f.text.contains("var startAnswer: PondStartAnswer {"), Comment(rawValue: "\(f.name) falls back for a row with no start"))
        }
        let chrome = try #require(all.first { $0.name == "PondChrome.swift" }).text
        let startBody = try #require(chrome.components(separatedBy: "public var start: Start {").last?.components(separatedBy: "public var composer").first)
        for banned in ["isRemote", "canStart", "canStartHere", "allows(.startDuck)", ".access", "access =="] {
            #expect(!startBody.contains(banned), Comment(rawValue: "PondChrome.start reads \(banned)"))
        }
    }
}
