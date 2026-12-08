import AppKit
import SqueakMacCore
import SwiftUI

/// Settings › Extensions › Zoho Cliq: the setup, one task per screen. "Step N of 9", a thin bar, one title, a sentence
/// or two, one primary button, Back. The daemon decides the step, every tick and every sentence of trouble; this only
/// draws and sends the person's taps. Polls the daemon every 3 s while the pane is on screen.
struct CliqWizardSettings: View {
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    @State private var copies = CopyButtons()
    @State private var confirmDisconnect = false
    @State private var opened: Set<String> = []
    @State private var hostPick: String?
    @State private var uniqueDraft: String?
    @State private var token = ""
    @State private var notMe = false
    private var m: CliqWizardModel { app.channels.cliqWizard }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if m.outdated {
                Text("Update Squeak's service to set up Zoho Cliq from here.")
                    .font(.callout).foregroundStyle(.secondary).padding(20)
            } else if let view = m.view {
                sheet(view)
            } else {
                ProgressView().controlSize(.small).padding(20)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task {
            // `.task` is cancelled when the pane leaves the screen, so the poll runs only while it is visible.
            if app.channels.demo { return }
            while !Task.isCancelled {
                await m.load()
                try? await Task.sleep(for: .seconds(3))
            }
        }
        .confirmationDialog("Disconnect Cliq?", isPresented: $confirmDisconnect) {
            Button("Disconnect", role: .destructive) { Task { await m.disconnect() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Squeak forgets your bot's webhook and who you are in Cliq, and stops mirroring Ponds. You can run the setup again any time.")
        }
    }

    // MARK: The sheet

    private func sheet(_ view: CliqWizardView) -> some View {
        let position = m.position
        return VStack(spacing: 0) {
            top(view, position)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    content(view, position)
                    if let busy = view.busy {
                        HStack(spacing: 8) { ProgressView().controlSize(.small); Text(busy).font(.callout).foregroundStyle(Theme.muted) }
                    }
                    if let error = view.error, position.step != "token" { errorRow(error) }
                    if let notice = m.notice { errorRow(notice) }
                }
                .padding(.horizontal, 40).padding(.top, 28).padding(.bottom, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Hairline()
            foot(view, position)
        }
        .frame(maxWidth: 640).frame(height: 520)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.panel))
        .overlay { RoundedRectangle(cornerRadius: Radius.panel).strokeBorder(Theme.line) }
        .clipShape(RoundedRectangle(cornerRadius: Radius.panel))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Connect Zoho Cliq")
    }

