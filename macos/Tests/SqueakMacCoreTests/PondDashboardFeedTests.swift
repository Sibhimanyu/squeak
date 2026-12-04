import Foundation
import Testing
@testable import SqueakMacCore

/// The Pond Dashboard v2 (mock pond-dashboard-v2): header chip, summary and button rule, the ⋯ menu per role, which blocks draw
/// and in what order, the feed's rows, the rail and the quiet state. The view only draws these.
@Suite struct PondDashboardFeedTests {
    private let now = Date(timeIntervalSince1970: 1_000_000)
    private func ms(_ ago: TimeInterval) -> Int64 { Int64((now.timeIntervalSince1970 - ago) * 1000) }

    // MARK: Header

    @Test func theChipSaysWhereThePondLivesAndLiveShowsOnlyWhenConnected() {
        let local = PondDashboardHeader.make(.init(role: .owner, isLocal: true).asDaemon())
        #expect(local.chip == "Only on this Mac" && !local.showsLive && local.connectionNote == nil)

        let shared = PondDashboardHeader.make(.init(role: .owner, people: 3).asDaemon())
        #expect(shared.chip == "Shared with 3 people" && shared.showsLive && shared.connectionNote == nil)

        let reconnecting = PondDashboardHeader.make(.init(role: .owner, people: 3, connection: .reconnecting).asDaemon())
        #expect(!reconnecting.showsLive && reconnecting.connectionNote == "Reconnecting\u{2026}")

        let member = PondDashboardHeader.make(.init(role: .member, isRemote: true, ownerName: "Harini").asDaemon())
        #expect(member.chip == "Member of Harini\u{2019}s Pond" && member.showsLive)
        let viewer = PondDashboardHeader.make(.init(role: .viewer, isRemote: true, ownerName: "Harini").asDaemon())
        #expect(viewer.chip == "Viewing Harini\u{2019}s Pond")
    }

    @Test func summaryHidesZeroPartsAndAgreesWithTheNumber() {
        #expect(PondSummaryLine.make(needsYou: 1, working: 2, doneThisWeek: 4).text == "1 needs you \u{00B7} 2 working \u{00B7} 4 done this week")
        #expect(PondSummaryLine.make(needsYou: 3, working: 0, doneThisWeek: 0).text == "3 need you")
        #expect(PondSummaryLine.make(needsYou: 0, working: 0, doneThisWeek: 2).text == "2 done this week")
        #expect(PondSummaryLine.make(needsYou: 0, working: 0, doneThisWeek: 0).isEmpty)
    }

    @Test func startIsYellowOnlyWhileNoNeedsYouCardShows() {
        #expect(PondStartEmphasis.of(needsYouShowing: false) == .primary)
        #expect(PondStartEmphasis.of(needsYouShowing: true) == .secondary)
    }

    // MARK: Menu

    private func endOffer(_ kind: PondEndKind, menu: String, blocked: String? = nil) -> PondEndOffer {
        PondEndOffer(primary: kind, words: PondEndWords(menu: menu, title: "t", message: "m", button: "b"), blockedBy: blocked)
    }

    @Test func ownerMenuHasEverythingAndTheDaemonsEndWordInRed() {
        let h = PondDashboardHeader.make(.init(role: .owner, plainFolder: true, endOffer: endOffer(.delete, menu: "Delete Pond\u{2026}"), hidden: false).asDaemon())
        #expect(h.menu.map(\.item) == [.rename, .changeIcon, .invite, .putOnGitHub, .settings, .notebook, .hide, .delete])
        let end = h.menu.last
        #expect(end?.title == "Delete Pond\u{2026}" && end?.destructive == true && end?.dividerBefore == true && end?.disabledReason == nil)
        #expect(h.menu.dropLast().allSatisfy { !$0.destructive && !$0.dividerBefore })
    }

