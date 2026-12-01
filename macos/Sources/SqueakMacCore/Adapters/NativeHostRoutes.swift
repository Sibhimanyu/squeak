import Foundation

// The one list of the session host's routes the Mac calls from `NativeHostClient*.swift`: HTTP method, path pattern, family
// and the client methods that use it, written by hand (spec 04, no code generation). It only names routes: timeouts,
// bodies, queries and error mapping stay with the client method, and no request is made here.

/// One route of the session host (`src/native/server.ts`). `{name}` in the pattern is a path segment that `path` percent-encodes.
struct NativeRoute: Sendable, Equatable {
    enum Family: String, CaseIterable, Sendable {
        case sessions, ducks, review, queue, projects, workspaces, backlog, memory, settings, events
    }

    let family: Family
    let method: String
    let pattern: String
    /// The public `NativeHostClient` methods that reach this route (an overload is listed once per declaration). The
    /// route-table test checks that every public client method is listed exactly once, so a new method cannot skip the table.
    let clients: [String]

    init(_ family: Family, _ method: String, _ pattern: String, clients: [String]) {
        self.family = family; self.method = method; self.pattern = pattern; self.clients = clients
    }

    /// The path with each `{name}` replaced, in order, by the percent-encoded segment (as `NativeHostClient.id` does).
    func path(_ segments: String...) -> String { path(segments) }

    func path(_ segments: [String]) -> String {
        var out = ""
        var rest = Substring(pattern)
        var next = 0
        while let open = rest.firstIndex(of: "{"), let close = rest[open...].firstIndex(of: "}") {
            precondition(next < segments.count, "route \(pattern) needs more segments")
            out += rest[..<open]
            out += DaemonClient.encode(segments[next])
            next += 1
            rest = rest[rest.index(after: close)...]
        }
        precondition(next == segments.count, "route \(pattern) takes \(next) segments, got \(segments.count)")
        return out + rest
    }

    /// How many `{name}` segments the pattern has.
    var segmentCount: Int { pattern.filter { $0 == "{" }.count }
}

/// Every route, grouped by family. A new client method adds its route here (and to `all`); `NativeHostRoutesTests` fails otherwise.
enum NativeRoutes {
    // MARK: Sessions

    static let sessionList = NativeRoute(.sessions, "GET", "/native/sessions", clients: ["sessions"])
    static let sessionOne = NativeRoute(.sessions, "GET", "/native/sessions/{id}", clients: ["session"])
    static let sessionCreate = NativeRoute(.sessions, "POST", "/native/sessions", clients: ["createSession"])
    static let sessionSend = NativeRoute(.sessions, "POST", "/native/sessions/{id}/messages", clients: ["send", "sendReply"])
    static let sessionMessages = NativeRoute(.sessions, "GET", "/native/sessions/{id}/messages", clients: ["messages", "messages"])
    static let sessionTimeline = NativeRoute(.sessions, "GET", "/native/sessions/{id}/timeline", clients: ["timeline"])
    static let sessionCommands = NativeRoute(.sessions, "GET", "/native/sessions/{id}/commands", clients: ["commands"])
    static let folderCommands = NativeRoute(.sessions, "GET", "/native/commands", clients: ["commands"])
    static let sessionWarm = NativeRoute(.sessions, "POST", "/native/sessions/{id}/warm", clients: ["warm"])
    static let focus = NativeRoute(.sessions, "POST", "/native/focus", clients: ["setFocus"])
    static let sessionKeepWaiting = NativeRoute(.sessions, "POST", "/native/sessions/{id}/keep-waiting", clients: ["keepWaiting"])
    static let sessionInterrupt = NativeRoute(.sessions, "POST", "/native/sessions/{id}/interrupt", clients: ["interrupt"])
    static let sessionCompact = NativeRoute(.sessions, "POST", "/native/sessions/{id}/compact", clients: ["compact"])
    static let sessionRetry = NativeRoute(.sessions, "POST", "/native/sessions/{id}/retry", clients: ["retry"])
    static let sessionDismissError = NativeRoute(.sessions, "POST", "/native/sessions/{id}/dismiss-error", clients: ["dismissError"])
    static let sessionHandoffDraft = NativeRoute(.sessions, "POST", "/native/sessions/{id}/handoff-draft", clients: ["handoffDraft"])
    static let sessionHandoff = NativeRoute(.sessions, "POST", "/native/sessions/{id}/handoff", clients: ["handoff"])
    static let sessionMode = NativeRoute(.sessions, "POST", "/native/sessions/{id}/mode", clients: ["setMode"])
    static let sessionTitle = NativeRoute(.sessions, "POST", "/native/sessions/{id}/title", clients: ["renameSession"])
    static let sessionArchive = NativeRoute(.sessions, "POST", "/native/sessions/{id}/archive", clients: ["archiveSession"])
    static let sessionUnarchive = NativeRoute(.sessions, "POST", "/native/sessions/{id}/unarchive", clients: [])
    static let sessionModel = NativeRoute(.sessions, "POST", "/native/sessions/{id}/model", clients: ["setModel"])

