import Foundation
import Testing
@testable import SqueakMacCore

// The route table is the one list of host routes the Mac calls (`NativeHostRoutes.swift`). These tests scan the sources that
// extend `NativeHostClient` so a new method cannot skip the table: every public method inside an `extension NativeHostClient`
// is listed exactly once, every table entry is in `all`, and no such file names a path or a method string of its own.

private let sources: URL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("Sources/SqueakMacCore")

/// Files that extend `NativeHostClient` and make no host request, so they hold no route. One reason each.
private let noRoute: [String: String] = [
    "Adapters/NativeChatSync.swift": "no route: it only wraps the injected lineSource with an idle timeout",
    "Adapters/NativeHostClient+ActionKeys.swift": "no route: it only keeps the idempotency key of a Room action across an uncertain retry",
]

/// The files of each family, relative to `Sources/SqueakMacCore`. The first nine are `NativeHostClient+<family>.swift`.
private let filesOf: [NativeRoute.Family: [String]] = [
    .sessions: ["Adapters/NativeHostClient+Sessions.swift", "Adapters/NativeSessionId.swift"], .ducks: ["Adapters/NativeHostClient+Ducks.swift"],
    .review: ["Adapters/NativeHostClient+Review.swift"], .queue: ["Adapters/NativeHostClient+Queue.swift"],
    .projects: ["Adapters/NativeHostClient+Projects.swift"], .workspaces: ["Adapters/NativeHostClient+Workspaces.swift"],
    .backlog: ["Adapters/NativeHostClient+Backlog.swift"], .memory: ["Adapters/NativeHostClient+Memory.swift"], .settings: ["Adapters/NativeHostClient+Settings.swift"],
    .events: ["Adapters/NativeHostClient+Events.swift"],
    .git: ["Adapters/NativeGit.swift", "Adapters/NativeDiskCleanup.swift"], .notebook: ["Adapters/NativeNotebook.swift"],
    .history: ["Adapters/NativeHistory.swift"], .search: ["Policy/ChatHistory.swift"],
    .ponds: ["Ponds/Canvases.swift", "Ponds/CanvasArtboardOps.swift", "Ponds/Artifacts.swift", "Ponds/HostPondChanges.swift", "Ponds/HostTasksView.swift", "Ponds/ShowRequests.swift", "Ponds/RepoEvents.swift"],
]

private func read(_ relative: String) throws -> String {
    try String(contentsOf: sources.appendingPathComponent(relative), encoding: .utf8)
}

private func familyFiles() throws -> [(name: String, text: String)] {
    try filesOf.values.flatMap { $0 }.sorted().map { ($0, try read($0)) }
}

/// Every Swift file under `Sources/SqueakMacCore` (relative path) that opens an `extension NativeHostClient {`.
private func extenders() throws -> [String] {
    var found: [String] = []
    let walker = try #require(FileManager.default.enumerator(atPath: sources.path))
    for case let rel as String in walker where rel.hasSuffix(".swift") {
        if try read(rel).contains("extension NativeHostClient {") { found.append(rel) }
    }
    return found.sorted()
}

/// The text of the `extension NativeHostClient { ... }` blocks of a file (each ends at a `}` in column 0).
private func extensionText(_ text: String) -> String {
    var out: [String] = []
    var inside = false
    for line in text.components(separatedBy: "\n") {
        if line.hasPrefix("extension NativeHostClient {") { inside = true }
        if inside { out.append(line) }
        if inside, line == "}" { inside = false }
    }
    return out.joined(separator: "\n")
}

