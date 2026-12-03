import AppKit
import Foundation
import Observation
import SqueakMacCore

// DESIGN.md §8.10, git and workspace lifecycle for chats Squeak runs itself: the header's cluster, the PR tab, the
// workspace menu, project settings. The host decides everything (src/native/git-actions.ts); this only asks and draws.

struct MergeConfirm: Identifiable, Equatable {
    var id: String { workspaceId ?? hostId }
    /// The Duck's chat (a Squeak chat's host id).
    var hostId: String
    /// The Stream the merge acts on (its branch, not the Pond's folder); nil for a chat's own folder.
    var workspaceId: String? = nil
    var pr: NativePullRequest
    var base: String
    var method: String
}

struct LogSheet: Identifiable, Equatable {
    var id: String { workspaceId }
    var workspaceId: String
    var name: String
}

@MainActor @Observable
final class GitModel {
    struct Entry: Equatable {
        var status: NativeGitStatus?
        var loaded = false
    }

    /// By host session id.
    private(set) var entries: [String: Entry] = [:]
    var busy: GitActionKind?
    var mergeConfirm: MergeConfirm?
    var mergeError: String?
    var merging = false
    var logSheet: LogSheet?
    /// The workspaces of every project, and the run script's state of each ready one.
    var workspaces: [NativeWorkspace] = []
    var runs: [String: NativeRunStatus] = [:]
    @ObservationIgnored var lastRead: [String: Date] = [:]
    @ObservationIgnored var reading: Set<String> = []

    func entry(_ id: String) -> Entry { entries[id] ?? Entry() }
    func set(_ id: String, _ status: NativeGitStatus?) {
        var e = entries[id] ?? Entry()
        if e.status != status { e.status = status }
        e.loaded = true
        if entries[id] != e { entries[id] = e }
    }

    func workspace(path: String?) -> NativeWorkspace? {
        guard let path, !path.isEmpty else { return nil }
        return workspaces.first { $0.path == path }
    }
}

extension AppModel {
    /// The host's id of a chat Squeak runs itself; nil for any other.
    func hostId(_ s: HostSession) -> String? { s.source == .squeak ? NativeAdapter.nativeId(s) : nil }

    // MARK: Status

    /// Reads the chat's git state when the policy says so, never twice at once. A chat with no Squeak workspace (the
    /// host answers 400) has no cluster and no PR tab content.
    func refreshGit(_ s: HostSession, visible: Bool, activityChanged: Bool = false, stream: TabStream? = nil) async {
        guard !demoMode, !captureMode, pollGate.presence != .hidden || activityChanged, let sid = hostId(s).flatMap(NativeSessionId.init(host:)), let id = gitKey(s, stream: stream),
              !git.reading.contains(id),
              GitPresentation.shouldRefresh(visible: visible, activityChanged: activityChanged, lastRead: git.lastRead[id], now: Date())
        else { return }
        git.reading.insert(id)
        defer { git.reading.remove(id) }
        let read: NativeGitStatus?
        if let stream, !stream.workspaceId.isEmpty { read = try? await nativeHost.streamGitStatus(workspaceId: stream.workspaceId) }
        else { read = try? await nativeHost.gitStatus(sessionId: sid) }
        git.lastRead[id] = Date()
        git.set(id, read)
    }

    /// Where a chat's git state is kept: per Stream when the view is a Stream's (a Duck in two Streams has two states,
    /// neither of them the Pond folder's), else the chat's own.
    func gitKey(_ s: HostSession, stream: TabStream?) -> String? {
        if let stream, !stream.workspaceId.isEmpty { return "stream:\(stream.workspaceId)" }
        return hostId(s)
    }

    /// The Stream a diff of this Duck belongs to when the place that opened it names none (the file browser): its only
    /// Stream, or the one that changed `path`. nil for a Duck in no Stream, which reads through its chat as before.
    func defaultStream(of s: HostSession, path: String?) -> TabStream? {
        guard let workspace = pondWorkspace,
              let streams = workspace.roster.ducks?.first(where: { $0.id == s.duckId })?.streams, !streams.isEmpty else { return nil }
        var changed: [String: [String]] = [:]
        for d in PondChangesStore.shared.model(for: workspace.project.id).changes?.ducks ?? [] where d.duckId == s.duckId {
            changed[d.workspaceId] = d.changes.files.map(\.path)
        }
        return TabStream.resolve(streams: streams, changedPaths: changed, path: path)
    }

    /// The folder a Stream's tab reads files from: the Stream's own, else the chat's.
    func streamRoot(_ stream: TabStream?) -> String? {
        stream.flatMap { st in git.workspaces.first { $0.id == st.workspaceId }?.path }
    }

