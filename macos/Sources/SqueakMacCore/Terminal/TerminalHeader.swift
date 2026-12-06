import Foundation

/// The Terminal's header row (DESIGN.md Terminal panel): which shell, where, and a chip per shell only when there is more
/// than one. There is no "Terminal" title: the rail icon and the container already say what this is. Pure words.
public enum TerminalHeaderPlan {
    /// "~/conductor/repos/squeak" for a folder under home, the path as it is otherwise.
    public static func cwdLabel(_ folder: String, home: String = NSHomeDirectory()) -> String {
        let h = home.hasSuffix("/") ? String(home.dropLast()) : home
        if folder == h { return "~" }
        if !h.isEmpty, folder.hasPrefix(h + "/") { return "~" + folder.dropFirst(h.count) }
        return folder
    }

    /// One chip per shell ("zsh", "zsh 2"), or none while there is only the one (its name is already the header's).
    public static func chips(shellName: String, count: Int) -> [String] {
        guard count > 1 else { return [] }
        return (1...count).map { $0 > 1 ? "\(shellName) \($0)" : shellName }
    }
}
