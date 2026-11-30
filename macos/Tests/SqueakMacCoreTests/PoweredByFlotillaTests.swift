import Foundation
import Testing
@testable import SqueakMacCore

// docs/specs/23-ui-polish.md item 3: Flotilla is named only by the powered-by mark, on shared-Pond surfaces only.
struct PoweredByFlotillaTests {
    private var repo: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    }

    private func swiftFiles() -> [(rel: String, text: String)] {
        let root = repo.appendingPathComponent("macos/Sources")
        var out: [(rel: String, text: String)] = []
        guard let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil) else { return out }
        for case let u as URL in walker where u.pathExtension == "swift" {
            out.append((u.path.replacingOccurrences(of: root.path + "/", with: ""), (try? String(contentsOf: u, encoding: .utf8)) ?? ""))
        }
        return out
    }

    @Test func theNestLineSaysOnWhoseMacAndNeverFlotilla() {
        #expect(PondPoweredBy.line(nest: "Asha\u{2019}s Mac") == "on Asha\u{2019}s Mac")
        #expect(PondPoweredBy.line(nest: "  Aarav-mac ") == "on Aarav-mac")
        #expect(PondPoweredBy.line(nest: "") == "on their Mac")
        #expect(PondPoweredBy.line(nest: nil) == "on their Mac")
    }

    @Test func theMarkWordsAndSite() {
        #expect(FlotillaMark.label == "Powered by Flotilla")
        #expect(FlotillaMark.site.absoluteString == "https://sibhimanyu.github.io/flotilla/")
    }

    @Test func noFlotillaSuffixRemains() {
        let files = swiftFiles()
        #expect(!files.isEmpty)
        for f in files {
            #expect(!f.text.contains("\\u{00B7} Flotilla"), "\(f.rel)")
            #expect(!f.text.contains("\u{00B7} Flotilla"), "\(f.rel)")
        }
    }

    @Test func theMarkIsUsedOnlyOnSharingPeopleAndInvite() {
        let users = swiftFiles().filter { $0.text.contains("PoweredByFlotilla(") }.map(\.rel).sorted()
        #expect(users == ["SqueakMac/Ponds/PondSettingsView.swift", "SqueakMac/Ponds/PondSheets.swift"])
    }

    @Test func theLogoIsTheSuppliedArtworkAndIsProvenanced() throws {
        let svg = try String(contentsOf: repo.appendingPathComponent("brand/logo/svg/flotilla-mark.svg"), encoding: .utf8)
        #expect(svg.contains("M184 39C245 46 346 75 429 112"))
        let note = try String(contentsOf: repo.appendingPathComponent("brand/logo/FLOTILLA-PROVENANCE.md"), encoding: .utf8)
        #expect(note.contains("5b0c2d50e5413bfa7f806ef1bfde4db6fd52ac31"))
    }
}
