import SqueakMacCore

extension AppModel {
    /// An answer to a Duck's question, from the Room or the Dashboard: a question asked with the question tool is answered the way
    /// its chat card answers it (the option's words, to that request); anything else goes through the chat's own send path,
    /// marked as an answer (a letter is just the letter).
    /// Returns nil when the host took the answer, else the sentence to show on the restored card.
    func answerAsk(sessionId: String, _ text: String, threads: [RoomThread]) async -> String? {
        if let ask = threads.first(where: { $0.sessionId == sessionId })?.ask, let rid = ask.requestId,
           let option = ask.options.first(where: { $0.letter == text }) {
            let answers = NativeJSON.object([ask.question: .string(option.text)])
            return RoomAskAnswer.error(await nativeAdapter.respond(requestId: rid, allow: true, message: nil, answers: answers))
        }
        guard let s = pondDuckSession(sessionId) else { return RoomAskAnswer.failureLine("") }
        return RoomAskAnswer.error(await send(text, to: s.key, answering: true))
    }
}
