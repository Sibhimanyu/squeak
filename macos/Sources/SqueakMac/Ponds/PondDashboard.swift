import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md 8.12, the Pond's Dashboard (docs/spec.md "Pond journey and Dashboard"; mock pond-dashboard-v2). One tinted header
// card (icon, name, where it lives, the people, what is going on, the buttons the role may press, ⋯), then the feed (Needs you,
// Working now, Recently done) beside a right rail (Streams, People); a quiet Pond shows one resting duck instead of the feed.
// What the page says and offers is decided in SqueakMacCore (`PondDashboardPlan.swift`, `PondDashboardFeed.swift`,
// `StreamDucks.swift`); this only draws it.

extension PondsModel {
    /// The Dashboard header's plan for this Pond and this person (also the ⋯ menu's).
    func dashboardHeader(key: String) -> PondDashboardHeader {
        let pond = self.pond(key: key), chrome = self.chrome(key: key)
        let role = chrome.role, can = chrome.can
        let freshness = self.freshness(pond)
        return PondDashboardHeader.make(.init(
            role: role, owns: chrome.ownsPond, hasPond: pond != nil, isLocal: pond.map { $0.sharingState != .shared } ?? true, plainFolder: native(key: key)?.isPlainFolder == true,
            isRemote: chrome.isRemote, ownerName: pond?.ownerName, people: detail(key: key)?.members.count ?? pond?.memberCount ?? 1,
            connection: PondConnection.resolve(pond?.connection, freshness: freshness, owner: chrome.ownsPond), connectionLine: pond?.connection?.line, start: chrome.start, canWrite: freshness.canWrite,
            can: can, startReason: chrome.startReason, checkWorkLine: entry(key)?.checkWork?.line,
            requests: detail(key: key)?.requests ?? [], connectionInfo: pond?.connection, endOffer: pond?.endOffer, hidden: entry(key)?.hidden))
    }
}

struct PondHomeView: View {
    @Environment(PondsModel.self) private var pondsModel
    @Environment(PondRoomStore.self) private var roomStore
    /// The pond's directory key; `project` reads its name.
    let key: String
    private var project: String { ponds.name(key: key) }
    @Environment(AppModel.self) private var model
    @State private var closedOpen = false
    @State private var askReasonOpen = false
    /// The Stream whose Ducks popover is open (a Streams rail row).
    @State private var streamOpen: String?
    /// The merged-leftovers clean-up: the confirm dialog, the run, and what it answered (shown a few seconds).
    @State private var confirmClean = false
    @State private var cleaning = false
    @State private var cleanResult: StreamCleanResult?
    /// The Recently done rows expanded to their Details.
    @State private var detailsOpen: Set<String> = []

    @Environment(PondsModel.self) private var ponds
    private var pond: PondSummary? { ponds.pond(key: key) }
    private var detail: PondDetail? { pond.flatMap { ponds.details[$0.id] } }
    private var native: NativeProject? { ponds.native(key: key) }
    private var roster: RoomRosterModel? { native.map { RoomRosterStore.shared.model(for: $0.id) } }
    private var localSessions: [HostSession] { model.pondProject(key).workspaces.flatMap(\.chats) }
    private var person: String { pondsModel.myName.isEmpty ? "You" : pondsModel.myName }
    private var role: PondRole { chrome.role }
    private var chrome: PondChrome { ponds.chrome(key: key) }
    private var room: PondRoomModel? { PondRouteView.roomProject(key, in: ponds).map { roomStore.model(for: $0.id, member: $0.member) } }

    private var layout: PondHomeLayout {
        // Ducks mode: the host's roster is the one list of the Pond's Ducks; this Mac's chats only say what a click opens.
        if model.ducksMode, let roster {
            return PondHomeLayout.buildRoster(
                ducks: roster.list, sessions: localSessions, detail: detail, me: person, hostIdFor: { model.hostId($0) },
                hiddenThreads: ponds.hides.hiddenIds, ownThreads: ponds.ownThreads)
        }
        return PondHomeLayout.build(
            project: model.pondProject(key), detail: detail, me: person,
            emptyBranches: model.ducksMode ? [] : PondHomeLayout.emptyBranches(model.git.workspaces, projectId: native?.id, chats: localSessions),
            main: model.ducksMode ? nil : native.flatMap { MainPlace(project: $0) },
            hostIdFor: { model.hostId($0) }, titleFor: { model.workbenchTitle($0) }, markFor: { model.mark(for: $0) },
            hiddenThreads: ponds.hides.hiddenIds, ownThreads: ponds.ownThreads, closedSessions: roster?.closedSessions ?? [], closedNotes: roster?.closedNotes ?? [:])
    }

    /// Everything the page draws, decided in SqueakMacCore from what the daemon sent.
    private struct Page {
        var plan: PondDashboardHeader
        var ducks: PondDuckSections
        var needs: [PondDashboardNeedsYouItem]
        var working: [PondWorkingRow]
        var done: [PondDoneRow]
        var streams: [PondStreamRailRow]
        var wire: [PondStream]
        var people: [PondPeopleRailRow]
        var blocks: PondDashboardBlocks
        var summary: PondSummaryLine
        var emphasis: PondStartEmphasis
    }

