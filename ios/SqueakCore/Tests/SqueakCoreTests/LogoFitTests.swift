import XCTest
@testable import SqueakCore

final class LogoFitTests: XCTestCase {
    private func image(_ w: Int, _ h: Int, ground: [UInt8], _ paint: (Int, Int) -> [UInt8]?) -> [UInt8] {
        var out: [UInt8] = []
        for y in 0..<h { for x in 0..<w { out += paint(x, y) ?? ground } }
        return out
    }
    private let clear: [UInt8] = [0, 0, 0, 0]
    private let white: [UInt8] = [255, 255, 255, 255]
    private let black: [UInt8] = [0, 0, 0, 255]

    func testFullBleedGlyphOnTransparentShrinks() {
        let px = image(64, 64, ground: clear) { x, y in (x < 6 && y < 6) || (x >= 58 && y >= 58) ? white : nil }
        let fit = LogoFit.compute(rgba: px, width: 64, height: 64)
        XCTAssertNil(fit.background)
        XCTAssertEqual(Double(fit.scale), 0.64, accuracy: 0.02)
    }



    func testOpaqueGroundNoiseIsNotArtwork() {
        let px = image(64, 64, ground: [200, 30, 30, 255]) { x, y in (x + y) % 2 == 0 ? [205, 28, 33, 255] : nil }
        XCTAssertEqual(LogoFit.compute(rgba: px, width: 64, height: 64).scale, 1)
    }



}
