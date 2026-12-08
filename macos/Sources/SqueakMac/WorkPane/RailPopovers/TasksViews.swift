import SqueakIcons
import SqueakMacCore
import SwiftUI

// The Tasks tool (DESIGN.md 8.12, mock 2026-12-06 tasks / taskspop). Flow: the person opens Tasks to see, at a glance, what each Duck
// is doing now, what waits on them and what finished today. A needs-you card answers inline (Allow once, Deny, or an option) and
// every row or card opens that Duck's thread in the Room. The daemon decided the lanes, their order and their words
// (`HostTasksView`); these views only draw `TasksPagePlan`.

/// What a press on the Tasks views does. The live host wires them to the thread, the Task answer path and the store.
struct TasksActions {
    var openThread: (_ sessionId: String) -> Void = { _ in }
    var allow: (HostTasksAsk) -> Void = { _ in }
    var deny: (HostTasksAsk) -> Void = { _ in }
    var answer: (HostTasksAsk, HostTasksAsk.Option) -> Void = { _, _ in }
}

// MARK: Live host

/// The Tasks list in the popout and the expanded page: reads the daemon's `tasksView` for the Pond and draws it.
struct TasksToolView: View {
    let container: ToolContainer
    @Environment(AppModel.self) private var model
    @Environment(PondRoomStore.self) private var rooms
    @State private var showAllDone = false

    var body: some View {
        if let workspace = model.pondWorkspace {
            let store = TasksViewStore.shared.model(for: workspace.project.id)
            let feed = rooms.model(for: workspace.project.id).feed
            Group {
                if let view = store.view {
                    let plan = TasksPagePlan(view, showAllDone: showAllDone || container == .popout)
                    if container == .tab {
                        TasksPageView(plan: plan, now: Date(), showAllDone: $showAllDone, actions: actions(workspace, store))
                    } else {
                        TasksPopoutList(plan: plan, now: Date(), actions: actions(workspace, store))
                    }
                } else {
                    Text(store.loaded ? "Squeak couldn\u{2019}t read this Pond\u{2019}s Tasks." : "Reading the Tasks\u{2026}")
                        .font(Typo.body).foregroundStyle(Theme.muted).padding(Space.m)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
            .background(Theme.bg)
            .duckLooks(project: workspace.project.id)
            // A Task or its card changed (the feed already follows them): read the lanes again shortly after, and now and then for the Ducks' strip.
            .task(id: TasksViewModel.signature(feed.jobs)) {
                try? await Task.sleep(for: .milliseconds(store.view == nil ? 0 : 400))
                while !Task.isCancelled {
                    await store.refresh(projectId: workspace.project.id, host: model.nativeHost)
                    try? await Task.sleep(for: .seconds(10))
                }
            }
        }
    }

    private func actions(_ workspace: PondWorkspace, _ store: TasksViewModel) -> TasksActions {
        let projectId = workspace.project.id
        let room = rooms.model(for: projectId)
        let host = model.nativeHost
        func send(_ ask: HostTasksAsk, _ action: RoomTaskAction) {
            Task {
                await room.act(jobId: ask.taskId, action, host: host)
                await store.refresh(projectId: projectId, host: host)
            }
        }
        return TasksActions(
            openThread: { sessionId in
                model.openDuckThread(sessionId: sessionId, pond: workspace.pond, quotePostId: nil)
                if container == .popout { RailPopoverState.shared.close() }
            },
            allow: { send($0, .allowRequest(requestId: $0.requestId)) },
            deny: { send($0, .denyRequest(requestId: $0.requestId)) },
            answer: { ask, option in send(ask, .answer(requestId: ask.requestId, choice: option.label, text: nil)) })
    }
}

// MARK: Expanded page

struct TasksPageView: View {
    let plan: TasksPagePlan
    let now: Date
    @Binding var showAllDone: Bool
    var actions = TasksActions()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                if plan.isEmpty {
                    Text(verbatim: TasksPagePlan.emptyLine).font(Typo.body).foregroundStyle(Theme.muted)
                } else {
                    if !plan.strip.isEmpty { TasksDuckStrip(rows: plan.strip, now: now, open: actions.openThread) }
                    HStack(alignment: .top, spacing: Space.l) {
                        ForEach(plan.groups) { group in
                            TasksLane(group: group, now: now, showAllDone: $showAllDone, actions: actions)
                        }
                    }
                }
            }
            .padding(Space.xl)
            .frame(maxWidth: .infinity, alignment: .topLeading)
        }
    }
}

