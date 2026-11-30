import Foundation

// Spec 22, Duck roles (slice 22.8): plain files a person writes in the Pond's `.squeak/roles` folder or their own. The daemon
// lists them (`GET /native/projects/<id>/roles`) and applies the chosen one when a Duck starts; the Mac only mirrors the list
// and draws one chip beside the model chip. There is no role editor in the app. The role's model is the daemon's decision
// (`resolveModel`); `DuckRoleModel` mirrors it only so the model chip can follow the choice.

/// One role as the picker draws it.
public struct DuckRole: Sendable, Equatable, Decodable, Identifiable {
    public enum Source: String, Sendable { case pond, personal }
    public var name: String
    public var description: String
    /// As the file wrote it (an id or a family alias such as `sonnet`); nil when the role does not say.
    public var model: String?
    public var effort: String?
    public var tools: [String]
    public var source: Source
    public var id: String { name }

    public init(name: String, description: String = "", model: String? = nil, effort: String? = nil, tools: [String] = [],
                source: Source = .pond) {
        self.name = name; self.description = description; self.model = model; self.effort = effort; self.tools = tools
        self.source = source
    }

    enum CodingKeys: String, CodingKey { case name, description, model, effort, tools, source }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        description = c.lenient(String.self, .description) ?? ""
        model = c.lenient(String.self, .model)
        effort = c.lenient(String.self, .effort)
        tools = c.lenient([String].self, .tools) ?? []
        source = c.lenient(String.self, .source).flatMap(Source.init(rawValue:)) ?? .personal
    }
}

/// `GET /native/projects/<id>/roles`. The files the daemon skipped (`invalid`) are not shown on this page, so they are not decoded.
public struct DuckRoleList: Sendable, Equatable, Decodable {
    public var roles: [DuckRole]

    public init(roles: [DuckRole] = []) { self.roles = roles }

    enum CodingKeys: String, CodingKey { case roles }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        roles = (c.lenient([Failable<DuckRole>].self, .roles) ?? []).compactMap(\.value)
    }
}

/// The model a role asks for, as the daemon's catalog knows it: an id (any case), else a Claude family alias (`opus`) that
/// is the first Claude model starting `opus-`. Mirrors `findCatalogModel` in `src/native/model-catalog.ts`, which `resolveModel` uses.
    /// The daemon alone knows a model it has seen refused this run and swaps it for its named second one (22.9); the chip shows
    /// the role's own model and the daemon starts the Duck on whichever works.
public enum DuckRoleModel {
    public static func resolve(_ requested: String?, in models: [DaemonChatModel]) -> DaemonChatModel? {
        guard let want = requested?.trimmingCharacters(in: .whitespaces).lowercased(), !want.isEmpty else { return nil }
        if let exact = models.first(where: { $0.id.lowercased() == want }) { return exact }
        guard want.allSatisfy({ $0 >= "a" && $0 <= "z" }) else { return nil }
        return models.first { $0.agent == "claude" && $0.id.hasPrefix("\(want)-") }
    }
}

/// What the role menu draws: "None (any work)", then the Pond's roles, then "Yours".
public enum DuckRoleMenu {
    public struct Row: Equatable, Sendable {
        public var name: String
        public var description: String
        /// "Sonnet · low effort", muted.
        public var meta: String
    }
    public struct Group: Equatable, Sendable {
        public var title: String
        public var rows: [Row]
    }

    public static let noneTitle = "None (any work)"

    /// A group is left out while it is empty. A Pond role replaced a personal one of the same name on the daemon, so a name shows once.
    public static func groups(_ roles: [DuckRole], models: [DaemonChatModel]) -> [Group] {
        func rows(_ source: DuckRole.Source) -> [Row] {
            roles.filter { $0.source == source }.map {
                Row(name: $0.name, description: $0.description, meta: meta($0, models: models))
            }
        }
        return [Group(title: "Pond", rows: rows(.pond)), Group(title: "Yours", rows: rows(.personal))].filter { !$0.rows.isEmpty }
    }

    /// The model (short name) and effort a role asks for, "Current model" when it names none we know.
    public static func meta(_ role: DuckRole, models: [DaemonChatModel]) -> String {
        let model = DuckRoleModel.resolve(role.model, in: models).map { ChatPresets.shortName($0.label) }
        var parts = [model ?? "Current model"]
        if let effort = role.effort, !effort.isEmpty { parts.append("\(effort) effort") }
        return parts.joined(separator: " \u{00B7} ")
    }
}

extension NativeNewChatForm {
    /// The roles this Pond offers. Nothing to pick: no chip. A chosen role the list no longer has is dropped.
    public mutating func setRoles(_ list: [DuckRole]) {
        roles = list
        if let chosen = roleName, !list.contains(where: { $0.name == chosen }) { roleName = nil; roleModelId = nil }
    }

    public var chosenRole: DuckRole? { roleName.flatMap { n in roles.first { $0.name == n } } }

    /// The chip is drawn only when the Pond has roles.
    public var showsRoleChip: Bool { !roles.isEmpty }

    /// Choosing a role sets the model chip to the role's model (and its effort when that model takes it); a role that names no
    /// known model leaves the model as it is. `nil` is "None (any work)": the model stays, free to be chosen again.
    public mutating func choose(role name: String?) {
        guard let name, let role = roles.first(where: { $0.name == name }) else { roleName = nil; roleModelId = nil; return }
        roleName = role.name
        guard let m = DuckRoleModel.resolve(role.model, in: models) else { roleModelId = nil; return }
        if let a = NewChatAgent(rawValue: m.agent), a != agent { choose(agent: a) }
        pick(modelId: m.id)
        roleModelId = m.id
        if let e = role.effort, m.levels.contains(e) { pick(effort: e) }
    }

    /// The model was picked by hand after the role set one: the role stays, the model is the person's.
    public var modelPickedAfterRole: Bool { roleName != nil && roleModelId != nil && modelId != roleModelId }

    /// The chip: "Role: None", or "Reviewer" with "· Sonnet" muted after it.
    public var roleChip: (title: String, detail: String?) {
        guard let role = chosenRole else { return ("Role: None", nil) }
        let model = chosenModel.map { ChatPresets.shortName($0.label) }
        return (role.name, model.map { "\u{00B7} \($0)" })
    }

    /// What the start request carries: the role's name, and whether the model is the person's own.
    public var roleRequest: (name: String, modelPicked: Bool)? {
        chosenRole.map { ($0.name, modelPickedAfterRole) }
    }
}
