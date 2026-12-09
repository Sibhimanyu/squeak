import Testing
@testable import SqueakMacCore

@Suite struct ContextPopoverTests {

    @Test func workingDisablesCompactWithAReason() {
        let p = ContextFormat.Popover.make(tokens: 190_000, limit: 200_000, percent: nil, canCompact: true, working: true)
        #expect(p.compact == .disabled(ContextFormat.Popover.workingReason))
        #expect(p.level == .danger)
    }

    @Test func nonNativeChatsOfferNoCompact() {
        let p = ContextFormat.Popover.make(tokens: nil, limit: nil, percent: 42, canCompact: false, working: false)
        #expect(p.compact == nil)
        #expect(p.usage == nil && p.windowLine == nil)
        #expect(p.percentText == "42.0%")
    }

}
