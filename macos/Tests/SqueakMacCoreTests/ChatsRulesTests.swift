import Foundation
import Testing
@testable import SqueakMacCore

/// 05.18 characterisation: the chat-list derivations that were inline on `AppModel`, pinned as they were.
@Suite struct ChatsRulesTests {
    private func chat(_ id: String, send: Capability = .supported, reply: String? = "r", needs: ChatStatus.NeedsYou? = nil, title: String = "") -> HostSession {
        var caps = Capabilities()
        caps.send = send
        var s = HostSession(key: SessionKey(provider: "squeak", workspaceId: nil, hostSessionId: id), title: title, capabilities: caps)
        s.replyTarget = reply
        s.chatStatus = ChatStatus(working: false, busy: false, needsYou: needs, recent: false)
        return s
    }

    @Test func aChatTakesAMessageWhenSendIsOfferedAndItHasAReplyTarget() {
        #expect(ChatsRules.canSend(chat("a")))
        #expect(ChatsRules.canSend(chat("a", send: .unknown)))
        #expect(ChatsRules.canSend(chat("a", send: .unavailable("down"))))
        #expect(!ChatsRules.canSend(chat("a", send: .unsupported("no"))))
        #expect(!ChatsRules.canSend(chat("a", reply: nil)))
    }

    @Test func serviceDownIsOnlyTheUnavailableCapability() {
        #expect(ChatsRules.serviceDown(chat("a", send: .unavailable("down"))))
        #expect(!ChatsRules.serviceDown(chat("a", send: .unsupported("no"))))
        #expect(!ChatsRules.serviceDown(chat("a")))
    }

    @Test func attentionCountSkipsQuietAsks() {
        let sessions = [
            chat("a", needs: .init(reason: .approval)),
            chat("b", needs: .init(reason: .question, urgency: "whenever")),
            chat("c"),
            chat("d", needs: .init(reason: .failed, urgency: "now")),
        ]
        #expect(ChatsRules.attentionCount(sessions) == 2)
        #expect(ChatsRules.attentionCount([]) == 0)
    }

    @Test func theIndexKeepsTheFirstChatOfADuplicateKey() {
        let first = chat("a", title: "first"), second = chat("a", title: "second"), other = chat("b")
        let index = ChatsRules.index([first, second, other])
        #expect(index.count == 2)
        #expect(index[first.key]?.title == "first")
        #expect(index[other.key]?.title == "")
    }
}
