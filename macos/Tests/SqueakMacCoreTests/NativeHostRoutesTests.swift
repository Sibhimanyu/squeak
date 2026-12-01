import Foundation
import Testing
@testable import SqueakMacCore

// The route table is the one list of host routes the Mac calls (`NativeHostRoutes.swift`). These tests scan the client's
// source files so a new method cannot skip the table: every public method of `NativeHostClient+<family>.swift` is listed
// exactly once, every table entry is in `all`, and no family file names a path of its own.

private let adapters: URL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("Sources/SqueakMacCore/Adapters")

private func familyFiles() throws -> [(name: String, text: String)] {
    try FileManager.default.contentsOfDirectory(atPath: adapters.path)
        .filter { $0.hasPrefix("NativeHostClient+") && $0.hasSuffix(".swift") }.sorted()
        .map { ($0, try String(contentsOf: adapters.appendingPathComponent($0), encoding: .utf8)) }
}

/// The names of `public func`s (instance methods) declared in a file.
private func publicMethods(_ text: String) -> [String] {
    let regex = try! NSRegularExpression(pattern: #"^\s*public func (\w+)"#, options: .anchorsMatchLines)
    let ns = text as NSString
    return regex.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
}

@Suite struct NativeHostRoutesTests {
    @Test func everyPublicClientMethodIsInTheTableExactlyOnce() throws {
        let files = try familyFiles()
        #expect(files.count >= 8)
        let declared = files.flatMap { publicMethods($0.text) }.sorted()
        let listed = NativeRoutes.all.flatMap(\.clients).sorted()
        #expect(declared.count >= 70)
        #expect(declared == listed, "methods only in the files: \(Set(declared).subtracting(listed)); only in the table: \(Set(listed).subtracting(declared))")
    }

    @Test func aMethodLivesInTheFileOfItsFamily() throws {
        let fileFor = ["sessions": "Sessions", "ducks": "Ducks", "review": "Review", "queue": "Queue", "projects": "Projects",
                       "workspaces": "Workspaces", "backlog": "Backlog", "memory": "Memory", "settings": "Settings", "events": "Events"]
        let files = try familyFiles()
        for route in NativeRoutes.all {
            let suffix = try #require(fileFor[route.family.rawValue])
            let file = try #require(files.first { $0.name == "NativeHostClient+\(suffix).swift" })
            let here = publicMethods(file.text)
            for client in route.clients { #expect(here.contains(client), "\(client) is not in \(file.name)") }
        }
        #expect(Set(NativeRoute.Family.allCases.map(\.rawValue)) == Set(fileFor.keys))
    }

    @Test func theTableListsEveryDeclaredRouteAndNoneTwice() throws {
        let source = try String(contentsOf: adapters.appendingPathComponent("NativeHostRoutes.swift"), encoding: .utf8)
        let declared = source.components(separatedBy: "\n").filter { $0.hasPrefix("    static let ") && $0.contains("= NativeRoute(") }
        #expect(declared.count == NativeRoutes.all.count)
        #expect(Set(NativeRoutes.all.map { "\($0.method) \($0.pattern)" }).count == NativeRoutes.all.count)
    }

    @Test func familyFilesNameNoPathAndMakeNoRawCall() throws {
        for file in try familyFiles() {
            #expect(!file.text.contains(#"call(""#), "\(file.name) calls a raw method string")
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
        for route in NativeRoutes.all {
            #expect(route.path(Array(repeating: "x", count: route.segmentCount)).contains("{") == false)
            #expect(route.pattern.hasPrefix("/native/"))
            #expect(["GET", "POST", "PUT", "PATCH", "DELETE"].contains(route.method))
        }
    }
}
