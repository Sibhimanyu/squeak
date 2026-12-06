import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md §8.10, git for a Squeak chat: the header's cluster (branch, ahead/behind, one action that follows the
// state, a menu with all of them), the inspector's PR tab, the merge confirm sheet and the ⌘⇧ shortcuts. The host
// reads the state and does the work; the primary choice is `GitPresentation.primary`.

/// Keeps one chat's git state fresh while the window shows it: when the host says it changed or the chat's activity changed,
/// and every 60 s as a fallback.
private struct GitRefresher: ViewModifier {
    let session: HostSession
    var stream: TabStream?
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .task(id: session.key.stringValue + (stream?.workspaceId ?? "")) {
                while !Task.isCancelled {
                    await model.refreshGit(session, visible: scenePhase != .background, stream: stream)
                    try? await Task.sleep(for: .seconds(GitPresentation.refreshInterval))
                }
            }
            .onChange(of: model.activity.count) {
                Task { await model.refreshGit(session, visible: scenePhase != .background, activityChanged: true, stream: stream) }
            }
            // The host says git's answer changed (a commit, a stage, an edit it saw): ask again now; an unchanged folder is
            // answered from the host's cache with no git process.
            .onChange(of: model.repoSignal) {
                Task { await model.refreshGit(session, visible: scenePhase != .background, activityChanged: true, stream: stream) }
            }
    }
}

// MARK: Header

/// Branch chip with ahead/behind, then the one action, then the menu of them all. Not drawn for a chat that
/// has no Squeak workspace.
struct GitCluster: View {
    let session: HostSession
    /// The Stream whose branch this acts on (a review tab's); nil: the chat's own folder.
    var stream: TabStream?
    /// The branch chip; the centre's breadcrumb carries the branch now, so the header turns it off.
    var showsBranch = true
    /// A ghost button on a tinted surface (the Duck subheader): no border, no raised fill.
    var ghost = false
    @Environment(AppModel.self) private var model
    @State private var checksOpen = false

    var body: some View {
        let status = model.gitStatus(session, stream: stream)
        HStack(spacing: Space.s) {
            if showsBranch { branchChip(status) }
            // A pond in a plain folder has no repository: no Git actions, no pull request.
            if let status, status.noHistory == nil {
                primary(status)
                actionsMenu(status)
            }
        }
        .modifier(GitRefresher(session: session, stream: stream))
    }

    private func branchChip(_ status: NativeGitStatus?) -> some View {
        let branch = status?.branch ?? stream?.branch ?? session.branch
        return Group {
            if let branch, !branch.isEmpty {
                HStack(spacing: 4) {
                    Lucide(.gitBranch, size: 11, color: Theme.muted)
                    Text(verbatim: branch).font(Typo.code).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle)
                    if let status, let ab = GitPresentation.aheadBehind(status) {
                        Text(verbatim: ab).font(Typo.meta).monospacedDigit().foregroundStyle(Theme.subtle)
                            .help(GitPresentation.aheadBehindWords(status))
                    }
                }
                .padding(.horizontal, 7).frame(height: 22)
                .overlay { if !ghost { RoundedRectangle(cornerRadius: Radius.chip).strokeBorder(Theme.lineStrong) } }
            }
        }
    }

    @ViewBuilder private func primary(_ status: NativeGitStatus) -> some View {
        switch GitPresentation.primary(status) {
        case .action(let kind)?:
            let busy = model.git.busy == kind
            // Secondary, never the duck: the composer's Send holds the one primary on screen (§8.10).
            Button { model.runGitAction(session, kind, stream: stream) } label: {
                HStack(spacing: 6) {
                    if busy { TideGlyph(color: Theme.muted, grid: .mini).opacity(0.7) }
                    Text(kind.title).lineLimit(1).fixedSize()
                }
                .font(Typo.label).foregroundStyle(Theme.ink)
                .padding(.horizontal, ghost ? 12 : 10).frame(height: ghost ? 26 : 24)
                .background(ghost ? Color.clear : Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control))
                .overlay { if !ghost { RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line) } }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .disabled(model.git.busy != nil)
            .modifier(GitHint(kind: kind))
            .accessibilityLabel(kind.title)
        case .merged?:
            Text("Merged").font(Typo.body).foregroundStyle(Theme.muted)
        case .closed?:
            Text("Closed").font(Typo.body).foregroundStyle(Theme.muted)
        case nil:
            if let pr = status.pr, let mark = GitPresentation.checksMark(pr) { ChecksMarkView(mark: mark, words: GitPresentation.checksWords(pr)) }
        }
    }

    private func actionsMenu(_ status: NativeGitStatus) -> some View {
        SqueakMenu {
            ForEach(GitActionKind.menuOrder, id: \.self) { kind in
                Button(kind.title) { model.runGitAction(session, kind, stream: stream) }
                    .disabled(!GitPresentation.isEnabled(kind, status) || model.git.busy != nil)
            }
            Divider()
            Button("Open PR in browser") { model.openPullRequest(session, stream: stream) }.disabled(GitPresentation.prURL(status) == nil)
            // Checks left the panel's tabs: the pull request and its checks open from here.
            Button("Pull request and checks…") { checksOpen = true }
        } label: {
            Lucide(.chevronDown, size: 12, color: Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle())
        }
        .squeakPopover(isPresented: $checksOpen, arrowEdge: .bottom) { PRTab(session: session, stream: stream).frame(width: 380, height: 420) }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help(GitPresentation.note(status) ?? "Git actions")
        .accessibilityLabel("Git actions")
    }

    private func shortcutHelp(_ kind: GitActionKind) -> String {
        kind.shortcutKey.map { "\(kind.title) (⌘⇧\($0.uppercased()))" } ?? kind.title
    }
}

