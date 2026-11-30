import Foundation

/// "on Asha\u{2019}s MacBook": the mark on a thread a member runs with their own agent on their own Mac. Flotilla is named only
/// by the "Powered by Flotilla" mark (`FlotillaMark`), never here.
public enum PondPoweredBy {
    public static func line(nest: String?) -> String {
        let n = nest?.trimmingCharacters(in: .whitespaces) ?? ""
        return n.isEmpty ? "on their Mac" : "on \(n)"
    }
}

/// The words and site of the "Powered by Flotilla" mark on shared-Pond surfaces (docs/specs/23-ui-polish.md item 3).
public enum FlotillaMark {
    public static let label = "Powered by Flotilla"
    public static let site = URL(string: "https://sibhimanyu.github.io/flotilla/")!
}
