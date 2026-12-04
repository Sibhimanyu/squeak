import Foundation

/// One value per pond, looked up by the pond's key every time it is read, never captured once. The pond page's pan strip used to
/// be cached in the view's `@State` at its first build, so after switching from pond A to pond B the body kept drawing A's strip
/// while the header read B (the pill said Dashboard over a Room). Looking the value up by the key in hand makes that
/// impossible: the answer for B is B's, whatever was built before. Creating a value is the only mutation; a lookup never resets
/// or "mounts" anything, so it is safe to call from a view body.
@MainActor
public final class PondKeyed<Value: AnyObject> {
    private var values: [String: Value] = [:]
    private let make: (String) -> Value

    public init(make: @escaping (String) -> Value) { self.make = make }

    /// The pond's value, made on first ask.
    public func value(for key: String) -> Value {
        if let v = values[key] { return v }
        let v = make(key)
        values[key] = v
        return v
    }

    /// The pond's value only if one was already made.
    public func existing(for key: String) -> Value? { values[key] }
}
