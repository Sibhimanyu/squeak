import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// Offscreen stills of the Room cards, compared by eye with the approved mock (ushuaia/.context/mocks/room-cards/stills 01 to 07).
/// SwiftUI's `ImageRenderer` draws the app's own views at a fixed size in the dark appearance with the mock's content (the fixture
/// `Fixtures/room-cards/mock-cards.json`); no window is created, nothing is shown on any screen, no daemon or file of the live machine is
/// touched. PNGs go to SQUEAK_L7_SHOTS_DIR (default: .context/l7-shots in the newport-beach workspace).
@MainActor
final class RoomCardsStillsTests: XCTestCase {
    private static let width: CGFloat = 900
    private static let hazel = "s-hazel", bean = "s-bean", pip = "s-pip"

    private func outDir() -> String {
        ProcessInfo.processInfo.environment["SQUEAK_L7_SHOTS_DIR"] ?? "/Users/sibhi-zstch1643/conductor/workspaces/squeak/newport-beach/.context/l7-shots"
    }

    // MARK: Fixtures

    private struct Mock: Decodable { var now: Int64; var cards: [Failable<WorkCard>] }

    private func mock() throws -> (now: Date, cards: [String: WorkCard]) {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("SqueakMacCoreTests/Fixtures/room-cards/mock-cards.json")
        let m = try JSONDecoder().decode(Mock.self, from: Data(contentsOf: path))
        let cards = m.cards.compactMap(\.value)
        return (Date(timeIntervalSince1970: Double(m.now) / 1000), Dictionary(uniqueKeysWithValues: cards.map { ($0.id, $0) }))
    }

    // MARK: Rendering

    /// The Room's ground (the warm opaque dark with the Pond's wash from the top) as a still's backdrop.
    private func frame<V: View>(@ViewBuilder _ content: () -> V) -> some View {
        content()
            .padding(.horizontal, 48).padding(.vertical, 26)
            .frame(width: Self.width, alignment: .topLeading)
            .background(alignment: .top) {
                ZStack(alignment: .top) {
                    Theme.bg
                    LinearGradient(colors: [Color(red: 0.647, green: 0.839, blue: 0.353).opacity(0.08), .clear], startPoint: .top, endPoint: .bottom).frame(height: 160)
                }
            }
            .environment(\.roomSideInset, 12)
            .environment(\.roomStaticText, true)
            .environment(\.colorScheme, .dark)
    }

