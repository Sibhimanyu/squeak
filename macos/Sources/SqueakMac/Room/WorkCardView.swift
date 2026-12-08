import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// Room cards (the approved mock, stills 01 to 03): one card per Task, drawn from `WorkCardPresentation` (every word, button and
// state is decided in Core; this only places them). A card changes in place: working (the pixel glyph and a clock, "now:", the
// Ducklings), needs you (an amber edge, the question or approval, answered here), after the answer (`you chose "..."`). A Task that is
// over is a done row (`RoomDoneRowView`). One row id for a card's whole life: a change repaints in place.

/// What the card's buttons call; the Room sets it once for the whole feed.
struct RoomWorkContext {
    /// A press on a card: (task id, action). The Room shows it at once and reconciles with the host's card.
    var act: (String, RoomTaskAction) -> Void = { _, _ in }
    var openChat: (String) -> Void = { _ in }
    /// The card being pointed at ("jump to"): its row flashes once.
    var flash: String?
    /// A press on a card, its Duck or its message: a thread with that Duck (`AppModel.openDuckThread`).
    var openDuck: (WorkCard) -> Void = { _ in }
    /// "Open as tab" in a card's context menu (ADR 0014); nil where a Duck's chat cannot be pinned (a Member's view).
    var pin: ((WorkCard) -> Void)?
    /// A chip on a card opens its work: the Stage on a plain click (the Stage grows out of the chip), a pin on ⌘-click or "Open as tab"
    /// (ADR 0014). Never inside the card.
    var openChip: (RoomChip, WorkCard, StageChipClick) -> Void = { _, _, _ in }
}

/// A chip on a Room card that opens work.
enum RoomChip {
    case artifact(WorkArtifact)
    case file(WorkFile)
}

/// Where a card is drawn: in the Room's feed (its own card), or inside the quick-send popup, which draws the Duck's header itself and
/// is the card's surface: only the sections (question, approval, result) are left.
enum WorkCardLook { case room, popup }

extension EnvironmentValues {
    @Entry var roomWork = RoomWorkContext()
    @Entry var workCardLook = WorkCardLook.room
}

// MARK: The row (done row, live card, flash)

/// A Task that is over is a done row (`RoomDoneRowView`); a live one (working, waiting, asking) is the card. Both keep the row id
/// "w:<taskId>" for the card's whole life, so a card that settles turns into a message in place.
struct RoomWorkRowView: View {
    let row: RoomWorkRow
    @Environment(\.roomWork) private var work
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let settled = WorkCardPresentation.isSettled(row.card)
        Group {
            if settled {
                RoomDoneRowView(row: row)
            } else {
                WorkCardView(card: row.card, local: row.local, decision: row.decision, memberView: row.memberView)
                    .accessibilityAction(named: "Open \(row.card.duck.name)\u{2019}s thread") { work.openDuck(row.card) }
                    .roomSideInsets()
                    .padding(.vertical, 8)
            }
        }
        .contextMenu { if let pin = work.pin { Button("Open as tab") { pin(row.card) } } }
        .background {
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .fill(Theme.info.opacity(work.flash == row.card.id ? 0.16 : 0))
                .animation(reduceMotion ? nil : Motion.standard, value: work.flash)
                .allowsHitTesting(false)
        }
        .accessibilityElement(children: .contain)
    }
}

// MARK: The card

/// The mock's metrics (points): the card's padding is 12 by 16, the avatar 28 with a 12 gap, so everything under the header sits
/// 40 in from the padding.
private enum CardMetrics {
    static let sideInset: CGFloat = 16
    static let vertical: CGFloat = 12
    static let avatar: CGFloat = 28
    static let bodyInset: CGFloat = 40
}

struct WorkCardView: View {
    let card: WorkCard
    var local: RoomTaskLocal?
    var decision: MemberDecision?
    var memberView = false
    /// A fixed clock for the elapsed time and a text for the answer field, so a still draws the same every time (no live ticking).
    var fixedNow: Date?
    var staticField: String?
    @Environment(\.roomWork) private var work
    @Environment(\.workCardLook) private var look
    @State private var changesOpen = false
    @State private var changesText = ""
    @State private var freeText = ""
    /// "Write a different answer" is open: the field replaces the options, "Back to options" returns.
    @State private var writing: Bool

