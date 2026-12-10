import Foundation
import XCTest
@testable import SqueakCore

final class SendUnlockTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_000_000)


    func testABriefTripAwayKeepsItUnlocked() {
        var unlock = SendUnlock()
        unlock.authenticated()
        unlock.backgrounded(at: t0)
        unlock.foregrounded(at: t0.addingTimeInterval(SendUnlock.away - 1))
        XCTAssertFalse(unlock.needsAuthentication)
    }

    func testLongerAwayAsksAgain() {
        var unlock = SendUnlock()
        unlock.authenticated()
        unlock.backgrounded(at: t0)
        unlock.foregrounded(at: t0.addingTimeInterval(SendUnlock.away + 1))
        XCTAssertTrue(unlock.needsAuthentication)
    }

}
