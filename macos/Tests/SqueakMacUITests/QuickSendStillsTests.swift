import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// Offscreen stills of the quick-send popup, compared by eye with the approved mock (ushuaia/.context/mocks/quick-send/stills 01 to 10).
/// SwiftUI's `ImageRenderer` draws the app's own `QuickSendSurface` at the mock's 1280 x 720 over a drawn, blurred backdrop (the popup
/// itself is opaque) with the mock's content; no window is created, nothing is shown on any screen, no daemon or file of the live machine
/// is touched. PNGs go to SQUEAK_L9_SHOTS_DIR (default: .context/l9-shots in the newport-beach workspace).
@MainActor
final class QuickSendStillsTests: XCTestCase {
    private static let stage = CGSize(width: 1280, height: 720)

    private func outDir() -> String {
        ProcessInfo.processInfo.environment["SQUEAK_L9_SHOTS_DIR"] ?? "/Users/sibhi-zstch1643/conductor/workspaces/squeak/newport-beach/.context/l9-shots"
    }

    override func setUp() async throws { NSTimeZone.default = TimeZone(identifier: "UTC")! }

    // MARK: Fixtures

    private struct Mock: Decodable { var now: Int64; var cards: [Failable<WorkCard>] }

    private func mock() throws -> (now: Date, cards: [String: WorkCard]) {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("SqueakMacCoreTests/Fixtures/room-cards/mock-cards.json")
        let m = try JSONDecoder().decode(Mock.self, from: Data(contentsOf: path))
        let cards = m.cards.compactMap(\.value)
        return (Date(timeIntervalSince1970: Double(m.now) / 1000), Dictionary(uniqueKeysWithValues: cards.map { ($0.id, $0) }))
    }

    /// The mock's Ponds, newest first, with the tints of its tiles.
    private static let ponds: [(id: String, name: String, tint: Color)] = [
        ("p1", "heresay", Color(red: 0.43, green: 0.55, blue: 0.20)), ("p2", "squeak", Color(red: 0.62, green: 0.48, blue: 0.16)),
        ("p3", "rasanai", Color(red: 0.42, green: 0.32, blue: 0.62)), ("p4", "atlas", Color(red: 0.16, green: 0.46, blue: 0.52)),
        ("p5", "ledger", Color(red: 0.62, green: 0.28, blue: 0.28)), ("p6", "harbor", Color(red: 0.24, green: 0.50, blue: 0.38)),
        ("p7", "fieldnotes", Color(red: 0.60, green: 0.46, blue: 0.14)), ("p8", "kiln", Color(red: 0.30, green: 0.32, blue: 0.62)),
    ]

    /// 2026-12-09 12:00 UTC: "12m ago", "2h ago", Yesterday, Mon, Mon, Nov 28, Nov 21.
    private static let now = Date(timeIntervalSince1970: 1_796_817_600)

    private func state() -> QuickState {
        let s = QuickState()
        let n = Self.now.timeIntervalSince1970
        let ago: [Double] = [30, 12 * 60, 2 * 3600, 26 * 3600, 2 * 86_400 + 3600, 2 * 86_400 + 7200, 11 * 86_400, 18 * 86_400]
        s.ponds = zip(Self.ponds, ago).map { QuickSendInputs.Pond(id: $0.0.id, name: $0.0.name, lastActiveAt: Int64((n - $0.1) * 1000)) }
        s.pondId = "p1"
        s.now = { Self.now }
        s.tint = { id in Self.ponds.first { $0.id == id }?.tint ?? .gray }
        s.icon = { _, _ in nil }
        s.me = "Sibhimanyu"
        return s
    }

    private func mentionables() -> QuickSendInputs.Mentionables {
        QuickSendInputs.Mentionables(
            ducks: [.init(id: "d-hazel", name: "Hazel", colourSeed: "hazel7"), .init(id: "d-bean", name: "Bean", colourSeed: "bean1"), .init(id: "d-juniper", name: "Juniper", colourSeed: "juniper2")],
            members: [.init(name: "Priya")])
    }

    private func mentionRows(prefix: String = "") -> [QuickSendMentions.Row] {
        let ms = { (min: Double) in Int64((Self.now.timeIntervalSince1970 - min * 60) * 1000) }
        let ducks = [
            "d-hazel": Work.DuckView(id: "d-hazel", pond: "p1", sessionId: "s-hazel", working: true, changedAt: ms(3)),
            "d-bean": Work.DuckView(id: "d-bean", pond: "p1", sessionId: "s-bean", working: false, changedAt: ms(30)),
            "d-juniper": Work.DuckView(id: "d-juniper", pond: "p1", sessionId: "s-juniper", working: true, changedAt: ms(12)),
        ]
        return QuickSendMentions.rows(prefix: prefix, in: mentionables(), ducks: ducks, now: Self.now)
    }

