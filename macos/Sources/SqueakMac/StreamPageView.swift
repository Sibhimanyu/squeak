import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// The Stream page (mock stream-page 01-04): a Pond-level page drawn in the Stage over the Pond's workspace (breadcrumb
// "Pond / Stream", Esc back, the Pond wash). Head (name, Active/Finished, actions), the facts strip, the Ducks card and the Changes
// card. Every word and what shows comes from Core (`StreamPagePlan`, `StreamPageChanges`) over the daemon's `PondStream`; this draws.

struct StreamPageView: View {
    let workspace: PondWorkspace
    let streamId: String
    /// Leaves the Stage at once (no landing), before a Duck or the New Duck page takes the window.
    let leave: () -> Void
    @Environment(AppModel.self) private var model
    @State private var closedOpen = false
    @State private var confirmClean = false
    @State private var cleaning = false
    @State private var cleanResult: StreamCleanResult?

    private var stream: PondStream? {
        StreamLookup.streams(in: model.pondStreams, projectId: workspace.project.id).first { $0.id == streamId }
    }

    var body: some View {
        if let stream {
            let plan = StreamPagePlan(stream)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    head(plan, stream: stream)
                    Rectangle().fill(Theme.line).frame(height: 1).padding(.top, 20)
                    facts(plan)
                    Rectangle().fill(Theme.line).frame(height: 1)
                    HStack(alignment: .top, spacing: 24) {
                        ducksCard(plan, stream: stream).frame(maxWidth: .infinity)
                        changesCard(stream).frame(width: 340)
                    }
                    .padding(.top, 24)
                }
                .padding(.horizontal, 40).padding(.vertical, 32)
                .frame(maxWidth: 1100, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .task(id: workspace.project.id) {
                await PondChangesStore.shared.model(for: workspace.project.id).refresh(projectId: workspace.project.id, host: model.nativeHost, cached: true)
            }
        } else {
            VStack(spacing: Space.s) {
                Text(verbatim: "This Stream is gone.").font(Typo.body).foregroundStyle(Theme.muted)
                Button("Close", action: leave).buttonStyle(SecondaryButtonStyle()).fixedSize()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    // MARK: Head

    private func head(_ plan: StreamPagePlan, stream: PondStream) -> some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 12) {
                    Text(verbatim: plan.title).font(.system(size: 26, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    badge(plan)
                }
                if let subtitle = plan.subtitle { Text(verbatim: subtitle).font(Typo.body).foregroundStyle(Theme.muted) }
            }
            Spacer(minLength: 16)
            VStack(alignment: .trailing, spacing: 8) {
                HStack(spacing: 8) {
                    Button { newDuck(stream) } label: { Label { Text(verbatim: plan.newDuckTitle) } icon: { Lucide(.plus, size: 13, color: Theme.primaryText) } }
                        .buttonStyle(PrimaryButtonStyle()).fixedSize()
                    if plan.showsOpenInFinder {
                        Button { openInFinder(stream) } label: { Label { Text(verbatim: StreamPagePlan.openInFinder) } icon: { Lucide(.folder, size: 13, color: Theme.ink) } }
                            .buttonStyle(SecondaryButtonStyle()).fixedSize()
                    }
                    if plan.showsOpenPR {
                        Button { openPR(stream) } label: {
                            HStack(spacing: 6) {
                                Lucide(.gitPullRequest, size: 13, color: Theme.ink)
                                Text(verbatim: StreamPagePlan.openPR)
                                Lucide(.externalLink, size: 11, color: Theme.muted)
                            }
                        }
                        .buttonStyle(SecondaryButtonStyle()).fixedSize()
                    }
                    if plan.showsCleanUp {
                        Button { confirmClean = true } label: { Label { Text(verbatim: StreamPagePlan.cleanUpTitle) } icon: { Lucide(.trash2, size: 13, color: Theme.negative) } }
                            .buttonStyle(DestructiveButtonStyle()).fixedSize().disabled(cleaning)
                            .help(StreamPagePlan.cleanUpCaption)
                            .confirmationDialog("Clean up \(plan.title)?", isPresented: $confirmClean, titleVisibility: .visible) {
                                Button(StreamPagePlan.cleanUpTitle, role: .destructive) { cleanUp() }
                                Button("Cancel", role: .cancel) {}
                            } message: { Text(verbatim: StreamPagePlan.cleanUpCaption + ".") }
                    }
                }
                if plan.showsCleanUp {
                    Text(verbatim: StreamPagePlan.cleanUpCaption + ".").font(Typo.meta).foregroundStyle(Theme.subtle)
                }
                if let result = cleanResult {
                    ForEach(Array(result.lines.enumerated()), id: \.offset) { _, line in Text(verbatim: line).font(Typo.meta).foregroundStyle(Theme.muted) }
                }
            }
        }
    }

    private func badge(_ plan: StreamPagePlan) -> some View {
        HStack(spacing: 6) {
            if plan.phase == .active { Circle().fill(Theme.success).frame(width: 7, height: 7) } else { Lucide(.check, size: 11, color: Theme.muted) }
            Text(verbatim: plan.badge).font(.system(size: 13)).foregroundStyle(plan.phase == .active ? Theme.ink : Theme.muted)
        }
        .padding(.horizontal, 10).frame(height: 26)
        .background(Theme.surfaceRaised, in: Capsule())
        .accessibilityElement(children: .ignore).accessibilityLabel(plan.badge)
    }

    // MARK: Facts

    private func facts(_ plan: StreamPagePlan) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(Array(plan.facts.enumerated()), id: \.offset) { i, fact in
                if i > 0 { Rectangle().fill(Theme.line).frame(width: 1).padding(.horizontal, 20) }
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: fact.label).font(Typo.meta).foregroundStyle(Theme.subtle)
                    factValue(fact, plan: plan)
                }
                .frame(maxWidth: fact.kind == .lastActive ? nil : .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, 16)
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func factValue(_ fact: StreamPagePlan.Fact, plan: StreamPagePlan) -> some View {
        switch fact.kind {
        case .branch:
            HStack(spacing: 6) {
                Lucide(.gitBranch, size: 12, color: Theme.muted)
                Text(verbatim: fact.value).font(.system(size: 13, design: .monospaced)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
            }
            .padding(.horizontal, 8).frame(height: 24)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        case .pullRequest:
            HStack(spacing: 6) {
                if plan.showsOpenPR { Lucide(.gitPullRequest, size: 12, color: Theme.muted) }
                Text(verbatim: fact.value).font(Typo.body).foregroundStyle(Theme.ink)
                if let checks = plan.checks {
                    Text(verbatim: "\u{00B7}").foregroundStyle(Theme.subtle)
                    checksMark(checks)
                    Text(verbatim: StreamPagePlan.checksWords(checks)).font(Typo.body).foregroundStyle(Theme.ink)
                }
            }
            .lineLimit(1)
        default:
            Text(verbatim: fact.value).font(Typo.body).foregroundStyle(fact.tone == .warning ? Theme.warning : Theme.ink).lineLimit(1)
        }
    }

    @ViewBuilder private func checksMark(_ checks: StreamPullRequest.Checks) -> some View {
        switch checks {
        case .passing: Lucide(.check, size: 12, color: Theme.success)
        case .failing: Lucide(.triangleAlert, size: 12, color: Theme.negative)
        case .running: WorkingGlyph(slot: TideGlyph.Grid.mark.size.width, alignment: .leading, grid: .mark)
        case .none: EmptyView()
        }
    }

    // MARK: Ducks

    private func ducksCard(_ plan: StreamPagePlan, stream: PondStream) -> some View {
        let sections = StreamDucks.sections(stream: stream, sessions: model.sessions)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: StreamPagePlan.ducksTitle).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink)
                Text(verbatim: plan.ducksCount).font(Typo.meta).foregroundStyle(Theme.muted)
            }
            .padding(.bottom, 10)
            if sections.open.isEmpty {
                Button { newDuck(stream) } label: {
                    HStack(spacing: 10) {
                        Lucide(.plus, size: 13, color: Theme.muted)
                        Text(verbatim: StreamPagePlan.noOpenDucks).font(Typo.body.weight(.semibold)).foregroundStyle(Theme.ink)
                            + Text(verbatim: " " + StreamPagePlan.noOpenDucksHint).font(Typo.body).foregroundStyle(Theme.muted)
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 10).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
            }
            ForEach(Array(sections.open.enumerated()), id: \.element.id) { i, duck in
                if i > 0 { Divider().overlay(Theme.line).padding(.leading, 52) }
                StreamPageDuckRow(duck: duck) { open(duck) }
            }
            if let closedTitle = plan.closedTitle {
                Divider().overlay(Theme.line).padding(.top, 4)
                Button { withAnimation(Motion.standard) { closedOpen.toggle() } } label: {
                    HStack(spacing: 8) {
                        Lucide(.chevronRight, size: 12, color: Theme.subtle).rotationEffect(.degrees(closedOpen ? 90 : 0))
                        Text(verbatim: closedTitle).font(Typo.body).foregroundStyle(Theme.muted)
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 10).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel(closedTitle).accessibilityValue(closedOpen ? "Expanded" : "Collapsed")
                if closedOpen {
                    ForEach(sections.closed) { duck in
                        StreamPageClosedDuckRow(duck: duck) { open(duck) }.transition(Motion.fold)
                    }
                }
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line))
    }

    // MARK: Changes

    private func changesCard(_ stream: PondStream) -> some View {
        let changes = StreamPageChanges(stream: stream, changes: PondChangesStore.shared.model(for: workspace.project.id).changes)
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(verbatim: StreamPagePlan.changesTitle).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink)
                Spacer(minLength: 8)
                Button { openInStage(stream) } label: {
                    HStack(spacing: 4) { Text(verbatim: StreamPagePlan.openInStage); Image(systemName: "arrow.up.left.and.arrow.down.right").font(.system(size: 10)) }
                        .font(Typo.meta).foregroundStyle(Theme.muted)
                }
                .buttonStyle(.squeakPlain).disabled(changes == nil)
            }
            if let changes {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: changes.title).font(.system(size: 22, weight: .semibold)).foregroundStyle(Theme.ink)
                    Text(verbatim: "+\(changes.added)").font(.system(size: 14, design: .monospaced)).foregroundStyle(Theme.success)
                    Text(verbatim: "\u{2212}\(changes.removed)").font(.system(size: 14, design: .monospaced)).foregroundStyle(Theme.negative)
                }
                .padding(.top, 12)
                Text(verbatim: changes.caption).font(Typo.meta).foregroundStyle(Theme.muted).padding(.top, 2)
                ratioBar(added: changes.added, removed: changes.removed).padding(.vertical, 12)
                ForEach(changes.files) { file in fileRow(file) }
                if let more = changes.more { Text(verbatim: more).font(Typo.meta).foregroundStyle(Theme.muted).padding(.top, 8) }
            } else {
                Text(verbatim: "No changes").font(Typo.body).foregroundStyle(Theme.muted).padding(.top, 12)
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line))
    }

    private func ratioBar(added: Int, removed: Int) -> some View {
        GeometryReader { geo in
            let total = max(added + removed, 1)
            HStack(spacing: 2) {
                Capsule().fill(Theme.success).frame(width: max(0, geo.size.width * CGFloat(added) / CGFloat(total) - 1))
                Capsule().fill(Theme.negative)
            }
        }
        .frame(height: 4)
        .accessibilityHidden(true)
    }

    private func fileRow(_ file: HostChangeFile) -> some View {
        let dir = (file.path as NSString).deletingLastPathComponent
        let name = (file.path as NSString).lastPathComponent
        return HStack(spacing: 8) {
            Lucide(.file, size: 12, color: Theme.subtle)
            (Text(verbatim: dir.isEmpty ? "" : dir + "/").foregroundStyle(Theme.subtle) + Text(verbatim: name).foregroundStyle(Theme.ink))
                .font(.system(size: 12, design: .monospaced)).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 8)
            Text(verbatim: "+\(file.added)").font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.success)
            Text(verbatim: "\u{2212}\(file.removed)").font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.negative)
        }
        .frame(height: 30)
    }

    // MARK: Actions

    private var pondKey: String { workspace.pond }

    /// A Duck opens its tab (the click's word for the Duck route); the Stage leaves first so the tab is what shows.
    private func open(_ duck: StreamDuckRow) {
        guard let key = duck.key else { return }
        leave()
        model.openDuck(key, from: "streamPage")
    }

    private func newDuck(_ stream: PondStream) {
        leave()
        if stream.isMain { model.openStart(pondKey: pondKey) } else { model.openNewThread(projectId: workspace.project.id, workspaceId: stream.id) }
    }

    private func openInFinder(_ stream: PondStream) {
        let path = stream.isMain ? workspace.project.rootPath : (stream.path ?? "")
        guard !path.isEmpty else { return }
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    /// The daemon's Stream git read names the PR's URL (`GitPresentation.prURL`); the page asks only when clicked.
    private func openPR(_ stream: PondStream) {
        let host = model.nativeHost
        Task {
            if let status = try? await host.streamGitStatus(workspaceId: stream.id), let url = GitPresentation.prURL(status) {
                NSWorkspace.shared.open(url)
            }
        }
    }

    /// The Stream's changes in the Stage (its review-all diff, read through the Stream), else the Changes list narrowed to it.
    private func openInStage(_ stream: PondStream) {
        let sections = WorkPaneActions.scope(model: model).map { RailChangesSource.sections(scope: $0, model: model) } ?? []
        let section = stream.isMain ? sections.first { !$0.isDuck } : sections.first { $0.streamId == stream.id && $0.sessionKey != nil }
        if let session = section?.sessionKey {
            let tab = stream.isMain ? nil : TabStream(workspaceId: stream.id, branch: stream.branch)
            model.openStage(.pondDiff(session: session, path: nil, stream: tab), pond: pondKey)
        } else {
            leave()
            RailPopoverState.shared.showChanges(stream.isMain ? .pond : .stream(stream.id))
        }
    }

    private func cleanUp() {
        guard !cleaning else { return }
        cleaning = true
        let projectId = workspace.project.id
        Task {
            let result = try? await model.nativeHost.cleanFinishedStreams(pondId: projectId)
            await model.refreshPondStreams()
            cleaning = false
            cleanResult = result ?? StreamCleanResult(skipped: [.init(branch: "Clean up", reason: "Squeak could not reach the Pond. Try again.")])
        }
    }
}