    init(
        card: WorkCard, local: RoomTaskLocal? = nil, decision: MemberDecision? = nil, memberView: Bool = false, fixedNow: Date? = nil,
        staticField: String? = nil, writing: Bool = false
    ) {
        self.card = card; self.local = local; self.decision = decision; self.memberView = memberView
        self.fixedNow = fixedNow; self.staticField = staticField
        _writing = State(initialValue: writing)
    }

    private var p: WorkCardPresentation {
        WorkCardPresentation(card, local: local, decision: decision, memberView: memberView, now: fixedNow ?? Date(), task: WorkStore.shared.task(card.id))
    }

    var body: some View {
        let p = p
        if look == .popup {
            // The quick-send popup draws the header and the surface; the question, approval or result is all that is left.
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(p.sections.enumerated()), id: \.offset) { i, s in
                    section(s, p).padding(.top, i == 0 ? 0 : 12).padding(.leading, CardMetrics.bodyInset)
                }
                if let e = p.error {
                    Text(verbatim: e).font(.system(size: 12)).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 8).padding(.leading, CardMetrics.bodyInset)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain).accessibilityLabel(p.spoken)
        } else {
            roomCard(p)
        }
    }

    private func roomCard(_ p: WorkCardPresentation) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            header(p)
            if !p.children.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(p.children.enumerated()), id: \.element.id) { i, line in childRow(line, card.children[i]) }
                }
                .padding(.leading, CardMetrics.bodyInset).padding(.top, 8)
            }
            if let now = p.now { nowLine(now).padding(.top, 10).padding(.leading, CardMetrics.bodyInset) }
            if let d = p.ducklings, !(writing && p.edge) { ducklingsRow(d).padding(.top, 8).padding(.leading, CardMetrics.bodyInset) }
            ForEach(Array(p.sections.enumerated()), id: \.offset) { _, s in
                section(s, p).padding(.top, 12).padding(.leading, CardMetrics.bodyInset)
            }
            if p.error != nil || p.note != nil {
                VStack(alignment: .leading, spacing: 4) {
                    if let e = p.error { Text(verbatim: e).font(.system(size: 12)).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true) }
                    if let n = p.note { Text(verbatim: n).font(.system(size: 12)).foregroundStyle(Theme.muted) }
                }
                .padding(.top, 8).padding(.leading, CardMetrics.bodyInset)
            }
        }
        .padding(.horizontal, CardMetrics.sideInset).padding(.vertical, CardMetrics.vertical)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line).allowsHitTesting(false) }
        .overlay(alignment: .leading) { if p.edge { Rectangle().fill(Theme.warning).frame(width: 3) } }
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .accessibilityElement(children: .contain).accessibilityLabel(p.spoken)
    }

    // MARK: Header

    private func header(_ p: WorkCardPresentation) -> some View {
        // A press on the card's top opens a thread with its Duck; the buttons and fields below act on their own.
        Button { work.openDuck(card) } label: { headerContent(p) }
            .buttonStyle(.squeakPlain)
            .accessibilityLabel("Open \(card.duck.name)\u{2019}s chat").accessibilityHint(p.spoken)
    }

    private func headerContent(_ p: WorkCardPresentation) -> some View {
        HStack(alignment: .top, spacing: 12) {
            DuckAvatar(seed: card.duck.colourSeed, orSession: card.duck.sessionId, size: CardMetrics.avatar)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: card.title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.tail)
                    .frame(height: 20, alignment: .leading)
                if !p.routingLine.isEmpty { Text(verbatim: p.routingLine).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).frame(height: 16, alignment: .leading) }
            }
            Spacer(minLength: 8)
            right(p).padding(.top, 0)
        }
        .contentShape(Rectangle())
    }

    /// The one mark (the pixel glyph only while the Duck works; the amber triangle while it needs a person) and the elapsed clock.
    /// Only the label ticks.
    private func right(_ p: WorkCardPresentation) -> some View {
        HStack(spacing: 8) {
            markView(p.mark).help(p.statusWord)
            if let lead = p.elapsedLead { Text(verbatim: lead).font(.system(size: 12)).foregroundStyle(Theme.muted) }
            if card.endedAt == nil, card.status != .done, card.status != .failed {
                if let fixedNow {
                    clock(WorkCardPresentation.elapsed(card, now: fixedNow))
                } else {
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in clock(WorkCardPresentation.elapsed(card, now: ctx.date)) }
                }
            } else if let time = WorkCardPresentation.duration(card) {
                clock(time)
            }
        }
        .frame(height: 20)
        .fixedSize()
        .accessibilityElement(children: .ignore).accessibilityLabel(p.statusWord)
    }

    private func clock(_ text: String) -> some View {
        Text(verbatim: text).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.muted)
    }

    @ViewBuilder private func markView(_ m: WorkCardPresentation.Mark) -> some View {
        switch m {
        case .working: WorkingGlyph(slot: TideGlyph.Grid.micro.size.width, alignment: .center, grid: .micro).scaleEffect(1.5).frame(width: 18, height: 18)
        case .waiting: Lucide(.clock, size: 14, color: Theme.subtle)
        case .asking: Lucide(.triangleAlert, size: 14, color: Theme.warning)
        case .failed: Lucide(.circleX, size: 15, color: Theme.negative)
        case .done: EmptyView()
        }
    }

    // MARK: The step and the Ducklings

    /// "now: reading `lib/fees.ts`".
    private func nowLine(_ n: WorkCardPresentation.NowLine) -> some View {
        HStack(spacing: 8) {
            Text(verbatim: RoomCardsChrome.nowLead).foregroundStyle(Theme.subtle)
            Text(verbatim: n.verb).foregroundStyle(Theme.muted).lineLimit(1)
            if let code = n.code {
                Text(verbatim: code).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
            }
        }
        .font(.system(size: 13)).frame(minHeight: 20)
        .accessibilityElement(children: .combine)
    }

    private func ducklingsRow(_ d: WorkCardPresentation.DucklingsLine) -> some View {
        DucklingsRow(line: d)
    }

    /// A split card's sub-Task: one quiet line (Duck, title, live step or outcome, steps). A press opens a thread with that child's Duck.
    @ViewBuilder private func childRow(_ line: WorkCardPresentation.ChildLine, _ child: WorkChild) -> some View {
        if let zoomed = card.zooming(into: child) {
            Button { work.openDuck(zoomed) } label: { childContent(line) }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel(line.spoken).accessibilityHint("Opens \(line.duckName)\u{2019}s chat")
        } else {
            childContent(line).accessibilityElement(children: .ignore).accessibilityLabel(line.spoken)
        }
    }

    private func childContent(_ line: WorkCardPresentation.ChildLine) -> some View {
            HStack(spacing: 8) {
                if let sid = line.sessionId { DuckAvatar(session: sid, size: 16) } else { Color.clear.frame(width: 16, height: 16) }
                Text(verbatim: line.duckName).font(.system(size: 12, weight: .medium)).foregroundStyle(line.zoomable ? Theme.ink : Theme.subtle).lineLimit(1).fixedSize()
                Text(verbatim: line.title).font(.system(size: 12)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.tail)
                if let d = line.detail { Text(verbatim: d).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail) }
                Spacer(minLength: 6)
                Text(verbatim: line.steps).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.subtle).lineLimit(1).fixedSize()
                markView(line.mark).frame(width: 18, height: 18).help(line.statusWord)
            }
            .padding(.horizontal, 6).frame(height: 24)
            .contentShape(Rectangle())
    }

    // MARK: Sections

    @ViewBuilder private func section(_ s: WorkCardPresentation.Section, _ p: WorkCardPresentation) -> some View {
        switch s {
        case .files(let files):
            FlowLayout(spacing: 6) { ForEach(Array(files.enumerated()), id: \.offset) { _, f in fileChip(f) } }
        case .steer(let stamp):
            stampView(stamp)
        case .question(let q): questionView(q)
        case .approval(let a): approvalView(a)
        case .result(let r): resultView(r)
        case .failure(let f): failureView(f)
        }
    }

    /// A file chip: an edited file opens that Duck's changes in the Stage (⌘-click or "Open as tab" pins them); a file only read is a label.
    @ViewBuilder private func fileChip(_ f: WorkFile) -> some View {
        if f.edited {
            Button { work.openChip(.file(f), card, StageChipClick.forClick(command: PinModifiers.commandHeld)) } label: { fileChipBody(f) }
                .buttonStyle(.squeakPlain).pointerHand()
                .stageChipSource(StageChipID.file(cardId: card.id, path: f.path))
                .contextMenu { if work.pin != nil { Button("Open as tab") { work.openChip(.file(f), card, .pin) } } }
                .accessibilityLabel("\(f.path), changed").accessibilityHint("Opens the changes")
        } else {
            fileChipBody(f)
        }
    }

    private func fileChipBody(_ f: WorkFile) -> some View {
        HStack(spacing: 5) {
            Lucide(.file, size: 11, color: f.edited ? Theme.ink : Theme.muted)
            Text(verbatim: f.path).font(.system(size: 12, design: .monospaced)).foregroundStyle(f.edited ? Theme.ink : Theme.muted).lineLimit(1)
            if let added = f.added, let removed = f.removed {
                HStack(spacing: 4) {
                    Text(verbatim: "+\(added)").foregroundStyle(Theme.success)
                    Text(verbatim: "\u{2212}\(removed)").foregroundStyle(Theme.negative)
                }
                .font(.system(size: 12, design: .monospaced).monospacedDigit()).lineLimit(1).fixedSize()
            }
        }
        .padding(.horizontal, 7).frame(height: 20)
        .background(Theme.selectedStrong, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
    }

    // MARK: Needs you

    /// "Hazel asks": the amber triangle and the Duck's name, 12pt `muted`.
    private func needLine(_ text: String) -> some View {
        HStack(spacing: 6) {
            Lucide(.triangleAlert, size: 14, color: Theme.warning)
            Text(verbatim: text).font(.system(size: 12)).foregroundStyle(Theme.muted)
        }
        .frame(minHeight: 20)
    }

    /// "Open thread": the escape hatch at the right of the actions row, never the only way to answer.
    private var openThread: some View {
        Button { work.openDuck(card) } label: {
            HStack(spacing: 5) {
                Lucide(.messageSquare, size: 14, color: Theme.muted)
                Text(verbatim: "Open thread").font(.system(size: 13)).foregroundStyle(Theme.muted)
            }
            .frame(height: 28).contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).pointerHand()
        .accessibilityLabel("Open \(card.duck.name)\u{2019}s thread")
    }

    private func stampView(_ s: WorkCardPresentation.Stamp) -> some View {
        HStack(spacing: 8) {
            PersonAvatar(name: s.byName, size: 18, tintId: s.byId.isEmpty ? nil : s.byId)
            Text(verbatim: s.text).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(2)
        }
        .accessibilityElement(children: .combine)
    }

    /// `$ npx wrangler deploy --env staging`, verbatim, in a quiet box.
    private func command(_ c: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: "$").font(.system(size: 12.5, design: .monospaced)).foregroundStyle(Theme.subtle)
            Text(verbatim: c).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(Theme.ink).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
    }

    private func questionView(_ q: WorkCardPresentation.Question) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if q.stamp == nil, !(writing && q.freeText) { needLine(q.needLine).padding(.bottom, 4) }
            Text(verbatim: q.text).font(.system(size: 15)).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 22, alignment: .leading).padding(.bottom, 10)
            if writing, q.freeText, q.stamp == nil {
                freeField(q)
                HStack(spacing: 8) {
                    secondaryButton("Back to options") { writing = false }
                    Spacer(minLength: 8)
                    openThread
                }
                .padding(.top, 10)
            } else {
                if !q.options.isEmpty {
                    FlowLayout(spacing: 8) {
                        ForEach(Array(q.options.enumerated()), id: \.element.id) { i, o in optionButton(o, recommended: q.recommended == i) }
                    }
                }
                if q.stamp == nil {
                    HStack(spacing: 8) {
                        if q.freeText { secondaryButton("Write a different answer", icon: .pencil) { writing = true } }
                        Spacer(minLength: 8)
                        openThread
                    }
                    .padding(.top, q.options.isEmpty ? 0 : 10)
                }
            }
            if let s = q.stamp { stampView(s).padding(.top, 8) }
        }
    }

    /// An option: a 30pt pill, the recommended one outlined in the Duck's yellow with a quiet "recommended" tag.
    private func optionButton(_ b: WorkCardPresentation.Button, recommended: Bool) -> some View {
        Button { press(b) } label: {
            HStack(spacing: 8) {
                if b.state == .inFlight { ProgressView().controlSize(.small).scaleEffect(0.7).frame(width: 12, height: 12) }
                Text(verbatim: b.title)
                if recommended {
                    Text(verbatim: "recommended").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.primaryFill)
                        .padding(.horizontal, 6).frame(height: 16)
                        .background(Theme.primaryFill.opacity(0.16), in: Capsule())
                }
            }
        }
        .buttonStyle(RoomOptionStyle(recommended: recommended))
        .disabled(!b.isEnabled)
        .accessibilityLabel(b.state == .inFlight ? "\(b.title), sending" : (recommended ? "\(b.title), recommended" : b.title))
    }

    private func secondaryButton(_ title: String, icon: LucideName? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let icon { Lucide(icon, size: 14, color: Theme.muted) }
                Text(verbatim: title)
            }
        }
        .buttonStyle(RoomGhostStyle())
    }

    /// The answer field inside the card: the typed words in `ink`, a 26pt send in the Duck's yellow once there is something to send.
    private func freeField(_ q: WorkCardPresentation.Question) -> some View {
        let shown = staticField ?? freeText
        let words = shown.trimmingCharacters(in: .whitespacesAndNewlines)
        return HStack(spacing: 8) {
            if let staticField {
                Text(verbatim: staticField).font(.system(size: 14)).foregroundStyle(Theme.ink).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            } else {
                TextField("Write your answer", text: $freeText).textFieldStyle(.plain).font(.system(size: 14)).onSubmit { sendFree(q) }
            }
            Button { sendFree(q) } label: {
                Lucide(.arrowUp, size: 14, color: words.isEmpty ? Theme.subtle : Theme.primaryText).frame(width: 26, height: 26)
                    .background(words.isEmpty ? Theme.selectedStrong : Theme.primaryFill, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).disabled(words.isEmpty || q.freeTextState != .idle).accessibilityLabel("Send reply")
        }
        .padding(.leading, 12).padding(.trailing, 6).frame(height: 36)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong))
        .opacity(q.freeTextState == .idle ? 1 : 0.6)
    }

    private func sendFree(_ q: WorkCardPresentation.Question) {
        let words = freeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, q.freeTextState == .idle else { return }
        work.act(card.actTaskId, .answer(requestId: q.requestId, choice: nil, text: words))
        freeText = ""; writing = false
    }

    private func approvalView(_ a: WorkCardPresentation.Approval) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if a.stamp == nil { needLine(a.needLine).padding(.bottom, 6) }
            if let c = a.command { command(c) }
            if let why = a.why { Text(verbatim: why).font(.system(size: 13)).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true).frame(minHeight: 20, alignment: .leading).padding(.top, 8) }
            if !a.buttons.isEmpty {
                HStack(spacing: 8) {
                    ForEach(a.buttons) { actionButton($0) }
                    Spacer(minLength: 8)
                    openThread
                }
                .padding(.top, 10)
            }
            if let s = a.stamp { stampView(s).padding(.top, 8) }
        }
    }

    private func resultView(_ r: WorkCardPresentation.Result) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let summary = r.summary { Text(verbatim: summary).font(.system(size: 14)).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true) }
            if r.prLabel != nil || r.release != nil { prBox(r) }
            if r.tests != nil {
                HStack(spacing: 6) {
                    Lucide(r.testsFailed ? .circleX : .circleCheck, size: 14, color: r.testsFailed ? Theme.negative : Theme.success)
                    Text(verbatim: r.tests ?? "").font(.system(size: 12)).foregroundStyle(Theme.ink)
                }
                .padding(.horizontal, 9).frame(height: 26)
                .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
            }
            if !r.artifacts.isEmpty {
                FlowLayout(spacing: 8) { ForEach(r.artifacts) { artifactChip($0) } }
            }
            if !r.buttons.isEmpty { HStack(spacing: 8) { ForEach(r.buttons) { actionButton($0) } } }
            if changesOpen { changesField }
            if let s = r.stamp { stampView(s) }
        }
    }

    /// A canvas, screenshot or design the Duck made: a small picture (or the kind's icon) and its name. A click opens the Stage, growing
    /// out of the picture; ⌘-click or "Open as tab" pins it. The artifact is never drawn here.
    private func artifactChip(_ a: WorkArtifact) -> some View {
        Button { work.openChip(.artifact(a), card, StageChipClick.forClick(command: PinModifiers.commandHeld)) } label: {
            HStack(spacing: 8) {
                ArtifactThumb(artifact: a, chipID: StageChipID.artifact(cardId: card.id, artifactId: a.id))
                Text(verbatim: a.label).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1).frame(maxWidth: 220, alignment: .leading)
            }
            .padding(.leading, 3).padding(.trailing, 10).frame(height: 32)
            .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).pointerHand()
        .contextMenu { if work.pin != nil { Button("Open as tab") { work.openChip(.artifact(a), card, .pin) } } }
        .accessibilityLabel("\(a.kind.rawValue.capitalized), \(a.label)").accessibilityHint("Opens it on the Stage")
    }

    private func prBox(_ r: WorkCardPresentation.Result) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 7) {
                Lucide(r.release != nil && r.prLabel == nil ? .gitBranch : .gitPullRequest, size: 14, color: Theme.ink)
                Text(verbatim: r.prLabel ?? r.release ?? "").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink)
                Spacer(minLength: 8)
                if let st = r.prState { Text(verbatim: st).font(.system(size: 12)).foregroundStyle(st == "Merged" ? Theme.success : Theme.muted) }
            }
            if let d = r.diffstat { Text(verbatim: d).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.muted) }
        }
        .padding(.horizontal, 11).padding(.vertical, 9)
        .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
    }

    private var changesField: some View {
        let words = changesText.trimmingCharacters(in: .whitespacesAndNewlines)
        return HStack(spacing: 6) {
            TextField("What should change?", text: $changesText).textFieldStyle(.plain).font(.system(size: 13)).onSubmit(sendChanges)
            Button(action: sendChanges) { Lucide(.arrowUp, size: 14, color: words.isEmpty ? Theme.subtle : Theme.ink).frame(width: 24, height: 24).contentShape(Rectangle()) }
                .buttonStyle(.squeakPlain).disabled(words.isEmpty).accessibilityLabel("Send to \(card.duck.name)")
        }
        .padding(.leading, 12).padding(.trailing, 4).frame(height: 32)
        .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
    }

    private func sendChanges() {
        let words = changesText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        work.act(card.id, .changes(text: words))
        changesText = ""; changesOpen = false
    }

    private func failureView(_ f: WorkCardPresentation.Failure) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Lucide(.circleX, size: 16, color: Theme.negative)
                Text(verbatim: f.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
            }
            if !f.detail.isEmpty { Text(verbatim: f.detail).font(.system(size: 13)).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true) }
            if let log = f.log {
                Text(verbatim: log).font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.negative.opacity(0.9)).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
            }
            HStack(spacing: 8) {
                ForEach(f.buttons) { actionButton($0) }
                if let h = f.hint { Text(verbatim: h).font(.system(size: 12)).foregroundStyle(Theme.subtle).padding(.leading, 4) }
            }
            if let s = f.stamp { stampView(s) }
        }
    }

    // MARK: Buttons

    private func actionButton(_ b: WorkCardPresentation.Button) -> some View {
        Button { press(b) } label: {
            HStack(spacing: 6) {
                if b.state == .inFlight { ProgressView().controlSize(.small).scaleEffect(0.7).frame(width: 12, height: 12) }
                Text(verbatim: b.title)
            }
        }
        .buttonStyle(WorkButtonStyle(role: b.role))
        .disabled(!b.isEnabled)
        .accessibilityLabel(b.state == .inFlight ? "\(b.title), sending" : b.title)
    }

    private func press(_ b: WorkCardPresentation.Button) {
        // The one path a button goes through (`WorkCardPress`): the Stage's prompt bar presses the same way.
        switch WorkCardPress.resolve(b, on: card) {
        case .act(let taskId, let action): work.act(taskId, action)
        case .openURL(let url): NSWorkspace.shared.open(url)
        case .openChat(let id): work.openChat(id)
        case .askChanges: changesOpen.toggle()
        case .ignored: break
        }
    }
}

