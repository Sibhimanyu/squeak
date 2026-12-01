import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md 8.10 sheets, docs/spec.md "People and remote", mocks 2026-11-26/pond-dashboard (invite-sheet, people-sheet).
// Two sheets over the Pond's Dashboard: Invite (email tokens, a role, Send) and People (members, then invitations). What
// they say and offer is decided in SqueakMacCore (`InviteSheetPlan`, `PeopleSheetPlan`); this only draws it. Actions that wait
// on the cloud say so in place (Inviting…, Withdrawing…) and a failure stays there with Try again.

extension View {
    /// Presents `PondsModel.sheet` over this view.
    func pondSheets() -> some View { modifier(PondSheetsModifier()) }
}

private struct PondSheetsModifier: ViewModifier {
    @Environment(PondsModel.self) private var pondsModel

    func body(content: Content) -> some View {
        @Bindable var ponds = pondsModel
        content.sheet(item: $ponds.sheet) { sheet in
            switch sheet {
            case .invite(let pondId):
                let people = pondsModel.people[pondId]
                InvitePondSheet(pondId: pondId, used: people?.used ?? pondsModel.details[pondId]?.members.count ?? 1, cap: people?.cap ?? 10)
            case .people(let pondId): PeopleSheet(pondId: pondId)
            case .askOwner(let pondId): AskOwnerSheet(pondId: pondId)
            }
        }
    }
}

// MARK: Ask the Owner (13.4a, mock ask-the-owner 1b)

struct AskOwnerSheet: View {
    let pondId: String
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    /// One key per sheet: a retry of the same ask is the same request.
    @State private var key = UUID().uuidString.lowercased()
    @State private var sending = false
    @Environment(PondsModel.self) private var ponds
    private var owner: String { AskOwner.firstName(ponds.ponds.first { $0.id == pondId }?.ownerName) }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.l) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: "Ask \(owner) to start a Duck").font(Typo.title).foregroundStyle(Theme.ink)
                Text(verbatim: "\(owner) will see this in Needs you and get a notification.").font(Typo.footnote).foregroundStyle(Theme.muted)
            }
            VStack(alignment: .leading, spacing: Space.s) {
                Text("Message \u{00B7} optional").font(Typo.footnote).foregroundStyle(Theme.muted)
                TextField("Start a Duck to fix the login page", text: $text, axis: .vertical).textFieldStyle(.plain).font(Typo.body)
                    .lineLimit(3...6).padding(10).frame(minHeight: 70, alignment: .topLeading)
                    .background(Theme.bg, in: RoundedRectangle(cornerRadius: Radius.control))
                    .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.lineStrong))
            }
            if let note = ponds.note {
                Text(verbatim: note).font(Typo.footnote).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            HStack(spacing: Space.s) {
                Spacer(minLength: 0)
                Button("Cancel") { dismiss() }.buttonStyle(SecondaryButtonStyle()).keyboardShortcut(.cancelAction)
                Button { send() } label: { Text(verbatim: "Ask \(owner)").lineLimit(1).fixedSize() }
                    .buttonStyle(PondPrimaryButtonStyle()).disabled(sending).keyboardShortcut(.defaultAction)
            }
        }
        .padding(Space.xl).frame(width: 460).background(Theme.surface)
        .onAppear { ponds.note = nil }
    }

    private func send() {
        sending = true
        // Left empty, the request still says what it is for: the daemon words it from the action.
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            let ok = await ponds.askOwner(pond: pondId, action: .startDuck, text: words.isEmpty ? "Start a Duck" : words, key: key)
            sending = false
            if ok { dismiss() }
        }
    }
}

// MARK: Invite

struct InvitePondSheet: View {
    let pondId: String
    @Environment(\.dismiss) private var dismiss
    @State private var plan: InviteSheetPlan
    @State private var rows = InviteSheetRows()
    @State private var draft = ""
    @FocusState private var fieldFocused: Bool
    @Environment(PondsModel.self) private var ponds
    private var pondName: String { ponds.ponds.first { $0.id == pondId }?.name ?? "the pond" }
    private var key: String { "invite:\(pondId)" }
    private var sending: Bool { ponds.actions.isPending(key) }

