import Foundation

// The `sidebarStreams` switch and what a Stream row does on click (11.4a). Owns the layout choice, the click target and
// the pin order; must not compute a status, count or order of its own: those come from the daemon's `pondStreams`.

public enum SidebarStreamsFlag {
    /// UserDefaults key: On by default: absent reads on; `defaults write <bundle id> sidebarStreams -bool false` turns it off.
    public static let key = "sidebarStreams"
    public enum Layout: Equatable, Sendable { case classic, streams }
    public static func isOn(_ defaults: UserDefaults = .standard) -> Bool { defaults.object(forKey: key) == nil ? true : defaults.bool(forKey: key) }
    public static func layout(_ defaults: UserDefaults = .standard) -> Layout { isOn(defaults) ? .streams : .classic }
}

/// Which Streams belong to a sidebar section. The daemon keys `/state.pondStreams` by the NATIVE PROJECT id (the host's
/// `project.id`, see `PondStreamsSnapshot`), NOT by the Flotilla pond id (`PondSummary.id`, a channel id), and the two
/// differ for any shared Pond: so the lookup is by project id only.
public enum StreamLookup {
    public static func streams(in byPond: [String: [PondStream]], projectId: String?) -> [PondStream] {
        projectId.flatMap { byPond[$0] } ?? []
    }

    /// The sidebar rows of one Pond, straight from the daemon's `pondStreams` (the daemon sends Main first): Main, then the
    /// Streams, pinned ones lifted. Pure, so the view holds no state of its own and an empty section still fills.
    public static func rows(in byPond: [String: [PondStream]], projectId: String?, workspaces: [SidebarWorkspace] = [], pins: Set<String> = []) -> [StreamRow] {
        StreamClick.pinnedFirst(SidebarStreams.rows(streams(in: byPond, projectId: projectId)), in: workspaces, pins: pins)
    }
}

public enum StreamClick: Equatable, Sendable {
    /// Open the sidebar workspace (its newest chat, as the classic row does).
    case open(workspaceId: String)
    /// Main has no chat yet: start a Duck in the Pond's folder.
    case startInMain
    /// A Squeak workspace with no chat yet: start a Duck there.
    case newDuck(hostWorkspaceId: String)
    /// A `git:` Stream (a working copy made outside Squeak): no row, no chat; the Mac has no join route yet.
    case none

    public static func isClickable(_ row: StreamRow) -> Bool {
        row.hasRow && !row.id.hasPrefix("git:")
    }

    public static func workspace(for row: StreamRow, in workspaces: [SidebarWorkspace]) -> SidebarWorkspace? {
        if row.isMain || row.id == PondStream.mainId { return workspaces.first { $0.isMain && !$0.chats.isEmpty } }
        return workspaces.first { w in !w.isMain && w.chats.contains { $0.hostWorkspaceId == row.id } }
    }

    public static func target(_ row: StreamRow, in workspaces: [SidebarWorkspace]) -> StreamClick {
        guard isClickable(row) else { return .none }
        if let w = workspace(for: row, in: workspaces) { return .open(workspaceId: w.id) }
        return row.isMain || row.id == PondStream.mainId ? .startInMain : .newDuck(hostWorkspaceId: row.id)
    }

    /// Row ids whose workspace is pinned (pins are kept by sidebar workspace id).
    public static func pinnedIds(_ rows: [StreamRow], in workspaces: [SidebarWorkspace], pins: Set<String>) -> Set<String> {
        Set(rows.filter { r in !r.isMain && workspace(for: r, in: workspaces).map { pins.contains($0.id) } == true }.map(\.id))
    }

    /// Main stays first; pinned Streams follow, then the rest, each keeping the daemon's order.
    public static func pinnedFirst(_ rows: [StreamRow], in workspaces: [SidebarWorkspace], pins: Set<String>) -> [StreamRow] {
        let pinned = pinnedIds(rows, in: workspaces, pins: pins)
        return rows.filter(\.isMain) + rows.filter { !$0.isMain && pinned.contains($0.id) } + rows.filter { !$0.isMain && !pinned.contains($0.id) }
    }
}
