import Foundation
import Testing

/// The one scan left for opening a Duck (the sequence itself is `DuckOpenerTests`): the rows that list Ducks never select a chat
/// directly, they go through `AppModel.openDuck` (SqueakMac wiring, which only a source scan can see).
@Suite("A Duck opens one way: source scan")
struct DuckOpenScanTests {
    private static let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../Sources").standardized

    @Test func theRowsThatListDucksNeverSelectAChatDirectly() throws {
        for file in ["SqueakMac/WorkbenchSidebar.swift", "SqueakMac/StreamSidebarRows.swift", "SqueakMac/Ponds/PondDashboard.swift"] {
            let s = try String(contentsOf: Self.sources.appendingPathComponent(file), encoding: .utf8)
            #expect(!s.contains("model.select("), "\(file) selects a chat directly")
        }
    }
}
