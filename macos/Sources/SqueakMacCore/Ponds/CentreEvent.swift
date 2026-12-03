import Foundation

/// Everything that can change a Pond's centre, as one value. The Centre store (app side) is the only caller that applies one:
/// the switch, the swipe, Esc, a deep link, the tab strip's close and the way back from a tab all arrive here, so no view
/// writes the remembered page itself.
public enum CentreEvent: Equatable, Sendable {
    /// The Dashboard | Room switch (or a button that means it).
    case switchTo(PondPage)
    /// A two-finger swipe landed on a page (ignored while a Duck, item or the New duck page covers the pages).
    case swipe(to: PondPage)
    case selectDuck(String)
    case selectItem(TabItem)
    /// A Room message names a Duck.
    case deepLink(duck: String)
    case escape
    case startNewDuck
    /// A tab closed with nowhere else to go: back to `backTo` of the Pond.
    case tabClosed(backTo: PondPage)
    /// The last tab opened from a Pond's page closed: back to the page it was opened from, in that Pond (maybe not the one on screen).
    case goBack(to: PondPage)
}

extension PondCentre {
    /// One event carried out: the next centre, what changed, and what else the store does.
    public struct Step: Equatable, Sendable {
        public var next: PondCentre
        public var effects: Effects
        /// Open the Pond's own page: leaving a Duck or the New duck page, or a tab that closed.
        public var opensPond: Bool
        /// Only the way back keeps the origin stack; any other Pond opening on its own starts it over.
        public var keepsOrigin: Bool
    }

    /// The next centre for `event` from this one, and what to carry out to get there.
    public func step(_ event: CentreEvent) -> Step {
        var next = self
        var forcesPond = false, keeps = false
        switch event {
        case .switchTo(let p): next.switchTo(p)
        case .swipe(let p): next.swipe(to: p)
        case .selectDuck(let d): next.selectDuck(d)
        case .selectItem(let t): next.selectItem(t)
        case .deepLink(let d): next.deepLink(duck: d)
        case .escape: next.escape()
        case .startNewDuck: next.startNewDuck()
        case .tabClosed(let p): next.switchTo(p); forcesPond = true
        case .goBack(let p): next.switchTo(p); forcesPond = true; keeps = true
        }
        let e = next.effects(from: self)
        return Step(next: next, effects: e, opensPond: forcesPond || e.leaveDuck || e.closeNewDuck, keepsOrigin: keeps)
    }
}