    /// A picture of a code window, as the mock's thumbnail.
    private func screenPNG() -> Data {
        let w = 320, h = 214
        let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        ctx.setFillColor(CGColor(red: 0.13, green: 0.12, blue: 0.14, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        let bars: [(CGFloat, CGFloat, CGColor)] = [
            (0.55, 140, CGColor(red: 0.8, green: 0.55, blue: 0.5, alpha: 1)), (0.40, 120, CGColor(red: 0.45, green: 0.6, blue: 0.85, alpha: 1)),
            (0.46, 100, CGColor(red: 0.4, green: 0.8, blue: 0.5, alpha: 1)), (0.25, 70, CGColor(red: 0.85, green: 0.6, blue: 0.4, alpha: 1)),
        ]
        for (i, bar) in bars.enumerated() {
            ctx.setFillColor(bar.2)
            ctx.fill(CGRect(x: 40, y: CGFloat(h) - 70 - CGFloat(i) * 34, width: bar.1 * 1.6, height: 12))
        }
        ctx.setFillColor(CGColor(red: 1, green: 0.37, blue: 0.34, alpha: 1)); ctx.fillEllipse(in: CGRect(x: 14, y: h - 26, width: 11, height: 11))
        ctx.setFillColor(CGColor(red: 1, green: 0.74, blue: 0.18, alpha: 1)); ctx.fillEllipse(in: CGRect(x: 30, y: h - 26, width: 11, height: 11))
        let out = NSMutableData()
        let dest = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
        CGImageDestinationFinalize(dest)
        return out as Data
    }

    // MARK: The static field (a live NSTextView does not render offscreen)

    /// The field as the mock draws it: 15pt on 22, the placeholder when empty, a `@Name` as a chip, a caret at the end.
    private struct StaticField: View {
        let text: String
        let placeholder: String
        var names: [String] = []
        var caret = true
        var minLines = 2

        private var attributed: AttributedString {
            var a = AttributedString(text)
            for r in RoomMention.chipRanges(in: text, names: names) {
                let ns = text as NSString
                let word = ns.substring(with: NSRange(location: r.lowerBound, length: r.count))
                if let range = a.range(of: word) {
                    a[range].backgroundColor = Theme.success.opacity(0.16)
                    a[range].foregroundColor = Theme.success
                    a[range].font = .system(size: 15, weight: .semibold)
                }
            }
            return a
        }

        var body: some View {
            Group {
                if text.isEmpty {
                    (Text(verbatim: caret ? "\u{2502}" : "").foregroundColor(Theme.ink) + Text(verbatim: placeholder).foregroundColor(Theme.subtle))
                } else {
                    Text(attributed + AttributedString(caret ? "\u{2502}" : "")).foregroundColor(Theme.ink)
                }
            }
            .font(.system(size: 15)).lineSpacing(5)
            .frame(maxWidth: .infinity, minHeight: CGFloat(minLines) * 22, alignment: .topLeading)
            .padding(.horizontal, 4).padding(.top, 2)
        }
    }

    // MARK: Rendering

    private func backdrop(dark: Bool) -> some View {
        ZStack {
            (dark ? Color(red: 0.09, green: 0.08, blue: 0.06) : Color(red: 0.91, green: 0.89, blue: 0.86))
            RadialGradient(colors: [dark ? Color(red: 0.23, green: 0.18, blue: 0.27) : Color(red: 0.95, green: 0.85, blue: 0.77), .clear], center: .init(x: 0.15, y: 0.1), startRadius: 0, endRadius: 560)
            RadialGradient(colors: [dark ? Color(red: 0.14, green: 0.23, blue: 0.23) : Color(red: 0.81, green: 0.89, blue: 0.88), .clear], center: .init(x: 0.9, y: 0.9), startRadius: 0, endRadius: 600)
            RoundedRectangle(cornerRadius: 12).fill(dark ? Color(red: 0.12, green: 0.11, blue: 0.13) : Color(red: 0.98, green: 0.98, blue: 0.97)).frame(width: 760, height: 480).position(x: 520, y: 390)
            RoundedRectangle(cornerRadius: 12).fill(dark ? Color(red: 0.15, green: 0.19, blue: 0.25) : Color(red: 0.91, green: 0.93, blue: 0.97)).frame(width: 520, height: 360).position(x: 960, y: 470)
        }
        .padding(-60).blur(radius: 18).overlay((dark ? Color.black.opacity(0.28) : Color.white.opacity(0.12)))
    }

    private func write<V: View>(_ name: String, dark: Bool = true, surface: V) throws {
        NSAppearance.current = NSAppearance(named: dark ? .darkAqua : .aqua)
        let view = ZStack(alignment: .topLeading) {
            backdrop(dark: dark)
            surface.padding(.leading, 340).padding(.top, 132)
        }
        .frame(width: Self.stage.width, height: Self.stage.height)
        .clipped()
        .environment(\.colorScheme, dark ? .dark : .light)
        let r = ImageRenderer(content: view)
        r.scale = 2
        let image = try XCTUnwrap(r.nsImage, "\(name) did not render")
        let rep = try XCTUnwrap(NSBitmapImageRep(data: try XCTUnwrap(image.tiffRepresentation)))
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try FileManager.default.createDirectory(atPath: outDir(), withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: outDir() + "/\(name).png"))
    }

    private func surface(_ s: QuickState, text: String = "", names: [String] = [], placeholder: String? = nil, task: AnyView? = nil) -> some View {
        QuickSendSurface(state: s, taskSection: task) {
            StaticField(text: text, placeholder: placeholder ?? "Message the \(s.pondName) Room\u{2026}", names: names, minLines: QuickSendMetrics.fieldMinLines(listOpen: !s.mentionRows.isEmpty))
        }
    }

    private func typed(_ s: QuickState, _ text: String) { s.text = text }

    // MARK: The ten stills

    func testStill01Empty() throws {
        let s = state()
        try write("01", surface: surface(s))
    }

    func testStill02AtMention() throws {
        let s = state()
        s.text = "Can you take another look at the retry backoff? @"
        s.mentionRows = mentionRows()
        s.mentionAt = CGPoint(x: 340, y: 66)
        try write("02", surface: surface(s, text: s.text))
    }

    private func attached(_ s: QuickState) {
        s.attachments.add(QuickSendCapture(mode: .screen, png: screenPNG(), sourceApp: "Xcode"))
        s.attachments.addFile(name: "backoff-trace.log", data: Data(repeating: 65, count: 14 * 1024))
    }

    private let longText = "@Hazel the retry backoff looks wrong again. The trace is attached, and the screenshot shows the failing run in Xcode right now. Can you check whether the cap is applied before or after jitter?"

    func testStill03TokenScreenFile() throws {
        let s = state()
        s.text = longText
        attached(s)
        try write("03", surface: surface(s, text: longText, names: ["Hazel"]))
    }

    func testStill04PondPicker() throws {
        let s = state()
        s.text = "Where did the invite flow land?"
        s.pondQueryStatic = true
        s.pondPickerOpen = true
        s.pondHighlight = "p2"
        try write("04", surface: surface(s, text: s.text))
    }

    func testStill05Sent() throws {
        let s = state()
        s.sent = QuickState.Sent(pondName: "heresay", tint: Self.ponds[0].tint, icon: nil, line: QuickSendRouting.mentionLine(["Hazel"]))
        s.drainFraction = 0.62
        try write("05", surface: surface(s))
    }

    func testStill06Light() throws {
        let s = state()
        s.text = longText
        attached(s)
        try write("06", dark: false, surface: surface(s, text: longText, names: ["Hazel"]))
    }

    /// The Room's own views, in the popup's look, for a card.
    private func card(_ c: WorkCard, now: Date) -> AnyView {
        AnyView(WorkCardView(card: c, fixedNow: now).environment(\.workCardLook, .popup))
    }

    private func taskState(_ c: WorkCard, kind: NotificationWorkRef.Kind) -> QuickState {
        let s = state()
        s.taskRef = NotificationWorkRef(pondId: "p1", taskId: c.id, kind: kind)
        s.taskCard = c
        return s
    }

    func testStill07NotificationFinished() throws {
        let m = try mock()
        let c = try XCTUnwrap(m.cards["t-done-1"])
        let s = taskState(c, kind: .finished)
        s.text = QuickSendTask.prefill(duckName: c.duck.name)
        try write("07", surface: surface(s, text: s.text, names: ["Hazel"], task: AnyView(QuickDoneBody(card: c))))
    }

    func testStill08NotificationQuestion() throws {
        let m = try mock()
        let c = try XCTUnwrap(m.cards["t-ask"])
        let s = taskState(c, kind: .question)
        try write("08", surface: surface(s, placeholder: "Or reply to the heresay Room\u{2026}", task: card(c, now: m.now)))
    }

    func testStill09NotificationApproval() throws {
        let m = try mock()
        let c = try XCTUnwrap(m.cards["t-approve"])
        let s = taskState(c, kind: .approval)
        try write("09", surface: surface(s, placeholder: "Or reply to the heresay Room\u{2026}", task: card(c, now: m.now)))
    }

    func testStill10NotificationActed() throws {
        let m = try mock()
        var c = try XCTUnwrap(m.cards["t-ask"])
        let d = WorkDecision(kind: .answer, choice: "Money first: fees and refunds", by: .init(id: "owner", name: "Sibhimanyu"), at: 1_800_000_000_000)
        if case .question(let id, let text, let options, let free, _)? = c.moment { c.moment = .question(requestId: id, text: text, options: options, freeText: free, answered: d) }
        let s = taskState(c, kind: .question)
        s.drainFraction = 0.62
        XCTAssertEqual(s.taskPhase, .acted(stamp: "You chose Money first: fees and refunds \u{00B7} sent to Hazel"))
        try write("10", surface: surface(s))
    }
}
