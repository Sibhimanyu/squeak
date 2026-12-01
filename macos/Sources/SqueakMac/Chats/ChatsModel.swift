import Foundation
import SqueakMacCore

// 05.18: the start of the Chats feature model. It owns the chat lookup index (rebuilt only when the list changes); the rules
// are `SqueakMacCore.ChatsRules`. `AppModel` owns one and keeps forwarders; there is no `.shared`, so no view can reach it
// except through the model or, later, the environment.
@MainActor
final class ChatsModel {
    private var cache: (source: [HostSession], index: [SessionKey: HostSession])?

    /// The chat for a key among `all`, from the cached index while `all` has not changed.
    func session(_ key: SessionKey, in all: [HostSession]) -> HostSession? {
        let index: [SessionKey: HostSession]
        if let c = cache, c.source == all { index = c.index }
        else {
            index = ChatsRules.index(all)
            cache = (all, index)
        }
        return index[key]
    }
}