    init(pondId: String, used: Int, cap: Int) {
        self.pondId = pondId
        _plan = State(initialValue: InviteSheetPlan(used: used, cap: cap))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.l) {
            header
            VStack(alignment: .leading, spacing: Space.s) {
                Text("Email addresses").font(Typo.footnote).foregroundStyle(Theme.muted)
                if rows.locked { rowsField } else { field }
                if !rows.locked, let line = plan.problemLine {
                    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                        Lucide(.triangleAlert, size: 12, color: Theme.negative)
                        Text(verbatim: line).font(Typo.footnote).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                }
                if let failed = ponds.actions.failure(key) {
                    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                        Text(verbatim: failed).font(Typo.footnote).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                        Button(PondActionWords.tryAgain) { send() }.buttonStyle(SecondaryButtonStyle())
                    }
                }
            }
            VStack(alignment: .leading, spacing: Space.s) {
                Text("Role").font(Typo.footnote).foregroundStyle(Theme.muted)
                HStack(spacing: Space.m) { ForEach(InviteSheetPlan.roles, id: \.self) { roleCard($0) } }
                    .disabled(rows.locked)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityElement(children: .contain).accessibilityLabel("They can")
            }
            Divider().overlay(Theme.line)
            footer
        }
        .padding(Space.xl).frame(width: 520).background(Theme.surface)
        .onAppear { ponds.note = nil; fieldFocused = true }
        .task { await ponds.loadPeople(pondId) }
        .onChange(of: ponds.people[pondId]) { _, people in
            if let people { plan.setPlaces(used: people.used, cap: people.cap) }
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: Space.m) {
            PondTile(name: pondName, pondId: pondId, projectId: ponds.directory?.pond(pondId: pondId)?.projectId, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: InviteSheetPlan.headline(pond: pondName)).font(Typo.title).foregroundStyle(Theme.ink)
                Text(verbatim: InviteSheetPlan.subtitle).font(Typo.footnote).foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if let note = ponds.ponds.first(where: { $0.id == pondId }).flatMap({ InviteSheetPlan.note(for: $0.sharingState) }) {
                    Text(verbatim: note).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    /// Invite pressed: the field is read-only and each address says where it stands.
    private var rowsField: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            ForEach(rows.rows) { row in
                HStack(alignment: .firstTextBaseline, spacing: Space.m) {
                    Text(verbatim: row.address).font(Typo.body).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: Space.s)
                    Text(verbatim: row.text).font(Typo.footnote).foregroundStyle(row.failed ? Theme.negative : Theme.muted)
                        .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(row.address), \(row.text)")
            }
        }
        .padding(Space.m).frame(maxWidth: .infinity, minHeight: 72, alignment: .topLeading)
        .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).stroke(Theme.line))
    }

    private var field: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            if !plan.tokens.isEmpty {
                FlowChips(items: plan.tokens.map(\.address)) { address in
                    let token = plan.tokens.first { $0.address == address }
                    let bad = token.map { !$0.valid || $0.refusal != nil } ?? false
                    HStack(spacing: Space.xs) {
                        Text(verbatim: address).font(Typo.footnote).foregroundStyle(Theme.ink).lineLimit(1)
                        Button { plan.remove(address) } label: { Lucide(.x, size: 10, color: Theme.muted) }
                            .buttonStyle(.squeakPlain).accessibilityLabel("Remove \(address)")
                    }
                    .padding(.horizontal, Space.s).padding(.vertical, 3)
                    .background(PondColour.tint(pondId), in: Capsule())
                    .overlay(Capsule().strokeBorder(bad ? Theme.negative : Color.clear, lineWidth: 1))
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel(bad ? "\(address), can\u{2019}t be invited" : address)
                }
            }
            TextField(plan.tokens.isEmpty ? InviteSheetPlan.firstPlaceholder : InviteSheetPlan.placeholder, text: $draft)
                .textFieldStyle(.plain).font(Typo.body).foregroundStyle(Theme.ink)
                .focused($fieldFocused)
                .onChange(of: draft) { _, text in
                    // A separator (comma, space, return) or a paste turns what is typed into tokens.
                    if text.rangeOfCharacter(from: InviteSheetPlan.separators) != nil { commit() }
                }
                .onSubmit { commit(); if plan.canSend { send() } }
                .accessibilityLabel("Email addresses")
        }
        .padding(Space.m).frame(maxWidth: .infinity, minHeight: 72, alignment: .topLeading)
        .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).stroke(Theme.line))
    }

    private func roleCard(_ r: PondRole) -> some View {
        let on = plan.role == r
        return Button { withAnimation(Motion.quick) { plan.role = r } } label: {
            VStack(alignment: .leading, spacing: Space.xs) {
                HStack {
                    Text(verbatim: r.word).font(Typo.heading).foregroundStyle(Theme.ink)
                    Spacer()
                    if on { Lucide(.check, size: 14, color: Theme.ink) }
                }
                Text(verbatim: InviteSheetPlan.roleBlurb(r)).font(Typo.footnote).foregroundStyle(Theme.muted)
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
            }
            .padding(Space.m).frame(maxWidth: .infinity, alignment: .topLeading)
            .background(on ? PondColour.tint(pondId) : Theme.selected, in: RoundedRectangle(cornerRadius: Radius.card))
            .overlay(RoundedRectangle(cornerRadius: Radius.card).stroke(on ? PondColour.accent : Theme.line, lineWidth: on ? 2 : 1))
            .contentShape(RoundedRectangle(cornerRadius: Radius.card))
        }
        .buttonStyle(.squeakPlain)
        .accessibilityLabel("\(r.word). \(InviteSheetPlan.roleBlurb(r))")
        .accessibilityAddTraits(on ? [.isSelected, .isButton] : .isButton)
    }

    private var footer: some View {
        HStack {
            VStack(alignment: .leading, spacing: Space.xs) {
                Text(verbatim: plan.placesLine).font(Typo.footnote).foregroundStyle(Theme.muted)
                PoweredByFlotilla()
            }
            Spacer()
            if rows.showsDone {
                Button("Done") { dismiss() }.buttonStyle(PondPrimaryButtonStyle()).keyboardShortcut(.defaultAction)
            } else {
                Button("Cancel") { dismiss() }.buttonStyle(SecondaryButtonStyle()).keyboardShortcut(.cancelAction)
                Button(sending ? PondActionWords.pending(.invite, who: nil) : plan.sendTitle) { send() }
                    .buttonStyle(PondPrimaryButtonStyle()).keyboardShortcut(.defaultAction)
                    .disabled(sending || rows.locked || !(plan.canSend || (draftIsAddress && !plan.tokens.contains { $0.refusal != nil })))
            }
        }
    }

    private var draftIsAddress: Bool { EmailAddress.isValid(draft) }

    private func commit() {
        guard !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { draft = ""; return }
        plan.add(draft)
        draft = ""
    }

    private func send() {
        commit()
        guard plan.canSend, !sending, !rows.locked else { return }
        let emails = plan.sendable, role = plan.role
        rows.begin(emails)
        Task {
            guard let results = await ponds.sendInvites(pond: pondId, emails: emails, role: role) else { rows.fail(); return }
            withAnimation(Motion.standard) { rows.finish(results) }
        }
    }
}

