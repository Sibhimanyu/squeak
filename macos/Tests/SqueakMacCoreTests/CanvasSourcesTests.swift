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

}
