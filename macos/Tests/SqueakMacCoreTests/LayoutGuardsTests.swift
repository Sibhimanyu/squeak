import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct LayoutGuardsTests {

    @Test func liveAppendIsOneOrTwoRowsAtTheEnd() {
        let old = RowsToken(ids: ["a", "b"])
        #expect(RowsToken.isLiveAppend(old: old, new: RowsToken(ids: ["a", "b", "c"])))
        #expect(!RowsToken.isLiveAppend(old: old, new: RowsToken(ids: ["a", "b", "c", "d", "e"])))
        #expect(!RowsToken.isLiveAppend(old: old, new: RowsToken(ids: ["z", "a", "b"])))
        #expect(!RowsToken.isLiveAppend(old: RowsToken(ids: []), new: old))
    }

    @Test func publishOnlyWhenChanged() {
        var v = [1, 2]
        #expect(!publishIfChanged(&v, [1, 2]))
        #expect(publishIfChanged(&v, [1, 2, 3]))
        #expect(v == [1, 2, 3])
    }

}
