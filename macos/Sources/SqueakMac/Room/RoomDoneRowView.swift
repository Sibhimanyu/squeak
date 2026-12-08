import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// Room cards, a Task that is over (the approved mock, stills 04 and 06): one message-like row. The Duck's avatar, name and time, its
// outcome sentence, a quiet chip row (Report, a file, the PR, "12 steps \u{00B7} 6m") with "Show more", and under it, when open, at most four
// bullets and "Full detail in the Report". Consecutive done rows of one Duck share one header (`RoomWorkRow.continuesGroup`, Core).
// A click on the sentence opens a thread with the Duck as the card does; hover shows the normal pill (Copy, and \u{22EF} Open <Duck>).

struct RoomDoneRowView: View {
    let row: RoomWorkRow
    /// A still draws a row open without a press.
    var startsOpen = false
    @Environment(\.roomWork) private var work
    @State private var hoverDuck = false
    @State private var open: Bool

    init(row: RoomWorkRow, startsOpen: Bool = false) {
        self.row = row; self.startsOpen = startsOpen
        _open = State(initialValue: startsOpen)
    }

    var body: some View {
        let m = RoomDoneRow(row.card, rowAt: row.at)
        let first = !row.continuesGroup
        let openLabel = RoomRowPlan.openMenuLabel(for: RoomMessageAuthor.duck(nil, sessionId: m.sessionId, fallbackName: m.duckName, agent: nil), canOpen: true) ?? "Open Duck"
        RoomRow(
            first: first,
            avatar: { DuckHitAvatar(target: .duck(m.sessionId), name: m.duckName, hovering: hoverDuck, set: { hoverDuck = $0 }, avatar: AnyView(DuckAvatar(seed: m.colourSeed, orSession: m.sessionId))) },
            at: m.at, actions: [.copy], perform: { _ in copy(m) },
            openLabel: openLabel, open: { work.openDuck(row.card) },
            id: row.id,
            header: {
                RoomNameLine(tag: nil, at: m.at) {
                    Text(verbatim: m.duckName).font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold)).foregroundStyle(Theme.ink)
                }
            },
            content: { content(m) })
        .padding(.top, first ? CGFloat(RoomRowPlan.groupLead) : 0)
        .accessibilityAction(named: openLabel) { work.openDuck(row.card) }
    }

    private func content(_ m: RoomDoneRow) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Button { work.openDuck(row.card) } label: {
                Text(verbatim: m.sentence).font(.system(size: 14)).lineSpacing(4).foregroundStyle(Theme.ink)
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .accessibilityLabel(m.spoken).accessibilityHint(RoomRowPlan.openLabel(name: m.duckName))
            if !m.chips.isEmpty || m.foldable {
                FlowLayout(spacing: 6) {
                    ForEach(m.chips) { chip in
                        Button { press(chip) } label: { RoomChipView(chip: chip) }
                            .buttonStyle(.squeakPlain).pointerHand()
                            .accessibilityLabel(chip.label)
                    }
                    if m.foldable { RoomShowMore(open: open) { open.toggle() }.padding(.leading, 2) }
                }
            }
            if open, m.foldable { detail(m) }
        }
    }

    /// The inside of the row: up to four bullets, then (with a Report) "Full detail in the Report".
    private func detail(_ m: RoomDoneRow) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(m.bullets.enumerated()), id: \.offset) { _, b in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: "\u{2022}").foregroundStyle(Theme.subtle)
                        Text(verbatim: b).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                    }
                    .font(.system(size: 13)).lineSpacing(3)
                }
            }
            if let report = m.report {
                Rectangle().fill(Theme.line).frame(height: 1).padding(.top, 10)
                Button { press(report) } label: {
                    Text(verbatim: RoomDoneRow.reportLine).font(.system(size: 12)).foregroundStyle(Theme.muted).frame(minHeight: 20).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).pointerHand().padding(.top, 8)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line))
        .padding(.top, 3)
    }

    /// A chip opens its work: a link in the browser, a file or Report on the Stage (the Stage grows out of it), else the Duck's thread.
    private func press(_ chip: RoomDoneRow.Chip) {
        if let url = URL(string: chip.target), let scheme = url.scheme, scheme == "https" || scheme == "http" {
            NSWorkspace.shared.open(url); return
        }
        switch chip.kind {
        case .file, .report:
            if chip.target.isEmpty { work.openDuck(row.card) }
            else { work.openChip(.file(WorkFile(path: chip.target, edited: true)), row.card, StageChipClick.forClick(command: PinModifiers.commandHeld)) }
        case .pr, .steps: work.openDuck(row.card)
        }
    }

    private func copy(_ m: RoomDoneRow) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(m.sentence, forType: .string)
    }
}
