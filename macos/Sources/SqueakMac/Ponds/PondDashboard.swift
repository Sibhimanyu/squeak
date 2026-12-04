import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md 8.12, the Pond's Dashboard (docs/spec.md "Pond journey and Dashboard"). One header (name, one state line, the
// people, the buttons the role may press, ⋯), then only the blocks that have something: Needs you, Ducks, Latest in the
// Room. What the page says and offers is decided in SqueakMacCore (`PondDashboardPlan.swift`); this only draws it.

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
            requests: detail(key: key)?.requests ?? [], connectionInfo: pond?.connection))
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
    @State private var confirmGitPond = false
    @State private var gitPondBusy = false
    @State private var gitFailure: String?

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

    var body: some View {
        let plan = ponds.dashboardHeader(key: key)
        let ducks = PondDuckSections.build(layout)
        let needs = PondDashboardNeedsYou.build(
            rows: ducks.open + ducks.closed, tasks: room?.feed.jobs ?? [], role: role, ownerName: pond?.ownerName,
            requests: detail?.requests ?? [], can: detail?.can,
            threads: room?.feed.threads ?? [], order: room?.feed.needsYouOrder ?? [])
        let latest = PondLatest.build(room?.feed.rows.map(\.post) ?? [])
        let blocks = PondDashboardBlocks.of(needsYou: needs.count, ducks: ducks, latest: latest.count)
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    header(plan)
                    if blocks.needsYou { needsYou(needs, ducks: ducks) }
                    if blocks.emptyGuide { emptyGuide } else { ducksBlock(ducks, blocks: blocks) }
                    if blocks.latest { latestBlock(latest) }
                }
                .padding(geometry.size.width < 600 ? 20 : 32)
                .frame(maxWidth: PondInspectorSections.dashboardContentWidth, alignment: .leading).frame(maxWidth: .infinity)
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
        // The Latest block reads the Room even while the Room page is not open (a quiet catch-up, never a second stream).
        .task(id: room?.projectId) { if let room { await room.warm(host: model.nativeHost) } }
        .gitPondFlow(key: key, ask: $confirmGitPond, busy: $gitPondBusy, failure: $gitFailure)
    }

    // MARK: Header

    private func header(_ plan: PondDashboardHeader) -> some View {
        // The avatars are the People route's members and pending invites; until it answers, the Pond detail's own members.
        let avatars: PondAvatarRow
        if let people = pond.flatMap({ ponds.people[$0.id] }) {
            avatars = PondAvatarRow.build(people)
        } else {
            let members = detail.map { PondFlock.ordered($0.members, presence: $0.presence) } ?? []
            avatars = PondAvatarRow.build(
                members: members.isEmpty ? [(id: "me", name: person, you: true)] : members.map { (id: $0.id, name: PersonName.shown($0), you: $0.you) })
        }
        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 14) {
                PondTile(name: project, pondId: pond?.id, projectId: native?.id, size: 44)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: project).font(Typo.title).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.tail)
                        .accessibilityAddTraits(.isHeader)
                    stateLine(plan)
                    // What a Duck can check its work with here: the daemon's sentence, a property of the Pond (no control).
                    if let line = plan.checkWorkLine {
                        Text(verbatim: line).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                    }
                }
                Spacer(minLength: 0)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { avatarRow(avatars); Spacer(minLength: 12); buttons(plan) }
                VStack(alignment: .leading, spacing: 12) { avatarRow(avatars); buttons(plan) }
            }
            if let line = plan.closedLine {
                Text(verbatim: line).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            }
            if let failure = gitFailure { gitFailureLine(failure) }
            // A start the daemon refused: its sentence, under the buttons, until the Pond starts again (never cleared on appear).
            if let refusal = ponds.startRefusal(key: key) {
                Text(verbatim: refusal).font(Typo.footnote).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            if let note = ponds.note ?? pond.flatMap({ ponds.result[$0.id] }) {
                Text(verbatim: note).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
        }
    }

    /// The one state line; a read that failed offers Try again beside it, a slow read shows the working mark in a fixed slot.
    private func stateLine(_ plan: PondDashboardHeader) -> some View {
        let freshness = ponds.freshness(pond)
        return HStack(spacing: 8) {
            Text(verbatim: plan.stateLine).font(Typo.footnote).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
            if case .couldntRead = freshness, let id = pond?.id {
                Button("Try again") { ponds.retry(id) }.buttonStyle(.borderless).font(Typo.footnote)
            }
        }
    }

    private func avatarRow(_ row: PondAvatarRow) -> some View {
        // Flow: the avatars open the People sheet (members, then invitations), on this page.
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
                    Text(verbatim: "+\(row.more)").font(Typo.meta).foregroundStyle(Theme.muted).padding(.leading, 12)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .help("People in this Pond").accessibilityLabel("People in this Pond")
    }

    private func buttons(_ plan: PondDashboardHeader) -> some View {
        HStack(spacing: 8) {
            startButton(plan.start)
            if plan.showsInvite, let p = pond {
                Button { ponds.startInvite(pondId: p.id, account: model.account) } label: { Text("Invite").lineLimit(1).fixedSize() }
                    .buttonStyle(SecondaryButtonStyle()).disabled(plan.inviteDisabledReason != nil)
                    .help(plan.inviteDisabledReason ?? "Invite someone to this Pond")
            }
            if plan.showsPutOnGitHub { putOnGitHub }
            PondHeaderMenu(key: key)
        }
    }

    @ViewBuilder private func startButton(_ start: PondDashboardHeader.Start) -> some View {
        switch start {
        case .open(let label, let help):
            Button { model.openStart(pondKey: key, from: .dashboard) } label: { Label(label, systemImage: "plus").lineLimit(1).fixedSize() }
                .buttonStyle(PondPrimaryButtonStyle()).help(help)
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
                if let waiting { Text(verbatim: waiting).font(Typo.footnote).foregroundStyle(Theme.muted) }
            }
        case .hidden: EmptyView()
        }
    }

    /// Flow: Put on GitHub asks private or public, makes the repository, publishes the folder and turns on Streams; the button
    /// says Putting on GitHub… until it is done and the failure stays below with Try again.
    @ViewBuilder private var putOnGitHub: some View {
        Button { gitFailure = nil; confirmGitPond = true } label: {
            Text(gitPondBusy ? FirstPondJourney.puttingOnGitHub : FirstPondJourney.putOnGitHub).lineLimit(1).fixedSize()
        }
        .buttonStyle(SecondaryButtonStyle()).disabled(gitPondBusy || !ponds.freshness(pond).canWrite).help(FirstPondJourney.gitPondHelp)
    }

    private func gitFailureLine(_ sentence: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: sentence).font(Typo.footnote).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            Button("Try again") { gitFailure = nil; confirmGitPond = true }.buttonStyle(.borderless).font(Typo.footnote)
        }
    }

    // MARK: Needs you

    private func needsYou(_ items: [PondDashboardNeedsYouItem], ducks: PondDuckSections) -> some View {
        PondSection("Needs you") {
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

    // MARK: Ducks

    private var emptyGuide: some View {
        VStack(spacing: 14) {
            ThreadDuckView(id: key, size: 56).accessibilityHidden(true)
            Text(verbatim: PondDashboardBlocks.emptySentence(can: chrome.can)).font(Typo.body).foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
        .padding(32).frame(maxWidth: .infinity)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
    }

    private func ducksBlock(_ ducks: PondDuckSections, blocks: PondDashboardBlocks) -> some View {
        let members = detail?.members ?? []
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("Ducks").font(Typo.heading).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
                Text(verbatim: "\(ducks.open.count)").font(Typo.meta).monospacedDigit().foregroundStyle(Theme.muted)
                    .accessibilityLabel("\(ducks.open.count) ducks open")
                Spacer(minLength: 0)
            }
            if blocks.ducks {
                VStack(spacing: 0) {
                    ForEach(ducks.open) { r in PondChatRowView(row: r, members: members, open: open) }
                }
                .padding(.vertical, Space.xs).background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
            }
            if blocks.closed { closed(ducks.closed, members: members) }
        }
    }

    /// Closed is folded at the end until asked for.
    private func closed(_ rows: [PondChatRow], members: [FlockMember]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(Motion.standard) { closedOpen.toggle() } } label: {
                HStack(spacing: 8) {
                    Lucide(closedOpen ? .chevronDown : .chevronRight, size: 12, color: Theme.subtle).frame(width: 18)
                    Text(verbatim: "Closed \u{00B7} \(rows.count)").font(Typo.label).foregroundStyle(Theme.muted)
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

    // MARK: Latest in the Room

    private func latestBlock(_ lines: [PondLatestLine]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("Latest in the Room").font(Typo.heading).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button("Open the Room") { PondCentreStore.shared.send(.switchTo(.room), pond: key) }.buttonStyle(.borderless).font(Typo.footnote)
            }
            Button { PondCentreStore.shared.send(.switchTo(.room), pond: key) } label: {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(lines) { l in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(verbatim: l.author).font(Typo.footnote.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                            Text(verbatim: l.text).font(Typo.footnote).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                            Spacer(minLength: 8)
                            Text(verbatim: RelativeAge.short(l.at)).font(Typo.meta).monospacedDigit().foregroundStyle(Theme.subtle)
                        }
                    }
                }
                .padding(Space.l).frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).accessibilityLabel("Latest in the Room. Opens the Room")
        }
    }

    // MARK: Opening and starting

    private func open(_ r: PondChatRow) {
        if let tab = r.local {
            model.openFromPond(tab, pond: key, page: .dashboard)
        } else if let p = pond, let id = r.pondThread {
            AppModel.shared.openPond(.thread(project: key, pondId: p.id, threadId: id))
        }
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
                                .buttonStyle(SmallButtonStyle(role: a.isPrimary && !item.isQuiet ? .primary : .secondary)).disabled(sent)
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