/// An open Duck: avatar, name, its mark and the host's status line, then what it is on now. A click opens its tab.
private struct StreamPageDuckRow: View {
    let duck: StreamDuckRow
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                DuckAvatar(sessionId: duck.colourSeed, size: 32).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(verbatim: duck.name).font(Typo.body.weight(.semibold)).foregroundStyle(Theme.ink)
                        if duck.mark == .working { WorkingGlyph(slot: TideGlyph.Grid.mark.size.width, alignment: .leading, grid: .mark) }
                        else if duck.mark == .waiting { StatusMark(kind: .waiting(count: nil), color: Theme.warning, size: 12) }
                        Text(verbatim: duck.statusText()).font(Typo.body).foregroundStyle(duck.mark == .waiting ? Theme.warning : Theme.muted)
                    }
                    if let now = duck.now, !now.isEmpty {
                        Text(verbatim: now).font(Typo.body).foregroundStyle(Theme.ink.opacity(0.85)).lineLimit(1).truncationMode(.tail)
                    }
                }
                Spacer(minLength: 8)
                Lucide(.chevronRight, size: 13, color: Theme.subtle)
            }
            .padding(.vertical, 10).padding(.horizontal, 8)
            .background(hovering ? Theme.ink.opacity(0.05) : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .disabled(duck.key == nil)
        .onHover { hovering = $0 }
        .help(duck.key == nil ? "\(duck.name) works on another Mac" : "Open \(duck.name)")
        .accessibilityLabel("\(duck.name), \(duck.statusText())")
    }
}

/// A closed Duck, drawn at 60%: avatar, name, what it was on, age. A click opens it like an open one.
private struct StreamPageClosedDuckRow: View {
    let duck: StreamDuckRow
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                DuckAvatar(sessionId: duck.colourSeed, size: 22).accessibilityHidden(true)
                Text(verbatim: duck.name).font(Typo.body).foregroundStyle(Theme.ink).frame(width: 90, alignment: .leading).lineLimit(1)
                Text(verbatim: duck.now ?? duck.statusText()).font(Typo.body).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 8)
                Text(verbatim: RelativeAge.short(duck.lastActiveAt)).font(Typo.meta).foregroundStyle(Theme.muted)
            }
            .padding(.vertical, 8).padding(.horizontal, 8)
            .background(hovering ? Theme.ink.opacity(0.05) : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .opacity(0.6)
        .disabled(duck.key == nil)
        .onHover { hovering = $0 }
        .help(duck.key == nil ? "\(duck.name) works on another Mac" : "Open \(duck.name)")
        .accessibilityLabel("\(duck.name), closed")
    }
}
