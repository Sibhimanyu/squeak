import SqueakMacCore
import SwiftUI

/// Settings › This Mac › Background service: how this Mac is connected, the service, and diagnostics.
struct ServiceSettings: View {
    @Environment(AppModel.self) private var model
    @State private var copied = false
    @State private var confirmRemove = false

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            macCard
            SettingsCard(title: "Background service", subtitle: "The local connection that follows your sessions.", symbol: "gearshape.2") {
                    BackgroundServiceRow(daemon: model.daemon)
                    SectionFootnote(BackgroundServiceRow.footnote(model.daemon.status))
                }
            SettingsCard(title: "Diagnostics", subtitle: "Useful details when you need a hand.", symbol: "stethoscope") {
                    Button(copied ? "Copied" : "Copy diagnostics") {
                        model.copyDiagnostics()
                        copied = true
                        Task { try? await Task.sleep(for: .seconds(2)); copied = false }
                    }
                    SectionFootnote("Versions, source status, session counts and recent log lines. No message text, titles, paths or ids.")
                }
            if let h = model.setup.hooks, h.state == .installed || h.state == .partial {
                Button("Remove agent hooks…") { confirmRemove = true }
                    .buttonStyle(.squeakPlain).font(Typo.meta).foregroundStyle(Theme.muted)
            }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 28)
        .task { await model.setup.poll(model) }
        .confirmationDialog("Remove Squeak's agent hooks?", isPresented: $confirmRemove) {
            Button("Remove", role: .destructive) { Task { await model.setup.uninstallHooks() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Squeak stops hearing when Claude Code and Codex are waiting for you. Your other settings are left alone.")
        }
    }

    private var macCard: some View {
        let r = model.connectionsReport
        return SettingsCard(title: "Ready on this Mac", subtitle: "Your local connection at a glance. Find more under Connections.", symbol: "desktopcomputer") {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array(r.addonRows.enumerated()), id: \.offset) { _, row in macRow(row.title, row) }
                macRow("Squeak service", r.daemon)
                macRow("Sending", r.sending)
            }
        }
    }

    private func macRow(_ name: String, _ row: ConnectionsReport.Row) -> some View {
        HStack {
            Text(name).font(Typo.body).foregroundStyle(Theme.ink)
            Spacer(minLength: 8)
            Text(row.value).font(Typo.body).foregroundStyle(Theme.muted)
        }
        .accessibilityElement(children: .combine)
    }
}