    private func write<V: View>(_ name: String, _ view: V) throws {
        NSAppearance.current = NSAppearance(named: .darkAqua)
        let r = ImageRenderer(content: view.fixedSize(horizontal: false, vertical: true))
        r.scale = 2
        r.proposedSize = ProposedViewSize(width: Self.width, height: nil)
        let image = try XCTUnwrap(r.nsImage, "\(name) did not render")
        let rep = try XCTUnwrap(NSBitmapImageRep(data: try XCTUnwrap(image.tiffRepresentation)))
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try FileManager.default.createDirectory(atPath: outDir(), withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: outDir() + "/\(name).png"))
    }

    private func liveCard(_ c: WorkCard, now: Date, writing: Bool = false, field: String? = nil) -> some View {
        WorkCardView(card: c, fixedNow: now, staticField: field, writing: writing)
            .roomSideInsets().padding(.vertical, 8)
    }

    private func label(_ text: String) -> some View {
        Text(verbatim: text).font(.system(size: 11)).foregroundStyle(Theme.subtle).padding(.leading, 12).padding(.top, 6)
    }

    private func doneRow(_ c: WorkCard, continues: Bool = false, open: Bool = false) -> some View {
        RoomDoneRowView(row: { var r = RoomWorkRow(card: c, at: c.endedAt ?? 0); r.continuesGroup = continues; return r }(), startsOpen: open)
    }

    private func duckRow(_ name: String, session: String, at: Int64, text: String, expanded: Bool = false) -> some View {
        RoomRow(
            first: true, avatar: { DuckAvatar(sessionId: session) }, at: at, id: name + text,
            header: { RoomNameLine(tag: nil, at: at) { Text(verbatim: name).font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold)).foregroundStyle(Theme.ink) } },
            content: { RoomTextPart(text: text, tone: .normal, name: name, bubble: true, open: nil) })
            .padding(.top, CGFloat(RoomRowPlan.groupLead))
    }

    // MARK: The seven stills

    override func setUp() async throws {
        // The still's clocks read in one zone, so the PNGs are the same on every Mac.
        NSTimeZone.default = TimeZone(identifier: "UTC")!
    }

    func testStill01Working() throws {
        let m = try mock()
        try write("01", frame {
            VStack(alignment: .leading, spacing: 0) {
                liveCard(try! XCTUnwrap(m.cards["t-audit"]), now: m.now)
                label("Same card, a picked-up task")
                liveCard(try! XCTUnwrap(m.cards["t-relay"]), now: m.now)
            }
        }.environment(\.roomNameDay, "Today"))
    }

    func testStill02Question() throws {
        let m = try mock()
        try write("02", frame {
            VStack(alignment: .leading, spacing: 0) {
                liveCard(try! XCTUnwrap(m.cards["t-ask"]), now: m.now)
                label("After \"Write a different answer\": the field opens inside the card")
                liveCard(try! XCTUnwrap(m.cards["t-ask-writing"]), now: m.now, writing: true, field: "Start with refunds, then access. Skip messaging for now")
                label("After answering: the card settles, the amber edge goes, work resumes")
                liveCard(try! XCTUnwrap(m.cards["t-answered"]), now: m.now)
            }
        })
    }

    func testStill03Approval() throws {
        let m = try mock()
        try write("03", frame { liveCard(try! XCTUnwrap(m.cards["t-approve"]), now: m.now) })
    }

    func testStill04DoneFoldedGrouped() throws {
        let m = try mock()
        // 11:42, 11:20 and 10:58 today (UTC), and Bean at 09:15: the fixture's end times are shifted onto that day.
        func at(_ id: String, _ h: Int, _ min: Int) -> WorkCard {
            var c = m.cards[id]!
            let day = Calendar(identifier: .gregorian).startOfDay(for: m.now)
            c.endedAt = Int64(day.addingTimeInterval(Double(h * 3600 + min * 60)).timeIntervalSince1970 * 1000)
            return c
        }
        try write("04", frame {
            VStack(alignment: .leading, spacing: 0) {
                doneRow(at("t-done-1", 11, 42), open: true)
                doneRow(at("t-done-2", 11, 20), continues: true)
                doneRow(at("t-done-3", 10, 58), continues: true)
                Color.clear.frame(height: 6)
                doneRow(at("t-done-4", 9, 15))
            }
        }.environment(\.roomNameDay, "Today"))
    }

    func testStill05PlainDuckMessage() throws {
        let t0: Int64 = 1_800_000_000_000
        let day = Int64(Calendar(identifier: .gregorian).startOfDay(for: Date(timeIntervalSince1970: 1_800_000_000)).timeIntervalSince1970 * 1000)
        func clock(_ h: Int, _ m: Int) -> Int64 { day + Int64(h * 3600 + m * 60) * 1000 }
        _ = t0
        let long = "Quick note on the relay before anyone ships: the backoff I added doubles the wait on every failure up to 60 seconds, but the queue consumer still retries instantly when it restarts, so a crash loop would hammer the relay. I left that alone because it is a separate change and touches the deploy config, which I did not want to alter without asking."
        let open = "Quick note on the relay before anyone ships: the backoff doubles the wait on every failure up to 60 seconds.\n\nThe queue consumer still retries instantly on restart, so a crash loop would hammer the relay.\n\nI left that alone: it is a separate change and touches the deploy config. Say so and I will open it as its own Task with a test."
        try write("05", frame {
            VStack(alignment: .leading, spacing: 0) {
                duckRow("Pip", session: "pip3", at: clock(12, 5), text: "Staging is up. Sparkle appcast for 0.2.55 is ready whenever you are.")
                duckRow("Bean", session: "bean1", at: clock(12, 9), text: long)
                label("Expanded: still bounded, then it hands off to the thread")
                RoomRow(
                    first: true, avatar: { DuckAvatar(sessionId: "bean1") }, at: clock(12, 9), id: "open",
                    header: { RoomNameLine(tag: nil, at: clock(12, 9)) { Text(verbatim: "Bean").font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold)).foregroundStyle(Theme.ink) } },
                    content: { DuckBubble(text: open, name: "Bean", startsExpanded: true).padding(.top, 3) })
                    .padding(.top, CGFloat(RoomRowPlan.groupLead))
            }
        }.environment(\.roomNameDay, "Today"))
    }

    func testStill06Overview() throws {
        let m = try mock()
        let day = Calendar(identifier: .gregorian).startOfDay(for: m.now)
        func ms(_ dayOffset: Int, _ h: Int, _ min: Int) -> Int64 { Int64(day.addingTimeInterval(Double(dayOffset * 86_400 + h * 3600 + min * 60)).timeIntervalSince1970 * 1000) }
        var d1 = m.cards["t-done-2"]!; d1.endedAt = ms(-1, 17, 40)
        d1.outcomeView = WorkCardExtras.Outcome(
            sentence: "Report sheet exports to PDF without the clipped footer", bullets: ["Footer measured after wrapping", "PDF test added"],
            chips: [WorkCardExtras.Chip(kind: .pr, label: "PR #147", target: ""), WorkCardExtras.Chip(kind: .steps, label: "8 steps \u{00B7} 5m")])
        var d2 = m.cards["t-done-3"]!; d2.endedAt = ms(-1, 16, 55)
        d2.outcomeView = WorkCardExtras.Outcome(
            sentence: "Release notes drafted for 0.2.54", bullets: ["Three user-facing changes listed"],
            chips: [WorkCardExtras.Chip(kind: .file, label: "CHANGELOG.md", target: "CHANGELOG.md"), WorkCardExtras.Chip(kind: .steps, label: "3 steps \u{00B7} 1m")])
        let threads = RoomThreadContext(
            enabled: true, summary: { _, _ in "2 replies \u{00B7} Hazel" }, replier: { _ in "hazel7" })
        let header = RoomCardsChrome.header(pond: "heresay", ducks: 3, counts: AttentionHeader(working: 2, needsYou: 1))
        try write("06", frame {
            VStack(alignment: .leading, spacing: 0) {
                RoomCountsHeader(header: header).padding(.horizontal, 12)
                RoomDaySeparator(label: "Yesterday")
                doneRow(d1)
                doneRow(d2, continues: true)
                RoomDaySeparator(label: "Today")
                RoomRow(
                    first: true, avatar: { PersonAvatar(name: "Sibhimanyu", size: CGFloat(RoomRowPlan.avatar), tintId: "owner") }, at: ms(0, 9, 2), id: "person",
                    header: { RoomNameLine(tag: nil, at: ms(0, 9, 2)) { Text(verbatim: "Sibhimanyu").font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold)).foregroundStyle(Theme.ink) } },
                    content: { RoomRowBody(text: "Hi"); RoomRepliesLine(postId: "p1") })
                    .padding(.top, CGFloat(RoomRowPlan.groupLead))
                    .environment(\.roomThreadContext, threads)
                liveCard(m.cards["t-relay"]!, now: m.now)
                liveCard(m.cards["t-ask"]!, now: m.now)
                ComposerCard(focused: false, cornerRadius: 14) { EmptyView() } top: { EmptyView() } field: {
                    Text(verbatim: RoomCardsChrome.composerPlaceholder(duckNames: ["Hazel"])).font(.system(size: 14)).foregroundStyle(Theme.subtle)
                        .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading).padding(.horizontal, 12)
                } leading: { EmptyView() } trailing: { DuckSendDisc(enabled: false) }
                    .padding(.horizontal, 12).padding(.top, 14)
            }
        })
    }

    func testStill07Hover() throws {
        let day = Int64(Calendar(identifier: .gregorian).startOfDay(for: Date(timeIntervalSince1970: 1_800_000_000)).timeIntervalSince1970 * 1000)
        func clock(_ h: Int, _ m: Int) -> Int64 { day + Int64(h * 3600 + m * 60) * 1000 }
        let threads = RoomThreadContext(enabled: true, summary: { _, _ in "2 replies \u{00B7} Hazel" }, replier: { _ in "hazel7" })
        try write("07", frame {
            VStack(alignment: .leading, spacing: 0) {
                RoomRow(
                    first: true, avatar: { PersonAvatar(name: "Sibhimanyu", size: CGFloat(RoomRowPlan.avatar), tintId: "owner") }, at: clock(9, 2), id: "p",
                    header: { RoomNameLine(tag: nil, at: clock(9, 2)) { Text(verbatim: "Sibhimanyu").font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold)).foregroundStyle(Theme.ink) } },
                    content: { RoomRowBody(text: "Hi") })
                RoomRow(
                    first: true, avatar: { DuckAvatar(sessionId: "hazel7") }, at: clock(9, 3), actions: [.reply, .openThread, .copy], openLabel: "Open Hazel", open: {},
                    id: "h", forceHover: true,
                    header: { RoomNameLine(tag: nil, at: clock(9, 3)) { Text(verbatim: "Hazel").font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold)).foregroundStyle(Theme.ink) } },
                    content: {
                        RoomTextPart(text: "Morning. I read the repo overnight. Want a pre-launch audit of fees and access?", tone: .normal, name: "Hazel", bubble: true, open: nil)
                        RoomRepliesLine(postId: "p2")
                    })
                    .padding(.top, CGFloat(RoomRowPlan.groupLead)).environment(\.roomThreadContext, threads)
                duckRow("Pip", session: "pip3", at: clock(9, 20), text: "Staging is up.")
            }
        })
    }
}
