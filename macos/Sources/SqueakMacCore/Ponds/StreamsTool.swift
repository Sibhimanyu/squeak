import Foundation

// MARK: The Streams tool (the right toolbar's second icon)

/// The Streams popout: Main first, then the Active Streams, then "Finished \u{00B7} N" folded. Draws only the daemon's list.
public struct StreamsToolPlan: Equatable, Sendable {
    public var main: StreamRow?
    public var active: [StreamRow]
    public var finished: [StreamRow]

    public init(_ streams: [PondStream]) {
        let rows = SidebarStreams.rows(streams)
        main = rows.first(where: \.isMain)
        let rest = StreamPhases.split(rows.filter { !$0.isMain })
        active = rest.active
        finished = rest.finished
    }

    /// Main, then Active, then Finished: the list's order with the fold open.
    public var ordered: [StreamRow] { (main.map { [$0] } ?? []) + active + finished }
    /// Active Streams, Main not counted.
    public var activeCount: Int { active.count }
    /// "\u{00B7} 4 active" beside the tool's name.
    public var status: String { "\u{00B7} \(activeCount) active" }
    public var finishedTitle: String? { finished.isEmpty ? nil : FinishedStreams.title(finished.count) }
    public static let newStream = "New Stream"

    /// The Stream the window is on: the one whose page the Stage shows, else the one a Duck on screen is in (the daemon's
    /// `duckList`; Main when the Duck is in no other Stream). nil when nothing on screen names one.
    public static func current(_ streams: [PondStream], pageStreamId: String?, duckId: String?) -> String? {
        if let pageStreamId, streams.contains(where: { $0.id == pageStreamId }) { return pageStreamId }
        guard let duckId else { return nil }
        let holding = streams.filter { s in s.duckList.contains { $0.id == duckId } }
        return (holding.first { !$0.isMain } ?? holding.first)?.id
    }

    /// Expand: the current Stream's page, else Main's.
    public static func expandTarget(_ streams: [PondStream], current: String?) -> String? {
        if let current, streams.contains(where: { $0.id == current }) { return current }
        return streams.first(where: \.isMain)?.id ?? (streams.isEmpty ? nil : PondStream.mainId)
    }

    /// A row's click: the same routing the sidebar and the Dashboard use.
    public static func destination(_ row: StreamRow, pondId: String) -> StreamDestination {
        StreamRouting.destination(pondId: pondId, streamId: row.id, isPlainFolder: false)
    }
}
