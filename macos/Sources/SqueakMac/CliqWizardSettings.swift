import AppKit
import SqueakMacCore
import SwiftUI

/// Settings › Extensions › Zoho Cliq: one setup wizard. A step rail on the left, one step pane on the right. The
/// daemon decides the current step, every tick and every sentence of trouble; this only draws and sends the
/// person's taps. Polls the daemon every 3 s while the pane is on screen.
struct CliqWizardSettings: View {
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    @State private var copies = CopyButtons()
    @State private var confirmDisconnect = false
    @State private var showHow: String?
    private var m: CliqWizardModel { app.channels.cliqWizard }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if m.outdated {
                Text("Update Squeak's service to set up Zoho Cliq from here.")
                    .font(.callout).foregroundStyle(.secondary).padding(20)
            } else if let view = m.view {
                HStack(alignment: .top, spacing: 0) {
                    rail(view)
                    Rectangle().fill(Theme.line).frame(width: 1)
                    pane(view)
                }
            } else {
                ProgressView().controlSize(.small).padding(20)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface.opacity(0.82), in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.line) }
        .clipShape(RoundedRectangle(cornerRadius: 16))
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

    // MARK: Rail

    private func rail(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("Connect Zoho Cliq").font(Typo.heading).foregroundStyle(Theme.ink).padding(.horizontal, 8)
                .accessibilityAddTraits(.isHeader)
            Text("About 10 minutes, once.").font(Typo.meta).foregroundStyle(Theme.subtle)
                .padding(.horizontal, 8).padding(.bottom, 14)
            ForEach(Array(view.steps.enumerated()), id: \.element.id) { index, step in
                railRow(step, number: index + 1, selected: step.id == m.current)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 20).padding(.horizontal, 10)
        .frame(width: 214, alignment: .topLeading)
    }

    private func railRow(_ step: CliqWizardView.Step, number: Int, selected: Bool) -> some View {
        Button { m.show(step.id) } label: {
            HStack(spacing: 10) {
                ZStack {
                    Circle().fill(step.done ? Theme.success : Color.clear)
                    Circle().strokeBorder(step.done ? Theme.success : (selected ? Theme.duck : Theme.subtle), lineWidth: 1.5)
                    if step.done {
                        Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Color.black.opacity(0.8))
                    } else {
                        Text("\(number)").font(.system(size: 11)).foregroundStyle(selected ? Theme.ink : Theme.muted)
                    }
                }
                .frame(width: 22, height: 22)
                Text(step.title).font(.system(size: 13, weight: selected ? .medium : .regular))
                    .foregroundStyle(selected ? Theme.ink : Theme.muted).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8).padding(.vertical, 7)
            .background(selected ? Theme.selected : Color.clear, in: RoundedRectangle(cornerRadius: Radius.control))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .accessibilityLabel("\(step.title), step \(number)\(step.done ? ", done" : "")")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    // MARK: Pane

    private func pane(_ view: CliqWizardView) -> some View {
        let id = m.current
        return VStack(alignment: .leading, spacing: 14) {
            switch id {
            case "start": start(view)
            case "bot": bot(view)
            case "key": key(view)
            case "code": code(view)
            case "hi": hi(view)
            case "ponds": ponds(view)
            default: connected(view)
            }
            if let busy = view.busy {
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text(busy).font(.callout).foregroundStyle(.secondary) }
            }
            if let error = view.error {
                Label(error, systemImage: "exclamationmark.circle.fill").font(.callout).foregroundStyle(Theme.negative)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let notice = m.notice { Footnote(notice) }
        }
        .padding(.vertical, 24).padding(.horizontal, 28)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(Theme.bg.opacity(0.5))
    }

    private func header(_ title: String, _ lead: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(Typo.title).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
            Text(lead).font(.callout).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// Back and Next under every step: Next unlocks when the daemon says the step is done.
    private func footer(_ view: CliqWizardView, primary: (label: String, enabled: Bool, action: () -> Void)? = nil) -> some View {
        let id = m.current
        return HStack {
            if let prev = CliqWizardPage.previous(before: id, in: view) {
                Button("Back") { m.show(prev) }.buttonStyle(SecondaryButtonStyle())
            }
            Spacer(minLength: 8)
            if let primary {
                Button(primary.label, action: primary.action).buttonStyle(PrimaryButtonStyle()).disabled(!primary.enabled || m.working)
            } else if let next = CliqWizardPage.next(after: id, in: view) {
                Button(CliqWizardPage.nextLabel(for: id, in: view)) { m.show(next) }
                    .buttonStyle(PrimaryButtonStyle()).disabled(!CliqWizardPage.canAdvance(from: id, in: view))
            }
        }
        .padding(.top, 10)
    }

    private func box<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .padding(.horizontal, 16).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.sidebar.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line) }
    }

    private func row<T: View>(_ label: String, last: Bool = false, @ViewBuilder trailing: () -> T, value: () -> some View) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text(label).font(.callout).foregroundStyle(Theme.muted).frame(width: 120, alignment: .leading)
                value().frame(maxWidth: .infinity, alignment: .leading)
                trailing()
            }
            .padding(.vertical, 9)
            if !last { Hairline() }
        }
    }

    private func mono(_ s: String) -> some View {
        Text(verbatim: s).font(Typo.code).foregroundStyle(Theme.ink).textSelection(.enabled)
            .lineLimit(2).truncationMode(.middle)
    }

    private func plain(_ s: String) -> some View {
        Text(verbatim: s).font(.callout).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
    }

    private func copyButton(_ key: String, _ value: String, name: String, primary: Bool = false, label: String = "Copy") -> some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { context in
            let text = copies.label(key, at: context.date)
            let shown = text == "Copy" ? label : text
            Group {
                if primary {
                    Button(shown) { copy(key, value) }.buttonStyle(PrimaryButtonStyle())
                } else {
                    Button(shown) { copy(key, value) }.buttonStyle(SecondaryButtonStyle())
                }
            }
            .accessibilityLabel("\(label) \(name)")
        }
    }

    private func copy(_ key: String, _ value: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(value, forType: .string)
        copies.press(key)
    }

    /// The daemon's link when it sends one, else the Cliq home of the chosen data centre.
    private func openButton(_ title: String, _ url: String, host: String) -> some View {
        let target = CliqWizardPage.link(url) ?? CliqWizardPage.link("https://\(host)")
        return Button(title) { if let target { openURL(target) } }
            .buttonStyle(SecondaryButtonStyle()).disabled(target == nil)
    }

    // MARK: Start

    private func start(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            header("Squeak in Zoho Cliq", "Squeak will talk to you through your own bot in Cliq. You make the bot, Squeak writes its code. Nothing is shared with anyone else.")
            box {
                tickLine("Cards when a Duck needs you", "Answer from Cliq with a tap or a reply.")
                tickLine("A Pond's Room in a Cliq channel", "Your team chats with Ducks from Cliq. Optional.")
            }
            box {
                row("Your Cliq", last: true, trailing: {
                    SqueakMenu {
                        ForEach(view.cliqHosts, id: \.self) { host in
                            Button { Task { await m.setHost(host) } } label: {
                                Text(verbatim: host == view.cliqHost ? "✓ \(host)" : host)
                            }
                        }
                    } label: { Text("Change") }
                    .menuStyle(.button).buttonStyle(SecondaryButtonStyle()).menuIndicator(.hidden).fixedSize()
                    .disabled(view.cliqHosts.isEmpty || m.working).accessibilityLabel("Change your Cliq data centre")
                }, value: { mono(view.cliqHost) })
            }
            Footnote("Picked from your Zoho account. Change it if your company uses cliq.zoho.com or another region.")
            footer(view, primary: ("Start", true, {
                Task { await m.setHost(view.cliqHost); if m.view?.error == nil { m.show("bot") } }
            }))
        }
    }

    private func tickLine(_ title: String, _ note: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.success).padding(.top, 2).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Typo.label).foregroundStyle(Theme.ink)
                Text(note).font(.caption).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 8)
    }

    // MARK: Make the bot

    private func bot(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            header("Make the bot", "In Cliq, create a bot for Squeak. Copy each value below into the form.")
            box {
                row("Where", trailing: { openButton("Open Cliq", view.bot.openUrl, host: view.cliqHost) },
                    value: { plain("Cliq › Bots & Tools › Bots › Create Bot") })
                row("Name", trailing: { copyButton("bot.name", view.bot.name, name: "bot name") }, value: { mono(view.bot.name) })
                row("Unique name", trailing: { copyButton("bot.unique", view.bot.uniqueName, name: "unique name") }, value: { mono(view.bot.uniqueName) })
                row("Description", trailing: { copyButton("bot.description", view.bot.description, name: "description") },
                    value: { plain(view.bot.description) })
                row("Type", trailing: { EmptyView() }, value: { plain("Deluge") })
                row("Picture", last: true, trailing: {
                    Button("Save picture…") { saveLogo() }.buttonStyle(SecondaryButtonStyle())
                }, value: { plain("The Squeak duck") })
            }
            if let msg = app.channels.logoMessage { Footnote(msg) }
            if !view.bot.settings.isEmpty {
                box {
                    Text("After Save, open Edit Bot and tick:").font(Typo.label).padding(.top, 10).padding(.bottom, 4)
                    ForEach(Array(view.bot.settings.enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: "square").foregroundStyle(Theme.subtle).padding(.top, 2).accessibilityHidden(true)
                            plain(line)
                            Spacer(minLength: 0)
                        }
                        .padding(.vertical, 5)
                    }
                    Spacer().frame(height: 6)
                }
            }
            footer(view, primary: ("I made the bot", true, {
                Task { await m.makeBot(uniqueName: view.bot.uniqueName); if m.view?.error == nil { m.show("key") } }
            }))
        }
    }

    private func saveLogo() {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "squeak-bot-avatar.jpg"
        panel.allowedContentTypes = [.jpeg]
        panel.canCreateDirectories = true
        if panel.runModal() == .OK, let url = panel.url { app.channels.saveBotLogo(to: url) }
    }

    // MARK: Give Squeak a key

    private func key(_ view: CliqWizardView) -> some View {
        let connection = view.key.connection
        return VStack(alignment: .leading, spacing: 14) {
            header("Give Squeak a key", "Two things in Cliq let Squeak post for your bot. Make them, then paste the token here.")
            box {
                Text("1. A webhook token").font(Typo.label).padding(.top, 10).padding(.bottom, 2)
                row("Where", trailing: { openButton("Open Cliq", view.key.tokenUrl, host: view.cliqHost) },
                    value: { plain(view.key.tokenUrl.isEmpty ? "Cliq › Bots & Tools › Webhook Tokens › Generate" : view.key.tokenUrl) })
                row("Paste the token", last: true, trailing: {
                    Button(view.key.tokenSaved ? "Paste a new one" : "Paste") { pasteToken() }
                        .buttonStyle(SecondaryButtonStyle()).disabled(m.working)
                }, value: {
                    HStack(spacing: 6) {
                        if view.key.tokenSaved {
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.success).accessibilityHidden(true)
                            plain("Token saved")
                        } else {
                            plain("Copy the token in Cliq, then press Paste.")
                        }
                    }
                })
            }
            box {
                Text("2. A connection").font(Typo.label).padding(.top, 10).padding(.bottom, 2)
                row("Where", trailing: { openButton("Open Cliq", connection.openUrl, host: view.cliqHost) },
                    value: { plain("Cliq › Bots & Tools › Connections › Create › Zoho Cliq") })
                row("Name", trailing: { copyButton("key.name", connection.name, name: "connection name") }, value: { mono(connection.name) })
                row("Permissions", last: true, trailing: {
                    copyButton("key.scopes", CliqWizardPage.scopesText(connection.scopes), name: "all permissions", label: "Copy all")
                }, value: { plain("\(connection.scopes.count) scopes") })
            }
            Footnote("Then Create and Connect, and approve with your Zoho account.")
            footer(view)
        }
    }

    /// The token is read from the clipboard and sent in the request body only; it is never stored or logged here.
    private func pasteToken() {
        guard let token = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines), !token.isEmpty else { return }
        Task { await m.saveToken(token) }
    }

    // MARK: Paste Squeak's code

    private func code(_ view: CliqWizardView) -> some View {
        let firstUnheard = view.pieces.first { !$0.heard }?.id
        return VStack(alignment: .leading, spacing: 14) {
            header("Paste Squeak's code", "\(view.pieces.count) short pieces, in this order. Each ticks by itself once Cliq runs it.")
            box {
                ForEach(Array(view.pieces.enumerated()), id: \.element.id) { index, piece in
                    VStack(spacing: 0) {
                        HStack(spacing: 12) {
                            Text("\(index + 1)").font(.system(size: 12)).foregroundStyle(Theme.muted)
                                .frame(width: 26, height: 26).background(Theme.surface, in: Circle()).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(piece.title).font(Typo.label).foregroundStyle(Theme.ink)
                                Text(piece.where).font(.caption).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: 8)
                            if piece.heard {
                                Label("Working", systemImage: "checkmark").font(.caption).foregroundStyle(Theme.success)
                            } else if !CliqWizardPage.gates(piece) {
                                Text(CliqWizardPage.participationHint).font(.caption).foregroundStyle(Theme.subtle)
                                    .multilineTextAlignment(.trailing).frame(maxWidth: 150, alignment: .trailing)
                            } else {
                                Text("Not heard yet").font(.caption).foregroundStyle(Theme.subtle)
                            }
                            copyButton("piece.\(piece.id)", piece.code, name: piece.title, primary: piece.id == firstUnheard)
                        }
                        .padding(.vertical, 10)
                        if index < view.pieces.count - 1 { Hairline() }
                    }
                }
            }
            HStack(spacing: 8) {
                Circle().fill(Theme.success).frame(width: 8, height: 8).accessibilityHidden(true)
                Text("Squeak is checking your bot every few seconds.").font(.callout).foregroundStyle(Theme.muted)
                Spacer(minLength: 8)
                Button("Check now") { Task { await m.check() } }.buttonStyle(QuietButtonStyle()).disabled(m.working)
            }
            footer(view)
        }
    }

    // MARK: Say hi

    private func hi(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            header("Say hi", "Open your Squeak bot in Cliq and send it hi. Squeak learns who you are from it. No IDs to look up.")
            box {
                if let heard = view.heardOwner {
                    VStack(alignment: .leading, spacing: 12) {
                        person(heard.name, "\(heard.email)\(heard.org.isEmpty ? "" : " · \(heard.org)")")
                        Text("Squeak heard this message a moment ago. Only this person's messages will be obeyed.")
                            .font(.callout).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 8) {
                            Button("Yes, that's me") {
                                Task { await m.confirmOwner(true); if m.view?.error == nil { m.show("ponds") } }
                            }.buttonStyle(PrimaryButtonStyle()).disabled(m.working)
                            Button("Not me") { Task { await m.confirmOwner(false) } }.buttonStyle(SecondaryButtonStyle()).disabled(m.working)
                        }
                    }
                    .padding(.vertical, 12)
                } else if let owner = view.owner {
                    VStack(alignment: .leading, spacing: 8) {
                        person(owner.name.isEmpty ? owner.email : owner.name, owner.email)
                        Text("This is who Squeak obeys. Send hi again from another account to change it.")
                            .font(.callout).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 12)
                } else {
                    HStack(spacing: 8) {
                        Circle().fill(Theme.subtle).frame(width: 8, height: 8).accessibilityHidden(true)
                        Text("Waiting for your hi…").font(.callout).foregroundStyle(Theme.muted)
                    }
                    .padding(.vertical, 14)
                }
            }
            footer(view)
        }
    }

    private func person(_ name: String, _ detail: String) -> some View {
        HStack(spacing: 14) {
            Text(CliqWizardPage.initials(name)).font(Typo.label).foregroundStyle(Theme.ink)
                .frame(width: 44, height: 44).background(Theme.surfaceRaised, in: Circle()).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(Typo.label).foregroundStyle(Theme.ink)
                Text(detail).font(.caption).foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: Bring a Pond in

    private func ponds(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            header("Bring a Pond in", "Each Pond gets its own private Cliq channel. Its Room shows up there, Ducks and people both. You can skip this and do it later.")
            if view.ponds.isEmpty {
                Footnote("No Ponds yet.")
            } else {
                box {
                    ForEach(view.ponds) { pond in
                        VStack(spacing: 0) {
                            pondRow(pond)
                            if showHow == pond.pondId { how(pond) }
                            if pond.id != view.ponds.last?.id { Hairline() }
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 0) {
                footer(view)
                HStack {
                    Spacer()
                    Button("Skip for now") { Task { await m.skipPonds(); if m.view?.error == nil { m.show("connected") } } }
                        .buttonStyle(QuietButtonStyle()).disabled(m.working)
                }
            }
        }
    }

    private func pondRow(_ pond: CliqWizardView.Pond) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(pond.pondName).font(Typo.label).foregroundStyle(Theme.ink)
                if pond.linked, let channel = pond.channelName {
                    Text(verbatim: CliqWizardPage.needsBot(pond) ? "#\(channel) made · add the bot to finish" : "#\(channel)")
                        .font(.caption).foregroundStyle(Theme.muted)
                }
            }
            Spacer(minLength: 8)
            if pond.linked {
                if CliqWizardPage.needsBot(pond) {
                    Text("1 step left").font(.caption).foregroundStyle(Theme.muted)
                        .padding(.horizontal, 8).padding(.vertical, 2).background(Theme.surface, in: Capsule())
                    Button("How") { showHow = showHow == pond.pondId ? nil : pond.pondId }.buttonStyle(SecondaryButtonStyle())
                } else {
                    Label("In Cliq", systemImage: "checkmark").font(.caption).foregroundStyle(Theme.success)
                }
                Button("Unlink") { Task { await m.unlink(pond.pondId) } }.buttonStyle(QuietButtonStyle()).disabled(m.working)
            } else {
                Button("Make channel") { Task { await m.link(pond.pondId) } }.buttonStyle(PrimaryButtonStyle()).disabled(m.working)
            }
        }
        .padding(.vertical, 10)
    }

    private func how(_ pond: CliqWizardView.Pond) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("To finish #\(pond.channelName ?? pond.pondName) in Cliq").font(Typo.label)
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "square").foregroundStyle(Theme.subtle).padding(.top, 2).accessibilityHidden(true)
                plain("Open the Squeak bot's chat, click its name, Add to channel › #\(pond.channelName ?? pond.pondName)")
            }
            if let threads = pond.threadsOn {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: threads ? "checkmark.square.fill" : "square").foregroundStyle(threads ? Theme.success : Theme.subtle)
                        .padding(.top, 2).accessibilityHidden(true)
                    plain(threads ? "Threads turned on (Squeak did this)" : "Threads are off in this channel")
                }
            }
        }
        .padding(.bottom, 12)
    }

    // MARK: Connected

    private func connected(_ view: CliqWizardView) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            header("Cliq is connected", "Everything below is live. Squeak checks it for you; if something stops working, this page says what and how to fix it.")
            box {
                row("Bot", trailing: { EmptyView() }, value: { plain("\(view.bot.name) · \(view.cliqHost)") })
                row("You", last: view.ponds.isEmpty, trailing: { EmptyView() }, value: { plain(view.owner.map { $0.name.isEmpty ? $0.email : $0.name } ?? "Not set yet") })
                if !view.ponds.isEmpty {
                    row("Ponds in Cliq", last: true, trailing: { EmptyView() }, value: {
                        plain(view.ponds.filter(\.linked).map(\.pondName).joined(separator: ", ").nonEmptyOr("None yet"))
                    })
                }
            }
            if !view.status.isEmpty {
                box {
                    ForEach(view.status) { item in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 10) {
                                Circle().fill(item.ok ? Theme.success : Theme.negative).frame(width: 8, height: 8).accessibilityHidden(true)
                                Text(item.label).font(.callout).foregroundStyle(Theme.ink)
                                Spacer(minLength: 8)
                                Text(item.ok ? "Working" : "Needs attention").font(.caption)
                                    .foregroundStyle(item.ok ? Theme.success : Theme.negative)
                            }
                            if !item.ok, let fix = item.fix {
                                Text(fix).font(.caption).foregroundStyle(Theme.muted).padding(.leading, 18)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .padding(.vertical, 9)
                        .accessibilityElement(children: .combine)
                        if item.id != view.status.last?.id { Hairline() }
                    }
                }
            }
            HStack(spacing: 8) {
                Button("Disconnect Cliq") { confirmDisconnect = true }.buttonStyle(DestructiveButtonStyle()).disabled(m.working)
                Spacer(minLength: 8)
                Button("Check again") { Task { await m.check() } }.buttonStyle(QuietButtonStyle()).disabled(m.working)
                Button("Run the setup again") { m.show("start") }.buttonStyle(SecondaryButtonStyle())
            }
            .padding(.top, 10)
        }
    }
}

private extension String {
    func nonEmptyOr(_ fallback: String) -> String { isEmpty ? fallback : self }
}
