import SqueakMacCore

// Carries a Stream click out (`StreamRouting` decided where): the Stream's page in the Stage over its Pond, or the Room of a Pond
// with no Git. The sidebar row, the Dashboard Streams card and the Streams tool all call this one function.

extension AppModel {
    func openStreamDestination(_ destination: StreamDestination, pondKey: String) {
        switch destination {
        case .room:
            WorkbenchNav.openProject(self, key: pondKey)
        case .streamPage(let pondId, let streamId):
            let stream = StreamLookup.streams(in: pondStreams, projectId: pondId).first { $0.id == streamId }
            let name = stream.map { StreamPagePlan($0).title } ?? streamId
            openStage(.streamPage(project: pondId, streamId: streamId, name: name), pond: pondKey)
        }
    }
}

extension AppModel {
    /// The Stream the window is on, for the Streams tool's check: the page the Stage shows, else the Stream of the Duck whose tab is up.
    func currentStreamId(_ streams: [PondStream]) -> String? {
        var page: String?
        if case .stream(_, let id, _)? = stageOnScreen?.state.work { page = id }
        return StreamsToolPlan.current(streams, pageStreamId: page, duckId: WorkPaneActions.tabDuck(model: self)?.duckId)
    }

    /// The Streams tool's Expand: the current Stream's page, else Main's. False with no Pond on screen.
    func openStreamsExpand() -> Bool {
        guard let workspace = pondWorkspace else { return false }
        let streams = StreamLookup.streams(in: pondStreams, projectId: workspace.project.id)
        guard let id = StreamsToolPlan.expandTarget(streams, current: currentStreamId(streams)) else { return false }
        openStreamDestination(.streamPage(pondId: workspace.project.id, streamId: id), pondKey: workspace.pond)
        return true
    }

    /// "+ New Stream" shows only where the Pond can make one today: the sidebar's "New stream…" (`openNewBranch`) has the same gate.
    func canStartStream(projectId: String?) -> Bool {
        guard !ducksMode, let projectId, let project = native.projects.first(where: { $0.id == projectId }) else { return false }
        return FolderPond.showsGitControls(project)
    }
}
