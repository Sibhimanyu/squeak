import XCTest
@testable import SqueakMacCore

final class CanvasBundleTests: XCTestCase {
    // MARK: Remote canvases

    private func bundle(artboards: [[String: Any]]? = nil, html: [String: String]? = nil, assets: [String: String] = [:]) -> Data {
        let boards = artboards ?? [["id": "title", "name": "Title", "width": 1920, "height": 1080, "background": "#ffffff"]]
        let root: [String: Any] = [
            "format": CanvasBundle.format, "version": 1,
            "canvas": ["version": 1, "title": "Pitch", "artboards": boards],
            "artboards": html ?? ["title": "<p>hi</p>"], "assets": assets,
        ]
        return try! JSONSerialization.data(withJSONObject: root)
    }

    private func temp() -> URL {
        let u = FileManager.default.temporaryDirectory.appending(path: "canvas-bundle-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: u) }
        return u
    }

    func testUnpacksABundleIntoAFolderTheViewerCanRead() throws {
        let png = Data([1, 2, 3]).base64EncodedString()
        let dest = temp().appending(path: "pitch.canvas")
        let d = try CanvasBundle.unpack(bundle(assets: ["a.png": png, "sub/b.png": png]), into: dest)
        XCTAssertEqual(d.title, "Pitch")
        XCTAssertEqual(d.artboards.map(\.id), ["title"])
        XCTAssertEqual(d.artboards[0].file, dest.standardizedFileURL.appending(path: "artboards/title.html").path)
        XCTAssertEqual(try String(contentsOfFile: d.artboards[0].file, encoding: .utf8), "<p>hi</p>")
        XCTAssertEqual(try Data(contentsOf: dest.appending(path: "assets/sub/b.png")), Data([1, 2, 3]))
        XCTAssertTrue(FileManager.default.fileExists(atPath: dest.appending(path: "canvas.json").path))
        // Unpacking again replaces what was there.
        _ = try CanvasBundle.unpack(bundle(html: ["title": "<p>new</p>"]), into: dest)
        XCTAssertEqual(try String(contentsOf: dest.appending(path: "artboards/title.html"), encoding: .utf8), "<p>new</p>")
        XCTAssertFalse(FileManager.default.fileExists(atPath: dest.appending(path: "assets/a.png").path))
    }

    func testRefusesBundlesThatReachOutOfTheFolder() {
        let png = Data([1]).base64EncodedString()
        let dest = temp().appending(path: "x.canvas")
        for assets in [["../evil.png": png], ["/etc/x.png": png], ["a/../../b.png": png], [".hidden": png], ["a//b.png": png], ["a/b/c/d/e.png": png]] {
            XCTAssertThrowsError(try CanvasBundle.unpack(bundle(assets: assets), into: dest), "\(assets.keys)") { XCTAssertEqual($0 as? CanvasBundleError, .unsafe) }
        }
        for id in ["../x", "A", "a/b", "", "a.b"] {
            XCTAssertThrowsError(try CanvasBundle.unpack(bundle(artboards: [["id": id, "name": "n", "width": 100, "height": 100]], html: [id: "x"]), into: dest)) {
                XCTAssertEqual($0 as? CanvasBundleError, .unsafe)
            }
        }
        XCTAssertThrowsError(try CanvasBundle.unpack(bundle(artboards: [["id": "a", "name": "n", "width": 5, "height": 100]], html: ["a": "x"]), into: dest))
        XCTAssertThrowsError(try CanvasBundle.unpack(bundle(artboards: [["id": "a", "name": "n", "width": 100, "height": 100], ["id": "a", "name": "n", "width": 100, "height": 100]], html: ["a": "x"]), into: dest))
        XCTAssertThrowsError(try CanvasBundle.unpack(Data("{}".utf8), into: dest)) { XCTAssertEqual($0 as? CanvasBundleError, .notABundle) }
        XCTAssertThrowsError(try CanvasBundle.unpack(Data("nope".utf8), into: dest)) { XCTAssertEqual($0 as? CanvasBundleError, .notABundle) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: dest.deletingLastPathComponent().appending(path: "evil.png").path))
    }

    func testBundleFoldersAreStablePerFileAndEndInCanvas() {
        let t = URL(fileURLWithPath: "/tmp/t")
        let a = CanvasBundle.folder(forBundle: "/cache/p/launch.canvasbundle", temp: t)
        XCTAssertEqual(a, CanvasBundle.folder(forBundle: "/cache/p/launch.canvasbundle", temp: t))
        XCTAssertNotEqual(a, CanvasBundle.folder(forBundle: "/cache/q/launch.canvasbundle", temp: t))
        XCTAssertEqual(a.lastPathComponent, "launch.canvas")
        XCTAssertTrue(a.path.hasPrefix("/tmp/t/SqueakRemoteCanvas/"))
        XCTAssertTrue(CanvasBundle.isSafeID("slide-2")); XCTAssertFalse(CanvasBundle.isSafeID("Slide"))
    }
}
