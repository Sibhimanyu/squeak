import Foundation
import Testing
@testable import SqueakMacCore

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    var value: Int { lock.withLock { n } }
    func bump() { lock.withLock { n += 1 } }
}

private func waitFor(_ timeout: TimeInterval = 3, _ condition: () async -> Bool) async -> Bool {
    let end = Date().addingTimeInterval(timeout)
    while Date() < end {
        if await condition() { return true }
        try? await Task.sleep(for: .milliseconds(20))
    }
    return await condition()
}

@Suite("FileChangeWatcher and Broker.nudge")
struct FileChangeWatcherTests {
    func tempFile() throws -> String {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("squeak-watch-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let path = dir.appendingPathComponent("conductor.db-wal").path
        FileManager.default.createFile(atPath: path, contents: Data("x".utf8))
        return path
    }

    func append(_ path: String) throws {
        let h = try FileHandle(forWritingTo: URL(fileURLWithPath: path))
        try h.seekToEnd()
        try h.write(contentsOf: Data("more".utf8))
        try h.close()
    }

    @Test func firesWhenTheFileIsWritten() async throws {
        let path = try tempFile()
        let hits = Counter()
        let w = FileChangeWatcher(paths: [path]) { hits.bump() }
        w.start()
        #expect(await waitFor { w.armedCount == 1 })
        let before = hits.value
        try append(path)
        #expect(await waitFor { hits.value > before })
        w.stop()
    }

    @Test func picksUpAReplacedFileAndAFileThatAppearsLater() async throws {
        let path = try tempFile()
        let hits = Counter()
        let w = FileChangeWatcher(paths: [path], rearmEvery: 0.1) { hits.bump() }
        w.start()
        #expect(await waitFor { w.armedCount == 1 })
        try FileManager.default.removeItem(atPath: path)
        #expect(await waitFor { w.armedCount == 0 })
        FileManager.default.createFile(atPath: path, contents: Data("y".utf8))
        #expect(await waitFor { w.armedCount == 1 })
        let before = hits.value
        try append(path)
        #expect(await waitFor { hits.value > before })
        w.stop()
    }

    /// A debounce wait the test releases itself: no wall-clock decides when a nudge's refresh runs.
    private final class Gate: @unchecked Sendable {
        private let lock = NSLock()
        private var permits = 0
        private var waiting: [CheckedContinuation<Void, Never>] = []
        private var entered = 0
        var enteredCount: Int { lock.withLock { entered } }

        func sleep(_ duration: Duration) async {
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                let now: Bool = lock.withLock {
                    entered += 1
                    if permits > 0 { permits -= 1; return true }
                    waiting.append(c)
                    return false
                }
                if now { c.resume() }
            }
        }

        func release() {
            let c: CheckedContinuation<Void, Never>? = lock.withLock {
                if waiting.isEmpty { permits += 1; return nil }
                return waiting.removeFirst()
            }
            c?.resume()
        }
    }

    @Test func nudgeCoalescesABurstIntoOneRefresh() async throws {
        let a = FakeAdapter(sessions: [makeSession("c1")])
        let gate = Gate()
        let broker = Broker(adapters: [a], clock: FakeClock(), nudgeSleep: { await gate.sleep($0) })
        for _ in 0..<5 { await broker.nudge() }
        // The burst is held in one debounce wait: nothing has refreshed, and only one wait was started.
        #expect(await waitFor(20) { gate.enteredCount == 1 })
        #expect(await a.discoverCount == 0)
        gate.release()
        #expect(await waitFor(20) { await a.discoverCount == 1 })
        // Five nudges made one wait and one refresh; a later nudge starts a second.
        #expect(gate.enteredCount == 1)
        await broker.nudge()
        #expect(await waitFor(20) { gate.enteredCount == 2 })
        #expect(await a.discoverCount == 1)
        gate.release()
        #expect(await waitFor(20) { await a.discoverCount == 2 })
        await broker.stop()
    }
}