// MARK: People

struct PeopleSheet: View {
    let pondId: String
    @Environment(\.dismiss) private var dismiss
    @State private var removing: PeopleSheetPlan.MemberRow?
    @Environment(PondsModel.self) private var ponds
    private var pond: PondSummary? { ponds.ponds.first { $0.id == pondId } }
    private var pondName: String { pond?.name ?? "the pond" }
    private func plan(_ people: PondPeople, now: Date) -> PeopleSheetPlan {
        let detail = ponds.details[pondId]
        let policies = Dictionary((detail?.members ?? []).compactMap { m in m.policy.map { (m.id, $0) } }, uniquingKeysWith: { a, _ in a })
        return PeopleSheetPlan.make(people, now: now, can: detail?.can, policies: policies)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.l) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: PeopleSheetPlan.title(pond: pondName)).font(Typo.title).foregroundStyle(Theme.ink)
                    if let people = ponds.people[pondId] {
                        Text(verbatim: plan(people, now: Date()).subtitle).font(Typo.footnote).foregroundStyle(Theme.muted)
                    }
                }
                Spacer()
                Button { dismiss() } label: { Lucide(.x, size: 14, color: Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle()) }
                    .buttonStyle(.squeakPlain).keyboardShortcut(.cancelAction).accessibilityLabel("Close")
            }
            if let people = ponds.people[pondId] {
                TimelineView(.periodic(from: .now, by: 30)) { ctx in
                    content(plan(people, now: ctx.date))
                }
            } else {
                Text("Reading the people\u{2026}").font(Typo.footnote).foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, minHeight: 80)
            }
        }
        .padding(Space.xl).frame(width: 580).background(Theme.surface)
        .onAppear { ponds.note = nil }
        .task { await ponds.loadPeople(pondId) }
        .confirmationDialog(
            "Remove \(removing?.name ?? "this person") from \(pondName)?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible
        ) {
            Button("Remove", role: .destructive) {
                if let m = removing { Task { await ponds.removeMember(pond: pondId, member: m.id) } }
                removing = nil
            }
            Button("Cancel", role: .cancel) { removing = nil }
        } message: {
            Text("The pond\u{2019}s key changes, so they can\u{2019}t read anything new. Their own Mac keeps what it already has.")
        }
    }

    private var canWrite: Bool { ponds.freshness(pond).canWrite }

    private func content(_ plan: PeopleSheetPlan) -> some View {
        VStack(alignment: .leading, spacing: Space.l) {
            section("Members") { ForEach(plan.members) { memberRow($0) } }
            if !plan.invites.isEmpty { section("Invitations") { ForEach(plan.invites) { inviteRow($0) } } }
            if let note = ponds.note { Text(verbatim: note).font(Typo.footnote).foregroundStyle(Theme.negative).textSelection(.enabled) }
            if !canWrite, let why = ponds.freshness(pond).writesDisabledReason {
                Text(verbatim: why).font(Typo.footnote).foregroundStyle(Theme.muted)
            }
            if plan.canInvite || !plan.invites.isEmpty {
                Divider().overlay(Theme.line)
                HStack {
                    if !plan.invites.isEmpty { Text(verbatim: PeopleSheetPlan.finishedFootnote).font(Typo.footnote).foregroundStyle(Theme.muted) }
                    Spacer()
                    if plan.canInvite {
                        Button { ponds.startInvite(pondId: pondId, account: AppModel.shared.account) } label: { Label("Invite", systemImage: "envelope") }
                            .buttonStyle(PondPrimaryButtonStyle()).disabled(!canWrite)
                    }
                }
            }
        }
    }

    private func section<C: View>(_ title: String, @ViewBuilder _ rows: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: title).font(Typo.footnote).foregroundStyle(Theme.muted).padding(.bottom, Space.s)
            Divider().overlay(Theme.line)
            rows()
        }
    }

    // MARK: Members

    private func memberRow(_ m: PeopleSheetPlan.MemberRow) -> some View {
        let removeKey = "remove:\(pondId):\(m.id)"
        let removingNow = ponds.actions.isPending(removeKey)
        let changing = ponds.isBusy("role:\(pondId):\(m.id)")
        return VStack(alignment: .leading, spacing: Space.xs) {
            HStack(spacing: Space.m) {
                FlockAvatar(member: FlockMember(id: m.id, name: m.name, you: m.you), online: false, size: 36)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 4) {
                        Text(verbatim: m.name).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1)
                        if m.you { Text("(you)").font(Typo.label).foregroundStyle(Theme.muted) }
                    }
                    Text(verbatim: m.email).font(Typo.footnote).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    if let custom = m.customLine { Text(verbatim: custom).font(Typo.footnote).foregroundStyle(Theme.muted).lineLimit(2) }
                }
                Spacer(minLength: Space.s)
                if let seen = m.seen { Text(verbatim: seen).font(Typo.footnote).foregroundStyle(Theme.muted) }
                roleControl(m).frame(width: 96, alignment: .leading)
                if m.menu?.offersPolicy == true {
                    SqueakMenu { PondPersonPolicyItems(pondId: pondId, member: m.id, policy: m.policy) } label: {
                        Lucide(.ellipsis, size: 14, color: Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle())
                    }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(!canWrite).accessibilityLabel("Duck access for \(m.name)")
                }
                Group {
                    if m.canRemove {
                        Button(removingNow ? "Removing\u{2026}" : "Remove") { removing = m }
                            .buttonStyle(.squeakPlain).font(Typo.label).foregroundStyle(Theme.negative)
                            .disabled(removingNow || changing || !canWrite)
                    } else { Color.clear }
                }
                .frame(width: 76, alignment: .trailing)
            }
            if let failed = ponds.actions.failure(removeKey) {
                HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                    Text(verbatim: failed).font(Typo.footnote).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                    Button(PondActionWords.tryAgain) { Task { await ponds.retry(action: removeKey, pond: pondId) } }.buttonStyle(SecondaryButtonStyle())
                }
            }
        }
        .padding(.vertical, Space.s)
        .opacity(removingNow ? 0.6 : 1)
        .overlay(alignment: .bottom) { Divider().overlay(Theme.line) }
    }

    @ViewBuilder private func roleControl(_ m: PeopleSheetPlan.MemberRow) -> some View {
        if m.roleChoices.isEmpty {
            Text(verbatim: m.role.word).font(Typo.label).foregroundStyle(Theme.muted)
        } else {
            SqueakPicker("Role", selection: Binding(get: { m.role }, set: { new in Task { await ponds.setRole(pond: pondId, member: m.id, role: new) } })) {
                SqueakOptions(m.roleChoices) { SqueakChoice(title: $0.word, value: $0) }
            }
            .labelsHidden().pickerStyle(.menu).fixedSize().disabled(!canWrite).accessibilityLabel("Role for \(m.name)")
        }
    }

    // MARK: Invitations

    private func actionKey(_ a: PeopleSheetPlan.InviteAction, _ id: String) -> String {
        "\(a == .resend ? "resend" : a == .withdraw ? "withdraw" : "again"):\(pondId):\(id)"
    }

    private func inviteRow(_ r: PeopleSheetPlan.InviteRow) -> some View {
        let keys = r.actions.map { actionKey($0, r.id) }
        let working = keys.first { ponds.actions.isPending($0) }
        let failedKey = keys.first { ponds.actions.offersTryAgain($0) }
        return VStack(alignment: .leading, spacing: Space.xs) {
            HStack(spacing: Space.m) {
                Image(systemName: "envelope").font(.system(size: 13)).foregroundStyle(Theme.muted).frame(width: 36, height: 36)
                    .overlay(Circle().strokeBorder(Theme.lineStrong, lineWidth: 1.5))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: r.title).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    if let sub = r.subtitle { Text(verbatim: sub).font(Typo.footnote).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle) }
                    if r.emailFailed, working == nil {
                        HStack(spacing: 0) {
                            Text(verbatim: PeopleSheetPlan.emailFailedText + " \u{00B7} ").font(Typo.footnote).foregroundStyle(Theme.negative)
                            Button("Resend") { run(.resend, r) }.buttonStyle(.squeakPlain).font(Typo.footnote).foregroundStyle(Theme.ink)
                                .disabled(!canWrite)
                        }
                    } else {
                        Text(verbatim: working.flatMap { ponds.actions.line($0) } ?? r.line).font(Typo.footnote).foregroundStyle(Theme.muted)
                    }
                }
                Spacer(minLength: Space.s)
                ForEach(r.emailFailed ? r.actions.filter { $0 != .resend } : r.actions, id: \.self) { action in
                    switch action {
                    case .resend: Button("Resend") { run(action, r) }.buttonStyle(SecondaryButtonStyle())
                    case .withdraw: Button("Withdraw") { run(action, r) }.buttonStyle(.squeakPlain).font(Typo.label).foregroundStyle(Theme.negative)
                    case .inviteAgain: Button("Invite again") { run(action, r) }.buttonStyle(SecondaryButtonStyle())
                    }
                }
                .disabled(working != nil || !canWrite)
            }
            if let failedKey, let failed = ponds.actions.failure(failedKey) {
                HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                    Text(verbatim: failed).font(Typo.footnote).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                    Button(PondActionWords.tryAgain) { Task { await ponds.retry(action: failedKey, pond: pondId) } }.buttonStyle(SecondaryButtonStyle())
                }
            }
        }
        .padding(.vertical, Space.s)
        .overlay(alignment: .bottom) { Divider().overlay(Theme.line) }
        .accessibilityElement(children: .contain)
    }

    private func run(_ action: PeopleSheetPlan.InviteAction, _ row: PeopleSheetPlan.InviteRow) {
        guard let record = ponds.people[pondId]?.invites.first(where: { $0.id == row.id }) else { return }
        Task { await ponds.inviteAction(action, pond: pondId, invite: record) }
    }
}