    @Test func putOnGitHubIsOnlyOfferedOffGitHubAndHideBecomesUnhide() {
        let onGit = PondDashboardHeader.make(.init(role: .owner, plainFolder: false, hidden: true).asDaemon())
        #expect(!onGit.menu.map(\.item).contains(.putOnGitHub))
        #expect(onGit.menu.first { $0.item == .unhide }?.title == "Unhide pond")
        #expect(!onGit.menu.map(\.item).contains(.hide))
    }

    @Test func aRemovedLocalPondShowsTheDaemonsRemoveWords() {
        let h = PondDashboardHeader.make(.init(role: .owner, endOffer: endOffer(.forget, menu: "Remove from Squeak\u{2026}")).asDaemon())
        #expect(h.menu.last?.item == .forget && h.menu.last?.title == "Remove from Squeak\u{2026}")
    }

    @Test func memberMenuIsSettingsMemoryHideThenLeaveInRed() {
        let h = PondDashboardHeader.make(.init(role: .member, isRemote: true, endOffer: endOffer(.leave, menu: "Leave Pond\u{2026}"), hidden: false).asDaemon())
        #expect(h.menu.map(\.item) == [.settings, .notebook, .hide, .leave])
        #expect(h.menu.last?.destructive == true && h.menu.last?.dividerBefore == true && h.menu.last?.title == "Leave Pond\u{2026}")
    }

    @Test func theEndItemIsClosedOnlyByTheDaemonsBlockedByAndNeverByCanWrite() {
        let blocked = PondDashboardHeader.make(.init(
            role: .member, isRemote: true, canWrite: false, endOffer: endOffer(.leave, menu: "Leave Pond\u{2026}", blocked: "Squeak can\u{2019}t reach the cloud.")).asDaemon())
        #expect(blocked.menu.last?.disabledReason == "Squeak can\u{2019}t reach the cloud.")
        let offline = PondDashboardHeader.make(.init(role: .member, isRemote: true, canWrite: false, endOffer: endOffer(.leave, menu: "Leave Pond\u{2026}")).asDaemon())
        #expect(offline.menu.last?.disabledReason == nil)
    }

    @Test func noMenuHoldsAnItemItsRoleCannotUse() {
        for role in [PondRole.member, .viewer] {
            let items = PondDashboardHeader.make(.init(role: role, plainFolder: true, isRemote: true, hidden: false).asDaemon()).menu.map(\.item)
            #expect(!items.contains(.rename) && !items.contains(.changeIcon) && !items.contains(.invite) && !items.contains(.putOnGitHub) && !items.contains(.delete))
            #expect(items.contains(.leave))
        }
    }

    // MARK: Blocks and layout

    @Test func blocksAppearOnlyWhenTheyHaveSomething() {
        let busy = PondDashboardBlocks.of(needsYou: 1, working: 2, done: 4, streams: 5, people: 3, closed: 0)
        #expect(busy == PondDashboardBlocks(needsYou: true, working: true, done: true, streams: true, people: true, closed: false, quiet: false))
        let member = PondDashboardBlocks.of(needsYou: 0, working: 1, done: 2, streams: 1, people: 2, closed: 0)
        #expect(!member.needsYou && member.working && member.done && !member.quiet)
        let quiet = PondDashboardBlocks.of(needsYou: 0, working: 0, done: 0, streams: 0, people: 0, closed: 1)
        #expect(quiet.quiet && !quiet.needsYou && !quiet.working && !quiet.done && quiet.closed && !quiet.hasRail)
    }

    @Test func aPondWithOnlyNeedsYouIsNotQuietAndTheRailIsEitherCard() {
        #expect(!PondDashboardBlocks.of(needsYou: 1, working: 0, done: 0, streams: 0, people: 0, closed: 0).quiet)
        #expect(PondDashboardBlocks.of(needsYou: 0, working: 0, done: 0, streams: 2, people: 0, closed: 0).hasRail)
        #expect(PondDashboardBlocks.of(needsYou: 0, working: 0, done: 0, streams: 0, people: 2, closed: 0).hasRail)
    }

