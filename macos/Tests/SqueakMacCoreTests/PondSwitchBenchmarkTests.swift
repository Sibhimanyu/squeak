import Foundation
import Testing
@testable import SqueakMacCore

/// What the Room's body re-derives every time it is evaluated (a page switch re-evaluated it): the fold of the whole feed into
/// rows, and the Dashboard's Latest lines. Windowless; run with `SQUEAK_BENCH=1` to print the numbers.
struct PondSwitchBenchmarkTests {
    static func feed(posts count: Int) -> RoomFeed {
        let names = ["Asha", "Ravi", "Mei", "Tomas"]
        let posts = (1...count).map { i in
            RoomPost(seq: i, id: "p\(i)", author: RoomAuthor(kind: .person, id: names[i % 4].lowercased(), name: names[i % 4]), kind: .message, level: .room,
                     text: "Message \(i): the **migration** is done, see `Sources/File\(i).swift` and the notes below.\n- one\n- two", attachments: [], at: Int64(i) * 60_000)
        }
        var f = RoomFeed()
        _ = f.apply(page: RoomPage(posts: posts, latestSeq: count, postThreads: true), pageSize: count)
        return f
    }

    static func ms(_ f: () -> Void, runs: Int = 20) -> Double {
        let clock = ContinuousClock()
        let d = clock.measure { for _ in 0..<runs { f() } }
        return (Double(d.components.attoseconds) / 1e15 + Double(d.components.seconds) * 1000) / Double(runs)
    }

    @Test func timeTheRoomFoldAndTheLatestLines() {
        for n in [100, 400] {
            let feed = Self.feed(posts: n)
            let fold = Self.ms { _ = RoomFold.fold(RoomMessages.build(feed: feed, owner: "Asha", mentionNames: ["Asha"])) }
            let latest = Self.ms { _ = PondLatest.build(feed.rows.map(\.post)) }
            if ProcessInfo.processInfo.environment["SQUEAK_BENCH"] != nil {
                print("BENCH posts=\(n) room build+fold \(String(format: "%.3f", fold))ms · latest \(String(format: "%.3f", latest))ms")
            }
            #expect(fold < 500)
        }
    }

    // MARK: Identity and observation of the two pages (source scans: the view layer has no windowless harness)

    static func source(_ file: String) throws -> [(Int, String)] {
        CentreSurfaceScanTests.code(try String(contentsOf: CentreSurfaceScanTests.root.appendingPathComponent(file), encoding: .utf8))
    }

    /// Switching pages re-folded the whole feed because `PondRoomView.body` read the Pond's page (`shown`, in `RoomReadTick` and an
    /// `onChange`). Only `RoomShownProbe`'s own body may draw from the page; the Room's actions may read it live.
    @Test func theRoomsBodyDoesNotReadThePondsPage() throws {
        let lines = try Self.source("PondRoomView.swift")
        let reads = lines.filter { $0.1.contains("PondCentreStore.shared.page(of") }.map(\.1)
        #expect(reads.count == 2, "only the probe's body and the live `shown` accessor read the page: \(reads)")
        #expect(lines.filter { $0.1.contains(".onChange(of: shown)") }.count == 1, "the probe's own onChange is the only one")
        #expect(!lines.contains { $0.1.contains("RoomReadTick(") && $0.1.contains("reading: reading") })
        #expect(lines.contains { $0.1.hasPrefix("struct RoomShownProbe") })
    }

    /// Both pages stay mounted with a stable identity across switches: no branch on the page decides which one is built.
    @Test func bothPagesAreAlwaysBuiltWithAStableIdentity() throws {
        let lines = try Self.source("Ponds/PondFlowViews.swift").map(\.1)
        let start = try #require(lines.firstIndex { $0.hasPrefix("struct PondSpace<") })
        let end = try #require(lines[start...].firstIndex { $0.hasPrefix("private func update(") })
        let space = Array(lines[start..<end])
        #expect(space.contains { $0.hasPrefix("dashboard()") })
        #expect(space.contains { $0.hasPrefix("PondRoomView(") && $0.contains(".id(key)") })
        #expect(!space.contains { $0.hasPrefix("if ") || $0.hasPrefix("switch ") || $0.contains("AnyView") || $0.contains(".transition(") })
    }
}
