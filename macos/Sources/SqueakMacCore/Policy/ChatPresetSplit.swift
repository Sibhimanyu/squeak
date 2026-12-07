import CoreGraphics
import Foundation

/// The soft fade where the transcript meets the dock (DESIGN.md §8.10): its height, and the transcript's bottom
/// padding, which is never less than the fade so the last line stays fully readable at the end.
public enum DockFade {
    public static let height = CGFloat(Tokens.Workbench.dockFadeHeight)
    public static func bottomPadding(base: CGFloat) -> CGFloat { max(base, height + 8) }
}

/// What a choice in the model control did to an existing chat (a preset or Custom): the setup it applied and whether its split still has to reach the
/// agent (it rides in front of the NEXT message, once). Kept per chat across launches.
public struct ChatSplitRecord: Codable, Equatable, Sendable {
    public var preset: ChatPreset
    public var setup: ChatSetup
    /// True until the next message in the chat is sent.
    public var pending: Bool
    public init(preset: ChatPreset, setup: ChatSetup, pending: Bool = true) {
        self.preset = preset; self.setup = setup; self.pending = pending
    }
}

public struct ChatSplitStore: @unchecked Sendable {
    private let defaults: UserDefaults
    private static let key = "squeak.mac.chat.presetSplits"
    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    private func all() -> [String: ChatSplitRecord] {
        defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([String: ChatSplitRecord].self, from: $0) } ?? [:]
    }
    private func write(_ value: [String: ChatSplitRecord]) { defaults.set(try? JSONEncoder().encode(value), forKey: Self.key) }

    public func record(for chat: String) -> ChatSplitRecord? { all()[chat] }

    /// A preset was picked: its split is pending for the next message.
    /// `pending: false` records what a Duck was started with: its first message already carried the split.
    public func applied(_ preset: ChatPreset, setup: ChatSetup, chat: String, pending: Bool = true) {
        var v = all(); v[chat] = ChatSplitRecord(preset: preset, setup: setup, pending: pending); write(v)
    }

    /// A message was sent in the chat: a pending split has now gone with it.
    public func messageSent(chat: String) {
        var v = all()
        guard var r = v[chat], r.pending else { return }
        r.pending = false; v[chat] = r; write(v)
    }
}