    private func page() -> Page {
        let plan = ponds.dashboardHeader(key: key)
        let ducks = PondDuckSections.build(layout)
        let threads = room?.feed.threads ?? []
        let needs = PondDashboardNeedsYou.build(
            rows: ducks.open + ducks.closed, tasks: room?.feed.jobs ?? [], role: role, ownerName: pond?.ownerName,
            requests: detail?.requests ?? [], can: detail?.can, threads: threads, order: room?.feed.needsYouOrder ?? [])
        let posts = room?.feed.rows.map(\.post) ?? []
        let wire = StreamLookup.streams(in: model.pondStreams, projectId: native?.id)
        let list = roster?.list ?? []
        let working = PondWorkingNow.build(rows: ducks.open, threads: threads, roster: list, streams: wire)
        let done = PondRecentlyDone.build(posts, roster: list, streams: wire)
        let streams = PondStreamsRail.rows(wire, roster: list)
        let people = PondPeopleRail.build(pond.flatMap { ponds.people[$0.id] })
        let blocks = PondDashboardBlocks.of(
            needsYou: needs.count, working: working.count, done: done.count, streams: streams.count, people: people.count, closed: ducks.closed.count)
        let summary = PondSummaryLine.make(
            needsYou: needs.filter { !$0.isQuiet }.count, working: working.count, doneThisWeek: PondRecentlyDone.countThisWeek(posts))
        return Page(plan: plan, ducks: ducks, needs: needs, working: working, done: done, streams: streams, wire: wire, people: people,
                    blocks: blocks, summary: summary, emphasis: .of(needsYouShowing: blocks.needsYou))
    }

