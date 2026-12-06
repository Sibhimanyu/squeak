import Foundation
import Testing

@testable import SqueakMacCore

@Suite("PerfSignpost", .serialized)
struct PerfSignpostTests {
    @Test func endWithNothingRunningDoesNothing() {
        #expect(PerfSignpost.end(.dashboardOpen) == nil)
        #expect(!PerfSignpost.isRunning(.dashboardOpen))
    }

    @Test func anIntervalReportsItsMillisecondsOnceAndEnds() {
        PerfSignpost.begin(.pondSwitch)
        #expect(PerfSignpost.isRunning(.pondSwitch))
        let ms = PerfSignpost.end(.pondSwitch)
        #expect((ms ?? -1) >= 0)
        #expect(PerfSignpost.end(.pondSwitch) == nil)
    }

    @Test func aNewBeginReplacesAnUnfinishedOne() {
        PerfSignpost.begin(.chatFirstPaint)
        PerfSignpost.begin(.chatFirstPaint)
        #expect(PerfSignpost.end(.chatFirstPaint) != nil)
        #expect(PerfSignpost.end(.chatFirstPaint) == nil)
    }

    @Test func aBurstOfPulsesIsOneIntervalThatEndsWhenTheyStop() async throws {
        for _ in 0..<5 { PerfSignpost.pulse(.roomScroll, idle: .milliseconds(60)) }
        #expect(PerfSignpost.isRunning(.roomScroll))
        for _ in 0..<100 where PerfSignpost.isRunning(.roomScroll) { try await Task.sleep(for: .milliseconds(20)) }
        #expect(!PerfSignpost.isRunning(.roomScroll))
    }
}