struct WorkButtonStyle: ButtonStyle {
    let role: WorkCardPresentation.Button.Role
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let primary = role == .primary
        configuration.label
            .font(.system(size: 13, weight: primary ? .semibold : .medium))
            .foregroundStyle(primary ? Theme.primaryText : (role == .deny ? Theme.negative : Theme.ink))
            .padding(.horizontal, 12).frame(minHeight: 28)
            .background {
                RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
                    .fill(primary ? (configuration.isPressed ? Theme.primaryPressed : Theme.primaryFill) : (configuration.isPressed ? Theme.selectedStrong : Color.clear))
            }
            .overlay { if !primary { RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong) } }
            .opacity(isEnabled ? 1 : 0.6)
            .pointerHand(isEnabled)
    }
}

/// Decodes a card's `data:` thumbnails once each (ImageIO, small) and keeps them; the chip never decodes in `body` twice.
@MainActor
enum ArtifactThumbCache {
    private static var images: [String: NSImage?] = [:]

    static func image(for artifact: WorkArtifact) -> NSImage? {
        if let hit = images[artifact.id + (artifact.thumb ?? "")] { return hit }
        var image: NSImage?
        if let data = artifact.thumbData, let src = CGImageSourceCreateWithData(data as CFData, nil) {
            let opts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 96,
            ]
            if let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) {
                image = NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
            }
        }
        if images.count > 200 { images.removeAll() }
        images[artifact.id + (artifact.thumb ?? "")] = .some(image)
        return image
    }
}

/// An artifact chip's picture: the daemon's `data:` thumbnail (decoded once), or a web URL's, else the kind's icon on a quiet tile.
struct ArtifactThumb: View {
    let artifact: WorkArtifact
    /// The Stage grows out of this picture's frame when its chip is clicked (`StageChipID`); nil where it is not a chip.
    var chipID: String?

    var body: some View {
        let icon = Lucide(LucideName(rawValue: artifact.iconName) ?? .image, size: 14, color: Theme.muted)
        ZStack {
            Theme.selected
            if let image = ArtifactThumbCache.image(for: artifact) {
                Image(nsImage: image).resizable().scaledToFill()
            } else if let t = artifact.thumb, let url = URL(string: t), url.scheme == "https" || url.scheme == "http" {
                AsyncImage(url: url) { phase in
                    if let image = phase.image { image.resizable().scaledToFill() } else { icon }
                }
            } else { icon }
        }
        .frame(width: 26, height: 26)
        .clipShape(RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
        .modifier(OptionalChipSource(id: chipID))
        .accessibilityHidden(true)
    }
}

private struct OptionalChipSource: ViewModifier {
    let id: String?
    @ViewBuilder func body(content: Content) -> some View {
        if let id { content.stageChipSource(id) } else { content }
    }
}
