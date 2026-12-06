import Foundation
import Observation
import SqueakMacCore
import SwiftUI

// The Stage's model: one per Pond, held by `StageStore` (owned by `AppModel`, so no environment injection: a view reads
// `model.stages.model(for: pond)`). Every decision is `StageState` and `StageRouting` in Core; this carries them out: it animates
// the layer first, loads the work on the next turn of the run loop (the zoom's rule), claims the Duck's chat for the bar and the
// drawer (the zoom's `beginRoomZoomChat` / `endRoomZoomChat` pattern) and, when Esc closes it, puts the origin back.

@MainActor @Observable
final class StageModel {
    let pond: String
    private(set) var state = StageState()
    /// The pending end-of-animation step (closing clears the layer once the animation is done).
    @ObservationIgnored private var settleTask: Task<Void, Never>?
    /// The chat that was loaded when the Stage claimed the Duck's chat, loaded again when it lets go.
    @ObservationIgnored private var resumeChat: SessionKey?
    @ObservationIgnored private var claimedKey: SessionKey?
    /// The bar is being dragged: how far (points, negative is up), so the card follows the finger.
    var dragTranslation: Double?
    /// The chip the layer grew from (a Room card's thumbnail or file chip), while the Stage is up; nil for every other way in.
    private(set) var chip: StageChipOrigin?

    init(pond: String) { self.pond = pond }

    var isUp: Bool { state.isOpen }
    var showsLayer: Bool { state.showsLayer }

    // MARK: Opening

    /// Opens `entry`. `duck` is the Duck the work came from (a session key); nil falls to the Pond's most recently active Open Duck.
    /// While the Stage is up the work is replaced and the first origin stays.
    @discardableResult
    func open(_ entry: StageEntry, duck: SessionKey?, chip: StageChipOrigin? = nil, app: AppModel) -> StageState.Opened {
        PerfSignpost.begin(.stageOpen)
        settleTask?.cancel()
        let wasUp = state.isOpen
        let barDuck = duck?.stringValue ?? defaultDuck(app: app)?.stringValue
        let opened: StageState.Opened
        if wasUp {
            // Replacing the work: no layer animation, only the work swaps (its viewer animates itself).
            opened = state.open(entry.work, origin: entry.origin, duck: duck?.stringValue)
        } else {
            leaveZoom(entry.origin, app: app)
            // The layer grows out of the chip only while that chip is on screen now.
            self.chip = chip.flatMap { StageGeometry.growsFromChip(chip: $0.id, mounted: StageChipRegistry.shared.mounted) ? $0 : nil }
            opened = withAnimation(Motion.standard) { state.open(entry.work, origin: entry.origin, duck: barDuck) }
        }
        if wasUp, state.duckSessionKey == nil, let barDuck { state.setDuck(barDuck) }
        // Animate first: the layer's surface and breadcrumb need nothing from the work; it loads on the next turn, after that
        // frame is committed.
        DispatchQueue.main.async { [weak self, weak app] in
            MainActor.assumeIsolated {
                guard let self, let app, self.state.isOpen else { return }
                self.state.settle()
                self.claimChat(app: app)
            }
        }
        return opened
    }

    /// A toolbar icon while the Stage is up: the kind's last work, else that tool's list. False when the Stage is not up.
    @discardableResult
    func switchTool(_ tool: RailTool) -> Bool { withAnimation(Motion.quick) { state.switchTool(tool) } }

    /// The Duck on the bar changed (the Pond's active Duck moved on, or none is left).
    func setDuck(_ key: SessionKey?, app: AppModel) {
        guard state.isOpen else { return }
        state.setDuck(key?.stringValue)
        claimChat(app: app)
    }

    // MARK: Drawer

    @discardableResult
    func openDrawer() -> Bool { withAnimation(Motion.standard) { state.openDrawer() } }

    @discardableResult
    func closeDrawer() -> Bool { withAnimation(Motion.standard) { state.closeDrawer() } }

    /// The bar's drag ended: the drawer follows the drag rule (`StageDrawer.dragEnded`).
    func dragEnded(translation: Double, height: Double) {
        withAnimation(Motion.standard) {
            state.dragEnded(translation: translation, height: height)
            dragTranslation = nil
        }
    }

    // MARK: Closing

    /// Esc: the drawer first, then the Stage and the origin comes back. False when nothing was open (the window's own Esc goes on).
    @discardableResult
    func escape(app: AppModel) -> Bool {
        var next = state
        let step = next.escape()
        switch step {
        case .nothing: return false
        case .closedDrawer: closeDrawer(); return true
        case .closed(let origin): close(origin: origin, app: app); return true
        }
    }

