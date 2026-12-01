import SqueakMacCore
import SwiftUI

/// Settings › Account: optional. Signed in, this Mac appears under "Your Macs" for the account's
/// browsers and iPhones, and you still approve each one here.
struct AccountSettings: View {
    @Environment(PondsModel.self) private var pondsModel
    @Environment(AppModel.self) private var app
    @State private var confirmSignOut = false
    @State private var removing: AccountDeviceRow?
    private var m: AccountModel { app.account }

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            SettingsCard(title: "Squeak account", subtitle: "Optional. Everything works without one.", symbol: "person.crop.circle") {
                if let email = m.email {
                    HStack(spacing: Space.m) {
                        AccountAvatar(image: m.avatar, email: email, size: 40)
                        Text("Signed in as").font(Typo.label).foregroundStyle(Theme.ink)
                        Text(verbatim: email).font(Typo.body).foregroundStyle(Theme.muted).textSelection(.enabled)
                        Spacer()
                        Button("Sign out…") { confirmSignOut = true }
                            .buttonStyle(DestructiveButtonStyle()).disabled(m.flow.kind == .signOut)
                            .accessibilityLabel("Sign out of \(email)")
                    }
                    .accessibilityElement(children: .contain)
                    if m.canSignIn {
                        HStack {
                            Button("Change photo…") { m.changePhoto() }
                                .buttonStyle(SecondaryButtonStyle()).disabled(m.flow.kind == .photo || m.flow.kind == .signOut)
                                .accessibilityLabel("Change your photo")
                            Spacer()
                        }
                    }
                    pendingLine
                    Toggle(isOn: Binding(get: { m.askOwnDevices }, set: { v in Task { await m.setAskOwnDevices(v) } })) {
                        Text("Ask before adding my own devices").font(Typo.label).foregroundStyle(Theme.ink)
                    }
                    .toggleStyle(.switch).disabled(m.flow.kind == .signOut)
                    if let keep = m.keepHistoryInCloud {
                        Toggle(isOn: Binding(get: { keep }, set: { v in Task { await m.setKeepHistoryInCloud(v) } })) {
                            Text("Keep recent chats online (encrypted)").font(Typo.label).foregroundStyle(Theme.ink)
                        }
                        .toggleStyle(.switch).disabled(m.flow.kind == .signOut)
                        Footnote("Lets your iPhone and browser open your last 30 days of chats while this Mac sleeps. Sealed with your key, so Squeak can't read them; turning it off deletes the copy.")
                    }
                    connectionStatus
                    if let h = app.cloud.hosted, let l = h.legacySentence(accountKnown: true) { Footnote(l) }
                    Footnote(DeviceList.askFootnote(email: email))
                } else if m.canSignIn {
                    Footnote("Sign in to see this Mac from your browser and iPhone by signing in.")
                    HStack {
                        Button("Sign in…") { m.openSignIn(from: .settings) }
                            .buttonStyle(PrimaryButtonStyle()).disabled(m.busy)
                            .accessibilityLabel("Sign in with a Squeak account")
                        Spacer()
                    }
                } else {
                    StatusLine(dot: nil, text: "Squeak isn't reachable right now.")
                    Button("Retry") { Task { await m.refresh(); await app.cloud.refresh() } }.buttonStyle(SecondaryButtonStyle())
                }
                if let n = m.notice { Footnote(n) }
            }
            if m.email != nil { yourDevices }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 28)
        .onDisappear { m.cancelPending(only: [.connect, .photo]) }
        .task { await m.refresh(); await app.cloud.refresh(); await app.cloud.pollWhileConnecting() }
        .task { await pondsModel.loadDevices() }
        .confirmationDialog("Remove this device?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { row in
            Button("Remove \(row.name)", role: .destructive) { Task { await pondsModel.removeDevice(row.id) } }
        } message: { row in
            Text(YourDevices.removeMessage(name: row.name))
        }
        .confirmationDialog("Sign out of your Squeak account?", isPresented: $confirmSignOut) {
            Button("Sign out", role: .destructive) { Task { await m.signOut() } }
        } message: {
            Text("Browsers and iPhones signed in to \(m.email ?? "this account") will no longer see this Mac. Devices already added keep working.")
        }
    }

    /// Settings › Your devices: one list for the whole account. Nothing about a device is ever shown inside a Pond.
    @ViewBuilder private var yourDevices: some View {
        let ponds = pondsModel
        let rows = YourDevices.rows(ponds.yourDevices)
        SettingsCard(title: YourDevices.title, subtitle: YourDevices.subtitle, symbol: "laptopcomputer.and.iphone") {
            ForEach(rows) { row in
                HStack(spacing: Space.m) {
                    Image(systemName: row.symbol)
                        .font(.system(size: 17, weight: .medium)).foregroundStyle(Theme.muted)
                        .frame(width: 38, height: 38)
                        .background(Theme.muted.opacity(0.12), in: RoundedRectangle(cornerRadius: Radius.control))
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: row.name).font(Typo.label).foregroundStyle(Theme.ink)
                        Text(verbatim: row.line).font(Typo.meta).foregroundStyle(Theme.muted)
                    }
                    Spacer()
                    if row.canRemove {
                        if ponds.removingDevice == row.id { ProgressView().controlSize(.small) }
                        else {
                            Button("Remove\u{2026}") { removing = row }
                                .buttonStyle(DestructiveButtonStyle()).disabled(ponds.removingDevice != nil)
                                .accessibilityLabel("Remove \(row.name)")
                        }
                    }
                }
                .accessibilityElement(children: .contain)
            }
            if ponds.yourDevicesFailed == true {
                HStack {
                    Text(YourDevices.loadFailed).font(Typo.body).foregroundStyle(Theme.muted)
                    Spacer()
                    Button("Try again") { Task { await ponds.loadDevices() } }.buttonStyle(SecondaryButtonStyle())
                }
            }
            if let n = ponds.deviceNote { Footnote(n) }
            Footnote(YourDevices.footnote)
        }
    }

    @ViewBuilder private var pendingLine: some View {
        if m.busy, let t = m.flow.line {
            HStack(spacing: Space.s) {
                ProgressView().controlSize(.small)
                Text(t).font(Typo.meta).foregroundStyle(Theme.muted)
                if m.flow.cancellable { Button("Cancel") { m.cancelPending() }.buttonStyle(.link).font(Typo.meta) }
                Spacer(minLength: 0)
            }
        }
    }

    private func dot(_ tone: AccountConnection.Tone) -> Color? {
        switch tone {
        case .ok: Theme.info
        case .working: Theme.success
        case .error: Theme.negative
        case .quiet: nil
        }
    }

    /// How this Mac reaches your devices, as one quiet line under the identity row. Signing in sets it up; a press
    /// of Retry only shows when something can be done (an error, or the sign-in step that never reached the daemon).
    @ViewBuilder private var connectionStatus: some View {
        let cloud = app.cloud
        if cloud.available, let h = cloud.hosted, let line = h.connectionLine(accountKnown: m.email != nil) {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                if let d = dot(line.tone) { Circle().fill(d).frame(width: 8, height: 8).accessibilityHidden(true) }
                Text(line.text).font(Typo.meta).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if line.retry {
                    Button { retry(h) } label: { if cloud.reconnecting || m.busy { ProgressView().controlSize(.small) } else { Text(line.actionTitle) } }
                        .buttonStyle(SecondaryButtonStyle()).disabled(m.busy || cloud.reconnecting)
                }
            }
            .accessibilityElement(children: .combine)
            if h.phase == .error, let e = h.error { ReportProblemButton(problem: e, place: "Settings › Account") }
            if let n = cloud.notice { Footnote(n) }
        }
    }

    private func retry(_ h: HostedCloud) {
        if h.needsSignIn { Task { await m.connectCloud(signInUrl: h.signInUrl) } }
        else { Task { await app.cloud.connect() } }
    }
}