    // MARK: Ducks and ducklings

    static let ducklingOne = NativeRoute(.ducks, "GET", "/native/sessions/{id}/ducklings/{task}", clients: ["duckling"])
    static let ducklingStop = NativeRoute(.ducks, "POST", "/native/sessions/{id}/ducklings/{task}/stop", clients: ["stopDuckling"])
    static let duckPlace = NativeRoute(.ducks, "POST", "/native/ducks/{id}/place", clients: ["placeDuck"])
    static let duckDelete = NativeRoute(.ducks, "DELETE", "/native/ducks/{id}", clients: ["deleteDuck"])
    static let duckState = NativeRoute(.ducks, "POST", "/native/ducks/{id}/state", clients: ["setDuckOpen"])
    static let projectRoles = NativeRoute(.ducks, "GET", "/native/projects/{id}/roles", clients: ["roles"])

    // MARK: Requests, rules and review comments

    static let requestRespond = NativeRoute(.review, "POST", "/native/requests/{id}", clients: ["respond", "allowForSession", "allowEditsForChat"])
    static let ruleList = NativeRoute(.review, "GET", "/native/sessions/{id}/rules", clients: ["rules"])
    static let ruleRemove = NativeRoute(.review, "DELETE", "/native/sessions/{id}/rules/{rule}", clients: ["removeRule"])
    static let requestList = NativeRoute(.review, "GET", "/native/sessions/{id}/requests", clients: ["openRequests"])
    static let commentList = NativeRoute(.review, "GET", "/native/sessions/{id}/comments", clients: ["comments"])
    static let commentAdd = NativeRoute(.review, "POST", "/native/sessions/{id}/comments", clients: ["addComment"])
    static let commentResolve = NativeRoute(.review, "POST", "/native/sessions/{id}/comments/{comment}/resolve", clients: ["resolveComment"])

    // MARK: Queue and pending

    static let queueList = NativeRoute(.queue, "GET", "/native/sessions/{id}/queue", clients: ["queue"])
    static let queueRemove = NativeRoute(.queue, "DELETE", "/native/sessions/{id}/queue/{item}", clients: ["removeQueued"])
    static let queueEdit = NativeRoute(.queue, "PATCH", "/native/sessions/{id}/queue/{item}", clients: ["editQueued"])
    static let pendingHold = NativeRoute(.queue, "PATCH", "/native/sessions/{id}/pending/{item}", clients: ["holdQueued"])
    static let pendingList = NativeRoute(.queue, "GET", "/native/sessions/{id}/pending", clients: ["pending"])
    static let queueSteer = NativeRoute(.queue, "POST", "/native/sessions/{id}/queue/{item}/steer", clients: ["steerQueued"])
    static let pendingSendNow = NativeRoute(.queue, "POST", "/native/sessions/{id}/pending/{item}/send-now", clients: ["sendSteerNow"])

    // MARK: Projects, ponds and their icons

    static let projectList = NativeRoute(.projects, "GET", "/native/projects", clients: ["projects"])
    static let projectAdd = NativeRoute(.projects, "POST", "/native/projects", clients: ["addProject"])
    static let projectClone = NativeRoute(.projects, "POST", "/native/projects/clone", clients: ["cloneProject"])
    static let projectPrefs = NativeRoute(.projects, "PATCH", "/native/projects/{key}/prefs", clients: ["setProjectPrefs"])
    static let labelList = NativeRoute(.projects, "GET", "/native/labels", clients: ["labels"])
    static let directory = NativeRoute(.projects, "GET", "/native/directory", clients: ["directory"])
    static let pondOrderGet = NativeRoute(.projects, "GET", "/native/pond-order", clients: ["pondOrder"])
    static let pondOrderSet = NativeRoute(.projects, "PUT", "/native/pond-order", clients: ["setPondOrder"])
    static let projectIconGet = NativeRoute(.projects, "GET", "/native/projects/{key}/icon", clients: ["projectIcon"])
    static let projectIconSet = NativeRoute(.projects, "PUT", "/native/projects/{key}/icon", clients: ["setProjectIcon"])
    static let projectIconRemove = NativeRoute(.projects, "DELETE", "/native/projects/{key}/icon", clients: ["removeProjectIcon"])