    @Test func twoColumnsOnlyWithARailAndRoom() {
        #expect(PondDashboardLayout.columns(width: 1000, hasRail: true) == .two)
        #expect(PondDashboardLayout.columns(width: 700, hasRail: true) == .one)
        #expect(PondDashboardLayout.columns(width: 1000, hasRail: false) == .one)
        #expect(PondDashboardLayout.railWidth == 340)
    }

    // MARK: Working now

    private func working(_ id: String, title: String = "Chat", heading: String? = nil, at: TimeInterval = 1, local: SessionKey? = nil, duck: String? = nil) -> PondChatRow {
        var r = PondChatRow(id: id, title: title, agent: nil, state: .working, mark: nil, lastAt: Date(timeIntervalSince1970: at), local: local, pondThread: nil, people: [])
        r.heading = heading; r.duckId = duck; r.isOpen = true
        return r
    }

    @Test func workingRowsCarryNameChatStepStreamAndElapsed() {
        let key = SessionKey(provider: "claude-squeak", hostSessionId: NativeAdapter.keyPrefix + "s1")
        let rows = [working("a", title: "Renewal emails", heading: "Upma", local: key, duck: "d1"), working("b", title: "Idle?", heading: "Idle?")]
        var idle = rows[1]; idle.state = .finished
        let thread = RoomThread(sessionId: "s1", title: "Renewal emails", state: .working, workingOn: "Running 14 tests", turnStartedAt: ms(720))
        let streams = [PondStream(id: "w", name: "video-subscriptions", ducks: ["d1"])]
        let built = PondWorkingNow.build(rows: [rows[0], idle], threads: [thread], roster: [PondDuck(id: "d1", name: "Upma", colourSeed: "seedA")], streams: streams)
        #expect(built.count == 1)
        #expect(built[0].duckName == "Upma" && built[0].chatTitle == "Renewal emails" && built[0].step == "Running 14 tests")
        #expect(built[0].streamChip == "video-subscriptions" && built[0].colourSeed == "seedA")
        #expect(built[0].elapsed(now: now) == "12m")
    }

    @Test func noStartMeansNoElapsedAndTwoStreamsMeanNoChip() {
        let row = working("a", heading: "Monu", duck: "d1")
        let two = [PondStream(id: "x", name: "x", ducks: ["d1"]), PondStream(id: "y", name: "y", ducks: ["d1"])]
        let built = PondWorkingNow.build(rows: [row], threads: [], roster: [], streams: two)
        #expect(built[0].elapsed(now: now) == nil && built[0].streamChip == nil && built[0].step == nil)
        #expect(built[0].chatTitle == "Chat")
    }

    @Test func mainShowsAsMainWhenItIsTheDucksOnlyStream() {
        let main = PondStream(id: "main", name: "main", isMain: true, ducks: ["d"])
        #expect(PondDuckStream.chip(duckId: "d", streams: [main]) == "Main")
        #expect(PondDuckStream.chip(duckId: nil, streams: [main]) == nil)
        #expect(PondDuckStream.chip(duckId: "z", streams: [main]) == nil)
    }

    // MARK: Recently done

