import Foundation
import Testing

@testable import SqueakMacCore

// Room v3: the profile popover for a person, the Mention text, and where a Duck's avatar or name leads.
@Suite("Room profile")
struct RoomProfileTests {
    private let members = [
        FlockMember(id: "m1", name: "Sibhi", role: .owner, online: true, you: true, email: "sibhi@x.com"),
        FlockMember(id: "m2", name: "Asha", role: .member, online: true, email: "asha@x.com"),
        FlockMember(id: "m3", name: "Dev", role: .viewer),
    ]

    @Test func theOwnersOwnProfileSaysPondOwnerYouAndOffersNoMessage() throws {
        let card = try #require(RoomProfile.card(for: .me, members: members))
        #expect(card.name == "Sibhi" && card.roleLine == "Pond owner (you)" && card.tintId == "m1")
        #expect(card.canMessage == false)
    }

    @Test func anotherPersonShowsRolePresenceAndEmail() throws {
        let card = try #require(RoomProfile.card(for: .person("Asha"), members: members))
        #expect(card.name == "Asha" && card.roleLine == "Member" && card.presence == "Online now" && card.email == "asha@x.com")
        #expect(card.canMessage && card.tintId == "m2")
        #expect(try #require(RoomProfile.card(for: .person("Dev"), members: members)).presence == nil)
    }

    @Test func unknownLinesAreAbsentNotInvented() throws {
        let card = try #require(RoomProfile.card(for: .person("Zed"), members: members))
        #expect(card.roleLine == nil && card.activity == nil && card.localTime == nil && card.presence == nil && card.email == nil)
        #expect(card.canMessage && card.tintId == "name:zed")
        let given = try #require(RoomProfile.card(for: .person("Asha"), members: members, activity: "  Checking the sheet ", localTime: " "))
        #expect(given.activity == "Checking the sheet" && given.localTime == nil)
    }

    @Test func aDuckHasNoProfile() {
        let duck = RoomMessageAuthor.duck(nil, sessionId: "s1", fallbackName: "Bean", agent: "claude")
        #expect(RoomProfile.card(for: duck, members: members) == nil)
    }

    @Test func mentionPutsTheNameInTheDraftOnce() {
        #expect(RoomProfile.mentionText(name: " Asha ") == "@Asha ")
        #expect(RoomProfile.insertingMention(of: "Asha", into: "") == "@Asha ")
        #expect(RoomProfile.insertingMention(of: "Asha", into: "thanks") == "thanks @Asha ")
        #expect(RoomProfile.insertingMention(of: "Asha", into: "thanks ") == "thanks @Asha ")
        #expect(RoomProfile.insertingMention(of: "Asha", into: "hi @Asha ") == "hi @Asha ")
    }

    private func task(_ id: String, _ state: RoomTaskState, duck: String?, at: Int64 = 0, proposed: Bool = false) -> RoomTask {
        RoomTask(id: id, messageId: "m" + id, state: state, proposed: proposed,
                 handedTo: duck.map { RoomTaskHandedTo(sessionId: $0, title: "t") }, updatedAt: at)
    }

    @Test func aDuckWithOpenWorkLeadsToItsCard() {
        let tasks = [task("t1", .working, duck: "s1", at: 1), task("t2", .blocked, duck: "s1", at: 5), task("t3", .working, duck: "s2", at: 9)]
        #expect(RoomProfile.duckClickTarget(sessionId: "s1", tasks: tasks) == .card("t2"), "the newest open Task")
        #expect(RoomProfile.duckClickTarget(sessionId: "s2", tasks: tasks) == .card("t3"))
    }

    @Test func aDuckWithoutOpenWorkLeadsToItsChat() {
        let tasks = [task("t1", .done, duck: "s1"), task("t2", .dropped, duck: "s1"), task("t3", .waiting, duck: "s1", proposed: true), task("t4", .working, duck: nil)]
        #expect(RoomProfile.duckClickTarget(sessionId: "s1", tasks: tasks) == .chat("s1"))
        #expect(RoomProfile.duckClickTarget(sessionId: "s9", tasks: []) == .chat("s9"))
    }
}
