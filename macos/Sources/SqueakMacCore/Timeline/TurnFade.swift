import Foundation

/// Which turns of an open chat fade in. Only a turn that arrives after the chat was read does; everything the first read
/// brought is simply there. The line between them (the floor) is taken once, when the chat's history is known: taking it
/// while the timeline is still empty and unread put the floor at 0, so a whole idle chat's history counted as "arrived
/// live", every row started at opacity 0 and waited on `onAppear` (a chat opened in a tab behind another pane drew nothing).
public enum TurnFade {
    /// The floor to keep: the turns held now, once they are the chat's history; nil while they are not (an empty
    /// timeline that has not been read says nothing yet, so nothing fades).
    public static func floor(held: Int, firstReadDone: Bool) -> Int? {
        held > 0 || firstReadDone ? held : nil
    }

    /// Whether the turn at `index` fades in: it is past the floor and the reader follows the newest end.
    public static func fades(index: Int, floor: Int?, followsEnd: Bool) -> Bool {
        followsEnd && index >= (floor ?? .max)
    }
}