struct ChecksMarkView: View {
    let mark: GitPresentation.ChecksMark
    let words: String

    var body: some View {
        Group {
            switch mark {
            case .passing: Lucide(.circleCheck, size: 14, color: Theme.subtle)
            case .failing: Lucide(.circleX, size: 14, color: Theme.negative)
            case .running: TideGlyph(color: Theme.muted, grid: .mini)
            }
        }
        .frame(width: 16, height: 16)
        .help(words)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words)
    }
}

// MARK: Shortcuts

/// ⌘⇧P create PR, ⌘⇧Y commit & push, ⌘⇧M merge, ⌘⇧X fix errors, ⌘⇧R review: live only for a Squeak
/// chat whose state allows the action (a disabled button never fires). Lives in the window's hidden button stack.
struct GitShortcuts: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let s = model.selectedSession, let status = model.gitStatus(s) {
            ForEach(GitActionKind.allCases.filter { $0.shortcutKey != nil }, id: \.self) { kind in
                Button(kind.title) { model.runGitAction(s, kind) }
                    .keyboardShortcut(KeyEquivalent(kind.shortcutKey!), modifiers: [.command, .shift])
                    .disabled(!GitPresentation.isEnabled(kind, status) || model.git.busy != nil)
            }
        }
    }
}

// MARK: Merge

struct MergeConfirmSheet: View {
    let confirm: MergeConfirm
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text("Merge #\(confirm.pr.number)?").font(Typo.heading).foregroundStyle(Theme.ink)
            Text(GitPresentation.mergeSentence(confirm.pr, base: confirm.base, method: confirm.method))
                .font(Typo.body).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            if let error = model.git.mergeError {
                Text(verbatim: error).font(Typo.body).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: Space.s) {
                Spacer(minLength: 0)
                Button("Cancel") { model.git.mergeConfirm = nil }.buttonStyle(SecondaryButtonStyle()).keyboardShortcut(.cancelAction)
                Button { model.confirmMerge() } label: {
                    HStack(spacing: 6) {
                        if model.git.merging { TideGlyph(color: Theme.muted, grid: .mini) }
                        Text("Merge")
                    }
                }
                .buttonStyle(PrimaryButtonStyle()).keyboardShortcut(.defaultAction).disabled(model.git.merging)
            }
        }
        .padding(Space.l).frame(width: 420)
        .background(Theme.surfaceRaised)
    }
}

// MARK: Inspector

