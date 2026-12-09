import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct FolderPondTests {
    private func project(_ kind: String?) -> NativeProject {
        let k = kind.map { #","kind":"\#($0)""# } ?? ""
        let json = #"{"id":"p","name":"notes","rootPath":"/x/notes","defaultBranch":"main"\#(k)}"#
        return try! JSONDecoder().decode(NativeProject.self, from: Data(json.utf8))
    }

    @Test func aProjectIsAGitPondUnlessTheHostSaysFolder() {
        #expect(!project(nil).isPlainFolder)
        #expect(!project("git").isPlainFolder)
        #expect(project("folder").isPlainFolder)
        #expect(!project("bogus").isPlainFolder)
    }

    @Test func gitControlsAreDrawnOnlyForARepository() {
        #expect(FolderPond.showsGitControls(project("git")))
        #expect(FolderPond.showsGitControls(nil))
        #expect(!FolderPond.showsGitControls(project("folder")))
    }

    @Test func aFolderPondStartsItsThreadInTheFolderWithNoPicker() {
        let pond = PondSummary(id: "p", name: "notes", projectId: "proj", canStartHere: true)
        let folder = PondStartDoor.open(.init(pond: pond, projectId: "proj", name: "notes", isPlainFolder: true, hasMain: false))
        #expect(folder.page == .thread(projectId: "proj", workspaceId: nil) && folder.context.choice == .new && !folder.context.showsPicker)
        // A repository with no stream yet still offers the picker (its first stream is new).
        #expect(PondStartDoor.open(.init(pond: pond, projectId: "proj", name: "notes", isPlainFolder: false, hasMain: false)).context.showsPicker)
    }

    @Test func theAtFilePickerWalksAFolderWithNoGit() throws {
        let fm = FileManager.default
        let dir = NSTemporaryDirectory() + "squeak-walk-\(UUID().uuidString)"
        try fm.createDirectory(atPath: dir + "/sub/deeper", withIntermediateDirectories: true)
        try fm.createDirectory(atPath: dir + "/node_modules/pkg", withIntermediateDirectories: true)
        try fm.createDirectory(atPath: dir + "/.hidden", withIntermediateDirectories: true)
        defer { try? fm.removeItem(atPath: dir) }
        for f in ["a.txt", "sub/b.md", "sub/deeper/c.txt", "node_modules/pkg/x.js", ".hidden/y.txt", ".secret"] {
            try "1".write(toFile: dir + "/" + f, atomically: true, encoding: .utf8)
        }
        #expect(WorkspaceFileIndex.walk(in: dir) == ["a.txt", "sub/b.md", "sub/deeper/c.txt"])
        #expect(WorkspaceFileIndex.walk(in: dir, cap: 2).count == 2)
        // The index itself falls back to the walk when the folder is not a repository.
        #expect(Set(WorkspaceFileIndex.gitList(in: dir)) == ["a.txt", "sub/b.md", "sub/deeper/c.txt"])
        #expect(WorkspaceFileIndex.walk(in: dir + "/missing").isEmpty)
    }

}