    func gitStatus(_ s: HostSession, stream: TabStream? = nil) -> NativeGitStatus? { gitKey(s, stream: stream).flatMap { git.entry($0).status } }

    // MARK: Actions

    /// Sends the action's prompt to the chat; it shows as the person's own message, like any send. Merge asks first.
    func runGitAction(_ s: HostSession, _ kind: GitActionKind, stream: TabStream? = nil) {
        guard let id = hostId(s), let sid = NativeSessionId(host: id), let key = gitKey(s, stream: stream), git.busy == nil else { return }
        if kind == .merge { askMerge(s, stream: stream); return }
        if demoMode { native.note = "Demo data: nothing is sent."; return }
        git.busy = kind
        native.note = nil
        Task { [weak self] in
            guard let self else { return }
            defer { git.busy = nil }
            do {
                // On a Stream the prompt is filled from the Stream's branch and goes to the Duck that works there.
                let r: (queued: Bool, prompt: String, sessionId: String?)
                if let stream, !stream.workspaceId.isEmpty {
                    r = try await nativeHost.streamGitAction(workspaceId: stream.workspaceId, sessionId: id, action: kind)
                } else {
                    r = try await nativeHost.gitAction(sessionId: sid, action: kind)
                }
                AppLog.info("native git action sent")
                await broker.refreshTranscript()
                git.lastRead[key] = nil
                // A review on its own model runs in a new chat: show it.
                if let started = r.sessionId { await openStartedChat(hostSessionId: started) }
            } catch let e as NativeHostError {
                native.note = e.reason
            } catch {
                native.note = "Squeak couldn't send that"
            }
        }
    }

    /// The confirm sheet names the PR, the method (the project's own) and where it lands.
    func askMerge(_ s: HostSession, stream: TabStream? = nil) {
        guard let id = hostId(s), let key = gitKey(s, stream: stream), let status = git.entry(key).status, let pr = status.pr, GitPresentation.isEnabled(.merge, status) else { return }
        if demoMode { native.note = "Demo data: nothing is merged."; return }
        Task { [weak self] in
            guard let self else { return }
            var method = "squash"
            let ws = stream.flatMap { st in git.workspaces.first { $0.id == st.workspaceId } } ?? git.workspace(path: s.cwd)
            if let ws, let settings = try? await nativeHost.projectSettings(projectId: ws.projectId) {
                method = settings.effective.mergeMethod
            }
            git.mergeError = nil
            git.mergeConfirm = MergeConfirm(hostId: id, workspaceId: stream?.workspaceId, pr: pr, base: status.base, method: method)
        }
    }

    func confirmMerge() {
        guard let confirm = git.mergeConfirm, !git.merging else { return }
        git.merging = true
        git.mergeError = nil
        Task { [weak self] in
            guard let self else { return }
            defer { git.merging = false }
            do {
                // Merge acts on the Stream's branch when the tab is a Stream's, never on the Pond's folder.
                if let workspaceId = confirm.workspaceId { _ = try await nativeHost.streamMerge(workspaceId: workspaceId) }
                else if let sid = NativeSessionId(host: confirm.hostId) { _ = try await nativeHost.merge(sessionId: sid) }
                AppLog.info("native pull request merged")
                git.mergeConfirm = nil
                let key = confirm.workspaceId.map { "stream:\($0)" } ?? confirm.hostId
                git.lastRead[key] = nil
                // Merged from review-all with no Duck selected: refresh the merged Duck's own chat, not the selection.
                if let s = allSessions.first(where: { hostId($0) == confirm.hostId }) {
                    let stream = confirm.workspaceId.map { TabStream(workspaceId: $0, branch: "") }
                    await refreshGit(s, visible: true, activityChanged: true, stream: stream)
                }
            } catch let e as NativeHostError {
                git.mergeError = e.reason
            } catch {
                git.mergeError = "Squeak couldn't merge"
            }
        }
    }

    func openPullRequest(_ s: HostSession, stream: TabStream? = nil) {
        if let status = gitStatus(s, stream: stream), let url = GitPresentation.prURL(status) { NSWorkspace.shared.open(url) }
    }

    // MARK: Workspaces