    private func post(_ seq: Int, _ text: String, kind: RoomPostKind = .done, level: RoomLevel = .room, agoSeconds: TimeInterval = 60, duck: String? = "d1") -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: duck == nil ? .person : .agent, id: duck, name: duck == nil ? "Asha" : "Bram"), kind: kind, level: level, text: text, at: ms(agoSeconds))
    }

    @Test func recentlyDoneIsRoomLevelDonePostsNewestFirstCappedAtFive() {
        var posts = (1...7).map { post($0, "Done \($0)", agoSeconds: Double($0) * 100) }
        posts += [post(20, "chat", kind: .message), post(21, "agents", level: .agents), post(22, "  "), post(23, "working", kind: .working)]
        let rows = PondRecentlyDone.build(posts)
        #expect(rows.map(\.headline) == ["Done 1", "Done 2", "Done 3", "Done 4", "Done 5"])
        #expect(PondRecentlyDone.build([]).isEmpty)
    }

    @Test func aCardsHeadlineAndDetailsLeadAndAMissingDetailOpensTheRoom() {
        var card = post(1, "text first line\nmore")
        card.card = RoomCard(headline: "Greenroom 1.11.0 is out.", status: .done, details: "The long write-up")
        let plain = post(2, "No card here")
        let rows = PondRecentlyDone.build([card, plain])
        let byHeadline = Dictionary(uniqueKeysWithValues: rows.map { ($0.headline, $0) })
        #expect(byHeadline["Greenroom 1.11.0 is out."]?.details == "The long write-up")
        #expect(byHeadline["No card here"]?.details == nil)
        #expect(byHeadline["No card here"]?.who == "Bram")
    }

    @Test func aStreamChipIsOnlyDerivedFromTheDucksOneStreamNeverInvented() {
        let streams = [PondStream(id: "w", name: "class-simulator", ducks: ["d1"])]
        let rows = PondRecentlyDone.build([post(1, "A", duck: "d1"), post(2, "B", duck: "gone"), post(3, "C", duck: nil)], streams: streams)
        let chips = Dictionary(uniqueKeysWithValues: rows.map { ($0.headline, $0.streamChip) })
        #expect(chips["A"] == "class-simulator" && chips["B"] == .some(nil) && chips["C"] == .some(nil))
    }

    @Test func doneThisWeekCountsRoomDonePostsInTheLastSevenDays() {
        let posts = [post(1, "a", agoSeconds: 3600), post(2, "b", agoSeconds: 6 * 86_400), post(3, "c", agoSeconds: 8 * 86_400),
                     post(4, "d", kind: .message), post(5, "e", level: .agents)]
        #expect(PondRecentlyDone.countThisWeek(posts, now: now) == 2)
    }

    // MARK: Streams rail

    @Test func theRailKeepsTheDaemonsOrderAndLeavesRoomForTheFieldsToCome() {
        let streams = [
            PondStream(id: "main", name: "main", isMain: true, ducks: ["a", "b"]),
            PondStream(id: "w1", name: "Hong Kong", branch: "rethink-presence", ducks: ["a", "b", "c", "d"], added: 142, removed: 38, lastActiveAt: now),
            PondStream(id: "git:x", name: "x", hasRow: false),
        ]
        let rows = PondStreamsRail.rows(streams, roster: [])
        #expect(rows.map(\.title) == ["Main", "Hong Kong", "x"])
        #expect(rows[1].branch == "rethink-presence" && rows[0].branch == nil)
        #expect(rows[1].avatars.count == 3 && rows[1].moreAvatars == 1)
        #expect(rows[1].detailParts(now: now) == ["+142 \u{2212}38"])
        #expect(rows.map(\.isClickable) == [true, true, false])
    }

    @Test func theRailDrawsTheDaemonsStreamFactsAndNothingElse() {
        let streams = [PondStream(id: "w1", name: "Hong Kong", added: 142, removed: 38, lastActiveAt: now, aheadOfBase: 4, dirtyFiles: 7,
                                  pr: StreamPullRequest(number: 123, state: .open, checks: .passing))]
        let row = PondStreamsRail.rows(streams, roster: [])[0]
        #expect(row.aheadOfBase == 4 && row.dirtyFiles == 7 && row.pr?.number == 123)
        #expect(row.detailParts(now: now) == ["\u{2191}4 ahead of main", "PR #123 open \u{00B7} checks passing", "7 files uncommitted", "+142 \u{2212}38"])
        let merged = PondStream(id: "w2", name: "w2", aheadOfBase: 0, dirtyFiles: 1, pr: StreamPullRequest(number: 9, state: .merged, checks: .passing))
        #expect(PondStreamsRail.rows([merged], roster: [])[0].detailParts(now: now) == ["PR #9 merged", "1 file uncommitted"])
        let none = PondStream(id: "w3", name: "w3", pr: StreamPullRequest(number: 5, state: .open, checks: .none))
        #expect(PondStreamsRail.rows([none], roster: [])[0].detailParts(now: now) == ["PR #5 open"])
        let failing = PondStream(id: "w4", name: "w4", pr: StreamPullRequest(number: 6, state: .open, checks: .failing))
        #expect(PondStreamsRail.rows([failing], roster: [])[0].detailParts(now: now) == ["PR #6 open \u{00B7} checks failing"])
    }

    @Test func theLeftoversRowShowsOnlyWhenTheDaemonCountsSome() {
        #expect(StreamLeftovers.of([PondStream(id: "main", isMain: true)]) == nil)
        let main = PondStream(id: "main", isMain: true, landedLeftovers: 3)
        let leftovers = StreamLeftovers.of([main, PondStream(id: "w", name: "w")])
        #expect(leftovers?.count == 3 && leftovers?.line == "3 merged leftovers")
        #expect(leftovers?.confirmTitle == "Remove 3 merged copies?")
        #expect(StreamLeftovers.of([PondStream(id: "main", isMain: true, landedLeftovers: 1)])?.line == "1 merged leftover")
        #expect(StreamLeftovers.of([PondStream(id: "main", isMain: true, landedLeftovers: 1)])?.confirmTitle == "Remove 1 merged copy?")
        #expect(StreamLeftovers.confirmMessage == "Only clean copies with no chat are removed; their work is already on origin/main.")
    }

    @Test func theCleanUpResultSaysWhatWasRemovedAndWhyTheRestStayed() throws {
        let answer = #"{"removed":["a","b"],"skipped":[{"branch":"c","reason":"a chat is running in it"}]}"#
        let result = try JSONDecoder().decode(StreamCleanResult.self, from: Data(answer.utf8))
        #expect(result.lines == ["Removed 2 merged copies.", "c: a chat is running in it"])
        #expect(StreamCleanResult(removed: ["a"]).text == "Removed 1 merged copy.")
        #expect(StreamCleanResult().text == "Nothing to remove.")
        #expect(StreamCleanResult(skipped: [.init(branch: "x", reason: "it has uncommitted changes")]).lines == ["Nothing was removed.", "x: it has uncommitted changes"])
        let odd = try JSONDecoder().decode(StreamCleanResult.self, from: Data(#"{"removed":[1,"k"],"skipped":[{"nope":1}]}"#.utf8))
        #expect(odd.removed == ["k"] && odd.skipped.isEmpty)
    }

    @Test func aDonePostShowsTheStreamAndPullRequestItRecorded() {
        let streams = [PondStream(id: "w1", name: "Hong Kong", branch: "hk", ducks: ["d1", "d2"]), PondStream(id: "w2", name: "other", ducks: ["d1"])]
        var recorded = post(1, "Shipped", duck: "d1")
        recorded.streamId = "w1"; recorded.pr = 42
        var gone = post(2, "Old", duck: "d1")
        gone.streamId = "w9"; gone.branch = "old-branch"
        var main = post(3, "On main", duck: "d1")
        main.streamId = "main"; main.branch = "main"
        let rows = Dictionary(uniqueKeysWithValues: PondRecentlyDone.build([recorded, gone, main], streams: streams).map { ($0.headline, $0) })
        #expect(rows["Shipped"]?.streamChip == "Hong Kong" && rows["Shipped"]?.prChip == "PR #42")
        #expect(rows["Old"]?.streamChip == "old-branch" && rows["Old"]?.prChip == nil)
        #expect(rows["On main"]?.streamChip == "Main")
    }

    @Test func aStreamWithNothingToSayFallsBackToItsLastActivity() {
        let row = PondStreamsRail.rows([PondStream(id: "w", name: "w", lastActiveAt: now.addingTimeInterval(-7200))], roster: [])[0]
        #expect(row.detailParts(now: now) == ["Active 2h ago"])
        #expect(PondStreamsRail.rows([PondStream(id: "w", name: "w")], roster: [])[0].detailParts(now: now).isEmpty)
    }

    // MARK: People rail

    @Test func peopleListYouFirstWithRoleAndPresenceAndNeedTwoPeople() {
        let people = PondPeople(members: [
            PondPerson(id: "h", name: "Harini", email: "", role: .member, online: false, lastSeenAt: Int(ms(7200)), you: false),
            PondPerson(id: "s", name: "Sibhimanyu", email: "", role: .owner, online: true, lastSeenAt: nil, you: true),
            PondPerson(id: "a", name: "Abhishri", email: "", role: .viewer, online: false, lastSeenAt: nil, you: false, connecting: true),
        ], invites: [])
        let rows = PondPeopleRail.build(people, now: now)
        #expect(rows.map(\.name) == ["Sibhimanyu", "Harini", "Abhishri"])
        #expect(rows.map(\.role) == ["Owner", "Member", "Viewer"])
        #expect(rows.map(\.presence) == ["Active now", "Last active 2 h ago", "Connecting\u{2026}"])
        let alone = PondPeople(members: [PondPerson(id: "s", name: "S", email: "", role: .owner, online: true, lastSeenAt: nil, you: true)], invites: [])
        #expect(PondPeopleRail.build(alone).isEmpty && PondPeopleRail.build(nil).isEmpty)
    }

    // MARK: Source scans (the view layer has no windowless harness)

    private func viewSource(_ file: String) throws -> String {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        return try String(contentsOf: dir.appendingPathComponent(file), encoding: .utf8)
    }

    @Test func aStreamClickListsDucksFromTheOneCorePlanOnTheDashboardAndInTheSidebar() throws {
        #expect(try viewSource("StreamSidebarRows.swift").contains("StreamDucks.rows(stream:"))
        #expect(try viewSource("Ponds/PondDashboard.swift").contains("StreamDucks.rows(stream:"))
        #expect(!(try viewSource("StreamSidebarRows.swift").contains("StreamChats.rows")))
    }

    @Test func theSidebarEndItemIsRedAndSetApartLikeTheHeaderMenusOne() throws {
        let text = try viewSource("WorkbenchSidebar.swift")
        #expect(text.components(separatedBy: "Button(pond.endOffer.words.menu, role: .destructive)").count == 3)   // both menus
        #expect(!text.contains("Button(pond.endOffer.words.menu) {"))
    }

    // MARK: Quiet state

    @Test func theQuietStateExplainsThePondWithoutRepeatingItsHeaderActions() {
        let state = PondQuietState.make(pondName: "StuTalk")
        #expect(state.title == "It\u{2019}s quiet in StuTalk")
        #expect(state.line == "No Ducks are working, and nothing needs your attention right now.")
    }

    @Test func startAndInviteAreNotRepeatedInTheQuietCardOrAvatarRow() throws {
        let source = try viewSource("Ponds/PondDashboard.swift")
        let quiet = try #require(source.components(separatedBy: "// MARK: Quiet").last?.components(separatedBy: "/// Closed is").first)
        #expect(!quiet.contains("Button"))
        #expect(!quiet.contains("openStart") && !quiet.contains("startInvite"))
        let avatars = try #require(source.components(separatedBy: "private func avatarRow").last?.components(separatedBy: "private func summaryLine").first)
        #expect(avatars.contains(".people(pondId:"))
        #expect(!avatars.contains("startInvite"))
        // There is one persistent Invite on the Dashboard, including when the People rail is visible.
        #expect(source.components(separatedBy: "ponds.startInvite(").count == 2)

    }
}
