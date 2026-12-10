import CoreGraphics
import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct ArtifactCanvasTests {
    @Test func illustratorStubTextIsRecognised() {
        let stub = "This is an Adobe\u{00AE} Illustrator\u{00AE} File that was saved\nwithout  PDF Content. To Place or open this file in other applications, it should be re-saved"
        #expect(IllustratorStub.isStub(pageText: stub))
        #expect(!IllustratorStub.isStub(pageText: "Quarterly report"))
        #expect(!IllustratorStub.isStub(pageText: nil) && !IllustratorStub.isStub(pageText: ""))
    }

    @Test func renderCacheKeyFollowsPathAndMtime() {
        let t = Date(timeIntervalSince1970: 1_700_000_000)
        let k = ArtifactRenderCache.key(path: "/a/b.ai", modified: t)
        #expect(k.count == 16)
        #expect(k == ArtifactRenderCache.key(path: "/a/b.ai", modified: t))
        #expect(k != ArtifactRenderCache.key(path: "/a/c.ai", modified: t))
        #expect(k != ArtifactRenderCache.key(path: "/a/b.ai", modified: t.addingTimeInterval(1)))
        let f = ArtifactRenderCache.folder(support: URL(fileURLWithPath: "/s"), path: "/a/b.ai", modified: t)
        #expect(f.path == "/s/artifact-render/\(k)")
    }

    @Test func scriptEscapesPathsAndNamesParse() {
        let s = ArtifactRenderCache.script(file: "/x/it's \"a\".ai", out: "/o")
        #expect(s.contains("new File(\"/x/it's \\\"a\\\".ai\")"))
        #expect(s.contains("new Folder(\"/o\")"))
        #expect(s.contains("DONOTSAVECHANGES"))
        #expect(s.contains("try {"))
        #expect(s.contains("} catch (e) {"))
        #expect(s.contains("names.json"))
        #expect(ArtifactRenderCache.names(from: Data("[\"A\",\"B\"]".utf8)) == ["A", "B"])
        #expect(ArtifactRenderCache.names(from: Data("nope".utf8)) == nil)
    }

    @Test func parseScriptResultDistinguishesOkAndError() {
        #expect(ArtifactRenderCache.parseResult("ok:3") == .ok(artboards: 3))
        #expect(ArtifactRenderCache.parseResult("ok:0") == .ok(artboards: 0))
        #expect(ArtifactRenderCache.parseResult("ok:42\n") == .ok(artboards: 42))
        #expect(ArtifactRenderCache.parseResult("ok") == .ok(artboards: 1))
        #expect(ArtifactRenderCache.parseResult("error: File not found line 7") == .error("File not found line 7"))
        #expect(ArtifactRenderCache.parseResult("error: ") == .error("Unknown Illustrator error."))
        #expect(ArtifactRenderCache.parseResult("Adobe Illustrator got an error: missing (1252)") == .error("Adobe Illustrator got an error: missing (1252)"))
        #expect(ArtifactRenderCache.parseResult("") == nil)
        #expect(ArtifactRenderCache.parseResult("  \n\t ") == nil)
    }

    // MARK: Document size (replaces CanvasViewport tests)

    // MARK: Layout

}

@Suite struct IllustratorAutoTests {
    @Test func rendersByItselfOnlyWhenIllustratorIsOpenAndNothingIsRunning() {
        #expect(IllustratorAuto.shouldRender(appRunning: true, idle: true))
        #expect(!IllustratorAuto.shouldRender(appRunning: false, idle: true))
        #expect(!IllustratorAuto.shouldRender(appRunning: true, idle: false))
    }
}