    var body: some View {
        let p = page()
        GeometryReader { geometry in
            let pad: CGFloat = geometry.size.width < 600 ? 20 : 32
            let columns = PondDashboardLayout.columns(width: min(Double(geometry.size.width - pad * 2), PondDashboardLayout.maxWidth), hasRail: p.blocks.hasRail)
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    header(p)
                    if columns == .two {
                        HStack(alignment: .top, spacing: CGFloat(PondDashboardLayout.gap)) {
                            feed(p).frame(maxWidth: .infinity, alignment: .topLeading)
                            rail(p).frame(width: CGFloat(PondDashboardLayout.railWidth))
                        }
                    } else {
                        feed(p)
                        if p.blocks.hasRail { rail(p) }
                    }
                }
                .padding(pad)
                .frame(maxWidth: CGFloat(columns == .two ? PondDashboardLayout.maxWidth : PondDashboardLayout.maxSingleWidth), alignment: .leading).frame(maxWidth: .infinity)
                .background(ScrollMemory(id: "pond:\(key):dashboard"))
            }
            .scrollIndicators(.hidden)   // no scroll bar riding along in the Dashboard/Room slide
        }
        // No ground of its own: the centre column's one ground (`pondWashGround`, from the window's top) shows through, so the
        // Pond's wash fades on under the top bar instead of ending in a hard edge where this page began (2026-12-03).
        .onAppear { ponds.note = nil; _ = PondScopeRequest.shared.take(pond: key) }
        // A pond's mark clicked while this page is already open: Needs you is the first block, so there is nothing to scroll to.
        .onChange(of: PondScopeRequest.shared.pending[key]) { _, asked in if asked != nil { _ = PondScopeRequest.shared.take(pond: key) } }
        .pondHeartbeat(pond: pond?.id)
        .task(id: pond?.id) { if let id = pond?.id { await ponds.loadPeople(id) } }
        .task(id: native?.id) { roster?.keepFresh(host: model.nativeHost) }
        // The Recently done block reads the Room even while the Room page is not open (a quiet catch-up, never a second stream).
        .task(id: room?.projectId) { if let room { await room.warm(host: model.nativeHost) } }
    }

    // MARK: Header

    /// The Pond's soft tint (DESIGN.md §8.10) as the card: a quiet fill, ink on it stays AA (`PondTint`).
    private func header(_ p: Page) -> some View {
        // The avatars are the People route's members and pending invites; until it answers, the Pond detail's own members.
        let avatars: PondAvatarRow
        if let people = pond.flatMap({ ponds.people[$0.id] }) {
            avatars = PondAvatarRow.build(people)
        } else {
            let members = detail.map { PondFlock.ordered($0.members, presence: $0.presence) } ?? []
            avatars = PondAvatarRow.build(
                members: members.isEmpty ? [(id: "me", name: person, you: true)] : members.map { (id: $0.id, name: PersonName.shown($0), you: $0.you) })
        }
        let count = avatars.items.count + avatars.more
        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 14) {
                PondTile(name: project, pondId: pond?.id, projectId: native?.id, size: 52, onTint: true)
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: project).font(Typo.title).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.tail)
                        .accessibilityAddTraits(.isHeader)
                    chipRow(p.plan)
                    // What a Duck can check its work with here: the daemon's sentence, a property of the Pond (no control).
                    if let line = p.plan.checkWorkLine {
                        Text(verbatim: line).font(Typo.meta).foregroundStyle(Theme.ink.opacity(0.7)).lineLimit(1).truncationMode(.tail)
                    }
                }
                Spacer(minLength: 12)
                buttons(p)
            }
            Rectangle().fill(Theme.ink.opacity(0.1)).frame(height: 1)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { avatarRow(avatars, count: count, plan: p.plan); Spacer(minLength: 12); summaryLine(p.summary) }
                VStack(alignment: .leading, spacing: 10) { avatarRow(avatars, count: count, plan: p.plan); summaryLine(p.summary) }
            }
            if let line = p.plan.closedLine {
                Text(verbatim: line).font(Typo.footnote).foregroundStyle(Theme.ink.opacity(0.8)).fixedSize(horizontal: false, vertical: true)
            }
            // A start the daemon refused: its sentence, under the buttons, until the Pond starts again (never cleared on appear).
            if let refusal = ponds.startRefusal(key: key) {
                Text(verbatim: refusal).font(Typo.footnote).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            if let note = ponds.note ?? pond.flatMap({ ponds.result[$0.id] }) {
                Text(verbatim: note).font(Typo.footnote).foregroundStyle(Theme.ink.opacity(0.8)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PondColour.tint(pond?.id), in: RoundedRectangle(cornerRadius: Radius.card + 4, style: .continuous))
    }

    /// One sharing chip, then Live (a dot and the word) only while connected; any other connection word stands in its place, and
    /// a read that failed offers Try again beside it.
    private func chipRow(_ plan: PondDashboardHeader) -> some View {
        let freshness = ponds.freshness(pond)
        return HStack(spacing: 10) {
            HStack(spacing: 5) {
                Lucide(.users, size: 11, color: Theme.ink.opacity(0.8))
                Text(verbatim: plan.chip).font(Typo.meta).foregroundStyle(Theme.ink).lineLimit(1)
            }
            .padding(.horizontal, 8).frame(height: 22).background(Theme.surface.opacity(0.55), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
            if plan.showsLive {
                HStack(spacing: 5) {
                    Circle().fill(Theme.success).frame(width: 6, height: 6)
                    Text("Live").font(Typo.meta).foregroundStyle(Theme.ink.opacity(0.85))
                }
                .accessibilityElement(children: .combine)
            } else if let note = plan.connectionNote {
                Text(verbatim: note).font(Typo.meta).foregroundStyle(Theme.ink.opacity(0.85)).lineLimit(1).truncationMode(.tail)
            }
            if case .couldntRead = freshness, let id = pond?.id {
                Button("Try again") { ponds.retry(id) }.buttonStyle(.borderless).font(Typo.footnote)
            }
        }
    }

    /// People: the avatars (you wear the yellow ring) open the People sheet; the Owner also gets a dashed + that opens Invite.
    private func avatarRow(_ row: PondAvatarRow, count: Int, plan: PondDashboardHeader) -> some View {
        HStack(spacing: 10) {
            Button { if let p = pond { ponds.sheet = .people(pondId: p.id) } } label: {
                HStack(spacing: -6) {
                    ForEach(row.items) { item in
                        switch item {
                        case .person(let id, let name, let you):
                            FlockAvatar(member: FlockMember(id: id, name: name, you: you), online: false, size: 28)
                                .overlay(Circle().strokeBorder(Theme.bg, lineWidth: 2))
                        case .pending(_, let initial):
                            Text(verbatim: initial).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.muted)
                                .frame(width: 28, height: 28)
                                .overlay(Circle().strokeBorder(Theme.lineStrong, lineWidth: 1.5))
                                .background(Theme.bg, in: Circle())
                                .help("Invited, not joined yet").accessibilityLabel("Invited, not joined yet")
                        }
                    }
                    if row.more > 0 {
                        Text(verbatim: "+\(row.more)").font(Typo.meta).foregroundStyle(Theme.ink.opacity(0.8)).padding(.leading, 12)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .help("People in this Pond").accessibilityLabel("People in this Pond")
            if plan.showsInvite, let p = pond {
                Button { ponds.startInvite(pondId: p.id, account: model.account) } label: {
                    Lucide(.plus, size: 12, color: Theme.ink.opacity(0.8)).frame(width: 28, height: 28)
                        .overlay(Circle().strokeBorder(Theme.ink.opacity(0.45), style: StrokeStyle(lineWidth: 1.5, dash: [3, 3])))
                        .contentShape(Circle())
                }
                .buttonStyle(.squeakPlain).disabled(plan.inviteDisabledReason != nil)
                .help(plan.inviteDisabledReason ?? "Invite someone to this Pond").accessibilityLabel("Invite someone to this Pond")
            }
            Text(verbatim: count <= 1 ? "Just you" : "\(count) people").font(Typo.meta).foregroundStyle(Theme.ink.opacity(0.8))
        }
    }

    /// "1 needs you · 2 working · 4 done this week", the numbers heavier; nothing when all are zero.
    @ViewBuilder private func summaryLine(_ line: PondSummaryLine) -> some View {
        if !line.isEmpty {
            HStack(spacing: 8) {
                ForEach(Array(line.parts.enumerated()), id: \.offset) { i, part in
                    if i > 0 { Circle().fill(Theme.ink.opacity(0.4)).frame(width: 3, height: 3) }
                    (Text(verbatim: "\(part.count)").font(Typo.footnote.weight(.semibold)).foregroundStyle(Theme.ink)
                        + Text(verbatim: " \(part.label)").font(Typo.footnote).foregroundStyle(Theme.ink.opacity(0.8)))
                        .lineLimit(1)
                }
            }
            .accessibilityElement(children: .ignore).accessibilityLabel(line.text)
        }
    }

    private func buttons(_ p: Page) -> some View {
        HStack(spacing: 8) {
            startButton(p.plan.start, emphasis: p.emphasis)
            if p.plan.showsInvite, let pond {
                Button { ponds.startInvite(pondId: pond.id, account: model.account) } label: { Label("Invite", systemImage: "person.badge.plus").lineLimit(1).fixedSize() }
                    .buttonStyle(SecondaryButtonStyle()).disabled(p.plan.inviteDisabledReason != nil)
                    .help(p.plan.inviteDisabledReason ?? "Invite someone to this Pond")
            }
            PondHeaderMenu(key: key)
        }
    }

    @ViewBuilder private func startButton(_ start: PondDashboardHeader.Start, emphasis: PondStartEmphasis) -> some View {
        switch start {
        case .open(let label, let help):
            // The one yellow button is Answer while a Needs you card shows; Start a duck steps back to secondary then.
            if emphasis == .primary {
                Button { model.openStart(pondKey: key, from: .dashboard) } label: { Label(label, systemImage: "plus").lineLimit(1).fixedSize() }
                    .buttonStyle(PondPrimaryButtonStyle()).help(help)
            } else {
                Button { model.openStart(pondKey: key, from: .dashboard) } label: { Label(label, systemImage: "plus").lineLimit(1).fixedSize() }
                    .buttonStyle(SecondaryButtonStyle()).help(help)
            }
        case .closed(let reason):
            // Drawn closed (a lock, no fill) with its reason one line below; it cannot be pressed, and says why.
            Label(PondDashboardHeader.startLabel, systemImage: "lock").lineLimit(1).fixedSize()
                .font(Typo.label).foregroundStyle(Theme.muted).padding(.horizontal, 12).frame(minHeight: 28)
                .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.lineStrong))
                .help(reason).accessibilityLabel("\(PondDashboardHeader.startLabel), closed. \(reason)")
        case .ask(let label, let reason):
            // 13.4a: the closed control; its popover gives the daemon's reason and the one way out (mock ask-the-owner 1a).
            Button { askReasonOpen.toggle() } label: {
                Label(PondDashboardHeader.startLabel, systemImage: "lock").lineLimit(1).fixedSize()
                    .font(Typo.label).foregroundStyle(Theme.muted).padding(.horizontal, 12).frame(minHeight: 28)
                    .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.lineStrong))
            }
            .buttonStyle(.squeakPlain).help(reason).accessibilityLabel("\(PondDashboardHeader.startLabel), closed. \(reason)")
            .popover(isPresented: $askReasonOpen, arrowEdge: .bottom) {
                VStack(alignment: .leading, spacing: 14) {
                    Text(verbatim: reason).font(Typo.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 8) {
                        Button {
                            askReasonOpen = false
                            if let p = pond { ponds.sheet = .askOwner(pondId: p.id) }
                        } label: { Text(verbatim: label).lineLimit(1).fixedSize() }
                            .buttonStyle(PondPrimaryButtonStyle())
                        Text("\(AskOwner.firstName(pond?.ownerName)) decides").font(Typo.footnote).foregroundStyle(Theme.muted)
                    }
                }
                .padding(16).frame(width: 340, alignment: .leading)
            }
        case .asked(let line, let key, let waiting):
            // 13.4a: replaces the button until the Owner answers; the offline sentence is the daemon's (`connection.waiting`).
            VStack(alignment: .trailing, spacing: 4) {
                HStack(spacing: 8) {
                    Text(verbatim: line).font(Typo.label).foregroundStyle(Theme.ink)
                    Button { if let p = pond { Task { await ponds.withdrawAsk(pond: p.id, key: key) } } } label: { Text("Withdraw").font(Typo.footnote).lineLimit(1).fixedSize() }
                        .buttonStyle(.squeakPlain).foregroundStyle(Theme.muted)
                        .padding(.horizontal, 8).frame(minHeight: 24).background(Theme.surfaceRaised, in: Capsule())
                }
                .padding(.leading, 12).padding(.trailing, 4).frame(minHeight: 32).background(Theme.surface, in: Capsule())
                if let waiting { Text(verbatim: waiting).font(Typo.footnote).foregroundStyle(Theme.ink.opacity(0.8)) }
            }
        case .hidden: EmptyView()
        }
    }

    // MARK: Feed

    @ViewBuilder private func feed(_ p: Page) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            if p.blocks.needsYou { needsYou(p.needs, ducks: p.ducks) }
            if p.blocks.working { workingNow(p.working, ducks: p.ducks) }
            if p.blocks.done { recentlyDone(p.done) }
            if p.blocks.quiet { quiet(p) }
            if p.blocks.closed { closed(p.ducks.closed, members: detail?.members ?? []) }
        }
    }

    private func card<Content: View>(_ title: String, count: Int? = nil, icon: LucideName, tint: Color = Theme.muted, trailing: AnyView? = nil,
                                     @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Lucide(icon, size: 14, color: tint)
                Text(verbatim: title).font(Typo.heading).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
                if let count { Text(verbatim: "\(count)").font(Typo.meta).monospacedDigit().foregroundStyle(Theme.muted) }
                Spacer(minLength: 0)
                trailing
            }
            content()
        }
        .padding(Space.l).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
    }

    // MARK: Needs you

    private func needsYou(_ items: [PondDashboardNeedsYouItem], ducks: PondDuckSections) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Lucide(.triangleAlert, size: 14, color: Theme.warning)
                Text("Needs you").font(Typo.heading).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
                Text(verbatim: "\(items.count)").font(Typo.meta).monospacedDigit().foregroundStyle(Theme.muted)
                Spacer(minLength: 0)
            }
            VStack(spacing: 8) {
                ForEach(items) { item in
                    switch item.kind {
                    case .accessRequest(let requestKey):
                        PondAccessRequestRow(item: item) { choice, reason in
                            guard let pondId = pond?.id else { return }
                            Task { await ponds.answerRequest(pond: pondId, key: requestKey, choice: choice, name: item.asker ?? "", reason: reason) }
                        }
                    default:
                        PondNeedsYouRow(item: item, open: { openNeeds(item, ducks: ducks) }, act: { act($0, on: item) }, answer: { text in
                            guard let sid = item.sessionId else { return nil }
                            return await model.answerAsk(sessionId: sid, text, threads: room?.feed.threads ?? [])
                        })
                    }
                }
            }
        }
    }

    /// Open goes to the Duck, or for a Task to the Room, where its card is.
    private func openNeeds(_ item: PondDashboardNeedsYouItem, ducks: PondDuckSections) {
        if case .duck(let rowId) = item.kind, let row = (ducks.open + ducks.closed).first(where: { $0.id == rowId }) {
            // 27.12: the Duck's chat opens with the question it is waiting on pinned.
            if let chat = row.local { model.pinNeedsYouQuestion(chat.hostSessionId) }
            open(row)
            return
        }
        PondCentreStore.shared.send(.switchTo(.room), pond: key)
    }

    private func act(_ action: RoomTaskAction, on item: PondDashboardNeedsYouItem) {
        guard let room else { return }
        switch item.kind {
        case .taskApproval(let id): Task { await room.act(jobId: id, action, title: item.title, host: model.nativeHost) }
        default: break
        }
    }

    // MARK: Working now

    /// Each row: the Duck, its chat, the step it is on, its Stream and how long this turn has run. A click opens the chat. The
    /// glyph moves here and nowhere else on the page.
    private func workingNow(_ rows: [PondWorkingRow], ducks: PondDuckSections) -> some View {
        card("Working now", count: rows.count, icon: .loaderCircle) {
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    if i > 0 { Divider().overlay(Theme.line) }
                    Button { if let r = ducks.open.first(where: { $0.id == row.id }) { open(r) } } label: {
                        HStack(alignment: .center, spacing: 12) {
                            DuckAvatar(sessionId: row.colourSeed, size: 32).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 8) {
                                    Text(verbatim: row.duckName).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1)
                                    if let chat = row.chatTitle { Text(verbatim: chat).font(Typo.footnote).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail) }
                                }
                                HStack(spacing: 8) {
                                    WorkingGlyph(slot: TideGlyph.Grid.mark.size.width, alignment: .leading, grid: .mark)
                                    Text(verbatim: row.step ?? "Working").font(Typo.footnote).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                                }
                            }
                            Spacer(minLength: 8)
                            if let chip = row.streamChip { StreamChip(text: chip) }
                            if row.startedAt != nil {
                                TimelineView(.periodic(from: .now, by: 30)) { ctx in
                                    Text(verbatim: row.elapsed(now: ctx.date) ?? "").font(Typo.meta).monospacedDigit().foregroundStyle(Theme.subtle)
                                }
                            }
                        }
                        .padding(.vertical, 10).contentShape(Rectangle())
                    }
                    .buttonStyle(.squeakPlain)
                    .accessibilityLabel("\(row.duckName), working\(row.step.map { ", \($0)" } ?? ""). Opens the chat")
                }
            }
        }
    }

    // MARK: Recently done

    private func recentlyDone(_ rows: [PondDoneRow]) -> some View {
        card("Recently done", count: rows.count, icon: .check, trailing: AnyView(
            Button("Open the Room") { PondCentreStore.shared.send(.switchTo(.room), pond: key) }.buttonStyle(.borderless).font(Typo.footnote))
        ) {
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    if i > 0 { Divider().overlay(Theme.line) }
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .top, spacing: 12) {
                            DuckAvatar(sessionId: row.colourSeed, size: 32).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: row.headline).font(Typo.body).foregroundStyle(Theme.ink).lineLimit(2).multilineTextAlignment(.leading)
                                HStack(spacing: 8) {
                                    Text(verbatim: row.who).font(Typo.meta).foregroundStyle(Theme.muted)
                                    Text(verbatim: row.when()).font(Typo.meta).foregroundStyle(Theme.subtle)
                                    if let chip = row.streamChip { StreamChip(text: chip) }
                                    if let pr = row.prChip { PullRequestChip(text: pr) }
                                }
                            }
                            Spacer(minLength: 8)
                            // Details expands the write-up here; a post with none opens in the Room.
                            Button {
                                if row.details != nil { withAnimation(Motion.standard) { toggle(row.id) } }
                                else { PondCentreStore.shared.send(.switchTo(.room), pond: key) }
                            } label: {
                                HStack(spacing: 4) {
                                    Text(row.details == nil ? "Open" : "Details").font(Typo.footnote.weight(.semibold))
                                    Lucide(detailsOpen.contains(row.id) ? .chevronDown : .chevronRight, size: 11, color: Theme.muted)
                                }
                                .foregroundStyle(Theme.ink).contentShape(Rectangle())
                            }
                            .buttonStyle(.squeakPlain)
                            .accessibilityLabel(row.details == nil ? "Open in the Room" : "Details")
                        }
                        if detailsOpen.contains(row.id), let text = row.details {
                            Text(verbatim: text).font(Typo.footnote).foregroundStyle(Theme.muted).textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true).padding(.leading, 44)
                        }
                    }
                    .padding(.vertical, 10)
                }
            }
        }
    }

    private func toggle(_ id: String) {
        if !detailsOpen.insert(id).inserted { detailsOpen.remove(id) }
    }

    // MARK: Quiet

    private func quiet(_ p: Page) -> some View {
        let state = PondQuietState.make(pondName: project, ownsAndCanInvite: p.plan.showsInvite, startIsOpen: { if case .open = p.plan.start { true } else { false } }())
        return VStack(spacing: 14) {
            if let sprite = BrandAssets.moodImage(SetupDuckMood.asleep.spriteFile) {
                Image(nsImage: sprite).resizable().interpolation(.high).aspectRatio(contentMode: .fit).frame(height: 84).accessibilityHidden(true)
            }
            Text(verbatim: state.title).font(Typo.heading).foregroundStyle(Theme.ink)
            Text(verbatim: state.line).font(Typo.body).foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).frame(maxWidth: 420)
            HStack(spacing: 8) {
                ForEach(state.actions, id: \.self) { action in
                    switch action {
                    case .startDuck:
                        Button { model.openStart(pondKey: key, from: .dashboard) } label: { Label("Start a duck", systemImage: "plus").lineLimit(1).fixedSize() }
                            .buttonStyle(SecondaryButtonStyle())
                    case .invite:
                        Button { if let pond { ponds.startInvite(pondId: pond.id, account: model.account) } } label: { Label("Invite", systemImage: "person.badge.plus").lineLimit(1).fixedSize() }
                            .buttonStyle(SecondaryButtonStyle()).disabled(p.plan.inviteDisabledReason != nil)
                    case .openRoom:
                        Button("Open the Room") { PondCentreStore.shared.send(.switchTo(.room), pond: key) }.buttonStyle(SecondaryButtonStyle())
                    }
                }
            }
        }
        .padding(.vertical, 36).padding(.horizontal, Space.xl).frame(maxWidth: .infinity)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
    }

    /// Closed is a quiet foldable row at the foot of the feed.
    private func closed(_ rows: [PondChatRow], members: [FlockMember]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(Motion.standard) { closedOpen.toggle() } } label: {
                HStack(spacing: 8) {
                    Lucide(closedOpen ? .chevronDown : .chevronRight, size: 12, color: Theme.subtle).frame(width: 18)
                    Text("Closed").font(Typo.label).foregroundStyle(Theme.muted)
                    Text(verbatim: rows.count == 1 ? "1 Duck" : "\(rows.count) Ducks").font(Typo.meta).foregroundStyle(Theme.subtle)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).accessibilityAddTraits(.isButton)
            if closedOpen {
                VStack(spacing: 0) {
                    ForEach(rows) { r in PondChatRowView(row: r, members: members, open: open) }
                }
                .padding(.vertical, Space.xs).background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
            }
        }
    }

    // MARK: Rail

    @ViewBuilder private func rail(_ p: Page) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            if p.blocks.streams { streamsCard(p) }
            if p.blocks.people { peopleCard(p) }
        }
    }

    /// Each Stream is one button: its Ducks open in a popover anchored to the row. The row's second line is the daemon's ahead, PR
    /// and uncommitted fields (`PondStreamRailRow.detailParts`); the end of the card offers to clean up merged leftovers.
    private func streamsCard(_ p: Page) -> some View {
        card("Streams", count: p.streams.count, icon: .waves) {
            VStack(spacing: 0) {
                ForEach(Array(p.streams.enumerated()), id: \.element.id) { i, row in
                    if i > 0 { Divider().overlay(Theme.line) }
                    streamRow(row, wire: p.wire.first { $0.id == row.id })
                }
                if let leftovers = StreamLeftovers.of(p.wire) { leftoversRow(leftovers) }
            }
        }
    }

    /// "3 merged leftovers · Clean up": quiet, and only while the daemon counts any. Clean up asks first, then shows what happened.
    private func leftoversRow(_ leftovers: StreamLeftovers) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Divider().overlay(Theme.line)
            HStack(spacing: 6) {
                Text(verbatim: leftovers.line).font(Typo.meta).foregroundStyle(Theme.muted)
                Text(verbatim: "\u{00B7}").font(Typo.meta).foregroundStyle(Theme.subtle)
                Button(StreamLeftovers.button) { confirmClean = true }
                    .buttonStyle(.borderless).font(Typo.meta.weight(.semibold)).disabled(cleaning)
                    .help("Remove the merged copies nobody is using")
                Spacer(minLength: 0)
            }
            .padding(.top, 8)
            if let result = cleanResult {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(result.lines.enumerated()), id: \.offset) { _, line in Text(verbatim: line).font(Typo.meta).foregroundStyle(Theme.muted) }
                }
            }
        }
        .confirmationDialog(leftovers.confirmTitle, isPresented: $confirmClean, titleVisibility: .visible) {
            Button(StreamLeftovers.confirmButton, role: .destructive) { cleanUp() }
            Button("Cancel", role: .cancel) {}
        } message: { Text(StreamLeftovers.confirmMessage) }
    }

    private func cleanUp() {
        guard let projectId = native?.id, !cleaning else { return }
        cleaning = true
        Task {
            let result = try? await model.nativeHost.cleanLandedStreams(pondId: projectId)
            await model.refreshPondStreams()
            cleaning = false
            cleanResult = result ?? StreamCleanResult(skipped: [.init(branch: "Clean up", reason: "Squeak could not reach the Pond. Try again.")])
            try? await Task.sleep(for: .seconds(8))
            cleanResult = nil
        }
    }

    @ViewBuilder private func streamRow(_ row: PondStreamRailRow, wire: PondStream?) -> some View {
        let content = HStack(alignment: .top, spacing: 10) {
            Lucide(.gitBranch, size: 13, color: Theme.subtle).padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(verbatim: row.title).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.tail)
                    if let branch = row.branch { Text(verbatim: branch).font(Typo.meta).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.middle) }
                }
                let parts = row.detailParts()
                if !parts.isEmpty { Text(verbatim: parts.joined(separator: " \u{00B7} ")).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(2) }
            }
            Spacer(minLength: 6)
            HStack(spacing: -4) {
                ForEach(row.avatars) { a in DuckAvatar(sessionId: a.colourSeed, size: 18).overlay(RoundedRectangle(cornerRadius: 18 * 0.3, style: .continuous).strokeBorder(Theme.surface, lineWidth: 1.5)) }
                if row.moreAvatars > 0 { Text(verbatim: "+\(row.moreAvatars)").font(Typo.meta).foregroundStyle(Theme.muted).padding(.leading, 8) }
            }
            .accessibilityHidden(true)
        }
        .padding(.vertical, 9).contentShape(Rectangle())
        if row.isClickable, let wire {
            Button { streamOpen = row.id } label: { content }
                .buttonStyle(.squeakPlain)
                .help("Ducks on \(row.title)").accessibilityLabel("\(row.title), Ducks on this Stream")
                .popover(isPresented: Binding(get: { streamOpen == row.id }, set: { if !$0, streamOpen == row.id { streamOpen = nil } }), arrowEdge: .leading) {
                    StreamDucksPopover(
                        ducks: StreamDucks.rows(stream: wire, sessions: model.sessions, roster: roster?.list ?? [], steps: currentSteps()),
                        title: row.title, onOpen: { duck in streamOpen = nil; if let k = duck.key { model.select(k) } },
                        onNewDuck: { streamOpen = nil; newDuck(in: row) })
                }
        } else {
            content.opacity(0.7)
        }
    }

    /// What each working Duck is doing now, by Duck id, from the Room's threads.
    private func currentSteps() -> [String: String] {
        var out: [String: String] = [:]
        for t in room?.feed.threads ?? [] { if let d = t.duckId, let step = t.workingOn { out[d] = step } }
        return out
    }

    /// "New Duck in this Stream": the one front door with the Stream named (the same flow as the sidebar's row).
    private func newDuck(in row: PondStreamRailRow) {
        guard let projectId = native?.id else { return }
        if row.isMain || row.id == PondStream.mainId { model.openStart(pondKey: key, from: .dashboard) }
        else { model.openNewThread(projectId: projectId, workspaceId: row.id) }
    }

    private func peopleCard(_ p: Page) -> some View {
        card("People", count: p.people.count, icon: .users, trailing: p.plan.showsInvite ? AnyView(
            Button { if let pond { ponds.startInvite(pondId: pond.id, account: model.account) } } label: {
                Label("Invite", systemImage: "person.badge.plus").font(Typo.footnote).lineLimit(1)
            }
            .buttonStyle(.borderless).disabled(p.plan.inviteDisabledReason != nil).help(p.plan.inviteDisabledReason ?? "Invite someone to this Pond")) : nil
        ) {
            VStack(spacing: 0) {
                ForEach(Array(p.people.enumerated()), id: \.element.id) { i, person in
                    if i > 0 { Divider().overlay(Theme.line) }
                    HStack(spacing: 10) {
                        FlockAvatar(member: FlockMember(id: person.id, name: person.name, you: person.you), online: false, size: 30)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(verbatim: person.you ? "\(person.name) (you)" : person.name).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1)
                            HStack(spacing: 6) {
                                if let role = person.role { Text(verbatim: role).font(Typo.meta).foregroundStyle(Theme.muted) }
                                if let presence = person.presence {
                                    HStack(spacing: 4) {
                                        if person.online { Circle().fill(Theme.success).frame(width: 6, height: 6) }
                                        Text(verbatim: presence).font(Typo.meta).foregroundStyle(Theme.muted)
                                    }
                                }
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 8).accessibilityElement(children: .combine)
                }
            }
        }
    }

    // MARK: Opening

    private func open(_ r: PondChatRow) {
        if let tab = r.local {
            model.openFromPond(tab, pond: key, page: .dashboard)
        } else if let p = pond, let id = r.pondThread {
            AppModel.shared.openPond(.thread(project: key, pondId: p.id, threadId: id))
        }
    }
}

