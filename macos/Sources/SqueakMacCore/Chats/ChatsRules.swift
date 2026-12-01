import Foundation

// 05.18: chat-list derivations that were computed inline on `AppModel` (`SqueakMac/Chats/ChatsModel.swift` holds the cache).
public enum ChatsRules {
    /// A chat takes a message only when it offers sending and says where the reply goes.
    public static func canSend(_ s: HostSession) -> Bool {
        guard s.capabilities.send.isOffered else { return false }
        return s.replyTarget != nil
    }

    /// Sending is off only because the service isn't answering right now (the chat itself is fine).
    public static func serviceDown(_ s: HostSession) -> Bool { s.capabilities.send.isServiceUnavailable }

    /// Chats that need the person right now, leaving out the quiet ones.
    public static func attentionCount(_ sessions: [HostSession]) -> Int {
        sessions.filter { $0.needsYouNow && $0.chatStatus.needsYou?.isQuiet != true }.count
    }

    /// Key to chat; the first chat wins when a key is listed twice.
    public static func index(_ sessions: [HostSession]) -> [SessionKey: HostSession] {
        Dictionary(sessions.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
    }
}
