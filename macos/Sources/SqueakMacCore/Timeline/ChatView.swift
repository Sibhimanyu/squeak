import Foundation
import Observation

/// One chat, as every place that shows it sees it: the host's record, the card that waits on the person, the queue
/// stack, the timeline, the text being written. There is exactly one per followed chat (`ChatFollowers` makes it on the
/// first claim and keeps it, the same instance, across a restart of the follow), so the workbench under a page, the
/// Room's zoom layer and a docked panel can never disagree: they read the same object. What is genuinely per place
/// (scroll, expanded steps, the composer) is the place's own view state and never lives here.
///
/// The writes come from one place: the follow (`ChatLive`) says what changed, `apply` copies it in, and a change from a
/// follow that has since been replaced (an older run) is dropped. The streaming text is a separate observable
/// (`stream`) so a token never invalidates a view that reads the timeline.
@MainActor @Observable
public final class ChatView {
    public let key: SessionKey
    public private(set) var info: NativeSession?
    public private(set) var card: NativeCard?
    /// The queue stack above the composer. Change it only through `updatePending`.
    public private(set) var pending = NativePendingStack()
    public private(set) var timeline: TurnTimeline
    /// What opens under tool rows, by step id.
    public private(set) var details: [String: ToolDetail] = [:]
    /// The current question card's answers so far; per card, so shared by every place.
    public var flow: NativeQuestionFlow?
    /// A card action is in flight.
    public var busy = false
    /// Runs the action that failed again; set only for a failure on the host's side.
    public var retry: (() -> Void)?
    /// The chat's allow rules; nil when the host has no rules route, so the inspector hides the section.
    public var rules: [NativeRule]?
    public var rulesNote: String?
    /// A deny's reason is typed into the composer; this is the last mode the person picked, shown at once.
    public var modeOverride: ComposerMode?
    /// The agent's message as it is being written (a leaf view reads it; nothing else does).
    @ObservationIgnored public let stream = StreamingTextBuffer()

    /// The current follow, and which run of the follow it is. A change from any other run is stale.
    @ObservationIgnored public private(set) var live: ChatLive?
    @ObservationIgnored public private(set) var run = 0

    init(key: SessionKey, timeline: TurnTimeline) {
        self.key = key
        self.timeline = timeline
    }

    public var mode: ComposerMode? { modeOverride ?? info.map { NativeModes.composerMode($0.permissionMode) } }

    /// Newest message seq the follow delivered.
    public var lastSeq: Int { live?.lastSeq ?? 0 }

    /// The follow's timeline sync (what the Mac's own presentation reads from).
    public var sync: ChatSync? { live?.sync }

    // MARK: Wiring (ChatFollowers)

    /// Takes `live` as this chat's follow (the first, or the one after a restart). It starts from what this chat shows, so a
    /// restart blanks nothing; returns the run number its changes must carry.
    func bind(_ live: ChatLive) -> Int {
        run += 1
        self.live = live
        live.resume(info: info, card: card, pending: pending)
        return run
    }

    /// A chat shown with no follow behind it (a demo run).
    func seed(info: NativeSession?, card: NativeCard?) {
        self.info = info
        take(card: card)
    }

    /// Copies what `from` says changed. False (and nothing written) when it is not the current run.
    @discardableResult
    func apply(_ change: ChatLive.Change, of from: ChatLive, run fromRun: Int) -> Bool {
        guard fromRun == run, from === live else { return false }
        switch change {
        case .info:
            if let next = from.info, next != info { info = next }
        case .card:
            take(card: from.card)
        case .pending:
            pending = from.pending
        case .timeline(let c):
            switch c {
            case .delta: stream.push(from.sync.streamingText)
            case .timeline, .event:
                timeline = from.sync.timeline
                if details != from.sync.details { details = from.sync.details }
                if c == .event { stream.push(from.sync.streamingText, force: true) }
            }
        case .nudgeBroker, .observe, .reconnected: break
        }
        return true
    }

    /// A new request opens its question flow; a card that went leaves the flow as it was.
    private func take(card next: NativeCard?) {
        card = next
        if let next { flow = next.kind == .question ? NativeQuestionFlow(texts: next.questionTexts) : nil }
    }

    // MARK: Verbs

    /// A press of Send (or an answer): the follow's watchdog expects the host to say something within moments.
    public func sendPressed(at pressed: ContinuousClock.Instant = .now) { live?.sendPressed(at: pressed) }

    /// A press of Send on an idle chat: its row exists before anything is sent.
    public func rowPressed(nonce: UUID, text: String, midTurn: Bool = false, steer: Bool = false) {
        live?.sync.sendPressed(nonce: nonce, text: text, midTurn: midTurn, steer: steer)
    }

    public func sendFailed(nonce: UUID, reason: String) { live?.sync.sendFailed(nonce: nonce, reason: reason) }
    public func discard(id: String) { live?.sync.discard(id: id) }

    /// The next older page of turns, placed above without moving what is shown.
    public func loadEarlier() { live?.sync.loadEarlier() }

    /// Changes the queue stack through the follow (which owns it), or directly when none runs.
    public func updatePending(_ body: (inout NativePendingStack) -> Void) {
        if let live, !live.isClosed { live.updatePending(body) } else { body(&pending) }
    }

    /// Reads the host's queue stack and shows it.
    public func refreshPending() async { await live?.refreshPending() }

    /// The host's record was read elsewhere (after a mode or model change).
    public func adopt(info read: NativeSession) {
        if let live, !live.isClosed { live.adopt(info: read) } else if info != read { info = read }
    }

    /// Requests the host lists: the card is the first one.
    public func show(requests: [NativeRequest]) { live?.show(requests: requests) }

    /// The card was answered here: it goes now, in every place, so a double press cannot answer twice.
    public func clearCard() { live?.clearCard() }
}
