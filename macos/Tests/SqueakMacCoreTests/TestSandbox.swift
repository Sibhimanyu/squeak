import Foundation

/// Where a test may put things. A test never touches the owner's real home, real `UserDefaults` or real Application
/// Support folder: it makes a temp directory (removed with `cleanUp`) and, for defaults, a suite with a unique name.
/// `TestSafetyScanTests` fails the build of any test that reaches for the real ones. See `docs/agents/testing.md`.
enum TestSandbox {
    /// A fresh, empty directory under the system temp folder. The caller removes it (`defer { TestSandbox.remove(dir) }`).
    static func makeTempDirectory(_ prefix: String = "squeak-test") throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(prefix)-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    static func remove(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    /// A `UserDefaults` that is not the app's: unique suite, empty. Call `remove` when done.
    static func makeDefaults() -> (defaults: UserDefaults, remove: () -> Void) {
        let name = "squeak.test.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        return (defaults, { defaults.removePersistentDomain(forName: name) })
    }
}
