import SqueakMacCore

// The desk popout's actions (spec 27, slices 27.3 and 27.12). `/state.deskGlance` names the rows; everything here is a
// call into a route the app already has (the host's respond route, the chat's send path, Interrupt, the Room page).
extension AppModel {
    /// The chat a glance row names: the row's key is the daemon's, which is the app's `hostSessionId`.
    func deskSession(_ daemonKey: String) -> HostSession? {
        allSessions.first { $0.key.hostSessionId == daemonKey }
    }

    /// A Working row opens that Duck's chat in the app.
    func openDuckChat(_ daemonKey: String) {
        guard let s = deskSession(daemonKey) else { return }
        showConversationWindow()
        openInStream(s.key)
    }

    // MARK: Needs you

    /// 27.12: a Needs-you row (the popout's, or the main list's) opens the Duck's chat with the question pinned.
    func openNeedsYouChat(_ daemonKey: String) {
        pinNeedsYouQuestion(daemonKey)
        guard let s = deskSession(daemonKey) else { return }
        showConversationWindow()
        openInStream(s.key)
    }

    /// Pins what the row asked, so the chat shows it above the composer. A row with no question pins nothing.
    func pinNeedsYouQuestion(_ daemonKey: String) {
        let row = deskGlance?.needsYou.first { $0.key == daemonKey }
        openedAsks[daemonKey] = row.flatMap { NeedsYouPin.textOnOpen(reason: $0.reason, ask: $0.ask) }
    }

    /// What the row offers inline, from the chat's open requests (read when the row opens).
    func deskAnswerPlan(for row: DeskGlanceState.NeedsYou) async -> DeskAnswerPlan {
        guard let s = deskSession(row.key) else { return .openChat }
        var requests: [NativeRequest] = []
        if s.source == .squeak, !demoMode { requests = (try? await nativeAdapter.openRequests(for: s)) ?? [] }
        return DeskAnswers.plan(reason: row.reason, ask: row.ask, requests: requests, agent: SessionText.agentName(s.agent) ?? "Agent")
    }

    /// Sends a question's answer (an option's words or the person's own). Nil when the host took it, else the sentence to show.
    func deskAnswer(_ answer: String, to row: DeskGlanceState.NeedsYou, plan: DeskAnswerPlan) async -> String? {
        guard let s = deskSession(row.key) else { return RoomAskAnswer.failureLine("") }
        if demoMode { return "Demo data: nothing is sent." }
        guard case .question(let text, _, let requestId) = plan else { return RoomAskAnswer.failureLine("") }
        if let requestId {
            let result = await nativeAdapter.respond(requestId: requestId, allow: true, message: nil, answers: DeskAnswers.answers(question: text, answer: answer))
            return RoomAskAnswer.error(result)
        }
        return RoomAskAnswer.error(await send(answer, to: s.key, answering: true))
    }

    /// Allow once or Deny for one approval request: that one tool call, nothing broader.
    func deskDecide(allow: Bool, requestId: String) async -> String? {
        if demoMode { return "Demo data: nothing is sent." }
        return RoomAskAnswer.error(await nativeAdapter.respond(requestId: requestId, allow: allow, message: nil, answers: nil))
    }

    // MARK: Controls

    /// ⋯ › Pause all Ducks: stops the turn of every Duck working now, through the same Interrupt as a chat's Stop.
    func pauseAllDucks() {
        let keys = deskGlance?.working.flatMap(\.ducks).map(\.key) ?? []
        for key in keys {
            guard let s = deskSession(key) else { continue }
            Task { await nativeInterrupt(s) }
        }
    }

    // MARK: Rooms

    /// A Rooms row opens that Pond's Room.
    func openRoom(projectId: String) {
        let key = PondsModel.shared.key(forProject: projectId)
        PondCentreStore.shared.send(.switchTo(.room), pond: key)
        showConversationWindow()
        openPondHome(key)
    }
}
