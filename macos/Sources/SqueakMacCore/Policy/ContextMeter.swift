import Foundation

// The Duck header's context meter (21.17): its words and its `contextMeter` switch. Owns the text only; must not compute
// a percent or a threshold (the percent is the daemon's `contextPercent`, the tint is `ContextFormat.level`).

public enum ContextMeter {
    /// UserDefaults key: On by default: absent reads on; `defaults write com.squeak.mac contextMeter -bool false` turns it off.
    public static let key = "contextMeter"
    public static func isOn(_ defaults: UserDefaults = .standard) -> Bool { defaults.object(forKey: key) == nil ? true : defaults.bool(forKey: key) }

    /// "context 72%", whole percent clamped to 0...100; nil while the percent is unknown (nothing is drawn, never a fake 0).
    public static func text(percent: Double?) -> String? {
        guard let percent, percent.isFinite else { return nil }
        return "context \(Int(min(max(percent, 0), 100).rounded()))%"
    }
}
