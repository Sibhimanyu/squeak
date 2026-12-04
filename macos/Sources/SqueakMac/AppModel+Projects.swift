import SqueakMacCore
import SwiftUI

// The workbench sidebar's tree. The grouping and ordering are SqueakMacCore's (`SidebarTreeBuilder`);
// `projectFilter` itself is stored on AppModel (an extension cannot hold it) and cleared there
// whenever another sidebar item is chosen.
extension AppModel {
    func openProject(_ name: String) {
        query = ""
        projectFilter = name
    }

    func closeProject() { projectFilter = nil }

    /// Projects, workspaces and chats, newest first, no groups. The open chat stays on the tree even when earlier.
    /// Built once per change of its inputs (sessions, optimistic work, started chats, selection, read log) and per 30 s
    /// of the clock, never per read: the sidebar, tabs, Home and the ponds all read it.
    var sidebarTree: SidebarTree {
        _ = derivedRevision
        let now = Date()
        return derived.tree.value(bucket: TimeBucket.of(now)) {
            SidebarTreeBuilder.build(sessions + startedChats.unlisted(listed: sessions, now: now), now: now, keeping: lastChat, mains: mainPlaces, ducksMode: ducksMode, isUnread: { isUnread($0) })
        }
    }

    /// Flag `ducksOwnBranch` (the daemon's directory says): ducks, not streams, fill the sidebar and the tab strip. Off = today's UI.
    var ducksMode: Bool { PondsModel.shared.ducksMode }

    /// The pond's ducks as the sidebar and strip list them (newest first, one per duck), by directory key; ducks mode only.
    func duckRows(pond key: String, fromPage: Bool = false) -> [DuckRow] {
        PondsModel.shared.duckRows(pond: key, sections: fromPage ? pageSections : pondSections, mains: mainPlaces)
    }

    /// A duck's place words, for the header and the focus: "main" on a pond's own folder, else its branch.
    func duckRow(_ s: HostSession) -> DuckRow {
        PondsModel.shared.duckRow(s, mains: mainPlaces)
    }

    /// Every git pond's Main place (its own folder and the branch it is on); a plain-folder pond has none.
    var mainPlaces: [MainPlace] { native.projects.compactMap { MainPlace(project: $0) } }

    /// The Main place of a pond, by its directory key.
    func mainPlace(key: String) -> MainPlace? {
        PondsModel.shared.mainPlace(key: key, mains: mainPlaces)
    }

    /// Every non-archived chat, earlier ones too: the pond page's threads and counts (the sidebar keeps the active set).
    var pondPageTree: SidebarTree {
        _ = derivedRevision
        let now = Date()
        return derived.fullTree.value(bucket: TimeBucket.of(now)) {
            SidebarTreeBuilder.build(sessions + startedChats.unlisted(listed: sessions, now: now), now: now, keeping: lastChat, mains: mainPlaces, includeEarlier: true, ducksMode: ducksMode, isUnread: { isUnread($0) })
        }
    }

    /// The fleet's chats laid out under the directory's ponds (`SidebarSections`); Other holds what no pond has.
    /// Split once per change of the tree, the directory or the Main places, not per pond row (`SectionsMemo`).
    var pondSections: SidebarSections {
        let tree = sidebarTree
        let mains = mainPlaces
        let token = SectionsMemo.Token(treeStamp: derived.tree.recomputes, directoryStamp: PondsModel.shared.directoryRevision, mains: mains)
        return derived.sections.value(token) { PondsModel.shared.pondSections(tree, mains: mains) }
    }

    /// The same over every non-archived chat (`pondPageTree`): the pond pages' threads, For you and Dashboard.
    var pageSections: SidebarSections {
        let tree = pondPageTree
        let mains = mainPlaces
        let token = SectionsMemo.Token(treeStamp: derived.fullTree.recomputes, directoryStamp: PondsModel.shared.directoryRevision, mains: mains)
        return derived.pageSections.value(token) { PondsModel.shared.pondSections(tree, mains: mains) }
    }

    /// A pond's streams and chats as the tree draws them, by directory key.
    func pondProject(_ key: String) -> SidebarProject {
        PondsModel.shared.pondProject(key, sections: pageSections)
    }

    /// A pond's archived chats, newest archived first.
    func archivedThreads(in key: String) -> [HostSession] {
        PondsModel.shared.archivedThreads(in: key, all: allSessions)
    }

    /// The chat holding this pond's Main right now (working or waiting), or nil.
    func busyMainChat(_ main: MainPlace) -> HostSession? { main.busyChat(in: sessions.map { withHostBackground($0) }) }
}

extension AppModel {
    /// Whether the sidebar lists any pond: a project Squeak runs chats in, or a Conductor one the add-on shows.
    var hasPonds: Bool {
        PondsModel.shared.hasPonds
    }

    /// The directory has not loaded yet (and the host is not known to lack it): not the same as "no ponds".
    var pondsLoading: Bool { PondsModel.shared.pondsLoading }
}
