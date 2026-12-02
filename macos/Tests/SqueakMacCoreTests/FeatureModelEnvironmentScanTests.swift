import Foundation
import Testing

/// 05.18: `ArtifactsStore` and `HistoryModel` are feature models injected by environment, like `PondsModel` (05.17); a
/// `ChatsModel` is owned by `AppModel` and has no `.shared` at all; `PondRoomStore` (05.18 B) is the same kind of model. A SwiftUI view reads `@Environment(<Model>.self)`;
/// `.shared` is for non-view callers and the window roots that inject it. A hidden singleton
/// (`private var x: T { .shared }`) counts as a read.
@Suite struct FeatureModelEnvironmentScanTests {
    typealias Scan = PondsModelEnvironmentScanTests

    static let models = ["ArtifactsStore", "HistoryModel", "ChatsModel", "PondRoomStore", "SettingsModel", "UpdatesModel", "VoiceModel"]
    /// 05.19: `SettingsModel`, `UpdatesModel` and `VoiceModel` are owned by `AppModel` (no `.shared`); this is how a view
    /// would reach them without the environment.
    static let appOwnedAccessor = #"(?<![A-Za-z])(model|app|AppModel\.shared)\.(settings|updates|voice)\b"#
    /// Files allowed to read one of them inside a view: none.
    static let allowlist: [String: String] = [:]

    /// (line number, view name, model) of each view struct that reads a model's `.shared`.
    static func offendingViews(in text: String) -> [(Int, String, String)] {
        let lines = text.components(separatedBy: "\n")
        var found: [(Int, String, String)] = []
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let range = NSRange(line.startIndex..., in: line)
            guard let m = Scan.header.firstMatch(in: line, range: range) else { i += 1; continue }
            var j = i + 1
            while j < lines.count, lines[j] != "}" { j += 1 }
            let kind = (line as NSString).substring(with: m.range(at: 1))
            let name = (line as NSString).substring(with: m.range(at: 2))
            let conforms = (line as NSString).substring(with: m.range(at: 3))
            let isView = kind == "struct" && conforms.range(of: #"\bView\b|ViewModifier"#, options: .regularExpression) != nil
            if isView || (kind == "extension" && name == "View") {
                for k in i...min(j, lines.count - 1) where !lines[k].trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                    if lines[k].range(of: appOwnedAccessor, options: .regularExpression) != nil {
                        found.append((k + 1, name, "AppModel-owned feature model"))
                    }
                    for model in models where lines[k].range(of: "(?<![A-Za-z])\(model)\\.shared|(?<![A-Za-z])\(model)\\s*\\{\\s*\\.shared\\s*\\}", options: .regularExpression) != nil {
                        found.append((k + 1, name, model))
                    }
                }
            }
            i = j + 1
        }
        return found
    }

    @Test func noViewReadsAFeatureModelSingleton() throws {
        var bad: [String] = []
        for url in Scan.swiftFiles() where Self.allowlist[url.lastPathComponent] == nil {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (line, name, model) in Self.offendingViews(in: text) { bad.append("\(url.lastPathComponent):\(line) \(name) reads \(model).shared") }
        }
        #expect(bad.isEmpty, "A view reads @Environment(<Model>.self), not <Model>.shared: \(bad)")
    }

    @Test func everyWindowRootThatInjectsPondsModelAlsoInjectsTheNewModels() throws {
        var bad: [String] = []
        for url in Scan.swiftFiles() {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (i, line) in text.components(separatedBy: "\n").enumerated() where line.contains(".environment(PondsModel.shared)") {
                let t = line.trimmingCharacters(in: .whitespaces)
                if t.hasPrefix("//") { continue }
                let owned = [".settings)", ".updates)", ".voice)"].allSatisfy { line.contains(".environment(model\($0)") || line.contains(".environment(AppModel.shared\($0)") }
                if !line.contains(".environment(ArtifactsStore.shared)") || !line.contains(".environment(HistoryModel.shared)") || !line.contains(".environment(PondRoomStore.shared)") || !owned {
                    bad.append("\(url.lastPathComponent):\(i + 1)")
                }
            }
        }
        #expect(bad.isEmpty, "A root that injects PondsModel.shared must inject ArtifactsStore, HistoryModel, PondRoomStore and the model's settings, updates and voice too: \(bad)")
    }

    @Test func theSettingsUpdatesAndVoiceModelsHaveNoSharedInstance() throws {
        for file in ["Settings/SettingsModel.swift", "Settings/UpdatesModel.swift", "Settings/VoiceModel.swift"] {
            let text = try String(contentsOf: Scan.root.appendingPathComponent(file), encoding: .utf8)
            #expect(!text.contains("static let shared"), "\(file) has a .shared")
        }
    }

    @Test func chatsModelHasNoSharedInstance() throws {
        let text = try String(contentsOf: Scan.root.appendingPathComponent("Chats/ChatsModel.swift"), encoding: .utf8)
        #expect(!text.contains("static let shared"))
    }

    @Test func theScanTellsAViewFromANonViewAndSeesHiddenSingletons() {
        let direct = "struct Foo: View {\n    var body: some View { Text(HistoryModel.shared.hostId ?? \"\") }\n}\n"
        let hidden = "struct Foo: View {\n    private var store: ArtifactsStore { .shared }\n    var body: some View { EmptyView() }\n}\n"
        let model = "final class Foo {\n    func f() { _ = ArtifactsStore.shared }\n}\n"
        let remote = "struct Foo: View {\n    private var feed: RemoteArtifactsModel { RemoteArtifactsStore.shared.model(for: \"a\") }\n    var body: some View { EmptyView() }\n}\n"
        let room = "struct Foo: View {\n    private var room: PondRoomModel { PondRoomStore.shared.model(for: \"a\") }\n    var body: some View { EmptyView() }\n}\n"
        let owned = "struct Foo: View {\n    @Environment(AppModel.self) private var model\n    var body: some View { Toggle(\"x\", isOn: model.settings.flag) }\n}\n"
        let ownedApp = "struct Foo: View {\n    var body: some View { Text(AppModel.shared.updates.note ?? \"\") }\n}\n"
        let ownedRoot = "final class Foo {\n    func f() { _ = model.settings.hotKeyID }\n}\n"
        let fixed = "struct Foo: View {\n    @Environment(HistoryModel.self) private var history\n    var body: some View { EmptyView() }\n}\n"
        #expect(Self.offendingViews(in: direct).map(\.2) == ["HistoryModel"])
        #expect(Self.offendingViews(in: hidden).map(\.2) == ["ArtifactsStore"])
        #expect(Self.offendingViews(in: room).map(\.2) == ["PondRoomStore"])
        #expect(Self.offendingViews(in: owned).map(\.2) == ["AppModel-owned feature model"])
        #expect(Self.offendingViews(in: ownedApp).map(\.2) == ["AppModel-owned feature model"])
        #expect(Self.offendingViews(in: ownedRoot).isEmpty)
        #expect(Self.offendingViews(in: model).isEmpty)
        #expect(Self.offendingViews(in: remote).isEmpty)
        #expect(Self.offendingViews(in: fixed).isEmpty)
    }
}
