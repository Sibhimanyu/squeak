import Foundation

// What a click on a Stream row does: open the one Duck, list the Stream's Ducks (open first, then a folded "Closed" section, then
// "New Duck in this Stream"), or (a Pond with no Git) open its Room. Owns that decision over the rows `StreamDucks` builds from the
// daemon's `duckList`; must not work out membership or start anything.

public enum StreamDuckChoice: Equatable, Sendable {
    /// A Pond with no Git has no Streams to choose from: its Room opens.
    case room
    /// No Duck is in the Stream (open or closed): the popout holds only "New Duck in this Stream".
    case newDuck
    /// One open Duck and no closed ones: open it, no popout.
    case open(StreamDuckRow)
    /// Otherwise: the open Ducks, the folded "Closed \u{00B7} N" section, then "New Duck in this Stream".
    case popout(StreamDuckSections)

    /// A plain folder does not expand into Streams (the same rule the Pond header's git controls use).
    public static func expands(_ project: NativeProject?) -> Bool { FolderPond.showsGitControls(project) }

    public static func decide(_ ducks: StreamDuckSections, isPlainFolder: Bool) -> StreamDuckChoice {
        if isPlainFolder { return .room }
        if ducks.open.isEmpty && ducks.closed.isEmpty { return .newDuck }
        if ducks.open.count == 1 && ducks.closed.isEmpty { return .open(ducks.open[0]) }
        return .popout(ducks)
    }
}

/// Where a click on a Stream row goes. One decision for the sidebar row and the Dashboard Streams card alike, so both land in the
/// same place: the Stream's own page. A Pond with no Git has no Streams to open: its Room opens.
public enum StreamDestination: Equatable, Sendable {
    case room
    case streamPage(pondId: String, streamId: String)
}

public enum StreamRouting {
    public static func destination(pondId: String, streamId: String, isPlainFolder: Bool) -> StreamDestination {
        isPlainFolder ? .room : .streamPage(pondId: pondId, streamId: streamId)
    }
}
