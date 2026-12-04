import Foundation

/// The pond-scoped lists the Mac draws, as pure functions of the daemon's directory and the chat tree (05.17). They were
/// computed in `AppModel` against `PondsModel.shared`; `PondsModel` now calls these with its own directory. Nothing here
/// decides anything the directory does not say: a chat sits under the pond the directory places it in, and a pond is
/// found by its key, never by name.
public enum PondScope {
    /// Flag `ducksOwnBranch` (the directory says): ducks, not streams, fill the sidebar and the tab strip.
    public static func ducksMode(_ directory: PondDirectory?) -> Bool { directory?.ducksMode == true }

    /// Whether the sidebar lists any pond.
    public static func hasPonds(_ directory: PondDirectory?) -> Bool { !(directory?.ponds.isEmpty ?? true) }

    /// The directory has not loaded yet (and the host is not known to lack it): not the same as "no ponds".
    public static func isLoading(directory: PondDirectory?, load: DirectoryLoad) -> Bool { directory == nil && load.isLoading }

    /// The key of a Pond's tab list: the first placed chat's pond key, "" while no chat of the workspace is placed.
    public static func tabPond(_ workspace: SidebarWorkspace, keyOf: (HostSession) -> String?) -> String {
        for chat in workspace.chats { if let key = keyOf(chat) { return key } }
        return ""
    }

    /// The Main place of a pond, by its directory key (`projectId` is the directory entry's project id).
    public static func mainPlace(projectId: String?, mains: [MainPlace]) -> MainPlace? {
        guard let projectId else { return nil }
        return mains.first { $0.projectId == projectId }
    }

    /// The fleet's chats laid out under the directory's ponds; Other holds what no pond has.
    public static func sections(_ tree: SidebarTree, directory: PondDirectory?, mains: [MainPlace]) -> SidebarSections {
        SidebarSections.split(tree, directory: directory ?? PondDirectory(), mains: mains)
    }

    /// The pond's ducks as the sidebar and strip list them (newest first, one per duck), by directory key.
    public static func duckRows(_ tree: SidebarTree, directory: PondDirectory?, mains: [MainPlace], pond key: String, main: MainPlace?) -> [DuckRow] {
        duckRows(sections(tree, directory: directory, mains: mains), pond: key, main: main)
    }

    /// The same from sections already split (the cached ones), so a row costs only its own chats.
    public static func duckRows(_ sections: SidebarSections, pond key: String, main: MainPlace?) -> [DuckRow] {
        DuckList.rows(sections.workspaces(of: key).flatMap(\.chats), main: main)
    }

    /// A duck's place words: "main" on a pond's own folder, else its branch.
    public static func duckRow(_ session: HostSession, main: MainPlace?) -> DuckRow {
        DuckRow(session: session, isMain: main?.contains(session) ?? false)
    }

    /// A pond's streams and chats as the tree draws them; in ducks mode one row per duck (its newest chat).
    public static func project(_ tree: SidebarTree, directory: PondDirectory?, mains: [MainPlace], pond key: String, name: String, ducksMode: Bool) -> SidebarProject {
        project(sections(tree, directory: directory, mains: mains), pond: key, name: name, ducksMode: ducksMode)
    }

    /// The same from sections already split (the cached ones).
    public static func project(_ sections: SidebarSections, pond key: String, name: String, ducksMode: Bool) -> SidebarProject {
        var workspaces = sections.workspaces(of: key)
        if ducksMode { workspaces = workspaces.map { var w = $0; if w.isDucks { w.chats = DuckList.collapse(w.chats) }; return w } }
        return SidebarProject(name: name, workspaces: workspaces)
    }

    /// A pond's archived chats, newest archived first.
    public static func archived(_ all: [HostSession], in key: String, keyOf: (HostSession) -> String?) -> [HostSession] {
        ThreadArchive.archived(all).filter { keyOf($0) == key }
    }
}

/// `SidebarSections.split` walks every chat and scans the directory for each, so it must not run per pond row per render.
/// This keeps the last split and hands it back while its inputs are the same. The inputs are stamps, not values: the tree
/// memo's `recomputes` (it counts each rebuild of the tree) and the directory's revision, so nothing big is compared.
/// `recomputes` is how tests see the work.
public final class SectionsMemo {
    public struct Token: Equatable, Sendable {
        public var treeStamp: Int
        public var directoryStamp: Int
        public var mains: [MainPlace]
        public init(treeStamp: Int, directoryStamp: Int, mains: [MainPlace]) {
            self.treeStamp = treeStamp
            self.directoryStamp = directoryStamp
            self.mains = mains
        }
    }

    private var token: Token?
    private var cached: SidebarSections?
    public private(set) var recomputes = 0
    public init() {}

    public func invalidate() { token = nil; cached = nil }

    public func value(_ now: Token, _ compute: () -> SidebarSections) -> SidebarSections {
        if let cached, token == now { return cached }
        let out = compute()
        cached = out
        token = now
        recomputes += 1
        return out
    }
}
