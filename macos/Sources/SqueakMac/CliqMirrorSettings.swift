import AppKit
import SqueakMacCore
import SwiftUI

/// Room in Cliq, guided (Settings › Extensions › Zoho Cliq): numbered steps with a tick, the exact text to copy for
/// each (every one has a visible Copy button), a Check, and the Ponds linked to a Cliq channel. The daemon computes
/// all of it; this only draws.
struct CliqMirrorSettings: View {
    @Environment(AppModel.self) private var app
    @State private var feedback = CopyButtons()
    private var m: CliqMirrorModel { app.channels.cliqMirror }

    var body: some View {
        SettingsCard(title: "Room in Cliq", subtitle: "Mirror a Pond's Room into a private Cliq channel, both ways.",
                     symbol: "bubble.left.and.bubble.right.fill") {
            VStack(alignment: .leading, spacing: 14) {
                switch m.page {
                case .outdated:
                    Text("Update Squeak's service to set up Room in Cliq from here.")
                        .font(.callout).foregroundStyle(.secondary)
                case .loading:
                    ProgressView().controlSize(.small)
                case .ready:
                    if let view = m.view { ready(view) }
                }
                if let n = m.notice { Footnote(n) }
            }
        }
        .task {
            if app.channels.demo { return }
            // Poll while the page is open so the participation step ticks as soon as the bot hears a channel.
            while !Task.isCancelled {
                await m.load()
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    @ViewBuilder private func ready(_ view: CliqMirrorView) -> some View {
        ForEach(Array(view.steps.enumerated()), id: \.element.id) { index, step in
            stepCard(step, number: index + 1)
        }
        checkRow(view)
        linked(view)
        if let note = view.note { Footnote(note) }
    }

    private func stepCard(_ step: CliqMirrorView.Step, number: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: step.done ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(step.done ? Color.green : Theme.muted)
                    .accessibilityLabel(step.done ? "Done" : "Not done yet")
                Text("Step \(number): \(step.title)").font(Typo.label)
            }
            Text(step.detail).font(.callout).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(step.copies) { copy in copyBlock(copy, key: "\(step.id).\(copy.label)") }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface.opacity(0.5), in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
    }

    private func copyBlock(_ copy: CliqMirrorView.Copy, key: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(copy.label).font(.system(size: 12, weight: .medium))
                Spacer(minLength: 8)
                TimelineView(.periodic(from: .now, by: 0.25)) { context in
                    Button(feedback.label(key, at: context.date)) {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(copy.value, forType: .string)
                        feedback.press(key)
                    }
                    .buttonStyle(SecondaryButtonStyle())
                    .accessibilityLabel("Copy \(copy.label)")
                }
            }
            if let place = copy.where {
                Text("Paste into: \(place)").font(.callout).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ScrollView {
                Text(verbatim: copy.value).font(Typo.code).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(8)
            }
            .frame(height: copy.value.count > 160 ? 110 : 44)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.control))
        }
    }

    private func checkRow(_ view: CliqMirrorView) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Button("Check") { Task { await m.check() } }
                    .buttonStyle(PrimaryButtonStyle()).disabled(m.checking)
                if m.checking { ProgressView().controlSize(.small) }
            }
            if let check = view.lastCheck {
                Label(check.message, systemImage: check.ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                    .font(.callout).foregroundStyle(check.ok ? Color.green : Theme.negative)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func linked(_ view: CliqMirrorView) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Linked Ponds").font(Typo.label)
                Spacer()
                linkMenu(view)
            }
            if view.bindings.isEmpty {
                Footnote("No Pond is linked yet.")
            } else {
                VStack(spacing: 0) {
                    ForEach(view.bindings) { b in
                        bindingRow(b)
                        if b.id != view.bindings.last?.id { Hairline() }
                    }
                }
            }
        }
    }

    private func linkMenu(_ view: CliqMirrorView) -> some View {
        SqueakMenu {
            ForEach(view.ponds) { pond in
                Button(pond.pondName) { Task { await m.link(pond.pondId) } }
            }
        } label: { Text("Link a Pond") }
        .menuStyle(.button).buttonStyle(SecondaryButtonStyle()).menuIndicator(.hidden).fixedSize()
        .disabled(view.ponds.isEmpty || m.working != nil)
        .accessibilityLabel("Link a Pond to Cliq")
    }

    private func bindingRow(_ b: CliqMirrorView.Binding) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(b.pondName).font(.system(size: 13, weight: .medium))
                Text(verbatim: "\(b.channelName) · \(CliqMirrorPage.sinceLabel(b.since))")
                    .font(.caption).foregroundStyle(Theme.muted)
                Text(b.botInChannel ? "The bot is in the channel." : "Add the Squeak bot to this channel: open the bot's profile in Cliq and choose Add to channel.")
                    .font(.caption).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            if m.working == b.pondId { ProgressView().controlSize(.small) }
            Button("Unlink") { Task { await m.unlink(b.pondId) } }
                .buttonStyle(QuietButtonStyle()).disabled(m.working != nil)
        }
        .padding(.vertical, 6)
    }
}
