import Foundation

/// How many Stream chips fit one row (the rest go behind a "+N" chip). Pure: the view measures, this decides.
public enum StreamChipFit {
    /// The most chips, from the first, that fit `available` points together with the "+N" chip that stands for the rest.
    /// `widths` are the chips' own widths in order; `overflowWidth` is the "+N" chip's width (the widest it can be). With
    /// everything fitting there is no "+N" chip. Down to none shown (just "+N") when not even one fits.
    /// Width not yet measured (`available` or a chip width not above 0) shows every chip, so the first frame never flickers.
    public static func visibleCount(widths: [Double], overflowWidth: Double, spacing: Double, available: Double) -> Int {
        guard !widths.isEmpty else { return 0 }
        guard available > 0, widths.allSatisfy({ $0 > 0 }) else { return widths.count }
        let all = widths.reduce(0, +) + spacing * Double(widths.count - 1)
        if all <= available { return widths.count }
        var used = 0.0
        var shown = 0
        for (i, w) in widths.enumerated() {
            let next = used + w + (i > 0 ? spacing : 0)
            // The row with `i + 1` chips and the "+N" chip after them.
            if next + spacing + overflowWidth > available { break }
            used = next
            shown = i + 1
        }
        return shown
    }

    /// "+3": the hidden count.
    public static func overflowLabel(hidden: Int) -> String { "+\(hidden)" }
}
