import Foundation

/// The sidebar's second line for a Duck row. The daemon words it ("Needs you: approval", "Idle · 2d. Mention to wake");
/// the Mac only decides whether a row has one and how tall the row is. Row height grows only for a row with a caption.
public enum DuckRowCaption {
    /// The caption line of the row, in points (the 11pt `meta` line).
    public static let lineHeight: Double = 14

    /// The daemon's caption trimmed to one line; nil when it is absent or blank.
    public static func clean(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let line = raw.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
        return line.isEmpty ? nil : line
    }

    /// The caption a row draws: only a Duck's row, and only when the daemon sent one.
    public static func shown(caption: String?, isDuck: Bool) -> String? {
        isDuck ? clean(caption) : nil
    }

    /// The row's height: the single 28pt line, taller only when it carries a caption.
    public static func rowHeight(caption: String?) -> Double {
        let base = Tokens.Workbench.chatRowHeight
        return clean(caption) == nil ? base : base + lineHeight
    }
}
