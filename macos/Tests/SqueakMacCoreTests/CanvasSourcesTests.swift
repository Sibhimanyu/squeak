import XCTest
@testable import SqueakMacCore

final class CanvasSourcesTests: XCTestCase {
    func testLiveAcceptsOnlyLocalhost() {
        for ok in ["http://localhost:5173/", "https://127.0.0.1:3000/a?b=1", "http://[::1]:8080/", "http://LOCALHOST/"] {
            XCTAssertTrue(CanvasLive.accepts(ok), ok)
        }
        for bad in ["https://example.com/", "http://localhost.evil.com/", "http://user:pw@localhost/", "http://evil.com@localhost.x/",
                    "file:///etc/passwd", "ftp://localhost/", "javascript:alert(1)", "localhost:5173", "", "http://192.168.1.4:3000/",
                    "http://localhost/" + String(repeating: "a", count: 500)] {
            XCTAssertFalse(CanvasLive.accepts(bad), bad)
        }
    }

    func testLiveNavigationStaysLocal() {
        XCTAssertTrue(CanvasLive.allowsNavigation(to: URL(string: "http://localhost:5173/next")))
        XCTAssertTrue(CanvasLive.allowsNavigation(to: URL(string: "about:blank")))
        XCTAssertFalse(CanvasLive.allowsNavigation(to: URL(string: "https://example.com/")))
        XCTAssertFalse(CanvasLive.allowsNavigation(to: nil))
    }

    func testViewportNamedByWidth() {
        XCTAssertEqual(CanvasViewports.named(width: 1440).name, "Desktop")
        XCTAssertEqual(CanvasViewports.named(width: 1920).name, "Desktop")
        XCTAssertEqual(CanvasViewports.named(width: 820).name, "Tablet")
        XCTAssertEqual(CanvasViewports.named(width: 1000).name, "Tablet")
        XCTAssertEqual(CanvasViewports.named(width: 390).name, "Phone")
        XCTAssertEqual(CanvasViewports.named(width: 200).name, "Phone")
        XCTAssertEqual(CanvasViewports.caption(width: 820, height: 1180), "Tablet \u{00B7} 820 \u{00D7} 1180 viewport")
    }

    func testArtboardDecodesItsSource() throws {
        func board(_ source: String) throws -> CanvasArtboardInfo {
            let json = #"{"id":"a","name":"A","width":390,"height":844,"file":"/x/index.html","modifiedAt":1\#(source)}"#
            return try JSONDecoder().decode(CanvasArtboardInfo.self, from: Data(json.utf8))
        }
        XCTAssertEqual(try board("").source, .design)
        XCTAssertEqual(try board(#","source":{"type":"page","entry":"home.html"}"#).source, .page(entry: "home.html"))
        XCTAssertEqual(try board(#","source":{"type":"live","url":"http://localhost:5173/"}"#).source, .live(url: "http://localhost:5173/"))
        XCTAssertEqual(try board(#","source":{"type":"hologram"}"#).source, .design)
        XCTAssertEqual(try board(#","source":7"#).source, .design)
    }

    func testOnlyDesignsAreCached() {
        XCTAssertTrue(CanvasSource.design.isCacheable)
        XCTAssertFalse(CanvasSource.page(entry: "index.html").isCacheable)
        XCTAssertFalse(CanvasSource.live(url: "http://localhost/").isCacheable)
        XCTAssertFalse(CanvasSource.design.canReload)
    }
}