/// The PR status: the PR's number and own state word, the checks as a mark, the mergeable line and the
/// actions. Refreshes like Changes (10 s while on screen).
struct PRTab: View {
    let session: HostSession
    var stream: TabStream?
    @Environment(AppModel.self) private var model

    var body: some View {
        let entry = model.gitKey(session, stream: stream).map { model.git.entry($0) }
        ScrollView {
            VStack(alignment: .leading, spacing: Space.m) {
                if model.hostId(session) == nil {
                    quiet("Pull request status is for chats Squeak runs.")
                } else if let status = entry?.status {
                    content(status)
                } else {
                    quiet(entry?.loaded == true ? "No pull request to show for this chat." : "Reading the pull request…")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Space.m)
        }
        .modifier(GitRefresher(session: session, stream: stream))
    }

    private func quiet(_ text: String) -> some View {
        Text(text).font(Typo.body).foregroundStyle(Theme.muted)
    }

    @ViewBuilder private func content(_ status: NativeGitStatus) -> some View {
        if let pr = status.pr {
            HStack(spacing: Space.s) {
                Text("Pull request #\(pr.number)").font(Typo.heading).foregroundStyle(Theme.ink)
                Text(GitPresentation.prWord(pr)).font(Typo.meta).foregroundStyle(Theme.muted)
                    .padding(.horizontal, 7).frame(height: 18)
                    .overlay(RoundedRectangle(cornerRadius: Radius.chip).strokeBorder(Theme.lineStrong))
                Spacer(minLength: 0)
            }
            if pr.state == .open, let mark = GitPresentation.checksMark(pr) {
                HStack(spacing: 6) {
                    ChecksMarkView(mark: mark, words: GitPresentation.checksWords(pr))
                    Text("Checks").font(Typo.body).foregroundStyle(Theme.ink)
                }
            }
            if let line = GitPresentation.mergeableLine(status) { quiet(line) }
        } else {
            Text("Pull request").font(Typo.heading).foregroundStyle(Theme.ink)
            quiet(status.prMessage ?? "This branch has no pull request.")
        }
        branchLine(status)
        actions(status)
    }

    private func branchLine(_ status: NativeGitStatus) -> some View {
        let parts = [status.branch, GitPresentation.aheadBehind(status), status.dirty > 0 ? "\(status.dirty) uncommitted" : nil, "vs \(status.base)"]
        return Text(verbatim: parts.compactMap { $0 }.joined(separator: " · "))
            .font(Typo.meta).monospacedDigit().foregroundStyle(Theme.muted)
    }

    @ViewBuilder private func actions(_ status: NativeGitStatus) -> some View {
        let primary: GitActionKind? = if case .action(let k)? = GitPresentation.primary(status) { k } else { nil }
        let rest = GitActionKind.menuOrder.filter { $0 != primary && GitPresentation.isEnabled($0, status) }
        VStack(alignment: .leading, spacing: Space.s) {
            if let primary {
                Button(primary.title) { model.runGitAction(session, primary, stream: stream) }
                    .buttonStyle(SecondaryButtonStyle()).disabled(model.git.busy != nil)
            }
            ForEach(rest, id: \.self) { kind in
                Button(kind.title) { model.runGitAction(session, kind, stream: stream) }
                    .buttonStyle(QuietButtonStyle()).disabled(model.git.busy != nil)
            }
            if GitPresentation.prURL(status) != nil {
                Button("Open PR in browser") { model.openPullRequest(session, stream: stream) }.buttonStyle(QuietButtonStyle())
            }
        }
    }
}

/// A git action's hover label with its ⇧⌘ key from the registry; an action with no key just names itself.
private struct GitHint: ViewModifier {
    let kind: GitActionKind
    func body(content: Content) -> some View {
        let id: ShortcutID? = switch kind {
        case .createPR: .gitCreatePR
        case .commitPush: .gitCommitPush
        case .merge: .gitMerge
        case .fixErrors: .gitFixErrors
        case .review: .gitReview
        case .pullLatest: .gitPullLatest
        default: nil
        }
        if let id { content.shortcutHint(kind.title, id) } else { content.help(kind.title) }
    }
}
