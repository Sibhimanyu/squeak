import Foundation

/// What sets a Duck's open flag. `NativeHostClient` is the one real one; tests stand in.
public protocol DuckOpenSetting: Sendable {
    @discardableResult func setDuckOpen(_ duckId: String, open: Bool) async throws -> PondDuck?
}

extension NativeHostClient: DuckOpenSetting {}

/// Closing or reopening a Duck's tab is the Duck's own open flag (ADR 0007), sent through the one client call. Only the Host Mac
/// sets the flag: on a joined Pond the close is local (the tab goes, the Duck's flag stays).
public enum DuckTabPolicy {
    public enum Outcome: Sendable, Equatable {
        /// The host took the flag.
        case sent
        /// A joined Pond (or a chat no Duck owns): nothing was sent.
        case localOnly
        /// The host refused or was unreachable: the caller puts the tab back.
        case failed
    }

    public static func setOpen(duckId: String?, open: Bool, isHostMac: Bool, via client: any DuckOpenSetting) async -> Outcome {
        guard isHostMac, let duckId, !duckId.isEmpty else { return .localOnly }
        do { try await client.setDuckOpen(duckId, open: open); return .sent } catch { return .failed }
    }

    /// Opening a Duck's chat from anywhere (search, a notification, the closed list, the tab strip, the Room, Back) opens the
    /// Duck (08.4): a Closed Duck of this Mac's own Pond is set Open, so it gets its tab. An Open Duck, a chat no Duck owns, a
    /// roster not yet read (`isOpen` nil) and a joined Pond (the Owner decides there) send nothing.
    public static func opensOnShow(duckId: String?, isOpen: Bool?, isHostMac: Bool) -> Bool {
        guard isHostMac, let duckId, !duckId.isEmpty, let isOpen else { return false }
        return !isOpen
    }
}
