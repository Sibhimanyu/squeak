import Foundation

/// Where a Pond's Stream folders go on this Mac, as the settings page says it. The daemon owns the layout
/// (`~/squeak/<pond>/main`, `~/squeak/<pond>/streams/<stream>`): a Stream it already made names the folder; else the folder beside a
/// `main` checkout; else the layout's pattern with the Pond's name.
public enum StreamFolders {
    public static func streamsFolder(rootPath: String, pondName: String, streams: [PondStream], home: String) -> String {
        let made = streams.first { !$0.isMain && $0.path?.isEmpty == false }?.path.map { ($0 as NSString).deletingLastPathComponent }
        let beside = (rootPath as NSString).lastPathComponent == "main"
            ? ((rootPath as NSString).deletingLastPathComponent as NSString).appendingPathComponent("streams") : nil
        let path = made ?? beside ?? ((home as NSString).appendingPathComponent("squeak") as NSString).appendingPathComponent(pondName + "/streams")
        let tilde = home.isEmpty || !path.hasPrefix(home + "/") ? path : "~" + path.dropFirst(home.count)
        return tilde.hasSuffix("/") ? tilde : tilde + "/"
    }
}
