import Foundation

/// What pressing a button of a work card does, decided once. The card (`WorkCardView.press`) and the Stage's prompt bar both press
/// through this, so a decision made on the bar stamps the decider exactly as the card's own button does
/// (`work.act(card.target(for: action), action)`).
public enum WorkCardPress: Sendable, Equatable {
    /// Send `action` to Task `taskId` (the child the open moment belongs to for an answer, Allow or Deny; else the card's own).
    case act(taskId: String, action: RoomTaskAction)
    /// Open a web page (http or https only).
    case openURL(URL)
    case openChat(sessionId: String)
    /// Open the words field; sending it is `.changes(text:)`.
    case askChanges
    /// Nothing: the button is not pressable now, or its URL is not a web page.
    case ignored

    public static func resolve(_ button: WorkCardPresentation.Button, on card: WorkCard) -> WorkCardPress {
        guard button.isEnabled else { return .ignored }
        switch button.kind {
        case .act(let action): return .act(taskId: card.target(for: action), action: action)
        case .openURL(let text):
            guard let url = URL(string: text), let scheme = url.scheme, ["https", "http"].contains(scheme) else { return .ignored }
            return .openURL(url)
        case .openChat(let id): return .openChat(sessionId: id)
        case .askChanges: return .askChanges
        }
    }
}
