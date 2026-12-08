import SqueakMacCore
import SwiftUI

// The Cliq add-on's one place for a Pond's controls: the popout under its rail icon and the tab it expands to (spec 09, ToolHost).
// Settings keeps only the one-time setup wizard. Three screens, chosen by the daemon's `setupDone` and `linked`
// (`CliqPondScreen`); every row and sentence is the daemon's. Polls `GET /control/cliq/pond` every 3 s while this view is on screen
// (`.task` is cancelled when the popout closes or the tab goes), and an action answers the new view at once.

struct CliqPondToolView: View {
    let scope: WorkPaneScope
    let container: ToolContainer
    @Environment(AppModel.self) private var app
    @Environment(PondsModel.self) private var pondsModel

    private var projectId: String? {
        if case .pond(let p) = scope { p.projectId } else { nil }
    }

    var body: some View {
        if let projectId {
            CliqPondBody(pondId: projectId, pondName: pondsModel.name(key: pondsModel.key(forProject: projectId)), container: container)
                // A new Pond is a new model: nothing of the last one's answer shows.
                .id(projectId)
        } else {
            Text("Cliq is set up per Pond. Open a Pond to use it.").font(Typo.body).foregroundStyle(Theme.muted).padding(Space.l)
        }
    }
}

private struct CliqPondBody: View {
    let pondName: String
    let container: ToolContainer
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    @State private var model: CliqPondModel
    @State private var confirmingRemove = false

    init(pondId: String, pondName: String, container: ToolContainer) {
        self.pondName = pondName
        self.container = container
        _model = State(initialValue: CliqPondModel(api: AppModel.shared.channels.client, pondId: pondId))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.m) {
                if model.outdated {
                    Text(CliqPondWords.outdated).font(Typo.body).foregroundStyle(Theme.muted)
                } else if let view = model.view {
                    switch CliqPondScreen(view) {
                    case .setupNeeded: setupNeeded
                    case .notLinked: notLinked(view)
                    case .linked: linked(view)
                    }
                    if let notice = model.notice { problem(notice) }
                } else {
                    ProgressView().controlSize(.small)
                }
            }
            .frame(maxWidth: container == .tab ? 560 : .infinity, alignment: .leading)
            .padding(Space.l)
            .frame(maxWidth: .infinity, alignment: container == .tab ? .top : .topLeading)
        }
        .task {
            // Not in demo or capture runs: nothing there may reach a daemon.
            if app.channels.demo { return }
            await model.run()
        }
    }

    // MARK: Setup not done

    private var setupNeeded: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text(CliqPondWords.setupNeeded).font(Typo.label).foregroundStyle(Theme.ink)
            Button(CliqPondWords.finishSetup) {
                RailPopoverState.shared.close()
                app.openSettings(.cliq)
            }
            .buttonStyle(PrimaryButtonStyle())
        }
    }

    // MARK: Not linked

    private func notLinked(_ view: CliqPondView) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text(CliqPondWords.notLinkedTitle).font(Typo.label).foregroundStyle(Theme.ink)
            Text(CliqPondWords.notLinkedBody(pond: pondName)).font(Typo.body).foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let error = view.error { problem(error) }
            HStack(spacing: Space.s) {
                Button(model.working ? CliqPondWords.working : CliqPondWords.bringIn) { Task { await model.link() } }
                    .buttonStyle(PrimaryButtonStyle()).disabled(model.working)
                if model.working { ProgressView().controlSize(.small) }
            }
        }
    }

    // MARK: Linked

    private func linked(_ view: CliqPondView) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: view.channelTitle ?? "#\(view.channelName ?? pondName)").font(Typo.label).foregroundStyle(Theme.ink)
                if let at = view.lastSyncAt {
                    (Text("Last synced ") + Text(at, style: .relative) + Text(" ago")).font(Typo.footnote).foregroundStyle(Theme.muted)
                } else {
                    Text("Nothing synced yet").font(Typo.footnote).foregroundStyle(Theme.muted)
                }
            }
            if let url = view.openUrl.flatMap(URL.init(string:)) {
                Button(CliqPondWords.openInCliq) { openURL(url) }.buttonStyle(SecondaryButtonStyle())
            }
            if let error = view.error { problem(error) }
            Hairline()
            VStack(alignment: .leading, spacing: Space.s) {
                ForEach(view.status) { row in statusRow(row) }
            }
            if !view.people.isEmpty {
                Hairline()
                VStack(alignment: .leading, spacing: Space.s) {
                    Text("In the channel").font(Typo.meta).foregroundStyle(Theme.subtle)
                    ForEach(view.people) { person in
                        HStack(spacing: Space.s) {
                            Text(verbatim: person.name).font(Typo.body).foregroundStyle(Theme.ink)
                            Spacer(minLength: 0)
                            if person.via == "linked" { Text("Linked").font(Typo.meta).foregroundStyle(Theme.subtle) }
                        }
                    }
                }
            }
            Hairline()
            Toggle(isOn: Binding(get: { view.paused }, set: { on in Task { await model.setPaused(on) } })) {
                Text(CliqPondWords.pause).font(Typo.body).foregroundStyle(Theme.ink)
            }
            .toggleStyle(.switch).controlSize(.small).disabled(model.working)
            if view.paused { Text(CliqPondWords.pausedNote).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true) }
            remove
        }
    }

    @ViewBuilder private var remove: some View {
        if confirmingRemove {
            VStack(alignment: .leading, spacing: Space.s) {
                Text(CliqPondWords.removeTitle).font(Typo.label).foregroundStyle(Theme.ink)
                Text(CliqPondWords.removeBody).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Space.s) {
                    Button(CliqPondWords.removeConfirm) { confirmingRemove = false; Task { await model.unlink() } }
                        .buttonStyle(SecondaryButtonStyle()).disabled(model.working)
                    Button("Cancel") { confirmingRemove = false }.buttonStyle(QuietButtonStyle())
                }
            }
        } else {
            Button(CliqPondWords.remove) { confirmingRemove = true }.buttonStyle(QuietButtonStyle()).disabled(model.working)
        }
    }

    private func statusRow(_ row: CliqPondView.Row) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            Image(systemName: row.ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                .font(.system(size: 12)).foregroundStyle(row.ok ? Theme.success : Theme.warning).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: row.label).font(Typo.body).foregroundStyle(Theme.ink)
                if !row.ok, let fix = row.fix { Text(verbatim: fix).font(Typo.footnote).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true) }
                if !row.ok, row.repair {
                    Button(model.working ? CliqPondWords.fixing : CliqPondWords.fix) { Task { await model.repair() } }
                        .buttonStyle(SecondaryButtonStyle()).disabled(model.working)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(row.ok ? "OK" : "Needs fixing")
    }

    private func problem(_ text: String) -> some View {
        Text(verbatim: text).font(Typo.footnote).foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true)
    }
}
