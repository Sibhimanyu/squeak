import SqueakMacCore

/// Where a message from `ItemComposer` goes, for every host of it (the docked item composer and the Quick message panel):
/// straight into the Duck's chat when the daemon lets this person (`.direct`), else into the Pond's Room as a message to the
/// Duck (`.room`). The route is the daemon's verdict (`ItemComposerRoute`); nothing here decides it.
@MainActor enum ItemComposerDelivery {
    /// The chat of a Duck, by its Duck id or its chat's native id.
    static func session(of duck: ItemComposerDuck, model: AppModel) -> HostSession? {
        model.allSessions.first { $0.duckId == duck.id || NativeAdapter.nativeId($0) == duck.sessionId }
    }

    /// Sends it. Answers a sentence when it could not go (nothing was sent), else nil. `opensChat` (⌘↩) lands in the Duck's chat.
    static func send(_ message: ItemComposerSend, model: AppModel, rooms: PondRoomStore) -> String? {
        // A message to the Pond's Room: a post for everyone in it, the same path as a Room message.
        guard let duck = message.target else {
            let room = rooms.model(for: message.pondId)
            if room.member, !message.attachments.isEmpty { return "Pictures and files aren\u{2019}t shared with the Owner\u{2019}s Mac yet." }
            let text = RoomMention.roomText(message.text, to: .everyone)
            let attachments = message.attachments
            let host = model.nativeHost
            Task { await room.send(text, attachments: attachments, host: host) }
            return nil
        }
        guard let sessionId = duck.sessionId else { return "\(duck.name) has no chat yet." }
        switch message.route {
        case .direct:
            // Straight into the Duck's chat, as typing in its own composer does.
            guard let session = session(of: duck, model: model) else { return "\(duck.name)\u{2019}s chat isn\u{2019}t available." }
            // Pictures go the way the chat composer's do: saved in the chat's folder, named in the message (`ImageAttachments`).
            var text = message.text
            if !message.attachments.isEmpty {
                let images = message.attachments.compactMap { a in ImageAttachments.kind(of: a.data).map { PreparedImage(data: a.data, ext: $0) } }
                do {
                    let refs = try ImageAttachments.save(images, into: session.cwd ?? "")
                    text = ImageAttachments.compose(text, refs: refs)
                } catch { return (error as? ImageAttachmentError)?.errorDescription ?? "Squeak couldn\u{2019}t save the image." }
            }
            Task { _ = await model.send(text, to: session.key) }
        case .room, .none:
            // A Member's message is words only for now (the Room's rule): pictures and files stay on the Mac they were attached on.
            let room = rooms.model(for: message.pondId)
            if room.member, !message.attachments.isEmpty { return "Pictures and files aren\u{2019}t shared with the Owner\u{2019}s Mac yet." }
            let text = RoomMention.roomText(message.text, to: .thread(sessionId: sessionId, title: duck.name))
            let attachments = message.attachments
            let host = model.nativeHost
            Task { await room.send(text, attachments: attachments, host: host) }
        }
        if message.opensChat { openChat(duck, model: model) }
        return nil
    }

    static func openChat(_ duck: ItemComposerDuck, model: AppModel) {
        guard let session = session(of: duck, model: model) else { return }
        model.open(session.key)
    }
}
