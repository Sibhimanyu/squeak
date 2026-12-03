import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct RoomSearchTests {
    func msg(_ id: String, _ text: String, by a: RoomMessageAuthor = .me, files: [RoomAttachment] = []) -> RoomMessage {
        RoomMessage(id: id, at: 1, author: a, parts: [.text(text, .normal)], attachments: files)
    }
    func group(_ ms: [RoomMessage], by a: RoomMessageAuthor = .me) -> RoomItem { .group(RoomMessageGroup(author: a, messages: ms)) }
    func task(_ id: String, title: String, result: String? = nil) -> RoomItem {
        var card = RoomTaskCard(taskId: id, title: title, state: .done, stateLabel: "Done", opens: nil, discussion: [], excluded: [], canDrop: false)
        card.result = result
        return .system(RoomSystemLine(id: "task:" + id, at: 1, text: title, jobId: nil, buttons: [], task: card))
    }
    var room: [RoomItem] {
        [
            .day(id: "day", label: "Today"),
            group([msg("m1", "Ship the export button"), msg("m2", "Zoë is on the icon")], by: .person("Anya")),
            task("t1", title: "Fix the login redirect", result: "Redirect now keeps the path"),
            group([msg("m3", "thanks")], by: .duck(nil, sessionId: "s1", fallbackName: "Pixel", agent: nil)),
        ]
    }
    func targets(_ q: String) -> [String] { RoomSearch.matches(in: room, query: q).map(\.target) }

    @Test func searchFindsATaskByItsTitle() {
        let found = RoomSearch.matches(in: room, query: "login")
        #expect(found == [RoomSearchMatch(target: "task:t1", kind: .task)])
    }

    @Test func aTaskIsAlsoFoundByItsResultLine() { #expect(targets("keeps the path") == ["task:t1"]) }

    @Test func caseAndDiacriticsDoNotMatter() {
        #expect(targets("ZOE") == ["m2"])
        #expect(targets("zoë") == ["m2"])
        #expect(RoomSearch.fold("Café") == RoomSearch.fold("cafe"))
    }

    @Test func anEmptyOrBlankQueryFindsNothing() {
        #expect(targets("").isEmpty)
        #expect(targets("   ").isEmpty)
    }

    @Test func authorNamesMatchTheFirstRowOfARunOnly() {
        let found = RoomSearch.matches(in: room, query: "anya")
        #expect(found == [RoomSearchMatch(target: "m1", kind: .author)])
        #expect(targets("pixel") == ["m3"])
    }

    @Test func resultsComeInTheOrderTheRoomIsDrawn() { #expect(targets("t") == ["m1", "m2", "task:t1", "m3"]) }

    @Test func aFileNameIsSearchable() {
        let items = [group([msg("m1", "see attached", files: [RoomAttachment(id: "a", kind: .file, name: "Budget.pdf")])])]
        #expect(RoomSearch.matches(in: items, query: "budget").map(\.target) == ["m1"])
    }

    @Test func aTaskInAFoldedRunIsFoundUnderTheRunsVisibleLine() {
        var latest = RoomSystemLine(id: "a", at: 1, text: "latest", jobId: nil, buttons: [])
        latest.earlier = [RoomSystemLine(id: "old", at: 1, text: "took the icon work", jobId: nil, buttons: [])]
        #expect(RoomSearch.matches(in: [.system(latest)], query: "icon work") == [RoomSearchMatch(target: "a", kind: .line)])
    }

    @Test func steppingWrapsBothWays() {
        let m = RoomSearch.matches(in: room, query: "t")
        #expect(RoomSearch.step(from: nil, in: m, forward: true) == "m1")
        #expect(RoomSearch.step(from: nil, in: m, forward: false) == "m3")
        #expect(RoomSearch.step(from: "m3", in: m, forward: true) == "m1")
        #expect(RoomSearch.step(from: "m1", in: m, forward: false) == "m3")
        #expect(RoomSearch.step(from: "m2", in: m, forward: true) == "task:t1")
        #expect(RoomSearch.step(from: "gone", in: m, forward: true) == "m1")
        #expect(RoomSearch.step(from: "m1", in: [], forward: true) == nil)
    }

    @Test func theActiveMatchSurvivesNewMessagesAndFallsBackToTheFirst() {
        let m = RoomSearch.matches(in: room, query: "t")
        #expect(RoomSearch.reconcile(active: "m2", in: m) == "m2")
        #expect(RoomSearch.reconcile(active: "gone", in: m) == "m1")
        #expect(RoomSearch.reconcile(active: "m2", in: []) == nil)
    }

    @Test func theCountReadsNOfM() {
        let m = RoomSearch.matches(in: room, query: "t")
        #expect(RoomSearch.countText(active: "m2", in: m, query: "t") == "2 of 4")
        #expect(RoomSearch.countText(active: nil, in: m, query: "t") == "1 of 4")
        #expect(RoomSearch.countText(active: nil, in: [], query: "zzz") == "No matches")
        #expect(RoomSearch.countText(active: nil, in: [], query: " ") == "")
    }

    @Test func theEmptyLineAvoidsInternalWords() {
        #expect(RoomSearch.emptyLine == "No matches in the loaded Room")
        for w in ["pond", "host", "branch", "git"] { #expect(!(RoomSearch.emptyLine + RoomSearch.coverage + RoomSearch.placeholder).lowercased().contains(w)) }
    }

    @Test func findInRoomIsRegisteredAsCommandF() {
        #expect(ShortcutRegistry.keycap(.findInRoom) == "⌘F")
        #expect(ShortcutRegistry.duplicates().isEmpty)
    }
}

@Suite struct RoomDayLabelTests {
    func cal(_ tz: String) -> Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: tz)!; return c }
    func ms(_ iso: String) -> Int64 { Int64(ISO8601DateFormatter().date(from: iso)!.timeIntervalSince1970 * 1000) }
    func now(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }
    let gb = Locale(identifier: "en_GB")

    @Test func tableAroundMidnightDstAndTheYear() {
        let london = cal("Europe/London"), ny = cal("America/New_York"), utc = cal("UTC")
        // (message, now, calendar, expected)
        let rows: [(String, String, Calendar, String)] = [
            // midnight: one second either side of it
            ("2025-11-25T23:59:59Z", "2025-11-26T00:00:01Z", utc, "Yesterday"),
            ("2025-11-26T00:00:00Z", "2025-11-26T00:00:01Z", utc, "Today"),
            ("2025-11-24T23:59:59Z", "2025-11-26T00:00:01Z", utc, "Monday 24 Nov"),
            // the day edge is the calendar's, not UTC's: 23:30 UTC is already tomorrow in London in summer
            ("2025-07-01T23:30:00Z", "2025-07-02T08:00:00Z", london, "Today"),
            ("2025-07-01T21:30:00Z", "2025-07-02T08:00:00Z", london, "Yesterday"),
            // DST: the 23-hour day (spring forward) and the 25-hour day (fall back) are each still one day
            ("2025-03-29T12:00:00Z", "2025-03-30T12:00:00Z", london, "Yesterday"),
            ("2025-03-30T00:30:00Z", "2025-03-30T22:30:00Z", london, "Today"),
            ("2025-03-30T23:30:00Z", "2025-03-31T12:00:00Z", london, "Today"),
            ("2025-10-25T23:30:00Z", "2025-10-26T22:30:00Z", london, "Today"),
            ("2025-10-25T12:00:00Z", "2025-10-26T22:30:00Z", london, "Yesterday"),
            ("2025-11-02T06:30:00Z", "2025-11-02T23:00:00Z", ny, "Today"),
            ("2025-11-01T12:00:00Z", "2025-11-02T23:00:00Z", ny, "Yesterday"),
            // older: weekday and date, no year in the current year
            ("2025-11-25T12:00:00Z", "2025-11-30T12:00:00Z", utc, "Tuesday 25 Nov"),
            ("2025-01-01T12:00:00Z", "2025-11-30T12:00:00Z", utc, "Wednesday 1 Jan"),
            // the year turn: yesterday is still Yesterday, the day before names its year
            ("2025-12-31T23:59:00Z", "2026-01-01T00:01:00Z", utc, "Yesterday"),
            ("2025-12-30T12:00:00Z", "2026-01-01T00:01:00Z", utc, "Tuesday, 30 Dec 2025"),
            ("2024-02-29T12:00:00Z", "2026-01-01T00:01:00Z", utc, "Thursday, 29 Feb 2024"),
            // a message from "tomorrow" (clock skew) is a plain date, never "Today"
            ("2025-11-27T12:00:00Z", "2025-11-26T12:00:00Z", utc, "Thursday 27 Nov"),
        ]
        for (m, n, c, want) in rows {
            #expect(RoomDayLabel.divider(ms(m), now: now(n), calendar: c, locale: gb) == want, "\(m) at \(n)")
        }
    }

    @Test func theDateFollowsTheLocale() {
        let utc = cal("UTC")
        let us = RoomDayLabel.divider(ms("2025-11-25T12:00:00Z"), now: now("2025-11-30T12:00:00Z"), calendar: utc, locale: Locale(identifier: "en_US"))
        #expect(us == "Tuesday, Nov 25")
        let fr = RoomDayLabel.divider(ms("2025-11-25T12:00:00Z"), now: now("2025-11-30T12:00:00Z"), calendar: utc, locale: Locale(identifier: "fr_FR"))
        #expect(fr.lowercased().hasPrefix("mardi"))
    }
}

@Suite struct RoomChipPlanTests {
    func file(_ name: String, kind: RoomAttachmentKind = .file, url: String = "/a") -> RoomAttachment { RoomAttachment(id: "a", kind: kind, name: name, size: 1500, url: url) }

    @Test func theChipHasOneFixedSize() {
        #expect(RoomChipPlan.height == 44)
        #expect(RoomChipPlan.thumbSide == 32)
        #expect(RoomChipPlan.thumbSide + 2 * RoomChipPlan.padding <= RoomChipPlan.height)
        #expect(RoomChipPlan.thumbPixels == Int(RoomChipPlan.thumbSide) * 2)
    }

    @Test func picturesShowAPreviewAndFilesTheirIcon() {
        #expect(RoomChipPlan.thumb(for: file("a.png", kind: .image)) == .picture)
        #expect(RoomChipPlan.thumb(for: file("a.pdf")) == .fileIcon)
    }

    @Test func clicksOpenInSqueaksViewerOrTheSystem() {
        #expect(RoomChipPlan.route(for: file("shot.png", kind: .image)) == .pondTab)
        #expect(RoomChipPlan.route(for: file("spec.pdf")) == .pondTab)
        #expect(RoomChipPlan.route(for: file("data.bin")) == .system)
    }

    @Test func aChipStillSendingDoesNotOpen() {
        #expect(!RoomChipPlan.opens(file("a.png", kind: .image, url: "")))
        #expect(RoomChipPlan.opens(file("a.png", kind: .image)))
        #expect(RoomChipPlan.subtitle(file("a.pdf")) == "2 KB")
    }
}
