import Foundation
import SqueakMacCore

// 05.17: the pond-scoped lookups and lists that lived on `AppModel` (it read `PondsModel.shared` for every one). They are
// computed by `SqueakMacCore.PondScope` from this model's own directory; the chat tree and the Mac's Main places are the
// caller's (`AppModel` owns the sessions), passed in. `AppModel` keeps one-line forwarders for the code that has no pond model.
extension PondsModel {
    /// Flag `ducksOwnBranch` (the daemon's directory says): ducks, not streams, fill the sidebar and the tab strip.
    var ducksMode: Bool { PondScope.ducksMode(directory) }

    /// Whether the sidebar lists any pond.
    var hasPonds: Bool { PondScope.hasPonds(directory) }

    /// The directory has not loaded yet (and the host is not known to lack it): not the same as "no ponds".
    var pondsLoading: Bool { PondScope.isLoading(directory: directory, load: directoryLoad) }

    /// The key of a Pond's tab list, read from the placement every chat carries; empty while no chat is placed.
    func tabPond(_ workspace: SidebarWorkspace) -> String { PondScope.tabPond(workspace, keyOf: { [self] in key(of: $0) }) }

    func tabPond(of session: HostSession) -> String { key(of: session) ?? "" }

    /// The Main place of a pond, by its directory key.
    func mainPlace(key: String, mains: [MainPlace]) -> MainPlace? { PondScope.mainPlace(projectId: entry(key)?.projectId, mains: mains) }

    func pondSections(_ tree: SidebarTree, mains: [MainPlace]) -> SidebarSections { PondScope.sections(tree, directory: directory, mains: mains) }

    /// The pond's ducks as the sidebar and strip list them, by directory key; ducks mode only.
    func duckRows(pond key: String, tree: SidebarTree, mains: [MainPlace]) -> [DuckRow] {
        PondScope.duckRows(tree, directory: directory, mains: mains, pond: key, main: mainPlace(key: key, mains: mains))
    }

    func duckRows(pond key: String, sections: SidebarSections, mains: [MainPlace]) -> [DuckRow] {
        PondScope.duckRows(sections, pond: key, main: mainPlace(key: key, mains: mains))
    }

    /// A duck's place words, for the header and the focus.
    func duckRow(_ s: HostSession, mains: [MainPlace]) -> DuckRow {
        PondScope.duckRow(s, main: key(of: s).flatMap { mainPlace(key: $0, mains: mains) })
    }

    /// A pond's streams and chats as the tree draws them, by directory key.
    func pondProject(_ key: String, tree: SidebarTree, mains: [MainPlace]) -> SidebarProject {
        PondScope.project(tree, directory: directory, mains: mains, pond: key, name: name(key: key), ducksMode: ducksMode)
    }

    func pondProject(_ key: String, sections: SidebarSections) -> SidebarProject {
        PondScope.project(sections, pond: key, name: name(key: key), ducksMode: ducksMode)
    }

    /// A pond's archived chats, newest archived first.
    func archivedThreads(in key: String, all: [HostSession]) -> [HostSession] {
        PondScope.archived(all, in: key, keyOf: { [self] in self.key(of: $0) })
    }
}
