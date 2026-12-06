import Foundation
import Testing

@testable import SqueakMacCore

@Suite("ItemComposer")
struct ItemComposerTests {
    private func duck(
        _ id: String, _ name: String, pond: String = "p1", open: Bool = true, session: String? = "s", takes: Bool = true,
        activity: PondDuckActivity = .idle, active: Int64 = 0
    ) -> ItemComposerDuck {
        ItemComposerDuck(
            id: id, name: name, pondId: pond, pondName: pond == "p1" ? "StuTalk" : "Other", sessionId: session, isOpen: open,
            activity: activity, chatTakesMessages: takes, lastActiveAt: active)
    }

    private func resolve(
        _ ducks: [ItemComposerDuck], picked: String? = nil, owner: String? = nil, openedFrom: String? = nil, last: String? = nil
    ) -> ItemComposerTarget {
        ItemComposerTargeting.resolve(
            pondId: "p1", pondName: "StuTalk", ducks: ducks, picked: picked, owner: owner, openedFrom: openedFrom, lastTalkedTo: last)
    }

    // MARK: Target resolution

    @Test func theItemsOwnDuckWinsOverOpenedFromAndLast() {
        let ducks = [duck("a", "Upma"), duck("b", "Poppy"), duck("c", "Kiwi")]
        #expect(resolve(ducks, owner: "a", openedFrom: "b", last: "c").duck?.id == "a")
    }

    @Test func aPickBeatsEverythingWhileThatDuckExists() {
        let ducks = [duck("a", "Upma"), duck("b", "Poppy")]
        #expect(resolve(ducks, picked: "b", owner: "a").duck?.id == "b")
        #expect(resolve(ducks, picked: "gone", owner: "a").duck?.id == "a")
    }

    @Test func withNoOwnerTheOpenedFromDuckThenTheLastTalkedTo() {
        let ducks = [duck("a", "Upma"), duck("b", "Poppy")]
        #expect(resolve(ducks, openedFrom: "a", last: "b").duck?.id == "a")
        #expect(resolve(ducks, openedFrom: nil, last: "b").duck?.id == "b")
    }

    @Test func aDuckThatCannotReceiveIsSkippedUnlessItIsOwnerOrPick() {
        let ducks = [duck("a", "Upma", open: false), duck("b", "Poppy", active: 5)]
        #expect(resolve(ducks, owner: "a").duck?.id == "a")  // named: stays, Send says why not
        #expect(resolve(ducks, picked: "a").duck?.id == "a")
        #expect(resolve(ducks, openedFrom: "a", last: "b").duck?.id == "b")
        #expect(resolve(ducks, last: "a").duck?.id == "b")
    }

    @Test func fallsToTheNewestDuckThatCanReceiveThenToANewDuck() {
        let ducks = [duck("a", "Upma", active: 1), duck("b", "Poppy", active: 9), duck("c", "Kiwi", session: nil, active: 99)]
        #expect(resolve(ducks).duck?.id == "b")
        #expect(resolve([duck("x", "Other", pond: "p2")]) == .newDuck(pondId: "p1", pondName: "StuTalk"))
        #expect(resolve([]) == .newDuck(pondId: "p1", pondName: "StuTalk"))
    }

    @Test func otherPondsDucksNeverResolve() {
        let ducks = [duck("a", "Upma", pond: "p2")]
        #expect(resolve(ducks, picked: "a", owner: "a", last: "a") == .newDuck(pondId: "p1", pondName: "StuTalk"))
    }

    @Test func choicesAreOpenFirstThenNewestFirst() {
        let ducks = [duck("old", "A", active: 1), duck("closed", "B", open: false, active: 99), duck("new", "C", active: 7)]
        #expect(ItemComposerTargeting.choices(pondId: "p1", ducks: ducks).map(\.id) == ["new", "old", "closed"])
    }

    // MARK: Target line, two hosts

    @Test func targetLineDockedAndFloatingNeverNamesTheAgent() {
        let target = ItemComposerTarget.duck(duck("a", "Poppy"))
        #expect(target.line(host: .docked) == "To Poppy")
        #expect(target.line(host: .floating) == "To Poppy \u{00B7} StuTalk")
        #expect(target.lineParts(host: .floating).muted == "StuTalk")
        #expect(target.lineParts(host: .docked).muted == nil)
        #expect(ItemComposerTarget.newDuck(pondId: "p1", pondName: "StuTalk").line(host: .docked) == "New Duck in StuTalk")
    }

    // MARK: Send enabled comes from the daemon's word about the Duck

    private func state(_ d: ItemComposerDuck, text: String = "hello") -> ItemComposerState {
        var s = ItemComposerState(host: .docked, target: .duck(d))
        s.text = text
        return s
    }

