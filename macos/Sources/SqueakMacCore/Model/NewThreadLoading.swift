import Foundation

/// How long the New duck page may say "Loading…". The page reads the models, presets, projects and workspaces before it can show
/// its card; one of those reads that never answers left the spinner up forever (a known Codex Duck with no project, 2026-12-06).
/// After `giveUpAfter` the page stops waiting: it shows its card with what it has and the sentence below.
public enum NewThreadLoading {
    public static let giveUpAfter: TimeInterval = 10
    public static let timedOutWords = "Some of your projects did not load in time. You can start here, or reopen this page to try again."

    /// Whether the page should stop showing "Loading…" now.
    public static func shouldGiveUp(loading: Bool, since: Date, now: Date) -> Bool {
        loading && now.timeIntervalSince(since) >= giveUpAfter
    }
}
