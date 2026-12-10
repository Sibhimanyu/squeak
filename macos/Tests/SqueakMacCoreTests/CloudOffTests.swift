import Foundation
import Testing
@testable import SqueakMacCore

/// With the daemon's `cloud` switch off (`/state.cloud == false`) the Mac draws no sign-in, account, sharing, devices or Cliq setup.
@Suite struct CloudOffTests {
    private func state(_ json: String) throws -> DaemonState {
        try JSONDecoder().decode(DaemonState.self, from: Data(json.utf8))
    }

    @Test func theStateSaysWhetherTheCloudIsOn() throws {
        #expect(try state(#"{"cloud":false,"active":[]}"#).cloud == false)
        #expect(try state(#"{"cloud":{"hosted":{"state":"ready"}},"active":[]}"#).cloud == true)
        #expect(try state(#"{"active":[]}"#).cloud == true)
    }

    @Test func settingsListsNoCloudPagesWhileItIsOff() {
        let hidden: Set<SettingsSection> = [.account, .iphone, .cliq]
        let off = SettingsSearch.groups(shown: SettingsSection.allCases, query: "", cloud: false).flatMap(\.sections)
        #expect(Set(off).isDisjoint(with: hidden))
        #expect(off.contains(.ponds) && off.contains(.general) && off.contains(.telegram))
        let on = SettingsSearch.groups(shown: SettingsSection.allCases, query: "", cloud: true).flatMap(\.sections)
        #expect(hidden.isSubset(of: Set(on)))
        // A search for sign-in finds nothing to open.
        #expect(SettingsSearch.groups(shown: SettingsSection.allCases, query: "sign in", cloud: false).isEmpty)
    }

    @Test func firstRunHasNoAccountOrPhoneStepAndNeverStartsAtSignIn() {
        let flow = SetupFlow(SetupFlowFacts(cloud: false), progress: SetupProgress())
        #expect(!flow.stages.contains(.account) && !flow.stages.contains(.phone))
        #expect(flow.entry == .setup)
        #expect(flow.startStage != .account)
        #expect(flow.listedStages == [.service, .agents])
        let withCloud = SetupFlow(SetupFlowFacts(cloud: true), progress: SetupProgress())
        #expect(withCloud.stages.contains(.account) && withCloud.entry == .signIn)
    }

    @Test func theMacMenuOffersNoAccountOrSignIn() {
        let off = MacSwitcherMenu.items(signedInEmail: "pat@example.com", cloudAvailable: true, daemonHealthy: true, cloudOn: false)
        #expect(off == [.usage, .divider, .settings])
        #expect(MacSwitcherMenu.items(signedInEmail: nil, cloudAvailable: true, daemonHealthy: true).first == .signIn)
    }

    @Test func aPondOffersNoInviteOrSharingMenu() {
        let can = PondCan(PondVerdicts(map: ["invite": .allowed, "rename-pond": .allowed]))
        let off = PondDashboardHeader.make(.init(role: .owner, owns: true, can: can, cloud: false))
        #expect(!off.showsInvite && off.placement == nil)
        #expect(!off.menu.contains { $0.item == .invite })
        let on = PondDashboardHeader.make(.init(role: .owner, owns: true, can: can, cloud: true))
        #expect(on.showsInvite && on.menu.contains { $0.item == .invite })
    }

    @Test func extensionsListNoCliqWhileItIsOff() {
        #expect(!ExtensionList.items(addons: [], telegram: nil, cliq: nil, voice: nil, cloud: false).contains { $0.id == "cliq" })
        #expect(ExtensionList.items(addons: [], telegram: nil, cliq: nil, voice: nil).contains { $0.id == "cliq" })
    }
}
