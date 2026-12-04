// The classic layout is gone (DESIGN.md 8.12): the redesigned window (Duck avatar row, Pond-scoped rail and work pane,
// restyled Pond rows) is the only layout. `isNew` stays a constant only because the Room's files still read it; it has no
// setting and reads no UserDefaults. New code must not read it (`ClassicLayoutScanTests` lists the allowed files);
// delete this type once the Room reads are gone.
public struct MacLayoutPreference: Sendable {
    public static let shared = MacLayoutPreference()
    public let isNew = true
}
