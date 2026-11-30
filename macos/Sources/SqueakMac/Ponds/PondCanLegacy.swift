import SqueakMacCore

extension PondCan {
    /// Shim for the views until 02.6b hands them one `PondChrome`: for a Pond page not read yet (or an older daemon) the
    /// verdicts are what a role used to mean, moved here verbatim from Core. Core itself is verdict-only.
    @available(*, deprecated, message: "02.6b: views take PondChrome")
    init(role: PondRole) {
        var map: [String: PondVerdict] = [:]
        for action in PondAction.allCases {
            let ok: Bool
            switch action {
            case .postRoom, .makeTask, .startDuck, .messageDuck, .answerQuestion: ok = role != .viewer
            case .requestDiff: ok = true
            case .invite, .removeMember, .changeRole, .renamePond, .deletePond, .approveStart, .approveEdit, .stop: ok = role == .owner
            // The route is new: an older daemon cannot save a policy, so nothing is offered.
            case .setPolicy: ok = false
            }
            map[action.rawValue] = ok ? .allowed : .refused(nil)
        }
        self.init(PondVerdicts(map: map))
    }
}