/// "Ducks right now": one row per Open Duck.
private struct TasksDuckStrip: View {
    let rows: [TasksPagePlan.DuckRow]
    let now: Date
    let open: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Ducks right now").font(Typo.meta).foregroundStyle(Theme.subtle).padding(.bottom, Space.s)
            ForEach(rows) { row in
                TasksDuckRowView(row: row, now: now).clickable { open(row.sessionId) }
            }
        }
        .padding(.horizontal, Space.l).padding(.vertical, Space.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).stroke(Theme.line, lineWidth: 1))
    }
}

private struct TasksDuckRowView: View {
    let row: TasksPagePlan.DuckRow
    let now: Date

    var body: some View {
        HStack(spacing: Space.m) {
            DuckAvatar(session: row.sessionId, size: 24)
            Text(verbatim: row.name).font(Typo.label).foregroundStyle(Theme.ink).frame(width: 64, alignment: .leading).lineLimit(1)
            mark.frame(width: 14, alignment: .leading)
            words.lineLimit(1)
            Spacer(minLength: Space.m)
            if row.state == .working, let progress = row.progress {
                ProgressBar(fraction: progress.fraction)
                Text(verbatim: "\(progress.label) \u{00B7} \(TasksPagePlan.age(row.since, now: now))")
                    .font(Typo.meta).foregroundStyle(Theme.subtle).monospacedDigit().fixedSize()
            } else {
                Text(verbatim: TasksPagePlan.age(row.since, now: now)).font(Typo.meta).foregroundStyle(Theme.subtle).fixedSize()
            }
        }
        .frame(height: 38)
        .contentShape(Rectangle())
    }

    @ViewBuilder private var mark: some View {
        switch row.state {
        case .working: WorkingGlyph(color: Theme.success, slot: 14, alignment: .leading, grid: .compact)
        case .needsYou: Lucide(.triangleAlert, size: 13, color: Theme.warning)
        case .idle: Color.clear
        }
    }

    @ViewBuilder private var words: some View {
        switch row.state {
        case .idle:
            Text(verbatim: "Idle").font(Typo.body).foregroundStyle(Theme.subtle)
        case .needsYou:
            (Text(verbatim: row.title.map { "\($0) \u{00B7} " } ?? "").foregroundStyle(Theme.ink)
                + Text(verbatim: row.nowLine ?? "waiting for you").foregroundStyle(Theme.warning)).font(Typo.body)
        case .working:
            (Text(verbatim: row.title.map { "\($0)" } ?? "Working").foregroundStyle(Theme.ink)
                + Text(verbatim: row.nowLine.map { " \u{00B7} \($0)" } ?? "").foregroundStyle(Theme.subtle)).font(Typo.body)
        }
    }
}

private struct ProgressBar: View {
    let fraction: Double
    var body: some View {
        Capsule().fill(Theme.selectedStrong).frame(width: 90, height: 4)
            .overlay(alignment: .leading) { Capsule().fill(Theme.success).frame(width: 90 * fraction, height: 4) }
            .accessibilityHidden(true)
    }
}

private struct TasksLane: View {
    let group: TasksPagePlan.Group
    let now: Date
    @Binding var showAllDone: Bool
    let actions: TasksActions

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            TasksLaneHeader(lane: group.lane, title: group.title, count: group.count)
            ForEach(group.cards) { card in
                TasksCard(card: card, lane: group.lane, now: now, actions: actions)
            }
            if group.hidden > 0 {
                Button { showAllDone = true } label: {
                    Text(verbatim: "\(group.hidden) more \u{00B7} Show").font(Typo.footnote).foregroundStyle(Theme.subtle)
                        .padding(.horizontal, Space.s).padding(.vertical, 4).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).accessibilityLabel("Show \(group.hidden) more done Tasks")
            }
            if group.cards.isEmpty { Text(verbatim: TasksLaneHeader.empty(group.lane)).font(Typo.footnote).foregroundStyle(Theme.subtle).padding(.horizontal, 2) }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
    }
}

