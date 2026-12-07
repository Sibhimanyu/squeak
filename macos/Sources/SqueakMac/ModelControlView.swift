import SqueakIcons
import SqueakMacCore
import SwiftUI

// The one model control, drawn (`ModelControl` in Core decides every word, row and field): a pill ("Balanced ⌄") with the quiet
// words beside it, and one popover in the one popover style (`squeakPopover`, `PopoverRow`, DESIGN.md). Custom… grows inside the
// same popover. The New duck page, Start a duck and a Duck's own composer use it; the Room composer and the quick-send popup do not.

struct ModelControlView: View {
    let control: ModelControl
    var onChoose: (ModelChoice) -> Void
    var onEdit: (ChatSetup) -> Void
    /// ⌘/ asks for the popover from outside.
    var openRequests: Int = 0
    /// The quiet words beside the pill: the New duck page shows them, a Duck's own composer (mock still 05) shows the pill alone.
    var showsDetail: Bool = true
    @State private var open = false
    @State private var customOpen = false

    var body: some View {
        HStack(spacing: 8) {
            Button { open.toggle() } label: { pill }
                .buttonStyle(.squeakPlain)
                .squeakPopover(isPresented: $open, arrowEdge: .top) { popover }
                .help(control.help)
                .accessibilityLabel("Model: \(control.help)")
            if showsDetail, let detail = control.pillDetail {
                Text(verbatim: detail).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1)
            }
        }
        .fixedSize()
        // A Custom pill opens the popover with its fields showing: that is what was chosen.
        .onChange(of: open) { _, now in if now { customOpen = control.choice == .custom } }
        .onChange(of: openRequests) { _, _ in open = true }
    }

    private var pill: some View {
        HStack(spacing: 6) {
            Text(verbatim: control.pillTitle).font(.system(size: 12.5)).foregroundStyle(Theme.ink).lineLimit(1)
            Lucide(.chevronDown, size: 10, color: Theme.muted)
        }
        .padding(.horizontal, 11).frame(height: 28)
        .background(Theme.selected, in: Capsule())
        .overlay(Capsule().strokeBorder(open ? Theme.lineStrong : .clear, lineWidth: 1))
        .contentShape(Capsule())
    }

    // MARK: Popover

    private var popover: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(control.rows) { row in
                PopoverRow(checked: row.checked, disabled: !row.enabled, action: { choose(.preset(row.preset)) }) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: row.title).font(.system(size: 13, weight: .semibold))
                        Text(verbatim: row.detail).font(.system(size: 12)).foregroundStyle(Theme.muted)
                    }
                }
                .frame(minHeight: 44)
            }
            if control.offersCodex {
                PopoverSeparator().padding(.vertical, 5)
                PopoverRow(checked: control.codexChecked, action: { choose(.codex) }) {
                    HStack {
                        Text(verbatim: "Codex").font(.system(size: 13, weight: .semibold))
                        Spacer(minLength: 12)
                        Text(verbatim: ModelControl.codexDetail).font(.system(size: 12)).foregroundStyle(Theme.muted)
                    }
                }
            }
            PopoverSeparator().padding(.vertical, 5)
            PopoverRow(action: { withAnimation(Motion.quick) { customOpen.toggle() } }) {
                HStack {
                    Text(verbatim: ModelControl.customTitle).font(.system(size: 13, weight: .semibold))
                    Spacer(minLength: 12)
                    if control.customChecked {
                        Lucide(.check, size: 14, color: Theme.ink)
                    } else if !customOpen {
                        Text(verbatim: ModelControl.customHint).font(.system(size: 12)).foregroundStyle(Theme.muted)
                        Lucide(.chevronRight, size: 12, color: Theme.muted)
                    }
                }
            }
            if customOpen { customPanel }
            PopoverSeparator().padding(.vertical, 5)
            Text(verbatim: ModelControl.footer).font(.system(size: 12)).foregroundStyle(Theme.subtle)
                .padding(.horizontal, 10).padding(.top, 2).padding(.bottom, 4)
        }
        .padding(PopoverStyle.inset)
        .frame(width: customOpen ? 400 : 360, alignment: .leading)
    }

    private func choose(_ c: ModelChoice) {
        onChoose(c)
        open = false
    }

    private var customPanel: some View {
        let c = control.custom
        return VStack(alignment: .leading, spacing: 9) {
            field("Lead model", options: c.leads) { onEdit(control.settingLead($0)) }
            if !c.efforts.isEmpty { field("Effort", options: c.efforts) { onEdit(control.settingEffort($0)) } }
            if c.offersSplit {
                field("Who codes", options: c.coders) { onEdit(control.settingCoder($0)) }
                field("Who runs tests", options: c.runners) { onEdit(control.settingRunner($0)) }
                HStack {
                    Text("Ask before changes").font(.system(size: 12)).foregroundStyle(Theme.muted)
                    Spacer(minLength: 8)
                    Toggle("Ask before changes", isOn: Binding(get: { c.askBeforeChanges }, set: { onEdit(control.settingAskBeforeChanges($0)) }))
                        .labelsHidden().toggleStyle(.switch).controlSize(.small)
                }
                .frame(minHeight: 28)
            }
        }
        .padding(.horizontal, 10).padding(.top, 4).padding(.bottom, 8)
    }

    private func field(_ title: String, options: [ModelControl.Option], pick: @escaping (String) -> Void) -> some View {
        HStack(spacing: 10) {
            Text(verbatim: title).font(.system(size: 12)).foregroundStyle(Theme.muted).frame(width: 118, alignment: .leading)
            ModelSegments(options: options, pick: pick)
        }
        .frame(minHeight: 28)
    }
}

/// The popover's segmented row: a recessed track, the chosen segment raised with a hairline.
private struct ModelSegments: View {
    let options: [ModelControl.Option]
    let pick: (String) -> Void

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options) { o in
                Button { pick(o.id) } label: {
                    Text(verbatim: o.title).font(.system(size: 12)).lineLimit(1).minimumScaleFactor(0.8)
                        .foregroundStyle(o.selected ? Theme.ink : Theme.muted)
                        .frame(maxWidth: .infinity, minHeight: 24)
                        .background(o.selected ? Theme.surface : .clear, in: RoundedRectangle(cornerRadius: 5))
                        .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(o.selected ? Theme.lineStrong : .clear, lineWidth: 1))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .accessibilityAddTraits(o.selected ? .isSelected : [])
            }
        }
        .padding(2)
        .frame(maxWidth: .infinity)
        .background(Theme.selected, in: RoundedRectangle(cornerRadius: 7))
    }
}