    // MARK: Workspaces and pickers

    static let workspaceList = NativeRoute(.workspaces, "GET", "/native/projects/{id}/workspaces", clients: ["workspaces"])
    static let workspaceCreate = NativeRoute(.workspaces, "POST", "/native/projects/{id}/workspaces", clients: ["createWorkspace", "createWorkspace"])
    static let suggestStream = NativeRoute(.workspaces, "GET", "/native/projects/{id}/suggest-stream", clients: ["suggestStream"])
    static let branchList = NativeRoute(.workspaces, "GET", "/native/projects/{id}/branches", clients: ["branches"])
    static let pullList = NativeRoute(.workspaces, "GET", "/native/projects/{id}/pulls", clients: ["pulls"])
    static let issueList = NativeRoute(.workspaces, "GET", "/native/projects/{id}/issues", clients: ["issues"])

    // MARK: Backlog and routines

    static let backlogList = NativeRoute(.backlog, "GET", "/native/projects/{id}/backlog", clients: ["backlog"])
    static let backlogAdd = NativeRoute(.backlog, "POST", "/native/projects/{id}/backlog", clients: ["addBacklog"])
    static let backlogRemove = NativeRoute(.backlog, "DELETE", "/native/backlog/{id}", clients: ["removeBacklog"])
    static let routineList = NativeRoute(.backlog, "GET", "/native/projects/{id}/routines", clients: ["routines"])
    static let routineAdd = NativeRoute(.backlog, "POST", "/native/projects/{id}/routines", clients: ["addRoutine"])
    static let routineEnable = NativeRoute(.backlog, "PATCH", "/native/routines/{id}", clients: ["setRoutineEnabled"])
    static let routineRemove = NativeRoute(.backlog, "DELETE", "/native/routines/{id}", clients: ["removeRoutine"])
    static let routineRun = NativeRoute(.backlog, "POST", "/native/routines/{id}/run", clients: ["runRoutine"])

    // MARK: Memory

    static let memoryList = NativeRoute(.memory, "GET", "/native/projects/{id}/memory", clients: ["memory"])
    static let memoryAdd = NativeRoute(.memory, "POST", "/native/projects/{id}/memory", clients: ["addMemory"])
    static let memoryEdit = NativeRoute(.memory, "PATCH", "/native/projects/{id}/memory/{entry}", clients: ["editMemory"])
    static let memoryDelete = NativeRoute(.memory, "DELETE", "/native/projects/{id}/memory/{entry}", clients: ["deleteMemory"])
    static let memorySeen = NativeRoute(.memory, "POST", "/native/projects/{id}/memory/seen", clients: ["markMemorySeen"])

    // MARK: Agent settings

    static let agentSettingsGet = NativeRoute(.settings, "GET", "/native/agent-settings", clients: ["claudeAiConnectors", "deciderModel"])
    static let agentSettingsSet = NativeRoute(.settings, "PUT", "/native/agent-settings", clients: ["setClaudeAiConnectors", "setDeciderModel"])

    // MARK: Events

    static let sessionStream = NativeRoute(.events, "GET", "/native/sessions/{id}/stream", clients: ["stream"])

    /// The whole table, in family order.
    static let all: [NativeRoute] = [
        sessionList, sessionOne, sessionCreate, sessionSend, sessionMessages, sessionTimeline, sessionCommands, folderCommands, sessionWarm, focus,
        sessionKeepWaiting, sessionInterrupt, sessionCompact, sessionRetry, sessionDismissError, sessionHandoffDraft, sessionHandoff, sessionMode,
        sessionTitle, sessionArchive, sessionUnarchive, sessionModel,
        ducklingOne, ducklingStop, duckPlace, duckDelete, duckState, projectRoles,
        requestRespond, ruleList, ruleRemove, requestList, commentList, commentAdd, commentResolve,
        queueList, queueRemove, queueEdit, pendingHold, pendingList, queueSteer, pendingSendNow,
        projectList, projectAdd, projectClone, projectPrefs, labelList, directory, pondOrderGet, pondOrderSet, projectIconGet, projectIconSet, projectIconRemove,
        workspaceList, workspaceCreate, suggestStream, branchList, pullList, issueList,
        backlogList, backlogAdd, backlogRemove, routineList, routineAdd, routineEnable, routineRemove, routineRun,
        memoryList, memoryAdd, memoryEdit, memoryDelete, memorySeen,
        agentSettingsGet, agentSettingsSet,
        sessionStream,
    ]
}