    private func top(_ view: CliqWizardView, _ position: CliqWizardPosition) -> some View {
        VStack(spacing: 10) {
            HStack {
                Text(CliqWizardPage.stepLabel(position, in: view)).font(Typo.footnote).monospacedDigit().foregroundStyle(Theme.muted)
                Spacer()
                Button("Cancel") { app.openSettingsInPlace(.addons) }.buttonStyle(.squeakPlain).font(Typo.footnote).foregroundStyle(Theme.muted)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.selectedStrong)
                    Capsule().fill(Theme.muted).frame(width: geo.size.width * CliqWizardPage.progress(position, in: view))
                }
            }
            .frame(height: 3).animation(Motion.quick, value: CliqWizardPage.progress(position, in: view))
            .accessibilityHidden(true)
        }
        .padding(.horizontal, 28).padding(.top, 16)
    }

    private func foot(_ view: CliqWizardView, _ position: CliqWizardPosition) -> some View {
        HStack {
            if position.step == "welcome" {
                Text("About 10 minutes").font(Typo.meta).foregroundStyle(Theme.subtle)
            } else if CliqWizardPage.previous(position, in: view) != nil {
                Button { m.back() } label: {
                    HStack(spacing: 4) { Image(systemName: "chevron.left").font(.system(size: 10, weight: .semibold)); Text("Back") }
                }
                .buttonStyle(.squeakPlain).font(Typo.body).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 8)
            primary(view, position)
        }
        .padding(.horizontal, 28).padding(.vertical, 14).frame(minHeight: 62)
    }

    // MARK: Primary button

    @ViewBuilder
    private func primary(_ view: CliqWizardView, _ position: CliqWizardPosition) -> some View {
        switch position.step {
        case "welcome": primaryButton("Start") { await m.start() }
        case "cliq": primaryButton("Continue") { await m.setHost(hostPick ?? view.cliqHost) }
        case "bot":
            primaryButton("Continue", enabled: CliqWizardPage.validUniqueName(uniqueDraft ?? view.bot.uniqueName)) {
                await m.makeBot(uniqueName: uniqueDraft ?? view.bot.uniqueName)
            }
        case "botSettings": primaryButton("I've ticked them") { await m.botSettingsDone() }
        case "token": plainContinue(enabled: CliqWizardPage.canContinue(position, in: view))
        case "connection":
            // Verified: just go on. Not yet (or not checkable yet): go on and the daemon checks later.
            if view.connection.verified { plainContinue(enabled: true) } else { primaryButton("Continue") { await m.connectionLater() } }
        case "code": plainContinue(enabled: CliqWizardPage.canContinue(position, in: view))
        case "you":
            if view.owner != nil { plainContinue(enabled: true) }
        default: Button("Finish") { app.openSettingsInPlace(.addons) }.buttonStyle(PrimaryButtonStyle())
        }
    }

    private func primaryButton(_ title: String, enabled: Bool = true, _ action: @escaping () async -> Bool) -> some View {
        Button(title) { Task { await m.proceed(action) } }
            .buttonStyle(PrimaryButtonStyle()).disabled(!enabled || m.working)
    }

    private func plainContinue(enabled: Bool) -> some View {
        Button("Continue") { m.advance() }.buttonStyle(PrimaryButtonStyle()).disabled(!enabled || m.working)
    }

    // MARK: Screens

    @ViewBuilder
    private func content(_ view: CliqWizardView, _ position: CliqWizardPosition) -> some View {
        switch position.step {
        case "welcome": welcome()
        case "cliq": cliq(view)
        case "bot": bot(view)
        case "botSettings": botSettings(view)
        case "token": tokenScreen(view)
        case "connection": connection(view)
        case "code": handlers(view, position)
        case "you": you(view)
        default: done(view)
        }
    }

    private func welcome() -> some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 20) {
                DuckMark(width: 72)
                VStack(alignment: .leading, spacing: 6) {
                    title("Bring your Ponds into Zoho Cliq")
                    Text("Setup is a few short steps, one at a time.").font(Typo.body).foregroundStyle(Theme.muted)
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                fact("A Pond's Room, mirrored into a Cliq channel")
                fact("Ducks post under their own names")
                fact("Your replies in Cliq come back to the Room")
            }
        }
    }

    private func fact(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Circle().fill(Theme.subtle).frame(width: 4, height: 4).accessibilityHidden(true)
            Text(text).font(Typo.body).foregroundStyle(Theme.ink)
        }
    }

    private func cliq(_ view: CliqWizardView) -> some View {
        let picked = hostPick ?? view.cliqHost
        return VStack(alignment: .leading, spacing: 16) {
            heading("Where is your Cliq?", "Pick the data centre your Zoho account lives in.")
            VStack(alignment: .leading, spacing: 6) {
                label("Data centre")
                SqueakMenu {
                    ForEach(view.cliqHosts, id: \.self) { host in
                        Button { hostPick = host } label: { Text(verbatim: hostLine(host, picked: host == picked)) }
                    }
                } label: {
                    Text(verbatim: "\(picked)  —  \(CliqWizardPage.region(picked))").font(Typo.body).foregroundStyle(Theme.ink)
                }
                .menuStyle(.button).buttonStyle(SecondaryButtonStyle()).menuIndicator(.visible).fixedSize()
                .disabled(view.cliqHosts.isEmpty || m.working).accessibilityLabel("Your Cliq data centre")
                Text("Picked from your Zoho account.").font(Typo.meta).foregroundStyle(Theme.subtle)
            }
            disclosure("host", "Not sure which?") {
                Text("Open Cliq in your browser and look at the address. It ends the way one of these does, for example cliq.zoho.in.")
                    .font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func hostLine(_ host: String, picked: Bool) -> String {
        "\(picked ? "✓ " : "")\(host)  —  \(CliqWizardPage.region(host))"
    }

    private func bot(_ view: CliqWizardView) -> some View {
        let unique = uniqueDraft ?? view.bot.uniqueName
        return VStack(alignment: .leading, spacing: 16) {
            heading("Create the bot", "In Cliq, make a new bot with these two values.")
            VStack(alignment: .leading, spacing: 12) {
                copyField("bot.name", "Name", view.bot.name)
                copyField("bot.description", "Description", view.bot.description)
            }
            VStack(alignment: .leading, spacing: 6) {
                label("Bot's unique name")
                field {
                    TextField("", text: Binding(get: { unique }, set: { uniqueDraft = $0 }))
                        .textFieldStyle(.plain).font(Typo.code).autocorrectionDisabled()
                }
                if !CliqWizardPage.validUniqueName(unique) {
                    HStack(spacing: 10) {
                        Text("Use lowercase letters and digits only, up to 50.").font(Typo.body).foregroundStyle(Theme.negative)
                        Button("Use squeak") { uniqueDraft = "squeak" }.buttonStyle(SecondaryButtonStyle())
                    }
                }
            }
            HStack(spacing: 16) {
                openCliq(view.bot.openUrl, host: view.cliqHost)
                whereDisclosure("bot", ["Bots & Tools", "Bots", "Create Bot"],
                                "Create Bot is at the top right of the Bots page. Cliq shows the unique name after you save.")
            }
        }
    }

    private func botSettings(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            heading("Two settings on the bot", "Open the bot in Cliq and tick these two. Then come back.")
            VStack(alignment: .leading, spacing: 2) {
                Text("Bot settings, a sketch").font(Typo.meta).foregroundStyle(Theme.subtle).padding(.bottom, 6)
                sketchRow(dim: 0.6, width: 0.6)
                ForEach(Array(view.bot.settings.enumerated()), id: \.offset) { _, line in sketchTick(line) }
                sketchRow(dim: 0.6, width: 0.45)
            }
            .padding(.horizontal, 16).padding(.vertical, 14).frame(maxWidth: 380, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
            .overlay { RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line) }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Tick: \(view.bot.settings.joined(separator: ", "))")
            HStack(spacing: 16) {
                openCliq(view.bot.openUrl, host: view.cliqHost)
                whereDisclosure("botSettings", ["Bots & Tools", "Bots", "Squeak", "Edit"],
                                "Both boxes are in the bot's settings. Save the bot after ticking.")
            }
        }
    }

    private func sketchRow(dim: Double, width: CGFloat) -> some View {
        HStack(spacing: 10) {
            RoundedRectangle(cornerRadius: 4).strokeBorder(Theme.subtle, lineWidth: 1.5).frame(width: 16, height: 16)
            GeometryReader { geo in Capsule().fill(Theme.selectedStrong).frame(width: geo.size.width * width, height: 6).frame(maxHeight: .infinity) }
                .frame(height: 16)
        }
        .padding(.horizontal, 8).padding(.vertical, 7).opacity(dim).accessibilityHidden(true)
    }

    private func sketchTick(_ text: String) -> some View {
        HStack(spacing: 10) {
            RoundedRectangle(cornerRadius: 4).fill(Theme.ink).frame(width: 16, height: 16)
                .overlay { Image(systemName: "checkmark").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.surfaceRaised) }
            Text(text).font(Typo.body).foregroundStyle(Theme.ink)
        }
        .padding(.horizontal, 8).padding(.vertical, 7)
        .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay { RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.lineStrong) }
    }

    private func tokenScreen(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            heading("Paste the webhook token", "Cliq made a token for your bot. Paste it here and Squeak will check it.")
            VStack(alignment: .leading, spacing: 6) {
                label("Webhook token")
                field {
                    SecureField(view.key.tokenSaved ? "Paste a new token to replace it" : "Paste the token", text: $token)
                        .textFieldStyle(.plain).font(Typo.code).autocorrectionDisabled()
                        .onSubmit { saveToken() }
                    Button("Paste") { pasteToken() }.buttonStyle(SecondaryButtonStyle()).disabled(m.working)
                }
                tokenStatus(view)
            }
            whereDisclosure("token", ["Bots & Tools", "Bots", "Squeak", "Webhook Tokens", "Generate"],
                            "Press Generate and copy the token Cliq shows. It is only shown once.")
        }
    }

    @ViewBuilder
    private func tokenStatus(_ view: CliqWizardView) -> some View {
        if let error = view.error, !token.isEmpty {
            HStack(spacing: 10) {
                Text(error).font(Typo.body).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                Button("Clear and paste again") { token = "" }.buttonStyle(SecondaryButtonStyle())
            }
        } else if view.key.tokenSaved && token.isEmpty {
            statusRow(ok: true, wait: "", okText: "Token saved")
        } else if !token.isEmpty {
            Button("Check token") { saveToken() }.buttonStyle(SecondaryButtonStyle()).disabled(m.working)
        } else {
            Text("Squeak never logs the token.").font(Typo.meta).foregroundStyle(Theme.subtle)
        }
    }

    /// The token is read from the clipboard and sent in the request body only; it is never stored or logged here.
    private func pasteToken() {
        guard let pasted = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines), !pasted.isEmpty else { return }
        token = pasted
        saveToken()
    }

    private func saveToken() {
        let value = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        Task { if await m.saveToken(value) { token = "" } }
    }

    private func connection(_ view: CliqWizardView) -> some View {
        let c = view.key.connection
        return VStack(alignment: .leading, spacing: 16) {
            heading("Create a connection", "It lets Squeak post as your Ducks. Name it exactly as shown and add the scopes.")
            copyField("connection.name", "Connection name", c.name, mono: true)
            chip(icon: "list.bullet", title: "Scopes", detail: "\(c.scopes.count) permissions", key: "connection.scopes",
                 value: CliqWizardPage.scopesText(c.scopes), button: "Copy all")
            HStack(spacing: 16) {
                openCliq(c.openUrl, host: view.cliqHost)
                whereDisclosure("connection", ["Bots & Tools", "Connections", "Create", "Zoho Cliq"],
                                "Choose Create, paste the name, add the scopes, then Create and Connect and approve with your Zoho account.")
            }
            if view.connection.verified {
                statusRow(ok: true, wait: "", okText: "Connection found")
            } else if let error = view.connection.error {
                errorRow(error)
            } else if view.connection.waitingForCode {
                Text("We'll check this after the code is pasted.").font(Typo.body).foregroundStyle(Theme.muted)
            } else {
                statusRow(ok: false, wait: "Waiting for Cliq…", okText: "")
            }
        }
    }

    private func handlers(_ view: CliqWizardView, _ position: CliqWizardPosition) -> some View {
        Group {
            if let piece = CliqWizardPage.piece(at: position, in: view) {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(spacing: 6) {
                        ForEach(0..<view.pieces.count, id: \.self) { i in
                            Capsule().fill(i < position.piece ? Theme.muted : (i == position.piece ? Theme.ink : Theme.selectedStrong))
                                .frame(width: 28, height: 3)
                        }
                        Text("Piece \(position.piece + 1) of \(view.pieces.count)").font(Typo.footnote).monospacedDigit()
                            .foregroundStyle(Theme.muted).padding(.leading, 6)
                    }
                    .accessibilityElement(children: .combine)
                    heading(piece.title, piece.lede)
                    chip(icon: "chevron.left.forwardslash.chevron.right", title: "Handler code",
                         detail: CliqWizardPage.linesText(piece.lines), key: "piece.\(piece.id)", value: piece.code, button: "Copy")
                    disclosure("piece.\(piece.id)", "Show me where") {
                        VStack(alignment: .leading, spacing: 12) {
                            crumbs(piece.crumbs)
                            Text(piece.caption).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                            ForEach(piece.fields) { f in copyField("piece.\(piece.id).\(f.label)", f.label, f.value, mono: true) }
                        }
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        label("To tick this one")
                        Text(piece.tick).font(Typo.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                    }
                    statusRow(ok: piece.heard, wait: "Waiting for Cliq…", okText: piece.heardText)
                    if piece.id == "incoming", piece.heard { connectionNote(view) }
                }
            }
        }
    }

    /// The incoming handler is what lets Squeak ask Cliq about the connection, so it is verified here when it was not before.
    @ViewBuilder
    private func connectionNote(_ view: CliqWizardView) -> some View {
        if view.connection.verified {
            statusRow(ok: true, wait: "", okText: "Connection found")
        } else if let error = view.connection.error {
            HStack(spacing: 10) {
                Text(error).font(Typo.body).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                Button("Check again") { Task { await m.check() } }.buttonStyle(SecondaryButtonStyle()).disabled(m.working)
            }
        } else {
            statusRow(ok: false, wait: "Checking the connection…", okText: "")
        }
    }

    private func you(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            heading("Is this you?", "Squeak heard your hi from this Cliq account.")
            if let owner = view.owner {
                person(owner.name.isEmpty ? owner.email : owner.name, [owner.email])
                Text("Squeak only obeys messages from this account.").font(Typo.meta).foregroundStyle(Theme.subtle)
            } else if let heard = view.heardOwner {
                person(heard.name, [heard.email, heard.org])
                HStack(spacing: 10) {
                    Button("Yes, that's me") { Task { await m.proceed { await m.confirmOwner(true) } } }
                        .buttonStyle(PrimaryButtonStyle()).disabled(m.working)
                    Button("Not me") { Task { notMe = await m.confirmOwner(false) } }.buttonStyle(SecondaryButtonStyle()).disabled(m.working)
                }
                Text("Squeak will only obey messages from this account.").font(Typo.meta).foregroundStyle(Theme.subtle)
            } else {
                if notMe {
                    Text("Okay. Send the bot “hi” from the account you want to use.").font(Typo.body).foregroundStyle(Theme.muted)
                }
                statusRow(ok: false, wait: "Waiting for your hi…", okText: "")
            }
        }
    }

    private func person(_ name: String, _ details: [String]) -> some View {
        HStack(spacing: 14) {
            Text(CliqWizardPage.initials(name)).font(Typo.label).foregroundStyle(Theme.ink)
                .frame(width: 44, height: 44).background(Theme.selectedStrong, in: Circle()).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(Typo.heading).foregroundStyle(Theme.ink)
                ForEach(details.filter { !$0.isEmpty }, id: \.self) { Text($0).font(Typo.body).foregroundStyle(Theme.muted) }
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay { RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line) }
        .accessibilityElement(children: .combine)
    }

    private func done(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 16) {
                DuckMark(width: 56)
                VStack(alignment: .leading, spacing: 4) {
                    title("Cliq is connected")
                    Text("Everything below is live.").font(Typo.body).foregroundStyle(Theme.muted)
                }
            }
            VStack(spacing: 0) {
                ForEach(Array(view.status.enumerated()), id: \.element.id) { index, item in
                    VStack(spacing: 0) {
                        HStack(alignment: .top, spacing: 12) {
                            tick(item.ok).padding(.top, 1)
                            Text(item.label).font(Typo.body).foregroundStyle(Theme.muted).frame(width: 70, alignment: .leading)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.detail).font(Typo.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                                if !item.ok, let fix = item.fix {
                                    Text(fix).font(Typo.meta).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 14).padding(.vertical, 11).accessibilityElement(children: .combine)
                        if index < view.status.count - 1 { Hairline() }
                    }
                }
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
            .overlay { RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line) }
            HStack(spacing: 16) {
                railSketch
                Text("Bring a Pond into Cliq from the Cliq icon on any Pond's side rail.").font(Typo.body).foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 16) {
                Button("Check again") { Task { await m.check() } }.buttonStyle(.squeakPlain).disabled(m.working)
                Button("Run the setup again") { m.restart() }.buttonStyle(.squeakPlain)
                Spacer(minLength: 8)
                Button("Disconnect Cliq") { confirmDisconnect = true }.buttonStyle(.squeakPlain).foregroundStyle(Theme.negative).disabled(m.working)
            }
            .font(Typo.footnote).foregroundStyle(Theme.muted)
        }
    }

    private var railSketch: some View {
        VStack(spacing: 4) {
            ForEach(0..<4, id: \.self) { i in
                Image(systemName: i == 2 ? "bubble.left" : (i == 1 ? "list.bullet" : "square")).font(.system(size: 12))
                    .foregroundStyle(i == 2 ? Theme.ink : Theme.subtle)
                    .frame(width: 26, height: 26)
                    .background(i == 2 ? Theme.selectedStrong : Color.clear, in: RoundedRectangle(cornerRadius: 7))
            }
        }
        .padding(.vertical, 6).frame(width: 36)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
        .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line) }
        .accessibilityHidden(true)
    }

    // MARK: Pieces of a screen

    private func title(_ text: String) -> some View {
        Text(text).font(Typo.title).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
    }

    private func heading(_ text: String, _ lede: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            title(text)
            Text(lede).font(Typo.body).foregroundStyle(Theme.muted).frame(maxWidth: 460, alignment: .leading).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func label(_ text: String) -> some View {
        Text(text).font(Typo.footnote).foregroundStyle(Theme.muted)
    }

    private func field<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        HStack(spacing: 8) { content() }
            .padding(.leading, 12).padding(.trailing, 4).padding(.vertical, 3).frame(minHeight: 36)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.control))
            .overlay { RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line) }
    }

    private func copyField(_ key: String, _ name: String, _ value: String, mono: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            label(name)
            field {
                Text(verbatim: value).font(mono ? Typo.code : Typo.body).foregroundStyle(Theme.ink).textSelection(.enabled)
                    .lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
                copyButton(key, value, name: name)
            }
        }
    }

    /// "Handler code · 84 lines" with one Copy; the code itself is never drawn.
    private func chip(icon: String, title: String, detail: String, key: String, value: String, button: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon).font(.system(size: 13)).foregroundStyle(Theme.muted).accessibilityHidden(true)
            (Text(title).foregroundStyle(Theme.ink) + Text(verbatim: "  ·  \(detail)").foregroundStyle(Theme.muted)).font(Typo.body)
            Spacer(minLength: 8)
            copyButton(key, value, name: title, label: button)
        }
        .padding(.leading, 12).padding(.trailing, 6).padding(.vertical, 6)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay { RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line) }
    }

    private func copyButton(_ key: String, _ value: String, name: String, label: String = "Copy") -> some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { context in
            let text = copies.label(key, at: context.date)
            let copied = text != "Copy"
            Button(copied ? text : label) { copy(key, value) }
                .buttonStyle(SecondaryButtonStyle()).foregroundStyle(copied ? Theme.success : Theme.ink)
                .accessibilityLabel("\(label) \(name)")
        }
    }

    private func copy(_ key: String, _ value: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(value, forType: .string)
        copies.press(key)
    }

    private func tick(_ ok: Bool) -> some View {
        Group {
            if ok {
                Circle().fill(Theme.success).frame(width: 16, height: 16)
                    .overlay { Image(systemName: "checkmark").font(.system(size: 8, weight: .heavy)).foregroundStyle(Color.black.opacity(0.8)) }
            } else {
                Circle().fill(Theme.negative).frame(width: 8, height: 8).frame(width: 16, height: 16)
            }
        }
        .accessibilityHidden(true)
    }

    /// The quiet "Waiting for Cliq…" row that becomes a green check.
    private func statusRow(ok: Bool, wait: String, okText: String) -> some View {
        HStack(spacing: 10) {
            if ok { tick(true) } else { Circle().strokeBorder(Theme.subtle, lineWidth: 1.5).frame(width: 16, height: 16).accessibilityHidden(true) }
            Text(ok ? okText : wait).font(Typo.body).foregroundStyle(ok ? Theme.ink : Theme.muted)
        }
        .frame(minHeight: 22).animation(Motion.quick, value: ok)
        .accessibilityElement(children: .combine)
    }

    private func errorRow(_ text: String) -> some View {
        Label(text, systemImage: "exclamationmark.circle.fill").font(Typo.body).foregroundStyle(Theme.negative)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func openCliq(_ url: String, host: String) -> some View {
        let target = CliqWizardPage.link(url) ?? CliqWizardPage.link("https://\(host)")
        return Button { if let target { openURL(target) } } label: {
            HStack(spacing: 6) { Text("Open Cliq"); Image(systemName: "arrow.up.right").font(.system(size: 10, weight: .semibold)) }
        }
        .buttonStyle(SecondaryButtonStyle()).disabled(target == nil)
    }

    private func whereDisclosure(_ key: String, _ path: [String], _ caption: String) -> some View {
        disclosure(key, "Show me where") {
            VStack(alignment: .leading, spacing: 12) {
                crumbs(path)
                Text(caption).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func disclosure<C: View>(_ key: String, _ title: String, @ViewBuilder _ inner: () -> C) -> some View {
        let isOpen = opened.contains(key)
        return VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(Motion.quick) { if isOpen { opened.remove(key) } else { opened.insert(key) } }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).rotationEffect(.degrees(isOpen ? 90 : 0))
                    Text(title)
                }
            }
            .buttonStyle(.squeakPlain).font(Typo.body).foregroundStyle(Theme.muted)
            .accessibilityValue(isOpen ? "expanded" : "collapsed")
            if isOpen {
                inner().padding(14).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
                    .overlay { RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line) }
            }
        }
    }

    private func crumbs(_ path: [String]) -> some View {
        // One row when it fits; otherwise the path as one wrapping line.
        ViewThatFits(in: .horizontal) {
            crumbRow(path)
            Text(path.joined(separator: " › ")).font(Typo.footnote).fontWeight(.medium).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(path.joined(separator: ", then "))
    }

    private func crumbRow(_ path: [String]) -> some View {
        HStack(spacing: 6) {
            ForEach(Array(path.enumerated()), id: \.offset) { index, crumb in
                if index > 0 { Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).foregroundStyle(Theme.subtle) }
                Text(crumb).font(Typo.footnote).fontWeight(index == path.count - 1 ? .medium : .regular).foregroundStyle(Theme.ink)
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(index == path.count - 1 ? Theme.selectedStrong : Theme.selected, in: RoundedRectangle(cornerRadius: Radius.chip))
                    .overlay { RoundedRectangle(cornerRadius: Radius.chip).strokeBorder(Theme.line) }
            }
        }
    }
}
