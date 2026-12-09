import XCTest
@testable import SqueakMacCore

final class CanvasSnapshotsTests: XCTestCase {
    private func board(_ id: String, at: Int64 = 1, w: Double = 100, h: Double = 50, bg: String? = nil) -> CanvasArtboardInfo {
        CanvasArtboardInfo(id: id, name: id, width: w, height: h, background: bg, file: "/c/\(id).html", modifiedAt: at)
    }
    private func key(_ b: CanvasArtboardInfo, assets: Int64 = 1, path: String = "/p/a.canvas", scale: Int = 2) -> CanvasSnapshotKey {
        CanvasSnapshotKey(canvasPath: path, board: b, assetsModifiedAt: assets, scale: scale)
    }

    func testKeyChangesWithEverythingThatChangesThePicture() {
        let base = key(board("a")).fileName
        XCTAssertEqual(base, key(board("a")).fileName)
        XCTAssertNotEqual(base, key(board("a", at: 2)).fileName)
        XCTAssertNotEqual(base, key(board("a"), assets: 2).fileName)
        XCTAssertNotEqual(base, key(board("a", w: 101)).fileName)
        XCTAssertNotEqual(base, key(board("a", bg: "#fff")).fileName)
        XCTAssertNotEqual(base, key(board("a"), scale: 1).fileName)
        XCTAssertNotEqual(base, key(board("a"), path: "/p/b.canvas").fileName)
        XCTAssertNotEqual(key(board("a")).boardPrefix, key(board("b")).boardPrefix)
        XCTAssertEqual(key(board("a")).boardPrefix, key(board("a", at: 9)).boardPrefix)
        XCTAssertTrue(base.hasPrefix(key(board("a")).boardPrefix))
        XCTAssertEqual(key(board("a", w: 100, h: 50)).pixelBytes, 200 * 100 * 4)
    }

    func testLRUEvictsOldestAndHonoursTouch() {
        var lru = CostLRU<String>(capacity: 100)
        XCTAssertEqual(lru.insert("a", cost: 40), [])
        XCTAssertEqual(lru.insert("b", cost: 40), [])
        XCTAssertTrue(lru.touch("a"))
        XCTAssertEqual(lru.insert("c", cost: 40), ["b"])
        XCTAssertEqual(lru.keys, ["a", "c"])
        XCTAssertEqual(lru.total, 80)
        XCTAssertFalse(lru.touch("zzz"))
    }

    func testDiskVictimsOldestFirstAndSuperseded() {
        let now = Date()
        let files = [
            CanvasDiskCache.File(name: "new", bytes: 50, modified: now),
            CanvasDiskCache.File(name: "old", bytes: 50, modified: now.addingTimeInterval(-100)),
            CanvasDiskCache.File(name: "mid", bytes: 50, modified: now.addingTimeInterval(-50)),
        ]
        XCTAssertEqual(CanvasDiskCache.victims(files, capacity: 100), ["old"])
        XCTAssertEqual(CanvasDiskCache.victims(files, capacity: 60), ["old", "mid"])
        XCTAssertEqual(CanvasDiskCache.victims(files, capacity: 500), [])
        let k = key(board("a")), older = key(board("a", at: 0)), other = key(board("b"))
        XCTAssertEqual(CanvasDiskCache.superseded([k.fileName, older.fileName, other.fileName], by: k), [older.fileName])
    }
}
