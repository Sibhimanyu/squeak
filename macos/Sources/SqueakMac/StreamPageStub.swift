import SqueakMacCore
import SwiftUI

// TEMPORARY STUB: delete when the Stream page lands. `.streamPage` has no page yet, so it keeps the click's old behaviour: a Stream
// with exactly one open Duck and no closed ones opens that Duck's chat; anything else starts a New Duck in the Stream. Both the
// sidebar row and the Dashboard Streams card call this one function with the destination `StreamRouting` chose.

extension AppModel {
    func openStreamDestination(_ destination: StreamDestination, stream: PondStream?, pondKey: String, from entry: DuckOpenEntry,
                               start: StartControl = .page) {
        switch destination {
        case .room:
            WorkbenchNav.openProject(self, key: pondKey)
        case .streamPage(let pondId, let streamId):
            if let stream, case .open(let duck) = StreamDuckChoice.decide(StreamDucks.sections(stream: stream, sessions: sessions), isPlainFolder: false), let key = duck.key {
                openDuck(key, from: entry)
            } else if streamId == PondStream.mainId {
                openStart(pondKey: pondKey, from: start)
            } else {
                openNewThread(projectId: pondId, workspaceId: streamId)
            }
        }
    }
}