private struct TasksLaneHeader: View {
    let lane: TasksPagePlan.Lane
    let title: String
    let count: Int

    static func empty(_ lane: TasksPagePlan.Lane) -> String {
        switch lane {
        case .needsYou: "Nothing is waiting on you."
        case .working: "No Duck is working on a Task."
        case .done: "Nothing finished yet today."
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            switch lane {
            case .needsYou: Lucide(.triangleAlert, size: 12, color: Theme.warning)
            case .working: WorkingGlyph(color: Theme.success, slot: 20, alignment: .leading, grid: .compact)
            case .done: Lucide(.check, size: 12, color: Theme.muted)
            }
            Text(verbatim: title).font(Typo.label).foregroundStyle(Theme.muted)
            Text(verbatim: "\(count)").font(Typo.footnote).foregroundStyle(Theme.subtle)
        }
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }
}

private struct TasksCard: View {
    let card: TasksPagePlan.Card
    let lane: TasksPagePlan.Lane
    let now: Date
    let actions: TasksActions

    private var needs: Bool { card.state == .needsYou }
    private var quiet: Bool { card.state == .done }

    private var header: String {
        let age = TasksPagePlan.age(card.at, now: now)
        switch card.state {
        case .waiting: return "Not picked up yet \u{00B7} \(age)"
        case .working: return "\(card.duckName ?? "A Duck") \u{00B7} started \(age) ago"
        case .needsYou, .done: return "\(card.duckName ?? "A Duck") \u{00B7} \(age)"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Space.s) {
                if let sid = card.duckSessionId { DuckAvatar(session: sid, size: 16) }
                Text(verbatim: header).font(Typo.footnote).foregroundStyle(card.state == .waiting ? Theme.subtle : Theme.muted).lineLimit(1)
            }
            Text(verbatim: card.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true).padding(.top, 6)
            if !card.line.isEmpty {
                Text(verbatim: card.line).font(Typo.footnote).foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true).padding(.top, 4)
            }
            if needs { TasksCardButtons(card: card, actions: actions).padding(.top, 10) }
        }
        .padding(.horizontal, 14).padding(.vertical, Space.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(quiet ? Theme.surface : Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).stroke(Theme.line, lineWidth: 1))
        // The 3 pt warning edge: a needs-you card's one colour mark.
        .overlay(alignment: .leading) { if needs { Rectangle().fill(Theme.warning).frame(width: 3) } }
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .contentShape(Rectangle())
        .clickable(card.duckSessionId != nil) { if let sid = card.duckSessionId { actions.openThread(sid) } }
        .accessibilityElement(children: needs ? .contain : .combine)
        .accessibilityLabel("\(card.title), \(card.line)")
    }
}

private struct TasksCardButtons: View {
    let card: TasksPagePlan.Card
    let actions: TasksActions

    var body: some View {
        HStack(spacing: 6) {
            if let ask = card.ask {
                switch ask.kind {
                case .approval:
                    TasksPill("Allow once", primary: true) { actions.allow(ask) }
                    TasksPill("Deny") { actions.deny(ask) }
                case .question:
                    ForEach(ask.options) { option in
                        TasksOptionPill(option: option) { actions.answer(ask, option) }
                    }
                }
            }
            if let sid = card.duckSessionId { TasksPill("Open thread") { actions.openThread(sid) } }
        }
    }
}

private struct TasksPill: View {
    let title: String
    var primary = false
    let action: () -> Void

    init(_ title: String, primary: Bool = false, action: @escaping () -> Void) {
        self.title = title; self.primary = primary; self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(verbatim: title).font(.system(size: 12, weight: primary ? .semibold : .regular))
                .foregroundStyle(primary ? Theme.primaryText : Theme.ink)
                .padding(.horizontal, 10).frame(height: 26)
                .background(primary ? Theme.primaryFill : .clear, in: Capsule())
                .overlay(Capsule().stroke(primary ? .clear : Theme.lineStrong, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(.squeakPlain)
    }
}

/// An option of a question: the letter in a round pill, the recommended one filled; the words are in the card's line.
private struct TasksOptionPill: View {
    let option: HostTasksAsk.Option
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: option.key).font(.system(size: 12, weight: option.recommended ? .semibold : .regular))
                .foregroundStyle(option.recommended ? Theme.primaryText : Theme.ink)
                .frame(width: 26, height: 26)
                .background(option.recommended ? Theme.primaryFill : .clear, in: Circle())
                .overlay(Circle().stroke(option.recommended ? .clear : Theme.lineStrong, lineWidth: 1))
                .contentShape(Circle())
        }
        .buttonStyle(.squeakPlain)
        .help(option.label)
        .accessibilityLabel(option.recommended ? "\(option.label), recommended" : option.label)
    }
}

