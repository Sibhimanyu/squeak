import Foundation
import Testing

@testable import SqueakMacCore

/// 13.8a: a `choices` ask is one tap per option in the host's order, yes/no is two buttons, text is the reply box, and the
/// Needs-you list keeps the host's order (the Mac never sorts, a `whenever` never rises above a `now`).
@Suite struct RoomAskChoicesTests {
    private func decode(_ json: String) throws -> RoomAsk { try JSONDecoder().decode(RoomAsk.self, from: Data(json.utf8)) }

    @Test func choicesAskYieldsOneActionPerOptionInOrder() throws {
        let ask = try decode(#"""
        {"question":"Where?","format":"choices","urgency":"now","options":[
          {"letter":"A","text":"At the top"},{"letter":"B","text":"Under the field","recommended":true},{"letter":"C","text":"In a toast"}]}
        """#)
        let actions = RoomAskPlan.actions(ask)
        #expect(actions.map(\.letter) == ["A", "B", "C"])
        #expect(actions.map(\.title) == ["At the top", "Under the field", "In a toast"])
        #expect(actions.map(\.isPrimary) == [false, true, false])
        #expect(!RoomAskPlan.showsReplyBox(ask))
    }

    @Test func yesNoIsTwoButtonsYesFilled() throws {
        let ask = try decode(#"{"question":"Ship?","format":"yesno","options":[{"letter":"A","text":"Yes"},{"letter":"B","text":"No"}]}"#)
        let actions = RoomAskPlan.actions(ask)
        #expect(actions.map(\.title) == ["Yes", "No"] && actions.map(\.isPrimary) == [true, false])
    }

    @Test func textAskIsThePlainReplyBox() throws {
        let ask = try decode(#"{"question":"What name?","format":"text","options":[]}"#)
        #expect(RoomAskPlan.actions(ask).isEmpty && RoomAskPlan.showsReplyBox(ask))
        // A text ask never turns stray options into buttons.
        let stray = try decode(#"{"question":"q","format":"text","options":[{"letter":"A","text":"x"}]}"#)
        #expect(RoomAskPlan.actions(stray).isEmpty)
    }

    @Test func askFromAHostThatSendsNoFormatReadsFromItsOptions() throws {
        #expect(try RoomAskPlan.actions(decode(#"{"question":"q","options":[{"letter":"A","text":"x"},{"letter":"B","text":"y"}]}"#)).count == 2)
        #expect(try RoomAskPlan.showsReplyBox(decode(#"{"question":"q"}"#)))
    }

    @Test func formatAndUrgencyDecodeLeniently() throws {
        let odd = try decode(#"{"question":"q","format":"carrier-pigeon","urgency":7}"#)
        #expect(odd.format == nil && odd.urgency == nil && !RoomAskPlan.isQuiet(odd))
        #expect(try RoomAskPlan.isQuiet(decode(#"{"question":"q","urgency":"whenever"}"#)))
    }

    @Test func pageKeepsNeedsYouOrderAndToleratesItsAbsence() throws {
        let with = try JSONDecoder().decode(RoomPage.self, from: Data(#"{"posts":[],"latestSeq":1,"threads":[],"needsYouOrder":["s2","access:k","s1"]}"#.utf8))
        #expect(with.needsYouOrder == ["s2", "access:k", "s1"])
        let without = try JSONDecoder().decode(RoomPage.self, from: Data(#"{"posts":[],"latestSeq":1,"threads":[]}"#.utf8))
        #expect(without.needsYouOrder == nil)
        var feed = RoomFeed()
        feed.apply(page: with)
        #expect(feed.needsYouOrder == ["s2", "access:k", "s1"])
        feed.apply(page: without)
        #expect(feed.needsYouOrder.isEmpty)
    }

    @Test func orderIsTheHostsNotTheMacs() {
        // A newer, quieter ask is listed after the urgent one by the host: the Mac draws it there, whatever order it holds them in.
        let items = ["whenever-new", "now-old", "task"]
        let ordered = NeedsYouOrder.apply(items, order: ["now-old", "whenever-new"], key: { $0 == "task" ? nil : $0 })
        #expect(ordered == ["now-old", "whenever-new", "task"])
        // Unlisted items keep their place; listed ones refill only their own slots.
        let mixed = NeedsYouOrder.apply(["task", "a", "b"], order: ["b", "a"], key: { $0 == "task" ? nil : $0 })
        #expect(mixed == ["task", "b", "a"])
        // No order from the host: nothing moves.
        #expect(NeedsYouOrder.apply(items, order: [], key: { $0 }) == items)
    }

    @Test func inspectorKeepsTheHostsOrderAndSortsOnlyWithout() {
        let quiet = RoomAsk(question: "later?", urgency: .whenever)
        let threads = [
            RoomThread(sessionId: "w", title: "W", state: .waiting, ask: quiet, name: "Wren", lastActiveAt: 99),
            RoomThread(sessionId: "n", title: "N", state: .waiting, name: "Nox", lastActiveAt: 1),
        ]
        #expect(PondInspectorSections.needsYou(threads, order: ["n", "w"]).map(\.sessionId) == ["n", "w"])
        #expect(PondInspectorSections.needsYou(threads, order: ["w", "n"]).map(\.sessionId) == ["w", "n"])
    }

    @Test func chatStatusReadsUrgencyAndQuietIsNotCounted() throws {
        let s = try JSONDecoder().decode(ChatStatus.self, from: Data(#"{"working":false,"busy":false,"recent":true,"needsYou":{"reason":"question","urgency":"whenever"}}"#.utf8))
        #expect(s.needsYou?.isQuiet == true)
        let plain = try JSONDecoder().decode(ChatStatus.self, from: Data(#"{"needsYou":{"reason":"question"}}"#.utf8))
        #expect(plain.needsYou?.isQuiet == false)
    }

    @Test func dashboardNeedsYouKeepsTheHostsOrderAndCarriesTheAsk() {
        func row(_ id: String) -> PondChatRow {
            var r = PondChatRow(
                id: id, title: id, agent: nil, state: .needsYou, mark: nil, lastAt: nil,
                local: SessionKey(provider: "squeak", hostSessionId: id), pondThread: nil, people: [])
            r.hostNeedsYou = true
            return r
        }
        let choices = RoomAsk(question: "Where?", options: [RoomAskOption(letter: "A", text: "Top"), RoomAskOption(letter: "B", text: "Toast")], format: .choices, urgency: .now)
        let later = RoomAsk(question: "24h?", options: [RoomAskOption(letter: "A", text: "Yes"), RoomAskOption(letter: "B", text: "No")], format: .yesno, urgency: .whenever)
        let threads = [
            RoomThread(sessionId: "pixel", title: "P", state: .waiting, ask: later),
            RoomThread(sessionId: "upma", title: "U", state: .waiting, ask: choices),
        ]
        // The Mac holds Pixel first (it is newer); the host listed Upma first. The host wins, nothing is re-sorted.
        let items = PondDashboardNeedsYou.build(
            rows: [row("pixel"), row("upma")], tasks: [], role: .owner, ownerName: nil, threads: threads, order: ["upma", "pixel"])
        #expect(items.map(\.sessionId) == ["upma", "pixel"])
        #expect(items[0].ask.map(RoomAskPlan.actions)?.map(\.letter) == ["A", "B"])
        #expect(items[0].isQuiet == false && items[0].needsDecision)
        #expect(items[1].isQuiet && !items[1].needsDecision)
    }
}
