import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// Room v3, the work card: a Task a Duck holds, drawn from `WorkCardPresentation` (every word, button and state is decided in
// Core; this only places them). Settled cards fold to one line. One row id for a card's whole life: a change repaints in place.

/// What the card's buttons call; the Room sets it once for the whole feed.
struct RoomWorkContext {
    /// A press on a card: (task id, action). The Room shows it at once and reconciles with the host's card.
    var act: (String, RoomTaskAction) -> Void = { _, _ in }
    var openChat: (String) -> Void = { _ in }
    /// The card being pointed at ("jump to"): its row flashes once.
    var flash: String?
    /// Room v3 zoom: a press or pinch on a card zooms into its Duck's chat (`RoomZoomLayer`).
    var zoom: (WorkCard) -> Void = { _ in }
    /// "Open as tab" in a card's context menu (ADR 0014); nil where a Duck's chat cannot be pinned (a Member's view).
    var pin: ((WorkCard) -> Void)?
    /// The zoomed card's presence in the feed (its row keeps its place and height either way).
    var zoomPresence: (String) -> RoomZoom.CardPresence = { _ in .shown }
    /// A chip on a card opens its work: the Stage on a plain click (the Stage grows out of the chip), a pin on ⌘-click or "Open as tab"
    /// (ADR 0014). Never inside the card or the zoom.
    var openChip: (RoomChip, WorkCard, StageChipClick) -> Void = { _, _, _ in }
}

/// A chip on a Room card that opens work.
enum RoomChip {
    case artifact(WorkArtifact)
    case file(WorkFile)
}

extension EnvironmentValues {
    @Entry var roomWork = RoomWorkContext()
}

// MARK: The row (settled message, live card, flash)

/// A SETTLED card is a Duck message (`SettledWorkRowView`); a live one (working, waiting, asking) keeps the card shape. Both keep
/// the row id "w:<taskId>" for the card's whole life, so a card that settles turns into a message in place.
struct RoomWorkRowView: View {
    let row: RoomWorkRow
    @Environment(\.roomWork) private var work
    @Environment(\.roomZoomNamespace) private var zoomNamespace
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The card's last drawn height: the row keeps it while the zoom layer stands in for the card, so the feed never shifts.
    @State private var cardHeight: CGFloat = 0

    var body: some View {
        let settled = WorkCardPresentation.isSettled(row.card)
        let zoomState = work.zoomPresence(row.card.id)
        Group {
            if settled {
                SettledWorkRowView(row: row)
            } else if zoomState == .placeholder {
                Color.clear.frame(height: cardHeight)
            } else {
                WorkCardView(card: row.card, local: row.local, decision: row.decision, memberView: row.memberView)
                    .modifier(RoomZoomSource(cardId: row.card.id, namespace: zoomNamespace, isSource: true))
                    .opacity(zoomState == .landing ? 0 : 1)
                    .onGeometryChangeCompat { if $0 > 0 { cardHeight = $0 } }
                    .gesture(MagnifyGesture().onEnded { value in
                        if RoomZoom.pinch(scale: Double(value.magnification), onCard: true) == .zoomIn { work.zoom(row.card) }
                    })
                    .accessibilityAction(named: "Open \(row.card.duck.name)\u{2019}s chat") { work.zoom(row.card) }
                    .roomSideInsets()
                    .padding(.vertical, 8)
            }
        }
        .contextMenu { if let pin = work.pin { Button("Open as tab") { pin(row.card) } } }
        // The card shrinking home is drawn over its neighbours until the layer has landed.
        .zIndex(zoomState == .landing ? 1 : 0)
        .background {
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .fill(Theme.info.opacity(work.flash == row.card.id ? 0.16 : 0))
                .animation(reduceMotion ? nil : Motion.standard, value: work.flash)
                .allowsHitTesting(false)
        }
        .accessibilityElement(children: .contain)
    }
}

// MARK: Settled work as a Duck message

/// Phase B1: the Duck's finished work in the channel's own message row (`RoomRow`): avatar, Duck name, time, the outcome words, and a
/// quiet chip row under them ("Done \u{00B7} PR #99 \u{00B7} 12 steps"). A run of one Duck's settled cards shares one header
/// (`RoomWorkRow.continuesGroup`, decided in Core). A click zooms into the Duck's chat exactly as the card does; hover shows the
/// normal pill (Copy, and \u{22EF} Open <Duck>).
struct SettledWorkRowView: View {
    let row: RoomWorkRow
    @Environment(\.roomWork) private var work
    @Environment(\.roomZoomNamespace) private var zoomNamespace
    @State private var height: CGFloat = 0
    @State private var hoverDuck = false

