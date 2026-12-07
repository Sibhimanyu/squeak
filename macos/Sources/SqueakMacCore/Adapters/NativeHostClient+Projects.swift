import Foundation

// The projects family of the host client: ponds (projects), their prefs, labels, directory, saved order and icons, and adding
// or cloning a project. Routes: `NativeRoutes` projects. Must not name a path: every call goes through a `NativeRoutes` entry.

extension NativeHostClient {
    private struct Projects: Decodable { var projects: [NativeProject] }
    private struct LabelList: Decodable { var labels: [PondLabelCount] }
    private struct OneProject: Decodable { var project: NativeProject }

    public func projects() async throws -> [NativeProject] {
        try await decode(Projects.self, try await call(NativeRoutes.projectList)).projects
    }

    /// `PATCH /native/projects/<key>/prefs`: only the keys given change.
    public func setProjectPrefs(key: String, hidden: Bool? = nil, labels: [String]? = nil, colour: String?? = nil) async throws {
        var body: [String: NativeJSON] = [:]
        if let hidden { body["hidden"] = .bool(hidden) }
        if let labels { body["labels"] = .array(labels.map { .string($0) }) }
        if let colour { body["colour"] = colour.map { .string($0) } ?? .null }
        _ = try await call(NativeRoutes.projectPrefs, key, body: .object(body))
    }

    /// `GET /native/labels`: every label in use and how many ponds carry it.
    public func labels() async throws -> [PondLabelCount] {
        try await decode(LabelList.self, try await call(NativeRoutes.labelList)).labels
    }

    /// `GET /native/directory`: the pond directory; nil when the host is older than the route (404).
    public func directory() async throws -> PondDirectory? {
        do { return try await decode(PondDirectory.self, try await call(NativeRoutes.directory, timeout: DirectoryLoad.timeout)) }
        catch NativeHostError.http(404, _) { return nil }
    }

    /// `GET /native/pond-order`: nil when the host is older than the route (404).
    public func pondOrder() async throws -> PondOrderState? {
        do { return try await decode(PondOrderState.self, try await call(NativeRoutes.pondOrderGet)) }
        catch NativeHostError.http(404, _) { return nil }
    }

    /// `PUT /native/pond-order`: only the keys given change. False when the host is older than the route.
    @discardableResult
    public func setPondOrder(mode: PondOrderMode? = nil, order: [String]? = nil) async throws -> Bool {
        var body: [String: NativeJSON] = [:]
        if let mode { body["mode"] = .string(mode.rawValue) }
        if let order { body["order"] = .array(order.map { .string($0) }) }
        do { _ = try await call(NativeRoutes.pondOrderSet, body: .object(body)); return true }
        catch NativeHostError.http(404, _) { return false }
    }

    /// The pond's own icon (PNG bytes), nil when it has none.
    public func projectIcon(key: String) async throws -> Data? {
        do { return try await call(NativeRoutes.projectIconGet, key) }
        catch NativeHostError.http(404, _) { return nil }
    }

    /// `PUT /native/projects/<key>/icon` with a PNG or JPEG as a data URL.
    public func setProjectIcon(key: String, image: Data, mime: String) async throws {
        let url = "data:\(mime);base64,\(image.base64EncodedString())"
        _ = try await call(NativeRoutes.projectIconSet, key, body: .object(["icon": .string(url)]), timeout: 20)
    }

    public func removeProjectIcon(key: String) async throws {
        _ = try await call(NativeRoutes.projectIconRemove, key)
    }

    /// `POST /native/ponds/<id>/streams/clean-landed` (the native project id): removes the merged, clean, chat-free copies the
    /// Streams count as `landedLeftovers`, judged again by the host now. Answers what it removed and what it left, with why.
    public func cleanLandedStreams(pondId: String) async throws -> StreamCleanResult {
        try await decode(StreamCleanResult.self, try await call(NativeRoutes.streamsCleanLanded, pondId, body: .object([:]), timeout: 120))
    }

    /// `POST /native/ponds/<id>/streams/clean-finished` (the native project id): removes the worktree folders of the Streams the
    /// daemon calls finished and keeps their branches. Answers the branches it removed and the ones it skipped, with why.
    public func cleanFinishedStreams(pondId: String) async throws -> StreamCleanResult {
        try await decode(StreamCleanResult.self, try await call(NativeRoutes.streamsCleanFinished, pondId, body: .object([:]), timeout: 120))
    }

    /// `POST /native/ponds/<id>/streams/<streamId>/clean` (the Stream page's Clean up): removes that one Stream's working copy
    /// only when the host, judging again now, allows it; keeps its branch. Answers what it removed or why it left it.
    public func cleanStream(pondId: String, streamId: String) async throws -> StreamCleanResult {
        try await decode(StreamCleanResult.self, try await call(NativeRoutes.streamClean, pondId, streamId, body: .object([:]), timeout: 120))
    }

    public func addProject(rootPath: String, name: String? = nil) async throws -> NativeProject {
        var body: [String: NativeJSON] = ["rootPath": .string(rootPath)]
        if let n = Self.typed(name) { body["name"] = .string(n) }
        return try await decode(OneProject.self, try await call(NativeRoutes.projectAdd, body: .object(body), timeout: 30)).project
    }

    /// `POST /native/projects {blank: true, name}`: a Pond from scratch. The daemon makes its folder (~/squeak/<pond>/main) and
    /// answers the project with that path; this Mac creates nothing on disk.
    public func createBlankPond(name: String) async throws -> NativeProject {
        let body: [String: NativeJSON] = ["blank": .bool(true), "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines))]
        return try await decode(OneProject.self, try await call(NativeRoutes.projectAdd, body: .object(body), timeout: 30)).project
    }

    /// Clones `owner/repo`, an https URL or an ssh address into the daemon's folder layout (~/squeak/<name>/main) and adds it as a project.
    public func cloneProject(url: String, name: String? = nil) async throws -> NativeProject {
        var body: [String: NativeJSON] = ["url": .string(url)]
        if let n = Self.typed(name) { body["name"] = .string(n) }
        return try await decode(OneProject.self, try await call(NativeRoutes.projectClone, body: .object(body), timeout: 900)).project
    }
}
