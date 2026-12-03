import Foundation
@testable import SqueakMacCore

extension PondVerdicts {
    /// The verdicts the daemon writes for a person of `role` under the default policy (a Member's Ducks start from the Room).
    static func daemon(_ role: PondRole) -> PondVerdicts {
        var map: [String: PondVerdict] = [:]
        for a in PondAction.allCases {
            let ok: Bool
            switch a {
            case .requestDiff: ok = true
            case .postRoom, .makeTask, .messageDuck, .answerQuestion, .startDuck: ok = role != .viewer
            case .setPolicy, .invite, .removeMember, .changeRole, .renamePond, .deletePond, .approveStart, .approveEdit, .stop, .editMemory: ok = role == .owner
            }
            map[a.rawValue] = ok ? .allowed : .refused(nil)
        }
        return PondVerdicts(map: map)
    }
}

extension PondCan {
    static func daemon(_ role: PondRole) -> PondCan { PondCan(.daemon(role)) }
}

extension PondDashboardHeader.Facts {
    /// The same facts with the verdicts the daemon writes for this role.
    func asDaemon() -> Self { var f = self; f.can = .daemon(role); f.owns = role == .owner; return f }
}
