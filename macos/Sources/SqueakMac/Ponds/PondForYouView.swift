import SqueakIcons
import SqueakMacCore
import SwiftUI

extension AppModel {
    /// The Duck's name for a chat, from the host's roster; nil when the chat has no Duck identity (callers then fall back).
    func duckName(of s: HostSession) -> String? {
        guard let key = PondsModel.shared.key(of: s), let native = PondsModel.shared.native(key: key) else { return nil }
        let roster = RoomRosterStore.shared.model(for: native.id).list
        let sid = NativeAdapter.nativeId(s) ?? s.key.hostSessionId
        let d = RoomRoster.roster(roster)
        return (d.open + d.closed).first { $0.sessionId == sid || (s.duckId != nil && $0.id == s.duckId) }?.name
    }
}
