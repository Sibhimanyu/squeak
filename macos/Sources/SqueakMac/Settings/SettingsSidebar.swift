import SqueakIcons
import SqueakMacCore
import SwiftUI

struct SettingsSidebar: View {
    @Environment(AppModel.self) private var model
    @FocusState private var searchFocused: Bool
    @FocusState private var focusedSection: SettingsSection?
    @State private var query = ""

    private var filteredGroups: [(group: SettingsSection.Group, sections: [SettingsSection])] {
        SettingsSearch.groups(shown: model.extensionSections, query: query, cloud: model.cloudOn)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Traffic-light clearance in a window; a short gap in full screen. Search leads, as the conversation sidebar's first item does.
            Color.clear.frame(height: Space.m).background(WindowDragArea())
            SidebarSearchField(prompt: "Search settings…", text: $query, focused: $searchFocused, accessibilityLabel: "Search settings")
                .onSubmit { if let first = filteredGroups.first?.sections.first { model.openSettingsInPlace(first) } }
                .padding(.horizontal, Space.s).padding(.bottom, Space.m)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if query.isEmpty { SetupCardView().padding(.bottom, Space.xs) }
                    ForEach(filteredGroups, id: \.group.id) { entry in
                        SettingsGroupHeader(title: entry.group.title)
                        ForEach(entry.sections) { section in row(section) }
                    }
                    if filteredGroups.isEmpty {
                        Text("No settings found").font(.system(size: 15)).foregroundStyle(Theme.muted)
                            .padding(.horizontal, Space.l).padding(.vertical, 10)
                            .accessibilityLabel("No settings match \(query)")
                    }
                }
                .padding(.horizontal, Space.s).padding(.bottom, Space.m)
            }
            .scrollContentBackground(.hidden)
            .onMoveCommand(perform: moveFocus)
            .task { await model.refreshExtensions() }
            VStack(spacing: 0) {
                Rectangle().fill(Theme.line).frame(height: 1)
                SidebarNavRow(icon: .chevronLeft, title: "Back to sessions") { model.closeSettings() }
                    .padding(.horizontal, Space.s).padding(.vertical, 8)
                    .help("Back to sessions (Esc)")
            }
        }
        .frame(width: Metrics.workbenchSidebar)
        .frame(maxHeight: .infinity, alignment: .topLeading)
        .background(SidebarBackground())
        .background {
            Button("Search Settings") { searchFocused = true }
                .keyboardShortcut("k", modifiers: .command)
                .opacity(0)
                .accessibilityHidden(true)
        }
    }

    private func row(_ section: SettingsSection) -> some View {
        SidebarNavRow(title: section.title, selected: model.settingsSection == section, action: { model.openSettingsInPlace(section) }) {
            switch section {
            case .telegram: ServiceMark(service: .telegram, size: 20)
            case .cliq: ServiceMark(service: .cliq, size: 20)
            default: Lucide(section.symbol, size: 17, color: Theme.muted)
            }
        }
        .focused($focusedSection, equals: section)
        .accessibilityLabel(section.title)
        .help(section.title)
    }

    private func moveFocus(_ direction: MoveCommandDirection) {
        let sections = filteredGroups.flatMap { $0.sections }
        guard !sections.isEmpty else { return }
        let current = focusedSection ?? model.settingsSection
        let index = current.flatMap(sections.firstIndex(of:))
        let next: SettingsSection
        switch direction {
        case .up: next = index.map { sections[max($0 - 1, 0)] } ?? sections.last!
        case .down: next = index.map { sections[min($0 + 1, sections.count - 1)] } ?? sections.first!
        default: return
        }
        self.focusedSection = next
        model.openSettingsInPlace(next)
    }
}

/// A group's label in the Settings sidebar: DESIGN.md's section label, in line with the rows' icon column, more room above than below.
private struct SettingsGroupHeader: View {
    let title: String
    var body: some View {
        Text(title).font(Typo.label).foregroundStyle(Theme.muted)
            .padding(.horizontal, Space.s + 2).padding(.top, Space.l).padding(.bottom, Space.xs)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A small ring of how many first-run steps are done, in the accent (never a state colour).
private struct SetupProgressRing: View {
    let done: Int
    let total: Int
    var body: some View {
        ZStack {
            Circle().stroke(Theme.line, lineWidth: 2.5)
            Circle().trim(from: 0, to: SetupCard.fraction(done: done, total: total))
                .stroke(Theme.duck, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 18, height: 18).frame(width: 20)
        .animation(Motion.standard, value: done)
        .accessibilityHidden(true)
    }
}

/// "Finish setting up": the first-run steps still to do, at the top of the Settings sidebar. It leaves when none is left.
private struct SetupCardView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let remaining = SetupCard.remaining(model.setupFlow)
        if !remaining.isEmpty {
            @Bindable var model = model
            let progress = SetupCard.progress(model.setupFlow)
            VStack(alignment: .leading, spacing: Space.s) {
                Button { withAnimation(Motion.quick) { model.setupCardExpanded.toggle() } } label: {
                    HStack(spacing: 12) {
                        SetupProgressRing(done: progress.done, total: progress.total)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Finish setting up").font(Typo.label).foregroundStyle(Theme.ink)
                            Text(SetupCard.subtitle(left: remaining.count)).font(Typo.meta).foregroundStyle(Theme.muted)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.muted)
                            .rotationEffect(.degrees(model.setupCardExpanded ? 90 : 0))
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel("Finish setting up, \(progress.done) of \(progress.total) done, \(SetupCard.subtitle(left: remaining.count))")
                .accessibilityHint(model.setupCardExpanded ? "Collapse" : "Expand")
                if model.setupCardExpanded {
                    ForEach(remaining) { stage in
                        HStack(spacing: 8) {
                            Text(stage.title).font(Typo.body).foregroundStyle(Theme.ink)
                            Spacer(minLength: 0)
                            Button("Set up") {
                                model.unskipSetupStage(stage)
                                OnboardingController.shared.show(at: stage)
                            }
                            .buttonStyle(SecondaryButtonStyle())
                            .accessibilityLabel("Set up \(stage.title)")
                        }
                    }
                }
            }
            .padding(.horizontal, Space.s + 2).padding(.vertical, Space.s + 2)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line) }
            .task { await model.setup.poll(model) }
        }
    }
}
