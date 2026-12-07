import Foundation

/// Everything that can change a Pond's centre, as one value. The Centre store (app side) is the only caller that applies one:
/// the switch, the swipe, Esc, and the New duck page all arrive here, so no view
/// writes the remembered page itself.
public enum CentreEvent: Equatable, Sendable {
    /// The Dashboard | Room switch (or a button that means it).
    case switchTo(PondPage)
    /// A two-finger swipe landed on a page (ignored while an item or the New duck page covers the pages).
    case swipe(to: PondPage)
    case selectItem(TabItem)
    case escape
    case startNewDuck
    /// The Stage opened over the Pond's page (a rail tool, a card, a file): it leaves the New duck page, which would hide it.
    case showStage
}

extension PondCentre {
    /// One event carried out: the next centre, what changed, and what else the store does.
    public struct Step: Equatable, Sendable {
        public var next: PondCentre
        public var effects: Effects
        /// Open the Pond's own page: leaving the New duck page.
        public var opensPond: Bool
    }

    /// The next centre for `event` from this one, and what to carry out to get there.
    public func step(_ event: CentreEvent) -> Step {
        var next = self
        switch event {
        case .switchTo(let p): next.switchTo(p)
        case .swipe(let p): next.swipe(to: p)
        case .selectItem(let t): next.selectItem(t)
        case .escape: next.escape()
        case .startNewDuck: next.startNewDuck()
        case .showStage: next.leaveNewDuck()
        }
        let e = next.effects(from: self)
        return Step(next: next, effects: e, opensPond: e.closeNewDuck)
    }
}
