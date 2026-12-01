import Foundation

/// "now" / "2m" / "1h" / "3d" / "2w", then a short date for anything older than ~8 weeks.
public enum ShortRelativeTime {
    public static func format(_ date: Date, now: Date = Date()) -> String {
        // Words says "now" for the future too (clock skew); from eight weeks on it is nil and the date is drawn here.
        if let short = Words.shortAge(now.timeIntervalSince(date)) { return short }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        let sameYear = Calendar.current.component(.year, from: date) == Calendar.current.component(.year, from: now)
        f.dateFormat = sameYear ? "d MMM" : "d MMM yyyy"
        return f.string(from: date)
    }
}