    /// The Stage goes with an animation; the origin returns when it has settled.
    func close(app: AppModel) {
        guard let origin = state.origin else { return }
        close(origin: origin, app: app)
    }

    private func close(origin: StageOrigin, app: AppModel) {
        settleTask?.cancel()
        withAnimation(Motion.standard) { _ = state.close() }
        let seconds = MotionToken.standard.resolved(reduceMotion: Motion.reduceMotion).duration + 0.05
        settleTask = Task { [weak self, weak app] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self, let app else { return }
            self.finishClosing(origin: origin, app: app)
        }
    }

    private func finishClosing(origin: StageOrigin, app: AppModel) {
        state.settle()
        chip = nil
        let landing = StageRouting.landing(after: origin)
        // A re-zoom takes the chat over again by itself: letting go first would load the chat under the Room for one turn.
        releaseChat(app: app, reload: { if case .rezoom = landing { false } else { true } }())
        switch landing {
        case .rezoom(let key): if let key = SessionKey(stringValue: key) { app.openDuck(key, from: "stage") }
        case .chat(let key): if let key = SessionKey(stringValue: key), app.location.chatKey != key { app.selectChatPage(key) }
        case .room, .dashboard: break
        }
    }

    /// The Stage leaves with no animation (another Pond or page took over, or "Close" in the drawer's menu).
    func dismiss(app: AppModel) {
        settleTask?.cancel()
        guard state.showsLayer else { return }
        state.dismiss()
        chip = nil
        dragTranslation = nil
        releaseChat(app: app, reload: true)
    }

    // MARK: The Duck's chat

    private func claimChat(app: AppModel) {
        // A chat page already holds its chat; the Stage never moves it.
        guard app.location.chatKey == nil else { return }
        guard let raw = state.duckSessionKey, let key = SessionKey(stringValue: raw), app.session(key) != nil else {
            if claimedKey != nil { releaseChat(app: app, reload: true) }
            return
        }
        guard claimedKey != key else { return }
        if claimedKey == nil { resumeChat = app.lastChat }
        claimedKey = key
        app.beginRoomZoomChat(key)
    }

    private func releaseChat(app: AppModel, reload: Bool) {
        guard claimedKey != nil else { return }
        let restore = resumeChat
        claimedKey = nil; resumeChat = nil
        app.endRoomZoomChat(restore: restore, reload: reload && app.location.isPondRoute && app.roomZoomChat == app.lastChat)
    }

    /// A Stage opened from the zoom takes its place: the zoom layer leaves at once, and the chat claim it held is handed over.
    private func leaveZoom(_ origin: StageOrigin, app: AppModel) {
        guard case .zoom = origin, let project = PondsModel.shared.native(key: pond) else { return }
        let room = PondRoomStore.shared.model(for: project.id)
        guard room.zoom.isActive else { return }
        resumeChat = room.zoomResume
        claimedKey = app.roomZoomChat
        room.dismissZoom(app: app, putBackChat: false)
        // `dismissZoom` ended the zoom's claim; the Stage holds the same chat from now on.
        if let key = claimedKey { app.beginRoomZoomChat(key) }
    }

    /// The Duck the Pond would put on the bar when the work names none: its most recently active Open Duck.
    private func defaultDuck(app: AppModel) -> SessionKey? {
        guard let project = PondsModel.shared.native(key: pond) else { return nil }
        let ducks = RoomRosterStore.shared.model(for: project.id).list
        let candidates: [StageRouting.DuckCandidate] = ducks.compactMap { duck in
            guard let session = app.allSessions.first(where: { $0.duckId == duck.id || NativeAdapter.nativeId($0) == duck.currentSessionId })
            else { return nil }
            return .init(sessionKey: session.key.stringValue, lastActive: session.lastActivityAt, isOpen: duck.isOpen)
        }
        return StageRouting.duck(preferred: nil, candidates: candidates).flatMap { SessionKey(stringValue: $0) }
    }
}

/// One `StageModel` per Pond, created on first use. Owned by `AppModel` (`model.stages`).
@MainActor @Observable
final class StageStore {
    @ObservationIgnored private var models: [String: StageModel] = [:]

    func model(for pond: String) -> StageModel {
        if let m = models[pond] { return m }
        let m = StageModel(pond: pond)
        models[pond] = m
        return m
    }

    /// The Stage that is up now, if any (at most one Pond is on screen).
    var current: StageModel? { models.values.first { $0.showsLayer } }
}
