import Foundation
import Testing

@testable import SqueakMacCore

/// The test adapter for `RoomPostPort`: records what the Stage's prompt box posted to the Room.
final class FakeRoomPostPort: RoomPostPort, @unchecked Sendable {
    struct Post: Equatable { var text: String; var attachments: Int; var context: RoomPostContext? }
    private let lock = NSLock()
    private var recorded: [Post] = []
    var posts: [Post] { lock.withLock { recorded } }

    func post(text: String, attachments: [OutgoingAttachment], context: RoomPostContext?) async {
        lock.withLock { recorded.append(Post(text: text, attachments: attachments.count, context: context)) }
    }
}

@Suite struct StageArtifactComposerTests {
    private let artifact = StageWork.artifact(pond: "p", path: "/p/design/hero.canvas")

    // MARK: The prompt box exists only on artifacts

    @Test func onlyAnArtifactShowsAPromptBar() {
        let table: [(StageKind, Bool)] = [(.artifact, true), (.changes, false), (.file, false), (.tool, false)]
        #expect(Set(table.map(\.0)) == Set(StageKind.allCases), "every kind has a row")
        for (kind, shows) in table { #expect(StagePromptBarPlan.shows(kind) == shows, "\(kind)") }
    }

    @Test func memoryTerminalAndChangesShowNoPromptBarWhateverTheWork() {
        #expect(StagePromptBarPlan.shows(artifact))
        #expect(!StagePromptBarPlan.shows(.tool(.notebook)))
        #expect(!StagePromptBarPlan.shows(.tool(.terminal)))
        #expect(!StagePromptBarPlan.shows(.changes(session: "s", path: nil, stream: nil)))
        #expect(!StagePromptBarPlan.shows(.file(root: "/r", path: "a.ts")))
    }

    @Test func theDrawerBelongsToThePromptBarSoWorkWithoutOneFoldsItAway() {
        var stage = StageState()
        stage.open(artifact, origin: .room, duck: "duck-1")
        stage.settle()
        let first = stage.openDrawer()
        #expect(first && stage.drawerIsOpen)
        stage.switchTool(.terminal)
        #expect(!stage.drawerIsOpen)
        let second = stage.openDrawer()
        #expect(!second, "no bar, no drawer")
        stage.open(artifact, origin: .room, duck: nil)
        let third = stage.openDrawer()
        #expect(third)
        stage.open(.changes(session: "s", path: nil, stream: nil), origin: .room, duck: nil)
        #expect(!stage.drawerIsOpen)
    }

    // MARK: A send posts to the Room with the artifact attached and no Duck chosen

    @Test func theContextIsTheOpenArtifactAndNothingElse() {
        #expect(StageArtifactComposer.context(for: artifact)
            == RoomPostContext(kind: .artifact, path: "/p/design/hero.canvas", title: "hero.canvas"))
        #expect(StageArtifactComposer.context(for: .tool(.terminal)) == nil)
        #expect(StageArtifactComposer.context(for: .changes(session: "s", path: nil, stream: nil)) == nil)
    }

    @Test func theContextIsTheDaemonsField() {
        let wire = RoomPostContext(kind: .artifact, path: "/p/a.html", title: "a.html").wire
        #expect(wire["kind"]?.string == "artifact" && wire["path"]?.string == "/p/a.html" && wire["title"]?.string == "a.html")
        #expect(RoomPostContext(kind: .diff, path: "/p/a.ts").wire["title"] == nil)
    }

    @Test func aSendIsARoomPostWithTheArtifactAttachedAndNoDuckChosen() async {
        let room = FakeRoomPostPort()
        await StageArtifactComposer.send(text: "make the title bigger", work: artifact, via: room)
        #expect(room.posts == [
            .init(text: "make the title bigger", attachments: 0, context: .init(kind: .artifact, path: "/p/design/hero.canvas", title: "hero.canvas"))
        ])
        // Nothing but the person's own words and the context went: no recipient, no Duck, no "To <Duck>" text.
        #expect(!room.posts[0].text.hasPrefix("@"))
    }

    @Test func aDuckThePersonPicksIsTheirOwnMentionInTheWordsNeverAChoiceMadeHere() async {
        let room = FakeRoomPostPort()
        await StageArtifactComposer.send(text: "look at this", to: .thread(sessionId: "s", title: "Bean"), work: artifact, via: room)
        #expect(room.posts.map(\.text) == ["@Bean look at this"])
        #expect(room.posts[0].context?.kind == .artifact)
    }
}
