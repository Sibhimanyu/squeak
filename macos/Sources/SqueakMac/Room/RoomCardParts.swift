import SqueakIcons
import SqueakMacCore
import SqueakMarkup
import SwiftUI

// The small pieces of the Room cards (the approved mock): the Ducklings line (also in the thread panel), an option pill, a quiet
// chip, the "Show more" toggle, and a Duck's plain message in its bubble. Words and rules are Core's; this only draws.

/// "4 ducklings \u{00B7} auth \u{2713} \u{00B7} fees \u{2713} \u{00B7} messaging \u{00B7} tests    2 of 4 done". Wider than the row: the names give way to the counts.
struct DucklingsRow: View {
    let line: WorkCardPresentation.DucklingsLine

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) {
                Text(verbatim: line.countText)
                if line.paused {
                    dot
                    Text(verbatim: WorkCardPresentation.DucklingsLine.pausedText)
                } else {
                    ForEach(line.items) { item in
                        dot
                        ling(item)
                    }
                }
                Spacer(minLength: 12)
                done
            }
            HStack(spacing: 6) {
                Text(verbatim: line.countText)
                dot
                Text(verbatim: line.doneText).foregroundStyle(Theme.subtle)
                Spacer(minLength: 0)
            }
        }
        .font(.system(size: 12.5)).foregroundStyle(Theme.muted).lineLimit(1).frame(minHeight: 20)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(line.countText), \(line.doneText)")
    }

    private var dot: some View { Text(verbatim: "\u{00B7}").foregroundStyle(Theme.subtle) }

    private var done: some View { Text(verbatim: line.doneText).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.subtle) }

    private func ling(_ item: WorkCardPresentation.DucklingsLine.Item) -> some View {
        HStack(spacing: 5) {
            DuckAvatar(sessionId: item.name, size: 14)
            Text(verbatim: item.name).foregroundStyle(item.done ? Theme.ink : Theme.muted)
            switch item.state {
            case .done: Lucide(.check, size: 12, color: Theme.success)
            case .failed: Lucide(.circleX, size: 12, color: Theme.negative)
            case .running, .unknown: EmptyView()
            }
        }
    }
}

/// The Room's top line (the approved mock, still 06): the Pond's name, "Room \u{00B7} 3 Ducks", and at the right "2 working" and
/// "1 needs you" (each only above zero). The counts are the daemon's.
struct RoomCountsHeader: View {
    let header: RoomCardsChrome.Header

    var body: some View {
        HStack(spacing: 10) {
            Text(verbatim: header.title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: header.subtitle).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
            Spacer(minLength: 8)
            if let w = header.working {
                HStack(spacing: 6) {
                    WorkingGlyph(slot: TideGlyph.Grid.micro.size.width, alignment: .center, grid: .micro).scaleEffect(1.5).frame(width: 18, height: 18)
                    Text(verbatim: w).font(.system(size: 12)).foregroundStyle(Theme.muted)
                }
            }
            if let n = header.needsYou {
                HStack(spacing: 6) {
                    Lucide(.triangleAlert, size: 14, color: Theme.warning)
                    Text(verbatim: n).font(.system(size: 12)).foregroundStyle(Theme.muted)
                }
            }
        }
        .frame(height: 34)
        .accessibilityElement(children: .combine)
    }
}

/// A quiet secondary button: `muted` words, a `line-strong` outline, 28pt high ("Write a different answer", "Back to options").
struct RoomGhostStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13)).foregroundStyle(configuration.isPressed ? Theme.ink : Theme.muted)
            .padding(.horizontal, 11).frame(height: 28)
            .background(configuration.isPressed ? Theme.selectedStrong : Color.clear, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong) }
            .opacity(isEnabled ? 1 : 0.6)
            .pointerHand(isEnabled)
    }
}

extension EnvironmentValues {
    /// A still draws message words as plain `Text` (the markdown reader is a native view that an offscreen render cannot draw).
    @Entry var roomStaticText = false
}

