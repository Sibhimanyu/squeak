import Foundation

/// The always-on stream's first state (`event: snapshot` on `GET /native/repo-events/stream`, sent right after hello and again on
/// every reconnect): for each Pond its WorkState views and its Attention views (`pond:<id>`, `thread:<duckId>`). Decoded leniently: a
/// Pond, Task, Duck or scope this app cannot read is skipped, never an error.
public struct WorkSnapshot: Sendable, Equatable {
    public struct Pond: Sendable, Equatable {
        public var id: String
        public var tasks: [Work.TaskView]
        public var ducks: [Work.DuckView]
        public var attention: [AttentionScope: AttentionView]
    }

    public var ponds: [Pond]

    public static func decode(_ data: Data) -> WorkSnapshot? {
        struct Raw: Decodable {
            struct PondRaw: Decodable {
                struct WorkRaw: Decodable {
                    var tasks: [Failable<Work.TaskView>]?
                    var ducks: [Failable<Work.DuckView>]?
                }
                var id: String
                var work: WorkRaw?
                var attention: [String: Failable<AttentionView>]?
            }
            var ponds: [Failable<PondRaw>]
        }
        guard let raw = try? JSONDecoder().decode(Raw.self, from: data) else { return nil }
        return WorkSnapshot(ponds: raw.ponds.compactMap(\.value).map { p in
            var attention: [AttentionScope: AttentionView] = [:]
            for (key, v) in p.attention ?? [:] { if let scope = AttentionScope(key), let view = v.value { attention[scope] = view } }
            return Pond(
                id: p.id, tasks: (p.work?.tasks ?? []).compactMap(\.value), ducks: (p.work?.ducks ?? []).compactMap(\.value), attention: attention)
        })
    }
}

extension WorkStore {
    /// Fills the store from a snapshot (the newer version of each view wins, as for a frame).
    public func apply(snapshot: WorkSnapshot) {
        for p in snapshot.ponds {
            for t in p.tasks { apply(task: t) }
            for d in p.ducks { apply(duck: d) }
        }
    }
}

extension AttentionStore {
    /// Fills the store from a snapshot. The stream is the daemon's own word, in order, so a view replaces the one held even when it
    /// reads less (a chat marked unread, a reconnect after the person read elsewhere).
    public func apply(snapshot: WorkSnapshot) {
        for p in snapshot.ponds { for (scope, view) in p.attention { apply(view, scope: scope, authoritative: true) } }
    }
}
