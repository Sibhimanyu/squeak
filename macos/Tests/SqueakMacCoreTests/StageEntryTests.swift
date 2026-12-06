import Testing

@testable import SqueakMacCore

@Suite struct StageEntryTests {
    private let zoom = StageOrigin.zoom(sessionKey: "k")

    @Test func artifactChipOpensTheArtifactAtItsPath() {
        let a = WorkArtifact(id: "1", kind: .canvas, title: "Board", openPath: "/p/board.canvas")
        #expect(StageEntry.artifactChip(a, pond: "pond", origin: .room) == StageEntry(.artifact(pond: "pond", path: "/p/board.canvas"), origin: .room))
    }

    @Test func anEditedFileChipOpensThatDucksChange() {
        let stream = TabStream(workspaceId: "w", branch: "b")
        let e = StageEntry.fileChip(WorkFile(path: "auth.ts", edited: true), duckSessionId: "s1", stream: stream, root: "/r", origin: zoom)
        #expect(e == StageEntry(.changes(session: "s1", path: "auth.ts", stream: stream), origin: zoom))
    }

    @Test func aFileOnlyReadOpensAsTheFile() {
        let e = StageEntry.fileChip(WorkFile(path: "README.md", edited: false), duckSessionId: "s1", root: "/r", origin: .dashboard)
        #expect(e == StageEntry(.file(root: "/r", path: "README.md"), origin: .dashboard))
    }

    @Test func anEditedFileWithNoSessionFallsToTheFile() {
        let e = StageEntry.fileChip(WorkFile(path: "a.ts", edited: true), duckSessionId: "", root: "/r", origin: .room)
        #expect(e.work == .file(root: "/r", path: "a.ts"))
    }

    @Test func railExpandOpensThePickedItemElseTheTool() {
        let pick = TabItem.diff(session: "s", path: "a.ts")
        #expect(StageEntry.railExpand(.changes, picked: pick, origin: .room).work == .changes(session: "s", path: "a.ts", stream: nil))
        #expect(StageEntry.railExpand(.files, picked: .pondFile(root: "/r", path: "x.txt"), origin: .room).work == .file(root: "/r", path: "x.txt"))
        #expect(StageEntry.railExpand(.artifacts, picked: .artifact(pond: "p", path: "/a.png"), origin: .room).work == .artifact(pond: "p", path: "/a.png"))
        #expect(StageEntry.railExpand(.terminal, origin: zoom) == StageEntry(.tool(.terminal), origin: zoom))
        #expect(StageEntry.railExpand(.changes, picked: .task("t"), origin: .room).work == .tool(.changes))
    }

    @Test func aChatArtifactLinkComesFromThatChat() {
        let e = StageEntry.chatArtifact(path: "/a/shot.png", pond: "p", chatSessionKey: "chat-1")
        #expect(e == StageEntry(.artifact(pond: "p", path: "/a/shot.png"), origin: .chat(sessionKey: "chat-1")))
    }

    @Test func imagePdfAndDocumentChipsOpenAsArtifacts() {
        for path in ["/a/pic.png", "/a/doc.pdf", "/a/notes.md", "/a/page.html"] {
            #expect(StageEntry.imageChip(path: path, pond: "p", origin: .room) == StageEntry(.artifact(pond: "p", path: path), origin: .room), "\(path)")
        }
    }

    @Test func aFileOnlyTheSystemOpensIsNotAStageEntry() {
        #expect(StageEntry.imageChip(path: "/a/archive.zip", pond: "p", origin: .room) == nil)
    }
}
