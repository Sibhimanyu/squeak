import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct InspectorTabsTests {
    @Test func streamPinsTheFirstPanelNotAStashedOne() {
        let s = InspectorStrip.make(context: .stream(panels: [.code, .pond]), selectedPanel: .pond)
        #expect(s.pinned == .panel(.code))
        #expect(!s.isClosable(.panel(.code)) && s.isClosable(.panel(.pond)))
        #expect(s.selected == .panel(.pond))
        #expect(InspectorStrip.make(context: .stream(panels: [])).tabs == [.panel(.code), .artifacts])
        #expect(InspectorStrip.make(context: .stream(panels: [.terminal, .code])).pinned == .panel(.code))
    }

    @Test func streamShowsAShellWhenOneIsSelected() {
        let id = UUID()
        let s = InspectorStrip.make(context: .stream(panels: [.code]), terminals: [id], selectedTerminal: id)
        #expect(s.tabs == [.panel(.code), .artifacts, .terminal(id)] && s.selected == .terminal(id))
        #expect(s.isClosable(.terminal(id)))
    }

    @Test func plusMenuAndDefault() {
        #expect(InspectorStrip.plusItems() == [.newTerminal, .files, .code])
        #expect(InspectorStrip.plusDefault == .newTerminal)
    }

    @Test func aSavedLayoutFromBeforeTheInspectorWentStillDecodes() throws {
        // Layouts saved while the pond page had its own inspector carry `inspectorTabs`; it is ignored now, and not written back.
        let old = try JSONDecoder().decode(DockLayout.self, from: Data(
            #"{"right":{"panels":["code"]},"inspectorTabs":{"pond-a":{"open":["files","code"],"selected":"code"},"pond-b":{"open":["zzz"],"selected":"zzz"}}}"#.utf8))
        #expect(old.zone(of: .code) == .right)
        let again = try JSONDecoder().decode(DockLayout.self, from: JSONEncoder().encode(old))
        #expect(again == old)
        #expect(!String(decoding: try JSONEncoder().encode(old), as: UTF8.self).contains("inspectorTabs"))
    }

    @Test func commandTInTheRightZoneIsANewTerminal() {
        #expect(InspectorKeys.newTab(focusedZone: .right) == .newTerminal)
        #expect(InspectorKeys.newTab(focusedZone: .bottom) == .newThread)
        #expect(InspectorKeys.newTab(focusedZone: nil) == .newThread)
    }
}

@Suite struct StreamArtifactsTabTests {
    @Test func artifactsFollowsTheFirstPanelPinned() {
        let s = InspectorStrip.make(context: .stream(panels: [.code, .pond]))
        #expect(s.tabs == [.panel(.code), .artifacts, .panel(.pond)] && s.pinned == .panel(.code))
        #expect(s.isPinned(.artifacts) && !s.isClosable(.artifacts) && !s.isDraggable(.artifacts))
        #expect(s.isClosable(.panel(.pond)))
        // The first panel is a pond panel when it leads the zone: Artifacts still comes second.
        #expect(InspectorStrip.make(context: .stream(panels: [.pond, .code])).tabs == [.panel(.pond), .artifacts, .panel(.code)])
        #expect(RightTab.artifacts.title == "Artifacts")
    }

    @Test func artifactsCanBeTheShownTabButAShellWinsAndPeopleOnlyHasIt() {
        let id = UUID()
        #expect(InspectorStrip.make(context: .stream(panels: [.code]), artifactsSelected: true).selected == .artifacts)
        #expect(InspectorStrip.make(context: .stream(panels: [.code]), terminals: [id], selectedTerminal: id, artifactsSelected: true).selected == .terminal(id))
        #expect(InspectorStrip.make(context: .stream(panels: [.code])).selected == .panel(.code))
        let remote = InspectorStrip.make(context: .stream(panels: [.code]), artifactsSelected: true, peopleOnly: true)
        #expect(remote.tabs == [.panel(.code), .artifacts] && remote.selected == .artifacts)
    }
}
