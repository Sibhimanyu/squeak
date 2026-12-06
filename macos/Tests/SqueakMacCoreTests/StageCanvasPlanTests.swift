import Testing

@testable import SqueakMacCore

@Suite struct StageCanvasPlanTests {
    private func render(session: String?) -> FigcraftState.Render {
        FigcraftState.Render(file: "/p/a.fig", renderPath: "/p/a.png", sessionId: session)
    }

    @Test func thePillNamesTheDuckThatDrivesTheRender() {
        #expect(StageFigcraftPlan.pillText(duckName: "Bean") == "Rendered by Figcraft, driven by Bean over MCP")
    }

    @Test func withoutAKnownDuckThePillSaysOnlyWhatIsTrue() {
        #expect(StageFigcraftPlan.pillText(duckName: nil) == "Rendered by Figcraft")
        #expect(StageFigcraftPlan.pillText(duckName: "  ") == "Rendered by Figcraft")
    }

    @Test func aFigcraftToolStepIsRecognisedByTheDaemonsWording() {
        #expect(StageFigcraftPlan.isFigcraftStep("Use figcraft move_frame"))
        #expect(StageFigcraftPlan.isFigcraftStep("Use Figcraft set_layout"))
        #expect(StageFigcraftPlan.isFigcraftStep("mcp__figcraft__move_frame"))
    }

    @Test func otherStepsAreNotFigcraft() {
        let labels: [String?] = ["Edit ReportSheetFooter.swift", "Use squeak room_post", "Use figcrafty x", "Running a command", "Using a tool", "", nil]
        for label in labels {
            #expect(!StageFigcraftPlan.isFigcraftStep(label))
        }
    }

    @Test func theEditingPillNamesTheDuck() {
        #expect(StageFigcraftPlan.editingText(duckName: "Bean") == "Bean is editing")
        #expect(StageFigcraftPlan.editingText(duckName: nil) == "Duck is editing")
    }

    @Test func theEditingPillNeedsTheDucksOwnFigcraftStepOnItsRender() {
        let r = render(session: "s1")
        #expect(StageFigcraftPlan.showsEditing(render: r, duckSessionIds: ["s1", "native-s1"], runningStep: "Use figcraft move_frame"))
        // Another Duck's render, no step running, or a step that is not Figcraft: nothing is claimed.
        #expect(!StageFigcraftPlan.showsEditing(render: r, duckSessionIds: ["s2"], runningStep: "Use figcraft move_frame"))
        #expect(!StageFigcraftPlan.showsEditing(render: r, duckSessionIds: ["s1"], runningStep: nil))
        #expect(!StageFigcraftPlan.showsEditing(render: r, duckSessionIds: ["s1"], runningStep: "Edit a.swift"))
    }

    @Test func aRenderWithNoSessionNeverMatchesADuck() {
        #expect(!StageFigcraftPlan.showsEditing(render: render(session: nil), duckSessionIds: [""], runningStep: "Use figcraft x"))
        #expect(!render(session: "").isDriven(by: [""]))
    }
}