    @Test func sendNeedsAnOpenDuckWithAChatThatTakesMessages() {
        #expect(state(duck("a", "Upma")).canSend)
        #expect(state(duck("a", "Upma", open: false)).disabledReason == "Upma is closed.")
        #expect(state(duck("a", "Upma", session: nil)).disabledReason == "Upma has no chat yet.")
        #expect(state(duck("a", "Upma", takes: false)).disabledReason == "Upma can't take a message right now.")
        var none = ItemComposerState(host: .docked, target: .newDuck(pondId: "p1", pondName: "StuTalk"))
        none.text = "hi"
        #expect(!none.canSend)
    }

    @Test func sendNeedsWordsOrAnAttachmentAndNoDictation() {
        let d = duck("a", "Upma")
        #expect(state(d, text: "  \n").disabledReason == "Write a message first.")
        var s = state(d, text: "")
        s.updateAttachments { $0.addFile(name: "n.txt", data: Data([1, 2])) }
        #expect(s.canSend)
        s.dictating = true
        #expect(!s.canSend)
        s.dictating = false
        s.updateAttachments { _ = $0.beginImage() }
        #expect(s.disabledReason == "Pictures are still being read.")
    }

    @Test func aWorkingDuckStillTakesAMessage() {
        #expect(state(duck("a", "Upma", activity: .working)).canSend)
    }

    // MARK: Context chips: offered, removable, never silent

    @Test func chipsAreOfferedRemovedAndNeverAddedBySending() {
        var s = state(duck("a", "Upma"))
        #expect(s.chips.isEmpty)
        let chip = ItemContextChip(kind: .canvas, label: "Landing page \u{00B7} Hero")
        s.offer(chip)
        s.offer(chip)
        #expect(s.chips == [chip])
        s.removeChip(chip.id)
        #expect(s.chips.isEmpty)
        #expect(s.send()?.text == "hello")
    }

    @Test func theSendCarriesChipsAsALeadingNeutralLineAndTheAttachments() {
        var s = state(duck("a", "Upma"), text: "make it blue")
        s.offer(ItemContextChip(kind: .file, label: "Sidebar.swift \u{00B7} lines 12\u{2013}30"))
        s.updateAttachments { $0.addFile(name: "n.txt", data: Data([1])) }
        let send = s.send(opensChat: true)
        #expect(send?.text == "Looking at: Sidebar.swift \u{00B7} lines 12\u{2013}30\n\nmake it blue")
        #expect(send?.attachments.count == 1 && send?.opensChat == true && send?.target?.id == "a")
        s.sent()
        #expect(s.text.isEmpty && s.attachments.isEmpty)
        #expect(s.chips.count == 1)
    }

    @Test func aBlockedStateSendsNothing() {
        #expect(state(duck("a", "Upma", open: false)).send() == nil)
    }

    // MARK: Progress strip

    @Test func progressFollowsOnlyAMessageSentFromHere() {
        let working = duck("a", "Upma", activity: .working)
        #expect(ItemComposerProgress.make(duck: working, sentTo: nil, reply: nil) == nil)
        #expect(ItemComposerProgress.make(duck: working, sentTo: "b", reply: nil) == nil)
        let p = ItemComposerProgress.make(duck: working, sentTo: "a", reply: nil)
        #expect(p?.text == "Upma is working\u{2026}" && p?.offersOpenChat == true && p?.hidesAfter == nil)
    }

    @Test func progressShowsTheShortReplyThenSentForAQuietDuck() {
        let idle = duck("a", "Upma")
        let replied = ItemComposerProgress.make(duck: idle, sentTo: "a", reply: " Done: the hero is blue. ")
        #expect(replied?.phase == .replied && replied?.text == "Done: the hero is blue." && replied?.offersOpenChat == true)
        let sent = ItemComposerProgress.make(duck: idle, sentTo: "a", reply: nil)
        #expect(sent?.phase == .sending && sent?.hidesAfter == 2 && sent?.offersOpenChat == false)
        #expect(ItemComposerProgress.make(duck: duck("a", "Upma", activity: .needsYou), sentTo: "a", reply: nil)?.text == "Upma needs you")
    }

    // MARK: Every item tab

    @Test func everyItemKindHasAChip() {
        let file = TabItem.pondFile(root: "/r", path: "/r/Sources/Sidebar.swift")
        let image = TabItem.pondFile(root: "/r", path: "/r/hero.PNG")
        let diff = TabItem.diff(session: "native:s1", path: "a/b.swift")
        let canvas = TabItem.artifact(pond: "p1", path: "canvas/Landing.canvas")
        #expect(ItemComposerItem.chip(for: file) == ItemContextChip(id: "item:\(file.id)", kind: .file, label: "Sidebar.swift"))
        #expect(ItemComposerItem.chip(for: image)?.kind == .image)
        #expect(ItemComposerItem.chip(for: diff)?.label == "Changes \u{00B7} b.swift")
        #expect(ItemComposerItem.chip(for: .reviewAll(session: "native:s1"))?.label == "All changes")
        #expect(ItemComposerItem.chip(for: canvas) == ItemContextChip(id: "item:\(canvas.id)", kind: .canvas, label: "Landing.canvas"))
        #expect(ItemComposerItem.chip(for: .tool(.changes))?.kind == .tool)
        #expect(ItemComposerItem.chip(for: .task("t")) == nil)
    }

