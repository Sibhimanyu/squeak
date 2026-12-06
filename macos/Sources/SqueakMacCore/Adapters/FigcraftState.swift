import Foundation

/// `/state.figcraft` (the Figcraft add-on, additive and optional): the live pictures of a Duck's Figcraft designs. The daemon
/// decides what is rendered and where; the Mac only matches the open artifact to a render and draws it. Nil from a daemon that
/// does not send it; an unreadable render is dropped, never half drawn.
public struct FigcraftState: Decodable, Sendable, Equatable {
    public struct Render: Decodable, Sendable, Equatable {
        /// The design file the picture is of (absolute).
        public var file: String
        /// The PNG on this Mac.
        public var renderPath: String
        public var renderedAt: Date?
        public var sessionId: String?
        public var projectId: String?
        /// What "Open in Figcraft" opens.
        public var openPath: String

        enum CodingKeys: String, CodingKey { case file, renderPath, renderedAt, sessionId, projectId, openPath }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            file = try c.decode(String.self, forKey: .file)
            renderPath = try c.decode(String.self, forKey: .renderPath)
            renderedAt = c.lenient(String.self, .renderedAt).flatMap(DaemonDate.parse)
            sessionId = c.lenient(String.self, .sessionId)
            projectId = c.lenient(String.self, .projectId)
            openPath = c.lenient(String.self, .openPath) ?? file
        }

        public init(file: String, renderPath: String, renderedAt: Date? = nil, sessionId: String? = nil, projectId: String? = nil, openPath: String? = nil) {
            self.file = file; self.renderPath = renderPath; self.renderedAt = renderedAt
            self.sessionId = sessionId; self.projectId = projectId; self.openPath = openPath ?? file
        }
    }

    public var installed: Bool
    public var enabled: Bool
    /// The app "Open in Figcraft" opens the file with (`open -a <openApp> <openPath>`).
    public var openApp: String
    public var renders: [Render]

    enum CodingKeys: String, CodingKey { case installed, enabled, openApp, renders }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        installed = c.lenient(Bool.self, .installed) ?? false
        enabled = c.lenient(Bool.self, .enabled) ?? false
        openApp = c.lenient(String.self, .openApp) ?? "Figcraft"
        renders = (c.lenient([Failable<Render>].self, .renders) ?? []).compactMap(\.value)
    }

    public init(installed: Bool = true, enabled: Bool = true, openApp: String = "Figcraft", renders: [Render] = []) {
        self.installed = installed; self.enabled = enabled; self.openApp = openApp; self.renders = renders
    }

    /// The render of the design at `path` (the open artifact), when the add-on is on and the picture is there. Paths match after
    /// the usual cleaning ("//", "./", "..", a trailing slash); the newest render of a file wins. Nil: the normal viewer draws it.
    public func render(forArtifact path: String) -> Render? {
        guard installed, enabled, path.hasPrefix("/") else { return nil }
        let want = Self.clean(path)
        return renders.filter { Self.clean($0.file) == want || Self.clean($0.openPath) == want }
            .max { ($0.renderedAt ?? .distantPast) < ($1.renderedAt ?? .distantPast) }
    }

    private static func clean(_ path: String) -> String { (path as NSString).standardizingPath }
}
