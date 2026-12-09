import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct PathRoutingTests {
    let cwd = "/w/app"
    func dest(_ path: String, _ state: PathExistenceCache.State = .exists(isDirectory: false), line: Int? = nil) -> PathDestination {
        PathRouting.destination(url: URL(fileURLWithPath: path), state: state, line: line, cwd: cwd)
    }

    @Test func textInsideAndOutside() {
        #expect(dest("/w/app/src/a.swift", line: 42) == .file(URL(fileURLWithPath: "/w/app/src/a.swift"), relative: "src/a.swift", line: 42))
        let out = dest("/etc/hosts")
        #expect(out == .file(URL(fileURLWithPath: "/etc/hosts"), relative: nil, line: nil))
        #expect(out.isOutside)
        #expect(!dest("/w/app/a.txt").isOutside)
    }

    @Test func aSiblingFolderWithTheSamePrefixIsOutside() {
        #expect(PathRouting.inside(URL(fileURLWithPath: "/w/app2/a.txt"), root: cwd) == nil)
        #expect(PathRouting.inside(URL(fileURLWithPath: "/w/app/../app2/a"), root: cwd) == nil)
        #expect(PathRouting.inside(URL(fileURLWithPath: "/w/app/x/../a"), root: cwd) == "a")
    }

    @Test func imagesOpenInTheViewerWhereverTheyAre() {
        #expect(dest("/tmp/shot.PNG") == .image(URL(fileURLWithPath: "/tmp/shot.PNG"), relative: nil))
        #expect(dest("/w/app/a.jpg") == .image(URL(fileURLWithPath: "/w/app/a.jpg"), relative: "a.jpg"))
    }

}