/// An option of a question: a 30pt pill on `selected-strong`; the recommended one has the Duck's yellow outline.
struct RoomOptionStyle: ButtonStyle {
    let recommended: Bool
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13)).foregroundStyle(Theme.ink)
            .padding(.horizontal, 12).frame(height: 30)
            .background(configuration.isPressed ? Theme.lineStrong : Theme.selectedStrong, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
                    .strokeBorder(recommended ? Theme.primaryFill.opacity(0.45) : Theme.line)
            }
            .opacity(isEnabled ? 1 : 0.6)
            .pointerHand(isEnabled)
    }
}

/// A quiet chip on a done row: an icon and a short label on `selected`, radius 6, 20pt high (a file in mono).
struct RoomChipView: View {
    let chip: RoomDoneRow.Chip

    var body: some View {
        HStack(spacing: 5) {
            switch chip.kind {
            case .report: Lucide(.fileText, size: 12, color: Theme.muted)
            case .file: Lucide(.file, size: 12, color: Theme.muted)
            case .pr: Lucide(.gitPullRequest, size: 12, color: Theme.muted)
            case .steps: EmptyView()
            }
            Text(verbatim: chip.label).font(.system(size: 12, design: chip.kind == .file ? .monospaced : .default)).foregroundStyle(Theme.muted).lineLimit(1)
        }
        .padding(.horizontal, 8).frame(height: 20)
        .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
        .contentShape(Rectangle())
    }
}

/// "Show more \u{2304}" / "Show less \u{2303}": muted words and a chevron, no box.
struct RoomShowMore: View {
    let open: Bool
    let toggle: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 4) {
                Text(verbatim: RoomDoneRow.toggleLabel(open: open)).font(.system(size: 12.5))
                Lucide(open ? .chevronUp : .chevronDown, size: 12, color: hover ? Theme.ink : Theme.muted)
            }
            .foregroundStyle(hover ? Theme.ink : Theme.muted)
            .frame(minHeight: 20).contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).onHover { hover = $0 }
        .accessibilityLabel(RoomDoneRow.toggleLabel(open: open)).accessibilityValue(open ? "Expanded" : "Collapsed")
    }
}

/// A Duck's plain message: a bubble (`surface`, a `line` border, 4 on the corner by the avatar, 14 elsewhere), three lines at most with
/// "Show more"; open, it shows up to twelve lines and hands off to the Duck's thread. `RoomRowPlan` cuts the text, never a measure.
struct DuckBubble: View {
    let text: String
    let name: String
    var open: (() -> Void)?
    /// A still draws it open or shut without a press.
    var startsExpanded = false
    @State private var expanded: Bool
    @State private var hover = false
    @Environment(\.roomStaticText) private var staticText

    init(text: String, name: String, open: (() -> Void)? = nil, startsExpanded: Bool = false) {
        self.text = text; self.name = name; self.open = open; self.startsExpanded = startsExpanded
        _expanded = State(initialValue: startsExpanded)
    }

    var body: some View {
        let clamps = RoomRowPlan.clampsDuckMessage(text)
        let clip = expanded ? RoomRowPlan.clip(text) : RoomRowPlan.clip(text, lines: RoomRowPlan.duckClampLines)
        VStack(alignment: .leading, spacing: 4) {
            if staticText {
                Text(verbatim: clip.shown).font(.system(size: 14)).lineSpacing(4).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
            } else {
                MessageText(markdown: clip.shown, style: .reading)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if expanded, clip.clipped, let open {
                Button(action: open) {
                    HStack(spacing: 4) {
                        Text(verbatim: RoomRowPlan.openLabel(name: name)).font(.system(size: 12, weight: .medium))
                        Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
                    }
                    .foregroundStyle(hover ? Theme.ink : Theme.muted).frame(minHeight: 22).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).onHover { hover = $0 }
            }
            if clamps { RoomShowMore(open: expanded) { expanded.toggle() } }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Theme.surface, in: Self.shape)
        .overlay(Self.shape.strokeBorder(Theme.line))
        .frame(maxWidth: 640, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private static var shape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 14, bottomTrailingRadius: 14, topTrailingRadius: 14, style: .continuous)
    }
}
