import Foundation

// 05.18: the decisions the Artifacts tab's per-pond list makes, apart from the host calls. The observable model that owns the
// list and the stream is `SqueakMac/ArtifactsViews.swift` (`ArtifactsModel`); it asks these rules and stays the one writer.
public enum ArtifactsFeed {
    /// Following a different pond empties the list and forgets that it loaded or failed; the same pond keeps what it has.
    public static func resetsOnFollow(current: String, new: String) -> Bool { new != current }

    /// `ensureFollowing`: a second ask for the pond already followed neither restarts the stream nor re-reads the list.
    public static func skipsFollow(isFollowing: Bool, current: String, new: String) -> Bool { isFollowing && current == new }

    /// A read answers only for the pond still followed (a slow answer for a pond left behind is dropped).
    public static func accepts(readFor id: String, current: String) -> Bool { current == id }

    /// The list is written only when the rows differ, so an unchanged re-read does not redraw the tab.
    public static func changes(_ rows: [ArtifactItem], from items: [ArtifactItem]) -> Bool { rows != items }
}