    var body: some View {
        let m = SettledWorkMessage(row.card, rowAt: row.at)
        let zoomState = work.zoomPresence(row.card.id)
        let first = !row.continuesGroup
        Group {
            if zoomState == .placeholder {
                Color.clear.frame(height: height)
            } else {
                RoomRow(
                    first: first,
                    avatar: { DuckHitAvatar(target: .duck(m.sessionId), name: m.duckName, hovering: hoverDuck, set: { hoverDuck = $0 }, avatar: AnyView(DuckAvatar(sessionId: m.sessionId))) },
                    at: m.at, actions: [.copy], perform: { _ in copy(m) },
                    openLabel: m.openLabel, open: { work.zoom(row.card) },
                    id: row.id,
                    header: {
                        RoomNameLine(tag: nil, at: m.at) {
                            Text(verbatim: m.duckName).font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold)).foregroundStyle(Theme.ink)
                        }
                    },
                    content: {
                        Button { work.zoom(row.card) } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: m.body).font(.system(size: 14)).lineSpacing(3).foregroundStyle(Theme.ink)
                                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                                Text(verbatim: m.chips.joined(separator: " \u{00B7} ")).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.squeakPlain)
                        .accessibilityLabel(m.spoken).accessibilityHint(m.openLabel)
                    })
                .padding(.top, first ? CGFloat(RoomRowPlan.groupLead) : 0)
                .modifier(RoomZoomSource(cardId: row.card.id, namespace: zoomNamespace, isSource: true))
                .opacity(zoomState == .landing ? 0 : 1)
                .onGeometryChangeCompat { if $0 > 0 { height = $0 } }
                .accessibilityAction(named: m.openLabel) { work.zoom(row.card) }
            }
        }
    }

    private func copy(_ m: SettledWorkMessage) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(m.body, forType: .string)
    }
}

// MARK: The card

struct WorkCardView: View {
    let card: WorkCard
    var local: RoomTaskLocal?
    var decision: MemberDecision?
    var memberView = false
    @Environment(\.roomWork) private var work
    @State private var changesOpen = false
    @State private var changesText = ""
    @State private var freeText = ""

    private var p: WorkCardPresentation { WorkCardPresentation(card, local: local, decision: decision, memberView: memberView) }

