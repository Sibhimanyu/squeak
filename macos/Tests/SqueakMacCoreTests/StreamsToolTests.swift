import Foundation
import Testing
@testable import SqueakMacCore

/// The Streams tool on the right toolbar (mock stream-page 09): second on the rail, Main first, then Active, then the Finished
/// fold; a row goes to the Stream's page; Expand opens the current Stream's page, else Main's.
@Suite struct StreamsToolTests {
    private let streams = [
        PondStream(id: "main", branch: "main", isMain: true),
        PondStream(id: "f1", name: "fix-cors", phase: .finished),
        PondStream(id: "w1", name: "chat-first-errors", branch: "sibhi/chat-first-errors", duckList: [StreamDuckWire(id: "hazel", state: .working)]),
        PondStream(id: "f2", name: "old", phase: .finished),
        PondStream(id: "w2", name: "voice-call-retry"),
    ]

    @Test func theListIsMainThenActiveThenFinished() {
        let plan = StreamsToolPlan(streams)
        #expect(plan.main?.id == "main")
        #expect(plan.active.map(\.id) == ["w1", "w2"] && plan.finished.map(\.id) == ["f1", "f2"])
        #expect(plan.ordered.map(\.id) == ["main", "w1", "w2", "f1", "f2"])
        #expect(plan.activeCount == 2 && plan.status == "\u{00B7} 2 active" && plan.finishedTitle == "Finished \u{00B7} 2")
        #expect(PopoutStatus.line(.streams, count: plan.activeCount) == "\u{00B7} 2 active")
        // Main sits first even when the daemon sends it later.
        #expect(StreamsToolPlan(Array(streams.reversed())).ordered.first?.id == "main")
    }

    @Test func aRowRoutesToTheStreamsPage() throws {
        let row = try #require(StreamsToolPlan(streams).active.first)
        #expect(StreamsToolPlan.destination(row, pondId: "p") == .streamPage(pondId: "p", streamId: "w1"))
        let main = try #require(StreamsToolPlan(streams).main)
        #expect(StreamsToolPlan.destination(main, pondId: "p") == .streamPage(pondId: "p", streamId: "main"))
    }

    @Test func theCurrentStreamIsThePageShownElseTheDucksAndExpandFallsBackToMain() {
        #expect(StreamsToolPlan.current(streams, pageStreamId: "w2", duckId: "hazel") == "w2")
        #expect(StreamsToolPlan.current(streams, pageStreamId: nil, duckId: "hazel") == "w1")
        #expect(StreamsToolPlan.current(streams, pageStreamId: "gone", duckId: nil) == nil)
        #expect(StreamsToolPlan.expandTarget(streams, current: "w1") == "w1")
        #expect(StreamsToolPlan.expandTarget(streams, current: nil) == "main")
    }

    @Test func streamsIsSecondOnTheRailAndExpandsToAPageNotATool() {
        #expect(RailTool.shown.prefix(2) == [.changes, .streams])
        #expect(RailTool.streams.title == "Streams" && RailTool.streams.symbol == "arrow.triangle.branch" && !RailTool.streams.hasPreview)
        #expect(StageWork.tool(.streams).tabItem == nil)
        #expect(StageRailHighlight.isSelected(.streams, work: .stream(project: "p", id: "w1", name: "x"), stageUp: true))
    }
}