// MARK: Popout

/// The popout's body: the three groups stacked as rows, same order and words as the page.
struct TasksPopoutList: View {
    let plan: TasksPagePlan
    let now: Date
    var actions = TasksActions()

    var body: some View {
        if plan.isEmpty || plan.groups.allSatisfy({ $0.count == 0 }) {
            Text(verbatim: TasksPagePlan.emptyLine).font(Typo.body).foregroundStyle(Theme.muted).padding(Space.m)
                .frame(maxWidth: .infinity, alignment: .topLeading)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(plan.groups.filter { $0.count > 0 }) { group in
                        TasksPopoutHeader(lane: group.lane, title: group.title, count: group.count)
                        ForEach(group.cards) { card in TasksPopoutRow(card: card, actions: actions) }
                    }
                }
                .padding(.horizontal, Space.s).padding(.vertical, Space.s)
                .frame(maxWidth: .infinity, alignment: .topLeading)
            }
        }
    }
}

private struct TasksPopoutHeader: View {
    let lane: TasksPagePlan.Lane
    let title: String
    let count: Int

    var body: some View {
        HStack(spacing: 6) {
            switch lane {
            case .needsYou: Lucide(.triangleAlert, size: 11, color: Theme.warning)
            case .working: WorkingGlyph(color: Theme.success, slot: 18, alignment: .leading, grid: .compact)
            case .done: Lucide(.check, size: 11, color: Theme.muted)
            }
            Text(verbatim: lane == .done ? "\(title) \u{00B7} \(count)" : title).font(Typo.footnote).foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, Space.s).padding(.top, Space.m).padding(.bottom, 4)
        .accessibilityAddTraits(.isHeader)
    }
}

private struct TasksPopoutRow: View {
    let card: TasksPagePlan.Card
    let actions: TasksActions
    @State private var hovering = false

    var body: some View {
        Button { if let sid = card.duckSessionId { actions.openThread(sid) } } label: {
            HStack(alignment: .top, spacing: Space.m) {
                if let sid = card.duckSessionId { DuckAvatar(session: sid, size: 18) } else { Color.clear.frame(width: 18, height: 18) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: card.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                    Text(verbatim: card.line).font(Typo.footnote)
                        .foregroundStyle(card.state == .needsYou ? Theme.warning : Theme.muted).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Space.s).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(hovering ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .disabled(card.duckSessionId == nil)
        .onHover { hovering = $0 }
        .accessibilityLabel("\(card.title), \(card.line)")
    }
}

// MARK: Store

/// The daemon's Tasks view per Pond, kept for the session so the tool opens on what was last read and changes in place.
@MainActor @Observable
final class TasksViewStore {
    static let shared = TasksViewStore()
    @ObservationIgnored private var models: [String: TasksViewModel] = [:]
    func model(for projectId: String) -> TasksViewModel {
        if let m = models[projectId] { return m }
        let m = TasksViewModel()
        models[projectId] = m
        return m
    }
}

@MainActor @Observable
final class TasksViewModel {
    private(set) var view: HostTasksView?
    private(set) var loaded = false

    func refresh(projectId: String, host: NativeHostClient) async {
        let read = try? await host.tasksView(projectId: projectId)
        if let read, read != view { view = read }
        loaded = true
    }

    /// What a read of the lanes depends on in the feed: the Tasks and their cards' versions.
    static func signature(_ jobs: [RoomTask]) -> Int {
        var h = Hasher()
        for j in jobs { h.combine(j.id); h.combine(j.updatedAt); h.combine(j.card?.version ?? 0) }
        return h.finalize()
    }
}