    var body: some View {
        let p = p
        VStack(alignment: .leading, spacing: 0) {
            header(p)
            if !p.children.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(p.children.enumerated()), id: \.element.id) { i, line in childRow(line, card.children[i]) }
                }
                .padding(.leading, 40).padding(.trailing, 8).padding(.bottom, 8)
            }
            let sections = p.sections
            if !sections.isEmpty || p.error != nil || p.note != nil {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(Array(sections.enumerated()), id: \.offset) { _, s in section(s, p) }
                    if let e = p.error { Text(verbatim: e).font(.system(size: 12)).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true) }
                    if let n = p.note { Text(verbatim: n).font(.system(size: 12)).foregroundStyle(Theme.muted) }
                }
                .padding(.leading, 54).padding(.trailing, 14).padding(.bottom, 12)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line).allowsHitTesting(false) }
        .overlay(alignment: .leading) { if p.edge { Rectangle().fill(Theme.warning).frame(width: 3) } }
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .accessibilityElement(children: .contain).accessibilityLabel(p.spoken)
    }

    // MARK: Header

    private func header(_ p: WorkCardPresentation) -> some View {
        // A press on the card's top opens its Duck's chat in place (the zoom); the buttons and fields below act on their own.
        Button { work.zoom(card) } label: { headerContent(p) }
            .buttonStyle(.squeakPlain)
            .accessibilityLabel("Open \(card.duck.name)\u{2019}s chat").accessibilityHint(p.spoken)
    }

    private func headerContent(_ p: WorkCardPresentation) -> some View {
        HStack(alignment: .center, spacing: 12) {
            DuckAvatar(sessionId: card.duck.sessionId, size: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: card.title).font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                if !p.meta.isEmpty { Text(verbatim: p.meta).font(.system(size: 12)).foregroundStyle(Theme.muted).monospacedDigit().lineLimit(1) }
            }
            Spacer(minLength: 8)
            right(p)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
    }

    /// The glyph (animated only while the Duck works), the lead ("Done in") and the elapsed time. Only the label ticks.
    private func right(_ p: WorkCardPresentation) -> some View {
        HStack(spacing: 8) {
            markView(p.mark).help(p.statusWord)
            if let lead = p.elapsedLead { Text(verbatim: lead).font(.system(size: 12)).foregroundStyle(Theme.muted) }
            if card.endedAt == nil, card.status != .done, card.status != .failed {
                TimelineView(.periodic(from: .now, by: 1)) { ctx in
                    Text(verbatim: WorkCardPresentation.elapsed(card, now: ctx.date)).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.muted)
                }
            } else if let time = WorkCardPresentation.duration(card) {
                Text(verbatim: time).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.muted)
            }
        }
        .fixedSize()
        .accessibilityElement(children: .ignore).accessibilityLabel(p.statusWord)
    }

    @ViewBuilder private func markView(_ m: WorkCardPresentation.Mark) -> some View {
        switch m {
        case .working: WorkingGlyph(slot: TideGlyph.Grid.micro.size.width, alignment: .center, grid: .micro).scaleEffect(1.5).frame(width: 18, height: 18)
        case .waiting: Lucide(.clock, size: 14, color: Theme.subtle)
        case .asking: Lucide(.triangleAlert, size: 15, color: Theme.warning)
        case .failed: Lucide(.circleX, size: 15, color: Theme.negative)
        case .done: EmptyView()
        }
    }

    /// A split card's sub-Task: one quiet line (Duck, title, live step or outcome, steps). A press zooms that child's Duck chat.
    @ViewBuilder private func childRow(_ line: WorkCardPresentation.ChildLine, _ child: WorkChild) -> some View {
        if let zoomed = card.zooming(into: child) {
            Button { work.zoom(zoomed) } label: { childContent(line) }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel(line.spoken).accessibilityHint("Opens \(line.duckName)\u{2019}s chat")
        } else {
            childContent(line).accessibilityElement(children: .ignore).accessibilityLabel(line.spoken)
        }
    }

    private func childContent(_ line: WorkCardPresentation.ChildLine) -> some View {
            HStack(spacing: 8) {
                if let sid = line.sessionId { DuckAvatar(sessionId: sid, size: 16) } else { Color.clear.frame(width: 16, height: 16) }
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
        case .liveStep(let step):
            Text(verbatim: step).font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                .frame(height: 22, alignment: .leading)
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

    private func needLine(_ text: String) -> some View {
        HStack(spacing: 6) {
            Lucide(.triangleAlert, size: 13, color: Theme.warning)
            Text(verbatim: text).font(.system(size: 12)).foregroundStyle(Theme.muted)
        }
    }

    private func stampView(_ s: WorkCardPresentation.Stamp) -> some View {
        HStack(spacing: 8) {
            PersonAvatar(name: s.byName, size: 18, tintId: s.byId.isEmpty ? nil : s.byId)
            Text(verbatim: s.text).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(2)
        }
        .accessibilityElement(children: .combine)
    }

    private func command(_ c: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: "$").font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.subtle)
            Text(verbatim: c).font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.ink).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
    }

    private func questionView(_ q: WorkCardPresentation.Question) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if q.stamp == nil { needLine(q.needLine) }
            Text(verbatim: q.text).font(.system(size: 14)).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
            if !q.options.isEmpty {
                FlowLayout(spacing: 8) { ForEach(q.options) { actionButton($0) } }
            }
            if q.freeText { freeField(q) }
            if let s = q.stamp { stampView(s) }
        }
    }

    private func freeField(_ q: WorkCardPresentation.Question) -> some View {
        let words = freeText.trimmingCharacters(in: .whitespacesAndNewlines)
        return HStack(spacing: 6) {
            TextField("Or reply in your own words", text: $freeText).textFieldStyle(.plain).font(.system(size: 13)).onSubmit { sendFree(q) }
            Button { sendFree(q) } label: { Lucide(.arrowUp, size: 14, color: words.isEmpty ? Theme.subtle : Theme.ink).frame(width: 24, height: 24).contentShape(Rectangle()) }
                .buttonStyle(.squeakPlain).disabled(words.isEmpty || q.freeTextState != .idle).accessibilityLabel("Send reply")
        }
        .padding(.leading, 12).padding(.trailing, 4).frame(height: 32)
        .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
        .opacity(q.freeTextState == .idle ? 1 : 0.6)
    }

    private func sendFree(_ q: WorkCardPresentation.Question) {
        let words = freeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, q.freeTextState == .idle else { return }
        work.act(card.actTaskId, .answer(requestId: q.requestId, choice: nil, text: words))
        freeText = ""
    }

    private func approvalView(_ a: WorkCardPresentation.Approval) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if a.stamp == nil { needLine(a.needLine) }
            if let c = a.command { command(c) }
            if !a.buttons.isEmpty { HStack(spacing: 8) { ForEach(a.buttons) { actionButton($0) } } }
            if let s = a.stamp { stampView(s) }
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
