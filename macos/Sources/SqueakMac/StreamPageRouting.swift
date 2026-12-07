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