/// A Stream's name as a small chip (the branch glyph, then the name), drawn beside a Duck's work.
private struct PullRequestChip: View {
    let text: String
    var body: some View {
        Text(verbatim: text).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1)
            .padding(.horizontal, 7).frame(height: 20)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
    }
}

private struct StreamChip: View {
    let text: String
    var body: some View {
        HStack(spacing: 4) {
            Lucide(.gitBranch, size: 10, color: Theme.muted)
            Text(verbatim: text).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle)
        }
        .padding(.horizontal, 7).frame(height: 20)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
        .accessibilityLabel("Stream \(text)")
    }
}

/// One thing waiting on the person: an amber edge when it needs a decision, the title and one line, and what can be done
/// (Open for a Duck or a blocked Task, Approve and Decline for a Member's Task). A Member's own waiting Task is words only.
private struct PondNeedsYouRow: View {
    let item: PondDashboardNeedsYouItem
    let open: () -> Void
    let act: (RoomTaskAction) -> Void
    let answer: (String) async -> String?
    @State private var state = RoomAskAnswerState.ready
    private var sent: Bool { state.isLocked }
    private var isSent: Bool { if case .sent = state { true } else { false } }
    @State private var text = ""

    private var actions: [RoomAskAction] { item.ask.map(RoomAskPlan.actions) ?? [] }
    /// A text question (or one whose buttons the host did not send) is answered in a plain reply box, only when the host's ask has no request to answer.
    private var replyBox: Bool { item.ask.map { RoomAskPlan.showsReplyBox($0) && $0.requestId == nil && !$0.question.isEmpty } ?? false }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if item.needsDecision { Lucide(.triangleAlert, size: 14, color: Theme.warning).accessibilityHidden(true).padding(.top, 2) }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verbatim: item.title).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(2)
                    if item.isQuiet { Text("Whenever").font(Typo.meta).foregroundStyle(Theme.muted) }
                }
                Text(verbatim: item.line).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(2)
                if case .sent(let choice) = state {
                    Text(verbatim: "\(choice) \u{00B7} \(RoomAskAnswer.sentLine(name: item.title))").font(Typo.meta).foregroundStyle(Theme.muted).padding(.top, 8)
                } else if case .failed(let why) = state {
                    Text(verbatim: why).font(Typo.meta).foregroundStyle(Theme.negative).padding(.top, 8)
                }
                if !actions.isEmpty, !isSent {
                    HStack(spacing: 6) {
                        ForEach(actions) { a in
                            Button(a.title) { submit(a.letter, shown: a.title) }
                                .buttonStyle(SmallButtonStyle(role: .secondary)).disabled(sent)
                        }
                    }.padding(.top, 8)
                } else if replyBox, !isSent {
                    HStack(spacing: 8) {
                        TextField("Tell \(item.title)\u{2026}", text: $text).textFieldStyle(.plain).font(Typo.body).onSubmit(sendText).disabled(sent)
                        if !text.trimmingCharacters(in: .whitespaces).isEmpty {
                            Button("Send", action: sendText).buttonStyle(SmallButtonStyle(role: .secondary))
                        }
                    }.padding(.top, 8)
                }
            }
            Spacer(minLength: 8)
            switch item.kind {
            case .duck where item.ask != nil && item.needsDecision:
                // The yellow button on the page: Answer takes the person to the Duck's question (the options above answer in place).
                Button("Answer", action: open).buttonStyle(PondPrimaryButtonStyle())
            case .duck, .taskBlocked:
                Button("Open", action: open).buttonStyle(SecondaryButtonStyle())
            case .taskApproval:
                Button("Decline") { act(.drop) }.buttonStyle(SecondaryButtonStyle())
                Button("Approve") { act(.approve) }.buttonStyle(PondPrimaryButtonStyle())
            case .taskWaiting, .accessWaiting, .accessRequest: EmptyView()
            }
        }
        .padding(.leading, 16).padding(.trailing, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(alignment: .leading) { if item.needsDecision { Rectangle().fill(Theme.warning).frame(width: 3) } }
        .clipShape(RoundedRectangle(cornerRadius: Radius.card))
        .opacity(item.isQuiet ? 0.85 : 1)
        .accessibilityElement(children: .contain)
    }

    private func sendText() {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        submit(clean, shown: clean)
    }

    /// The row dims only while the answer is on its way, then says "Sent to <Duck>"; a failure brings the buttons back with a sentence.
    private func submit(_ s: String, shown: String) {
        guard !sent else { return }
        state = .sending(choice: shown)
        Task { @MainActor in
            if let why = await answer(s) { state = .failed(why) } else { state = .sent(choice: shown) }
        }
    }
}

