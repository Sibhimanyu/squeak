import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct FullScreenLightsTests {
    let t0 = Date(timeIntervalSince1970: 1000)

    @Test func revealsAtTopBandOnly() {
        var r = FullScreenReveal()
        let v1 = r.update(now: t0, fromTop: 30, menuBarHeight: 24, overControls: false)
        #expect(v1 == false)
        let v2 = r.update(now: t0, fromTop: 24, menuBarHeight: 24, overControls: false)
        #expect(v2 == false)
        let v3 = r.update(now: t0, fromTop: 3, menuBarHeight: 24, overControls: false)
        #expect(v3 == true)
    }

    @Test func hidesSixTenthsAfterLeaving() {
        var r = FullScreenReveal()
        r.update(now: t0, fromTop: 0, menuBarHeight: 24, overControls: false)
        let v7 = r.update(now: t0 + 0.3, fromTop: 200, menuBarHeight: 24, overControls: false)
        #expect(v7)   // first look outside
        let v8 = r.update(now: t0 + 0.5, fromTop: 200, menuBarHeight: 24, overControls: false)
        #expect(v8)
        let v9 = r.update(now: t0 + 0.7, fromTop: 200, menuBarHeight: 24, overControls: false)
        #expect(v9 == false)
    }

}

@Suite struct FullScreenLightsLayoutTests {

}

@Suite struct FullScreenStripTests {
}

@Suite struct FullScreenPushedRowTests {
    let t = Date(timeIntervalSince1970: 1000)

}

@Suite struct FullScreenPollGateTests {
}
