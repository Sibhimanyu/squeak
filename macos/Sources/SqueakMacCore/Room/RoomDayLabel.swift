import Foundation

/// The label on a Room's day divider (19.8): "Today", "Yesterday", then the weekday and date ("Tuesday 25 Nov"), with the year
/// only when it is not the current one ("Tuesday 30 Dec 2025"). One pure function: the calendar, the clock and the locale are
/// passed in, so a test never reads the real ones. Day edges follow `calendar` (its time zone, DST and year turns included).
public enum RoomDayLabel {
    public static func divider(_ at: Int64, now: Date, calendar: Calendar, locale: Locale = .current) -> String {
        let d = Date(timeIntervalSince1970: Double(at) / 1000)
        if calendar.isDate(d, inSameDayAs: now) { return "Today" }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(d, inSameDayAs: y) { return "Yesterday" }
        let sameYear = calendar.component(.year, from: d) == calendar.component(.year, from: now)
        let f = DateFormatter()
        f.calendar = calendar; f.timeZone = calendar.timeZone; f.locale = locale
        f.setLocalizedDateFormatFromTemplate(sameYear ? "EEEEdMMM" : "EEEEdMMMy")
        return f.string(from: d)
    }
}