/// 13.4b, the Owner's access request (mock ask-the-owner 3a, 3b): the asker and what they asked, then Allow once, Always allow
/// <name> (here only, never in the notification) and Decline, which opens an optional one-line reason before it sends.
private struct PondAccessRequestRow: View {
    let item: PondDashboardNeedsYouItem
    let answer: (AccessAnswer, String?) -> Void
    @State private var declining = false
    @State private var reason = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                Lucide(.triangleAlert, size: 14, color: Theme.warning).accessibilityHidden(true).padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: item.title).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(2)
                    Text(verbatim: item.line).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(3)
                }
                Spacer(minLength: 8)
            }
            if declining {
                HStack(spacing: 8) {
                    TextField("Add a reason (optional)", text: $reason).textFieldStyle(.roundedBorder).onSubmit(send)
                    Button("Back") { declining = false; reason = "" }.buttonStyle(SecondaryButtonStyle())
                    Button("Decline", action: send).buttonStyle(PondPrimaryButtonStyle())
                }
            } else {
                HStack(spacing: 8) {
                    Button("Allow once") { answer(.allowOnce, nil) }.buttonStyle(PondPrimaryButtonStyle())
                    Button("Always allow \(item.asker ?? "them")") { answer(.alwaysAllow, nil) }.buttonStyle(SecondaryButtonStyle())
                    Button("Decline") { declining = true }.buttonStyle(SecondaryButtonStyle())
                }
            }
            if let note = item.note { Text(verbatim: note).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(.leading, 16).padding(.trailing, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(alignment: .leading) { Rectangle().fill(Theme.warning).frame(width: 3) }
        .clipShape(RoundedRectangle(cornerRadius: Radius.card))
        .accessibilityElement(children: .contain)
    }

    private func send() {
        let text = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        answer(.decline, text.isEmpty ? nil : text)
    }
}