    /// The host's workspaces (every project's) and each ready one's run state; the sidebar's loop calls it.
    /// Every project's list and every ready workspace's run state are fetched together, not one after another.
    /// Returns whether anything changed (the sidebar's poll backs off while it did not).
    @discardableResult
    func refreshNativeWorkspaces() async -> Bool {
        guard !demoMode, !captureMode else { return false }
        let host = nativeHost
        let projects = native.projects
        let lists = await withTaskGroup(of: (Int, [NativeWorkspace]?).self) { group in
            for (i, p) in projects.enumerated() { group.addTask { (i, try? await host.workspaces(projectId: p.id)) } }
            var out = [[NativeWorkspace]?](repeating: nil, count: projects.count)
            for await (i, r) in group { out[i] = r }
            return out
        }
        guard lists.contains(where: { $0 != nil }) || projects.isEmpty else { return false }
        // In the projects' order: completion order would make the list look different on every read.
        // A project whose read failed keeps its last good workspaces: dropping them made its stream rows blink away.
        let all = WorkspaceList.merge(projectIds: projects.map(\.id), lists: lists, previous: git.workspaces)
        let ready = all.filter { $0.state == "ready" }.map(\.id)
        let fetched = await withTaskGroup(of: (String, NativeRunStatus?).self) { group in
            for id in ready { group.addTask { (id, try? await host.runStatus(workspaceId: id)) } }
            var out: [String: NativeRunStatus] = [:]
            for await (id, r) in group { if let r { out[id] = r } }
            return out
        }
        let a = publishIfChanged(git, \.workspaces, all)
        let b = publishIfChanged(git, \.runs, fetched)
        return a || b
    }

    func nativeWorkspace(of workspace: SidebarWorkspace) -> NativeWorkspace? {
        guard let cwd = workspace.chats.first(where: { $0.source == .squeak })?.cwd else { return nil }
        return git.workspace(path: cwd)
    }

    func toggleRun(_ ws: NativeWorkspace) {
        let start = !(git.runs[ws.id]?.running ?? false)
        Task { [weak self] in
            guard let self else { return }
            do { git.runs[ws.id] = try await nativeHost.setRun(workspaceId: ws.id, start: start) }
            catch let e as NativeHostError { Self.alert("Can't \(start ? "start" : "stop") the run script", e.reason) }
            catch { Self.alert("Can't \(start ? "start" : "stop") the run script", "Squeak couldn't reach its session host") }
        }
    }

    func openLocalhost(_ ws: NativeWorkspace) {
        if let url = WorkspaceLifecycle.localhostURL(port: git.runs[ws.id]?.port ?? ws.port) { NSWorkspace.shared.open(url) }
    }

    /// Confirm, then the host's own refusals in a sentence. A dirty tree is explained and can be archived anyway.
    func archiveNativeWorkspace(_ ws: NativeWorkspace) {
        if demoMode { Self.alert("Demo data", "Nothing is archived."); return }
        let first = NSAlert()
        first.messageText = "Archive \(ws.displayTitle)?"
        first.informativeText = "Squeak stops its run script, runs the archive script and removes the worktree folder. The branch and its commits stay."
        first.addButton(withTitle: "Archive")
        first.addButton(withTitle: "Cancel")
        first.buttons.first?.hasDestructiveAction = true
        guard first.runModal() == .alertFirstButtonReturn else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                offerBranchDeletion(try await nativeHost.archiveReportingBranch(workspaceId: ws.id), ws)
            } catch {
                switch WorkspaceLifecycle.refusal(error) {
                case .other(let why): Self.alert("Can't archive \(ws.displayTitle)", why); return
                case .uncommitted:
                    let second = NSAlert()
                    second.messageText = "\(ws.displayTitle) has changes that aren't committed"
                    second.informativeText = "Archiving removes the folder and those changes with it. Commit and push first to keep them."
                    second.addButton(withTitle: "Cancel")
                    second.addButton(withTitle: "Archive anyway")
                    second.buttons.last?.hasDestructiveAction = true
                    guard second.runModal() == .alertSecondButtonReturn else { return }
                    do { offerBranchDeletion(try await nativeHost.archiveReportingBranch(workspaceId: ws.id, force: true), ws) }
                    catch {
                        Self.alert("Can't archive \(ws.displayTitle)", (error as? NativeHostError)?.reason ?? "Squeak couldn't archive it")
                        return
                    }
                }
            }
            AppLog.info("native workspace archived")
            await refreshNativeWorkspaces()
            await broker.refresh()
        }
    }

    /// A quiet line under the sidebar when the archived stream's branch is merged; never for an unmerged one.
    private func offerBranchDeletion(_ outcome: ArchiveOutcome, _ ws: NativeWorkspace) {
        guard outcome.branchDeletable, let branch = outcome.branch, !branch.isEmpty else { return }
        DiskCleanupCenter.shared.branchOffer = .init(workspaceId: ws.id, branch: branch)
    }

    private static func alert(_ title: String, _ text: String) {
        let a = NSAlert()
        a.messageText = title
        a.informativeText = text
        a.addButton(withTitle: "OK")
        a.runModal()
    }

    /// The host's project behind a sidebar project row.
    func nativeProject(named name: String) -> NativeProject? { NativeWorkspaceMaking.project(named: name, in: native.projects) }
}
