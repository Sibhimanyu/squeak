import Testing
@testable import SqueakMacCore

@Suite struct PondFilterTests {
    let all = [
        PondFilter.Entry(name: "newest", labels: ["work"]),
        PondFilter.Entry(name: "quiet", hidden: true, labels: ["Work", "oss"]),
        PondFilter.Entry(name: "mid", labels: ["oss"]),
        PondFilter.Entry(name: "oldest", hidden: true),
    ]

    @Test func hiddenLeaveTheListAndAreCounted() {
        let r = PondFilter.apply(all, label: nil, showHidden: false)
        #expect(r.names == ["newest", "mid"])
        #expect(r.hiddenCount == 2)
    }

    @Test func labelNarrowsCaseInsensitivelyAndCountsOnlyItsHidden() {
        let r = PondFilter.apply(all, label: "work", showHidden: false)
        #expect(r.names == ["newest"])
        #expect(r.hiddenCount == 1)
        #expect(PondFilter.apply(all, label: "WORK", showHidden: true).names == ["newest", "quiet"])
        #expect(PondFilter.apply(all, label: "nothing", showHidden: true).names.isEmpty)
    }

}

@Suite struct PondColoursTests {
}
