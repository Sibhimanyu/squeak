import SqueakMacCore

// STUB (lane T): lane Z adds the real `openDuckThread(sessionId:pond:quotePostId:)` (the Room's thread panel). The manager deletes
// this file at merge. Until then a Task's row opens the Duck the way the Room's chips do.
extension AppModel {
    func openDuckThread(sessionId: String, pond: String?, quotePostId: String?) {
        _ = openFromPond(PondOpenTarget.duck(sessionId), pond: pond, page: .room, from: "tasks")
    }
}
