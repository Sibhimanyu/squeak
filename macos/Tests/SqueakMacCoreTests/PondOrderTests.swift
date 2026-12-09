import Testing

@testable import SqueakMacCore

@Suite struct PondOrderTests {
    @Test func recentKeepsTheCallersOrder() {
        let s = PondOrderState(mode: .recent, order: ["c", "b", "a"])
        #expect(PondOrder.apply(keys: ["a", "b", "c"], state: s) == ["a", "b", "c"])
    }

    @Test func manualListsSavedFirstAndNewPondsOnTopNewestFirst() {
        let s = PondOrderState(mode: .manual, order: ["c", "gone", "a", "c"])
        #expect(PondOrder.apply(keys: ["n2", "a", "n1", "b", "c"], state: s) == ["n2", "n1", "b", "c", "a"])
    }

    @Test func hiddenAndLabelFilteringStillApplyAfterOrdering() {
        let s = PondOrderState(mode: .manual, order: ["c", "b", "a"])
        let names = PondOrder.apply(keys: ["a", "b", "c"], state: s)
        let entries = names.map { PondFilter.Entry(name: $0, hidden: $0 == "b", labels: $0 == "c" ? [] : ["x"]) }
        #expect(PondFilter.apply(entries, label: nil, showHidden: false).names == ["c", "a"])
        #expect(PondFilter.apply(entries, label: "x", showHidden: true).names == ["b", "a"])
    }

}

@Suite struct PondDropTests {
    private let all = ["a", "b", "c"]

    @Test func moveBeforeSwitchesToManual() {
        let s = PondOrder.dropped(state: PondOrderState(), all: all, shown: all, moving: "c", before: "a")
        #expect(s == PondOrderState(mode: .manual, order: ["c", "a", "b"]))
    }
}
