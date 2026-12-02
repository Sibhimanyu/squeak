import SqueakMacCore
import SwiftUI

/// Adds the Home Assistant add-on: type the code its panel shows, confirm here. The old code-making flow stays
/// behind "Use a pairing code instead", and is what an older Squeak (no claim route) gets.
struct GatewayPairSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false
    @State private var typed = ""
    @State private var legacy = false
    @FocusState private var codeFocused: Bool
    private var m: ChannelsModel { app.channels }

    private var useLegacy: Bool { legacy || m.gatewayClaimUnavailable }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Add a phone-call gateway").font(Typo.title)
            if useLegacy { legacyContent } else { claimContent }
            if let e = m.gatewayError { Footnote(e) }
        }
        .padding(24).frame(width: 440)
        .task(id: useLegacy) { if useLegacy && m.gatewayCode == nil { await m.startGatewayPairing() } }
    }

    @ViewBuilder private var claimContent: some View {
        let p = m.gateway?.pairing
        // Squeak restarts a moment after the approval, which clears its pairing view: this must not fall back to the code screen.
        if m.gatewayConnecting, p?.state != .request {
            connectingContent
        } else {
        switch p?.state {
        case .request:
            Text(GatewayClaimText.confirm(p!)).font(Typo.body).fixedSize(horizontal: false, vertical: true)
            approveButtons
        case .done:
            if m.gatewayConnecting {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Paired. Connecting to the add-on…").font(Typo.body)
                }
                Text("Squeak restarts for a few seconds to use it. You can close this.").font(Typo.body).foregroundStyle(Theme.muted)
            } else {
                Text("Paired and connected").font(Typo.body)
            }
            Button("Done") { dismiss() }.buttonStyle(PrimaryButtonStyle())
        default:
            Text("In Home Assistant, open the Squeak Voice panel in the sidebar. It shows a code. Type it here.")
                .font(Typo.body).fixedSize(horizontal: false, vertical: true)
            TextField("", text: $typed, prompt: Text("K7M2-QX9P"))
                .textFieldStyle(.roundedBorder).font(.system(.body, design: .monospaced))
                .focused($codeFocused).onSubmit(connect)
                .onChange(of: typed) { _, new in
                    let shown = GatewayClaim.display(new)
                    if shown != new { typed = shown }
                }
                .onAppear { codeFocused = true }
            HStack {
                Button("Connect", action: connect)
                    .buttonStyle(PrimaryButtonStyle()).disabled(!GatewayClaim.isComplete(typed) || m.gatewayBusy)
                Button("Cancel") { dismiss() }.buttonStyle(SecondaryButtonStyle())
                Spacer()
                Button("Use a pairing code instead") { legacy = true }.buttonStyle(.link).font(.caption)
            }
        }
        }
    }

    private func connect() {
        guard GatewayClaim.isComplete(typed) else { return }
        Task { await m.claimGateway(code: typed) }
    }

    private var connectingContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Paired. Connecting to the add-on…").font(Typo.body)
            }
            Text("Squeak restarts for a few seconds to use it. You can close this.").font(Typo.body).foregroundStyle(Theme.muted)
            Button("Done") { dismiss() }.buttonStyle(PrimaryButtonStyle())
        }
    }

    private var approveButtons: some View {
        HStack {
            Button("Approve") { Task { await m.approveGateway(true) } }
                .buttonStyle(PrimaryButtonStyle()).disabled(m.gatewayBusy)
            Button("Decline") { Task { await m.approveGateway(false) } }
                .buttonStyle(SecondaryButtonStyle()).disabled(m.gatewayBusy)
        }
    }

    @ViewBuilder private var legacyContent: some View {
        let p = m.gateway?.pairing
        // Squeak restarts a moment after the approval, which clears its pairing view: this must not fall back to the code screen.
        if m.gatewayConnecting, p?.state != .request {
            connectingContent
        } else {
        switch p?.state {
        case .request:
            Text(GatewayText.requestSentence(p!)).font(Typo.body).fixedSize(horizontal: false, vertical: true)
            approveButtons
        case .done:
            if m.gatewayConnecting {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Paired. Connecting to the add-on…").font(Typo.body)
                }
                Text("Squeak restarts for a few seconds to use it. You can close this.").font(Typo.body).foregroundStyle(Theme.muted)
            } else {
                Text("Paired and connected").font(Typo.body)
            }
            Button("Done") { dismiss() }.buttonStyle(PrimaryButtonStyle())
        case .expired:
            Text("The code expired").font(Typo.body)
            HStack {
                Button("New code") { Task { await m.startGatewayPairing() } }
                    .buttonStyle(PrimaryButtonStyle()).disabled(m.gatewayBusy)
                Button("Cancel") { dismiss() }.buttonStyle(SecondaryButtonStyle())
            }
        default:
            if let c = m.gatewayCode {
                Text(c.code)
                    .font(.system(.body, design: .monospaced)).textSelection(.enabled)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
                HStack {
                    Button(copied ? "Copied" : "Copy") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(c.code, forType: .string)
                        copied = true
                        Task { try? await Task.sleep(for: .seconds(2)); copied = false }
                    }.buttonStyle(SecondaryButtonStyle())
                    Spacer()
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in
                        Text(GatewayText.countdown(expiresAt: p?.expiresAt ?? c.expiresAt, now: ctx.date).map { "Expires in \($0)" } ?? "Expired")
                            .font(.caption.monospacedDigit()).foregroundStyle(Theme.muted)
                    }
                }
                Text("Paste this into the add-on's Pairing code option in Home Assistant. It works for 10 minutes.")
                    .font(Typo.body).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            } else if m.gatewayError == nil {
                Text("Making a code…").font(Typo.body).foregroundStyle(Theme.muted)
            }
            HStack {
                Button("Cancel") { dismiss() }.buttonStyle(SecondaryButtonStyle())
                Spacer()
                if !m.gatewayClaimUnavailable {
                    Button("Type the add-on's code instead") { legacy = false }.buttonStyle(.link).font(.caption)
                }
            }
        }
        }
    }
}