/// The names of `public func`s (instance methods) declared in a file's `NativeHostClient` extensions.
private func publicMethods(_ text: String) -> [String] {
    let body = extensionText(text)
    let regex = try! NSRegularExpression(pattern: #"^\s*public func (\w+)"#, options: .anchorsMatchLines)
    let ns = body as NSString
    return regex.matches(in: body, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
}

@Suite struct NativeHostRoutesTests {
    @Test func everyPublicClientMethodIsInTheTableExactlyOnce() throws {
        let files = try familyFiles()
        #expect(files.count >= 19)
        let declared = files.flatMap { publicMethods($0.text) }.sorted()
        let listed = NativeRoutes.all.flatMap(\.clients).sorted()
        #expect(declared.count >= 110)
        #expect(declared == listed, "methods only in the files: \(Set(declared).subtracting(listed)); only in the table: \(Set(listed).subtracting(declared))")
    }

    @Test func aMethodLivesInAFileOfItsFamily() throws {
        for route in NativeRoutes.all {
            let names = try #require(filesOf[route.family])
            let here = try names.flatMap { publicMethods(try read($0)) }
            for client in route.clients { #expect(here.contains(client), "\(client) is not in the files of \(route.family): \(names)") }
        }
        #expect(Set(filesOf.keys) == Set(NativeRoute.Family.allCases))
    }

    @Test func everyFileThatExtendsTheClientIsInAFamilyOrExplainedAsRouteFree() throws {
        let inFamilies = Set(filesOf.values.flatMap { $0 })
        for rel in try extenders() {
            let known = inFamilies.contains(rel) || noRoute[rel] != nil
            #expect(known, "\(rel) extends NativeHostClient: put its routes in NativeRoutes or explain it in noRoute")
        }
        for rel in noRoute.keys { #expect(!extensionText(try read(rel)).contains("call("), "\(rel) is listed as route-free but calls the host") }
    }

    @Test func theTableListsEveryDeclaredRouteAndNoneTwice() throws {
        let source = try read("Adapters/NativeHostRoutes.swift")
        let declared = source.components(separatedBy: "\n").filter { $0.hasPrefix("    static let ") && $0.contains("= NativeRoute(") }
        #expect(declared.count == NativeRoutes.all.count)
        #expect(Set(NativeRoutes.all.map { "\($0.method) \($0.pattern)" }).count == NativeRoutes.all.count)
    }

    @Test func familyFilesNameNoPathAndMakeNoRawCall() throws {
        for file in try familyFiles() {
            #expect(!file.text.contains(#"call(""#), "\(file.name) calls a raw method string")
            #expect(!file.text.contains(#"exchange(""#), "\(file.name) exchanges a raw method string")
            // A path in code would start `"/native/`; comments may mention routes in backticks.
            for line in file.text.components(separatedBy: "\n") where !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                #expect(!line.contains(#""/native/"#), "\(file.name) names a path: \(line)")
            }
        }
    }

    @Test func aPatternFillsItsSegmentsInOrderAndEncodesThem() {
        let r = NativeRoutes.ducklingOne
        #expect(r.segmentCount == 2)
        #expect(r.path("a/b", "t 1") == "/native/sessions/a%2Fb/ducklings/t%201")
        #expect(NativeRoutes.sessionList.path() == "/native/sessions")
        #expect(NativeRoutes.workspaceAction.path("w 1", "create-pr") == "/native/workspaces/w%201/actions/create-pr")
        // The Stream page's Clean up names the Pond and the Stream (a git-only Stream's id carries its branch, slashes and all).
        #expect(NativeRoutes.streamClean.method == "POST" && NativeRoutes.streamClean.clients == ["cleanStream"])
        #expect(NativeRoutes.streamClean.path("p1", "git:sq/fix") == "/native/ponds/p1/streams/git:sq%2Ffix/clean")
        #expect(NativeRoutes.all.contains(NativeRoutes.streamClean))
        for route in NativeRoutes.all {
            #expect(route.path(Array(repeating: "x", count: route.segmentCount)).contains("{") == false)
            #expect(route.pattern.hasPrefix("/native/"))
            #expect(["GET", "POST", "PUT", "PATCH", "DELETE"].contains(route.method))
        }
    }
}
