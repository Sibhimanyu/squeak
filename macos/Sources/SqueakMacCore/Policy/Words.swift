import Foundation

/// The one place Squeak's counts, plurals, relative times, Duck status lines and Pad lines are worded. The Mac's wording is
/// the spec (05.1); src/shared/words.ts says the same bytes (Fixtures/words/words.json pins both). Owns words only: it reads
/// no clock (callers pass seconds) and decides no state.
public enum Words {
    private static func whole(_ seconds: Double) -> Int { seconds.isFinite ? Int(max(0, seconds.rounded(.down))) : 0 }

    /// "file" or "files": the word alone, for a count drawn elsewhere.
    public static func noun(_ n: Int, _ one: String, _ many: String? = nil) -> String { n == 1 ? one : (many ?? "\(one)s") }

    /// "1 file", "3 people".
    public static func count(_ n: Int, _ one: String, _ many: String? = nil) -> String { "\(n) \(noun(n, one, many))" }

    /// "12 min", "2 h 5 min", "3 d": a span in words, never shorter than a minute.
    public static func span(_ seconds: Double) -> String {
        let m = max(1, whole(seconds) / 60)
        if m < 60 { return "\(m) min" }
        let h = m / 60
        if h < 24 { return m % 60 == 0 ? "\(h) h" : "\(h) h \(m % 60) min" }
        return "\(h / 24) d"
    }

    /// "just now", "5m ago", "2h ago", "yesterday", "3d ago".
    public static func ago(_ seconds: Double) -> String {
        let s = whole(seconds)
        if s < 45 { return "just now" }
        if s < 3600 { return "\(max(1, s / 60))m ago" }
        if s < 86_400 { return "\(s / 3600)h ago" }
        if s < 2 * 86_400 { return "yesterday" }
        return "\(s / 86_400)d ago"
    }

    /// "just now", "12 min ago", "2 h 5 min ago": the long form People and thread cards use.
    public static func agoLong(_ seconds: Double) -> String { whole(seconds) < 60 ? "just now" : "\(span(seconds)) ago" }

    /// "now", "2m", "3h", "3d", "2w": a row's corner. Nil from eight weeks on; the caller draws the date.
    public static func shortAge(_ seconds: Double) -> String? {
        let s = whole(seconds)
        if s < 60 { return "now" }
        let m = s / 60
        if m < 60 { return "\(m)m" }
        let h = m / 60
        if h < 24 { return "\(h)h" }
        let d = h / 24
        if d < 7 { return "\(d)d" }
        let w = d / 7
        return w < 8 ? "\(w)w" : nil
    }

    public enum DuckActivity: String, Sendable { case working, needsYou, error, idle, ready }

    /// "Working \u{00B7} 3 of 5", "Waiting on you", "Idle \u{00B7} 2h ago", "Hit an error \u{00B7} 5m ago", "Closed 3d ago".
    /// `idleSeconds` is the time since it last did anything (nil when unknown); `progress` is steps done and steps in all.
    public static func duckStatusLine(
        _ activity: DuckActivity, open: Bool, task: String?, progress: (Int, Int)?, idleSeconds: Double?
    ) -> String {
        guard open else { return idleSeconds.map { "Closed \(ago($0))" } ?? "Closed" }
        let task = task?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        switch activity {
        case .working:
            if let progress { return "Working \u{00B7} \(progress.0) of \(progress.1)" }
            return task.isEmpty ? "Working" : "Working on \(task)"
        case .needsYou: return "Waiting on you"
        case .ready: return "Ready for a job"
        case .idle, .error:
            let lead = activity == .error ? "Hit an error" : "Idle"
            return idleSeconds.map { "\(lead) \u{00B7} \(ago($0))" } ?? lead
        }
    }

    /// "3 Pads"; long ("3 Lily Pads") in running text. GLOSSARY.md: never "artboard".
    public static func pads(_ n: Int, long: Bool = false) -> String { count(n, long ? "Lily Pad" : "Pad") }
}