    /// "Ask <Duck> about this" is for something you look at: file, Canvas/artifact, diff. Never a tool or Memory or a Task.
    @Test func theComposerShowsOnlyUnderAFileCanvasArtifactOrDiff() {
        let table: [(String, TabItem, Bool)] = [
            ("file", .pondFile(root: "/r", path: "/r/a.swift"), true),
            ("image file", .pondFile(root: "/r", path: "/r/hero.png"), true),
            ("canvas", .artifact(pond: "p1", path: "canvas/Landing.canvas"), true),
            ("artifact", .artifact(pond: "p1", path: "out/report.html"), true),
            ("diff", .diff(session: "native:s1", path: "a/b.swift"), true),
            ("all changes", .reviewAll(session: "native:s1"), true),
            ("Memory", .notebook, false),
            ("Terminal", .tool(.terminal), false),
            ("People", .tool(.people), false),
            ("Memory tool", .tool(.notebook), false),
            ("Changes tool", .tool(.changes), false),
            ("Files tool", .tool(.files), false),
            ("Artifacts tool", .tool(.artifacts), false),
            ("Tasks tool", .tool(.tasks), false),
            ("a Task", .task("t"), false),
        ]
        for (name, item, shows) in table { #expect(ItemComposerItem.hosts(item) == shows, "\(name)") }
    }

    @Test func ownerIsTheDiffsChatDuck() {
        let map = ["native:s1": "duckA"]
        #expect(ItemComposerItem.owner(of: .diff(session: "native:s1", path: "x"), duckOfSession: { map[$0] }) == "duckA")
        #expect(ItemComposerItem.owner(of: .pondFile(root: "/r", path: "/r/a"), duckOfSession: { map[$0] }) == nil)
    }

    // MARK: Route: the daemon's verdicts decide, never a role

    private func can(_ map: [String: PondVerdict]) -> PondCan { PondCan(PondVerdicts(map: map)) }
    private let owner = ["message-duck": PondVerdict.allowed, "post-room": .allowed]
    private let memberRoom = ["message-duck": PondVerdict.refused("Members reach Ducks in the Room."), "post-room": .allowed]
    private let viewer = ["message-duck": PondVerdict.refused("You can read but not send."), "post-room": .refused("You can read but not send.")]

    private func routed(_ verdicts: [String: PondVerdict]?, text: String = "hi") -> ItemComposerState {
        var s = ItemComposerState(host: .docked, target: .duck(duck("a", "Upma")), can: verdicts.map(can) ?? PondCan())
        s.text = text
        return s
    }

    @Test func ownerOrDirectPolicySendsStraightIntoTheDucksChat() {
        let s = routed(owner)
        #expect(s.route == .direct && s.send()?.route == .direct)
    }

    @Test func aMemberUnderRoomPolicySendsThroughTheRoom() {
        let s = routed(memberRoom)
        #expect(s.route == .room && s.send()?.route == .room && s.canSend)
    }

    @Test func aPondNotReadYetKeepsTheRoomPath() {
        #expect(routed(nil).route == .room)
    }

    @Test func aViewerCannotSendAndSaysWhy() {
        let s = routed(viewer)
        #expect(!s.canSend && s.send() == nil && s.disabledReason == "You can read but not send.")
    }

    @Test func attachmentsNeverChangeTheRoute() {
        var s = routed(owner, text: "")
        s.updateAttachments { $0.finishImage(PreparedImage(data: Data([0x89, 0x50, 0x4E, 0x47]), ext: "png"), name: "a.png") }
        #expect(s.route == .direct && s.canSend && s.send()?.route == .direct && s.send()?.attachments.count == 1)
        var room = routed(memberRoom, text: "")
        room.updateAttachments { $0.addFile(name: "n.txt", data: Data([1])) }
        #expect(room.route == .room && room.canSend)
    }

    @Test func aFileCannotGoDirectSoSendSaysWhyInsteadOfReRouting() {
        var s = routed(owner, text: "look")
        s.updateAttachments { $0.addFile(name: "n.txt", data: Data([1])) }
        #expect(s.route == .direct && !s.canSend && s.send() == nil)
        #expect(s.disabledReason?.hasPrefix("Files can") == true)
    }
}
