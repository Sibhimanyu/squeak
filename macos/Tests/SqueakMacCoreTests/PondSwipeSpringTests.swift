import Foundation
import Testing

@testable import SqueakMacCore

@Suite("Pond swipe: spring, settle, switch indicator")
struct PondSwipeSpringTests {
    @Test func theSpringStartsAtTheFingersAndEndsOnThePage() {
        let s = SwipeSpring(from: 0.4, target: 1, velocity: 0)
        #expect(abs(s.position(at: 0) - 0.4) < 1e-9)
        #expect(abs(s.position(at: s.duration) - 1) < 0.001)
        #expect(s.duration > 0.1 && s.duration < 0.8)
    }

    @Test func criticalDampingNeverOvershootsAFlick() {
        let s = SwipeSpring(from: 0.2, target: 1, velocity: 6)
        var t = 0.0
        while t < 1 { #expect(s.position(at: t) <= 1 + 1e-9); t += 1.0 / 240 }
    }

}
