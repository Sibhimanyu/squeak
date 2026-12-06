import Foundation

// Phase B2: the Room used to lay out every loaded row at once, so a Room whose older pages had been read in kept laying out hundreds of
// rows. It now draws a window of the newest rows with the chat's own rule (`TranscriptWindow`: a start row id, a plain stack, older
// rows paged in at the top), so the bottom stays exact and rows keep their ids. Pure: the view only draws what this decides.

public enum RoomWindow {
    /// What reaching the top of the drawn rows does.
    public enum NearTop: Equatable, Sendable {
        /// Older rows are already loaded: draw them (the new window start).
        case reveal(start: String)
        /// Everything loaded is drawn: ask the host for the page before.
        case loadOlder
        /// Nothing older to show or ask for.
        case none
    }

    /// The drawn rows' indices into the full list.
    public static func visible(rowIDs: [String], start: String?) -> Range<Int> {
        TranscriptWindow.visible(rowIDs: rowIDs, start: start)
    }

    /// Reaching the top: hidden rows first (cheap, already here), then the host's next page when it autoloads.
    public static func nearTop(rowIDs: [String], start: String?, autoLoadsOlder: Bool) -> NearTop {
        if let e = TranscriptWindow.expanded(rowIDs: rowIDs, start: start) { return .reveal(start: e.start) }
        return autoLoadsOlder ? .loadOlder : .none
    }

    /// Rows of context kept above a revealed row, so a scroll that centres it has neighbours to show.
    static let revealContext = 8

    /// The window start that draws `id`, or nil when it is already drawn (or is not a row at all). A jump, a search hit, the
    /// "New" divider and an Away line all scroll to a row id: that row must be laid out before the scroll can find it.
    public static func revealing(_ id: String, rowIDs: [String], start: String?) -> String? {
        guard let index = rowIDs.firstIndex(of: id) else { return nil }
        let from = TranscriptWindow.startIndex(rowIDs: rowIDs, start: start)
        guard index < from else { return nil }
        return rowIDs[max(0, index - revealContext)]
    }
}
