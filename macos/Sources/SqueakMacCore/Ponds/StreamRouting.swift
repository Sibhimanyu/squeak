import Foundation

// Where a click on a Stream goes: the Stream's own page, or (a Pond with no Git) its Room. One decision for the sidebar row, the
// Dashboard Streams card and the Streams tool alike; must not work out membership or start anything.

public enum StreamDestination: Equatable, Sendable {
    case room
    case streamPage(pondId: String, streamId: String)
}

public enum StreamRouting {
    /// A plain folder does not expand into Streams (the same rule the Pond header's git controls use).
    public static func expands(_ project: NativeProject?) -> Bool { FolderPond.showsGitControls(project) }

    public static func destination(pondId: String, streamId: String, isPlainFolder: Bool) -> StreamDestination {
        isPlainFolder ? .room : .streamPage(pondId: pondId, streamId: streamId)
    }
}
