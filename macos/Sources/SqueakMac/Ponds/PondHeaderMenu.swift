import SqueakIcons
import SqueakMacCore
import SwiftUI

// The Pond's ⋯ menu (Dashboard header and Room bar). What it holds for a role is decided in `PondDashboardHeader.menu`
// (SqueakMacCore): the Owner gets Rename, Change icon, Invite, Put on GitHub, Pond settings, Memory, Hide and the daemon's end
// offer in red; a Member gets Pond settings, Memory, Hide and Leave Pond in red. This only draws the entries and runs them.

struct PondHeaderMenu: View {
    let key: String
    @Environment(AppModel.self) private var model
    @State private var ending: String?
    @State private var confirmGitPond = false
    @State private var gitPondBusy = false
    @State private var renaming = false
    @State private var newName = ""

    @Environment(PondsModel.self) private var ponds

    var body: some View {
        let pond = ponds.pond(key: key)
        let plan = ponds.dashboardHeader(key: key)
        let name = ponds.name(key: key)
        Menu {
            ForEach(plan.menu, id: \.item) { entry in
                if entry.dividerBefore { Divider() }
                Button(entry.title, role: entry.destructive ? .destructive : nil) { run(entry.item, pond: pond, name: name) }
                    .disabled(entry.disabledReason != nil || (entry.item == .putOnGitHub && gitPondBusy))
                    .help(entry.disabledReason ?? (entry.item == .putOnGitHub ? FirstPondJourney.gitPondHelp : ""))
            }
        } label: {
            Lucide(.ellipsis, size: 15, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help("More for this Pond").accessibilityLabel("More for this Pond")
        .endPondDialog($ending)
        .gitPondFlow(key: key, ask: $confirmGitPond, busy: $gitPondBusy)
        .alert("Rename \(name)", isPresented: $renaming) {
            TextField("Name", text: $newName)
            Button("Rename") {
                let n = newName.trimmingCharacters(in: .whitespaces)
                if let pond, !n.isEmpty, n != name { Task { _ = await ponds.rename(pond: pond.id, name: n) } }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func run(_ item: PondDashboardHeader.MenuItem, pond: PondSummary?, name: String) {
        switch item {
        case .rename: newName = name; renaming = true
        // The icon is changed where it is shown and chosen: the Pond's settings page (Look: icon and colour).
        case .changeIcon, .settings: model.openSettings(.pond(key))
        case .invite: if let pond { ponds.startInvite(pondId: pond.id, account: model.account) }
        case .putOnGitHub: confirmGitPond = true
        case .notebook: model.openPondItem(.tool(.notebook))
        case .hide, .unhide: setHidden(item == .hide)
        // One item for all three: the daemon says which end it is (Delete Pond…, Remove from Squeak…, Leave Pond…) and in what words.
        case .leave, .delete, .forget: ending = key
        }
    }

    private func setHidden(_ hidden: Bool) {
        guard !model.demoMode else { return }
        Task {
            try? await model.nativeHost.setProjectPrefs(key: key, hidden: hidden, labels: nil)
            await model.refreshNativeProjects()
            await ponds.refreshDirectory()
        }
    }
}

extension View {
    /// "Delete Pond…" / "Leave Pond…": one confirmation drawing the words the daemon's PondEnding offers for that Pond, then
    /// its end; on success the pond leaves the sidebar (`PondsModel.endAndDrop`). A failure stays on the Pond with Try again.
    func endPondDialog(_ key: Binding<String?>) -> some View { modifier(EndPondDialog(key: key)) }
}

private struct EndPondDialog: ViewModifier {
    @Environment(PondsModel.self) private var pondsModel
    @Binding var key: String?

    func body(content: Content) -> some View {
        let offer = key.flatMap { pondsModel.pond(key: $0)?.endOffer }
        content.confirmationDialog(offer?.words.title ?? "", isPresented: Binding(get: { key != nil }, set: { if !$0 { key = nil } }), titleVisibility: .visible) {
            if let offer, offer.blockedBy == nil {
                Button(offer.words.button, role: .destructive) {
                    guard let k = key else { return }
                    key = nil
                    Task { _ = await pondsModel.endAndDrop(key: k) }
                }
            }
            Button("Cancel", role: .cancel) { key = nil }
        } message: {
            Text(verbatim: offer?.blockedBy ?? offer?.words.message ?? "")
        }
    }
}

/// Settings › Ponds: the ponds newest activity first, and the selected pond's settings page (look, streams, people,
/// invites, agents, this Mac).
struct PondsSettings: View {
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var ponds

    var body: some View {
        let list = SettingsPonds.ordered(ponds.directory?.ponds ?? [])
        let selected = SettingsPonds.selection(requested: model.settingsPond, in: list)
        VStack(alignment: .leading, spacing: Space.l) {
            if list.isEmpty {
                Text("No ponds yet. Add a project and it shows up here.").font(Typo.body).foregroundStyle(Theme.muted).padding(.horizontal, 24)
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(list) { p in
                            Button { model.settingsPond = p.id } label: {
                                HStack(spacing: 8) {
                                    PondTile(name: p.name, pondId: p.pondId, projectId: p.projectId, size: 22)
                                    Text(verbatim: p.name).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1)
                                }
                                .padding(.horizontal, 10).frame(height: 34)
                                .background(p.id == selected ? Theme.selectedStrong : Theme.selected, in: Capsule())
                                .contentShape(Capsule())
                            }
                            .buttonStyle(.squeakPlain).accessibilityAddTraits(p.id == selected ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 24)
                }
                if let selected { PondSettingsView(key: selected, embedded: true).id(selected) }
            }
        }
    }
}
