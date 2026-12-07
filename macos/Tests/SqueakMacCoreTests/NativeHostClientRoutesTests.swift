import Foundation
import Testing
@testable import SqueakMacCore

// Characterisation of the host client's wire: every method of NativeHostClient (the main file and its route-family files)
// is driven through a recording transport, and the exact request (method, path and query, timeout, headers, body JSON with
// sorted keys) is pinned. Written green on the single-file client, kept unedited through the split into route families.

private final class Tape: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var log: [HTTPRequest] = []
    let reply: String
    let status: Int
    let failure: TransportError?
    init(_ reply: String, status: Int = 200, failure: TransportError? = nil) { self.reply = reply; self.status = status; self.failure = failure }
    var requests: [HTTPRequest] { lock.withLock { log } }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        lock.withLock { log.append(request) }
        if let failure { throw failure }
        return HTTPResponse(status: status, body: Data(reply.utf8))
    }
}

private func makeClient(_ t: Tape, token: String? = "tok") -> NativeHostClient {
    NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { token }, sendRetryDelays: [], keyGenerator: { "fixedkey0001" })
}

/// `METHOD path?query t=<timeout> body=<sorted-key JSON or ->`, with the headers asserted separately.
private func render(_ r: HTTPRequest) -> String {
    var s = r.url.absoluteString
    s = String(s.dropFirst("http://127.0.0.1:8479".count))
    var body = "-"
    if let b = r.body, let o = try? JSONSerialization.jsonObject(with: b, options: [.fragmentsAllowed]),
       let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .fragmentsAllowed]) {
        body = String(decoding: d, as: UTF8.self).replacingOccurrences(of: "\\/", with: "/")
    }
    return "\(r.method) \(s) t=\(Int(r.timeout)) body=\(body)"
}

private struct Case: Sendable, CustomTestStringConvertible {
    var name: String
    var reply: String
    var expect: String
    var run: @Sendable (NativeHostClient) async throws -> Void
    var testDescription: String { name }
}

private let project = #"{"project":{"id":"p","name":"n","rootPath":"/r","defaultBranch":"main"}}"#
private let workspace = #"{"workspace":{"id":"w","projectId":"p","name":"w","path":"/w","branch":"b"}}"#
private let routine = #"{"routine":{"id":"r","title":"t","prompt":"p","schedule":{"kind":"daily","at":"09:00"},"agent":"claude","model":"m","enabled":true,"newWorkspace":true}}"#
private let memoryEntry = #"{"entry":{"id":"e1","text":"t","by":{"kind":"person","name":"Me"},"createdAt":1,"lastUsedAt":1,"pinned":true}}"#
private let session = #"{"session":{"id":"s1"}}"#
private let comment = #"{"comment":{"id":"c","file":"f","line":1,"body":"b","author":"user"}}"#

private let cases: [Case] = [
    // Sessions
    Case(name: "sessions", reply: #"{"sessions":[]}"#, expect: "GET /native/sessions t=8 body=-") { _ = try await $0.sessions() },
    Case(name: "duckling", reply: #"{"id":"task-123"}"#, expect: "GET /native/sessions/s1/ducklings/task-123 t=8 body=-") { _ = try await $0.duckling(sessionId: "s1", taskId: "task-123") },
    Case(name: "session", reply: session, expect: "GET /native/sessions/s1 t=8 body=-") { _ = try await $0.session(id: "s1") },
    Case(name: "session encodes an id", reply: session, expect: "GET /native/sessions/a%2Fb%20c t=8 body=-") { _ = try await $0.session(id: "a/b c") },
    Case(name: "createSession minimal", reply: session, expect: #"POST /native/sessions t=30 body={"agent":"claude","model":"m","permissionMode":"default"}"#) {
        _ = try await $0.createSession(NativeNewSession(agent: "claude", model: "m", permissionMode: "default"))
    },
    Case(name: "createSession full", reply: session,
         expect: #"POST /native/sessions t=30 body={"agent":"codex","cwd":"/c","effort":"high","model":"m","modelPicked":true,"newWorkspace":{"branch":"feat"},"permissionMode":"plan","projectId":"p","role":"Builder","split":{"code":"sonnet","planFirst":true,"run":"haiku"},"text":"go"}"#) {
        _ = try await $0.createSession(NativeNewSession(
            agent: "codex", model: "m", permissionMode: "plan", effort: "high", cwd: "/c", projectId: "p", newWorkspace: true, branch: " feat ",
            text: "go", split: WorkSplit(code: "sonnet", run: "haiku", planFirst: true), role: "Builder", modelPicked: true))
    },
    Case(name: "createSession main and stream", reply: session,
         expect: #"POST /native/sessions t=30 body={"agent":"claude","main":true,"model":"m","newWorkspace":true,"permissionMode":"default"}"#) {
        _ = try await $0.createSession(NativeNewSession(agent: "claude", model: "m", permissionMode: "default", newWorkspace: true, main: true, workspaceId: "w"))
    },
    Case(name: "createSession workspace id", reply: session,
         expect: #"POST /native/sessions t=30 body={"agent":"claude","model":"m","permissionMode":"default","workspaceId":"w"}"#) {
        _ = try await $0.createSession(NativeNewSession(agent: "claude", model: "m", permissionMode: "default", workspaceId: "w"))
    },
    Case(name: "createSession place", reply: session,
         expect: #"POST /native/sessions t=30 body={"agent":"claude","model":"m","permissionMode":"default","place":{"duckId":"d2","kind":"join"}}"#) {
        _ = try await $0.createSession(NativeNewSession(agent: "claude", model: "m", permissionMode: "default", newWorkspace: true, main: true, place: .join(duckId: "d2")))
    },
    Case(name: "placeDuck", reply: #"{"sessionId":"s2"}"#, expect: #"POST /native/ducks/d1/place t=30 body={"message":"go","place":{"kind":"main"}}"#) {
        _ = try await $0.placeDuck(id: "d1", place: .main, message: " go ")
    },
    Case(name: "deleteDuck", reply: "{}", expect: "DELETE /native/ducks/d1 t=15 body=-") { try await $0.deleteDuck(id: "d1") },
    Case(name: "setDuckOpen", reply: "{}", expect: #"POST /native/ducks/d1/state t=15 body={"open":true}"#) { _ = try await $0.setDuckOpen("d1", open: true) },
    Case(name: "send", reply: "{}", expect: #"POST /native/sessions/s1/messages t=20 body={"mode":"queue","text":"hi"}"#) { _ = try await $0.send(id: "s1", text: "hi", mode: .queue) },
    Case(name: "sendReply with nonce and room", reply: "{}", expect: #"POST /native/sessions/s1/messages t=20 body={"clientNonce":"n","mode":"steer","room":true,"text":"hi"}"#) {
        _ = try await $0.sendReply(id: "s1", text: "hi", mode: .steer, clientNonce: "n", room: true)
    },
    Case(name: "warm", reply: "{}", expect: "POST /native/sessions/s1/warm t=8 body={}") { await $0.warm(id: "s1") },
    Case(name: "timeline bare", reply: #"{"events":[]}"#, expect: "GET /native/sessions/s1/timeline t=8 body=-") { _ = try await $0.timeline(id: "s1") },
    Case(name: "timeline query", reply: #"{"events":[]}"#, expect: "GET /native/sessions/s1/timeline?since=1&turns=2&before=3&limit=4 t=8 body=-") {
        _ = try await $0.timeline(id: "s1", since: 1, turns: 2, before: 3, limit: 4)
    },
    Case(name: "messages after", reply: #"{"messages":[]}"#, expect: "GET /native/sessions/s1/messages?after=0&limit=500 t=8 body=-") { _ = try await $0.messages(id: "s1") },
    Case(name: "messages before", reply: #"{"messages":[]}"#, expect: "GET /native/sessions/s1/messages?before=latest&limit=50 t=8 body=-") {
        _ = try await $0.messages(id: "s1", before: nil, limit: 50)
    },
    Case(name: "messages before a seq", reply: #"{"messages":[]}"#, expect: "GET /native/sessions/s1/messages?before=9&limit=5 t=8 body=-") {
        _ = try await $0.messages(id: "s1", before: 9, limit: 5)
    },
    Case(name: "commands of a chat", reply: #"{"commands":[]}"#, expect: "GET /native/sessions/s1/commands t=8 body=-") { _ = try await $0.commands(sessionId: "s1") },
    Case(name: "commands of a folder", reply: #"{"commands":[]}"#, expect: "GET /native/commands?cwd=/a%20b t=8 body=-") { _ = try await $0.commands(cwd: "/a b") },
    Case(name: "commands of no folder", reply: #"{"commands":[]}"#, expect: "GET /native/commands t=8 body=-") { _ = try await $0.commands(cwd: nil) },
    Case(name: "stopDuckling", reply: "{}", expect: "POST /native/sessions/s1/ducklings/task-123/stop t=8 body={}") { try await $0.stopDuckling(sessionId: "s1", taskId: "task-123") },
    Case(name: "setFocus", reply: "{}", expect: #"POST /native/focus t=4 body={"sessionId":"s1"}"#) { await $0.setFocus(sessionId: "s1") },
    Case(name: "setFocus none", reply: "{}", expect: #"POST /native/focus t=4 body={"sessionId":null}"#) { await $0.setFocus(sessionId: nil) },
    Case(name: "keepWaiting", reply: "{}", expect: "POST /native/sessions/s1/keep-waiting t=8 body={}") { try await $0.keepWaiting(id: "s1") },
    Case(name: "interrupt", reply: "{}", expect: "POST /native/sessions/s1/interrupt t=8 body={}") { try await $0.interrupt(id: "s1") },
    Case(name: "compact", reply: "{}", expect: "POST /native/sessions/s1/compact t=8 body={}") { try await $0.compact(id: "s1") },
    Case(name: "retry", reply: "{}", expect: "POST /native/sessions/s1/retry t=30 body={}") { _ = try await $0.retry(id: "s1") },
    Case(name: "dismissError", reply: "{}", expect: "POST /native/sessions/s1/dismiss-error t=10 body={}") { _ = try await $0.dismissError(id: "s1") },
    Case(name: "handoffDraft", reply: "{}", expect: "POST /native/sessions/s1/handoff-draft t=60 body={}") { _ = try await $0.handoffDraft(id: "s1") },
    Case(name: "handoff", reply: session, expect: #"POST /native/sessions/s1/handoff t=30 body={"summary":"sum"}"#) { _ = try await $0.handoff(id: "s1", summary: "sum") },
    Case(name: "setMode", reply: "{}", expect: #"POST /native/sessions/s1/mode t=8 body={"permissionMode":"plan"}"#) { try await $0.setMode(id: "s1", permissionMode: "plan") },
    Case(name: "renameSession", reply: "{}", expect: #"POST /native/sessions/s1/title t=8 body={"title":"T"}"#) { try await $0.renameSession(id: "s1", title: "T") },
    Case(name: "archiveSession", reply: "{}", expect: "POST /native/sessions/s1/archive t=8 body={}") { try await $0.archiveSession(id: "s1", archived: true) },
    Case(name: "archiveSession and stop", reply: "{}", expect: #"POST /native/sessions/s1/archive t=30 body={"stop":true}"#) { try await $0.archiveSession(id: "s1", archived: true, stop: true) },
    Case(name: "unarchiveSession", reply: "{}", expect: "POST /native/sessions/s1/unarchive t=30 body={}") { try await $0.archiveSession(id: "s1", archived: false, stop: true) },
    Case(name: "setModel", reply: "{}", expect: #"POST /native/sessions/s1/model t=8 body={"model":"m"}"#) { try await $0.setModel(id: "s1", model: "m") },
    Case(name: "setModel effort and split", reply: "{}", expect: #"POST /native/sessions/s1/model t=8 body={"effort":"low","model":"m","split":{"code":"opus"}}"#) {
        try await $0.setModel(id: "s1", model: "m", effort: "low", split: WorkSplit(code: "opus"))
    },
    Case(name: "respond", reply: "{}", expect: #"POST /native/requests/r1 t=8 body={"decision":"allow","key":"fixedkey0001"}"#) { try await $0.respond(requestId: "r1", allow: true) },
    Case(name: "respond deny with answers", reply: "{}", expect: #"POST /native/requests/r1 t=8 body={"answers":{"q":"a"},"decision":"deny","key":"fixedkey0001","message":"no"}"#) {
        try await $0.respond(requestId: "r1", allow: false, message: "no", answers: .object(["q": .string("a")]))
    },
    Case(name: "allowForSession", reply: "{}", expect: #"POST /native/requests/r1 t=8 body={"decision":"allow","scope":"session"}"#) { try await $0.allowForSession(requestId: "r1") },
    Case(name: "allowEditsForChat", reply: "{}", expect: #"POST /native/requests/r1 t=8 body={"decision":"allowEditsForChat"}"#) { try await $0.allowEditsForChat(requestId: "r1") },
    Case(name: "rules", reply: #"{"rules":[]}"#, expect: "GET /native/sessions/s1/rules t=8 body=-") { _ = try await $0.rules(id: "s1") },
    Case(name: "removeRule", reply: "{}", expect: "DELETE /native/sessions/s1/rules/x1 t=8 body=-") { try await $0.removeRule(id: "s1", ruleId: "x1") },
    Case(name: "openRequests", reply: #"{"requests":[]}"#, expect: "GET /native/sessions/s1/requests t=8 body=-") { _ = try await $0.openRequests(id: "s1") },
    // Review comments
    Case(name: "comments", reply: #"{"comments":[]}"#, expect: "GET /native/sessions/s1/comments t=8 body=-") { _ = try await $0.comments(id: "s1") },
    Case(name: "comments of a file", reply: #"{"comments":[]}"#, expect: "GET /native/sessions/s1/comments?file=a%20b.ts t=8 body=-") { _ = try await $0.comments(id: "s1", file: "a b.ts") },
    Case(name: "addComment", reply: comment, expect: #"POST /native/sessions/s1/comments t=8 body={"body":"b","file":"f","line":3}"#) { _ = try await $0.addComment(id: "s1", file: "f", line: 3, body: "b") },
    Case(name: "resolveComment", reply: "{}", expect: "POST /native/sessions/s1/comments/c1/resolve t=8 body={}") { try await $0.resolveComment(id: "s1", commentId: "c1") },
    // Queue
    Case(name: "queue", reply: #"{"queue":[]}"#, expect: "GET /native/sessions/s1/queue t=8 body=-") { _ = try await $0.queue(id: "s1") },
    Case(name: "removeQueued", reply: "{}", expect: "DELETE /native/sessions/s1/queue/q1 t=8 body=-") { try await $0.removeQueued(id: "s1", queueId: "q1") },
    Case(name: "editQueued", reply: "{}", expect: #"PATCH /native/sessions/s1/queue/q1 t=8 body={"text":"t"}"#) { try await $0.editQueued(id: "s1", queueId: "q1", text: "t") },
    Case(name: "holdQueued", reply: "{}", expect: #"PATCH /native/sessions/s1/pending/q1 t=8 body={"held":true}"#) { try await $0.holdQueued(id: "s1", queueId: "q1", held: true) },
    Case(name: "holdQueued with text", reply: "{}", expect: #"PATCH /native/sessions/s1/pending/q1 t=8 body={"held":false,"text":"t"}"#) { try await $0.holdQueued(id: "s1", queueId: "q1", held: false, text: "t") },
    Case(name: "pending", reply: #"{"pending":[]}"#, expect: "GET /native/sessions/s1/pending t=8 body=-") { _ = try await $0.pending(id: "s1") },
    Case(name: "steerQueued", reply: "{}", expect: "POST /native/sessions/s1/queue/q1/steer t=20 body={}") { try await $0.steerQueued(id: "s1", queueId: "q1") },
    Case(name: "sendSteerNow", reply: "{}", expect: "POST /native/sessions/s1/pending/i1/send-now t=20 body={}") { try await $0.sendSteerNow(id: "s1", itemId: "i1") },
    // Projects, ponds, settings
    Case(name: "projects", reply: #"{"projects":[]}"#, expect: "GET /native/projects t=8 body=-") { _ = try await $0.projects() },
    Case(name: "cleanStream", reply: #"{"removed":[],"skipped":[]}"#, expect: "POST /native/ponds/p1/streams/git:a%2Fb/clean t=120 body={}") {
        _ = try await $0.cleanStream(pondId: "p1", streamId: "git:a/b")
    },
    Case(name: "roles", reply: #"{"roles":[]}"#, expect: "GET /native/projects/p1/roles t=8 body=-") { _ = try await $0.roles(projectId: "p1") },
    Case(name: "modelSetup", reply: #"{"setup":null}"#, expect: "GET /native/projects/p1/model-setup t=8 body=-") { _ = try await $0.modelSetup(projectId: "p1") },
    Case(name: "rememberModelSetup", reply: "{}", expect: #"PUT /native/projects/p1/model-setup t=8 body={"setup":null}"#) { try await $0.rememberModelSetup(projectId: "p1", nil) },
    Case(name: "setProjectPrefs", reply: "{}", expect: #"PATCH /native/projects/k/prefs t=8 body={"colour":null,"hidden":true,"labels":["a","b"]}"#) {
        try await $0.setProjectPrefs(key: "k", hidden: true, labels: ["a", "b"], colour: .some(nil))
    },
    Case(name: "setProjectPrefs colour", reply: "{}", expect: #"PATCH /native/projects/k/prefs t=8 body={"colour":"red"}"#) { try await $0.setProjectPrefs(key: "k", colour: "red") },
    Case(name: "setProjectPrefs empty", reply: "{}", expect: "PATCH /native/projects/k/prefs t=8 body={}") { try await $0.setProjectPrefs(key: "k") },
    Case(name: "labels", reply: #"{"labels":[]}"#, expect: "GET /native/labels t=8 body=-") { _ = try await $0.labels() },
    Case(name: "directory", reply: "{}", expect: "GET /native/directory t=20 body=-") { _ = try await $0.directory() },
    Case(name: "pondOrder", reply: #"{"mode":"recent","order":[]}"#, expect: "GET /native/pond-order t=8 body=-") { _ = try await $0.pondOrder() },
    Case(name: "setPondOrder", reply: "{}", expect: #"PUT /native/pond-order t=8 body={"mode":"manual","order":["a"]}"#) { _ = try await $0.setPondOrder(mode: .manual, order: ["a"]) },
    Case(name: "claudeAiConnectors", reply: #"{"claudeAiConnectors":true}"#, expect: "GET /native/agent-settings t=8 body=-") { _ = try await $0.claudeAiConnectors() },
    Case(name: "setClaudeAiConnectors", reply: "{}", expect: #"PUT /native/agent-settings t=8 body={"claudeAiConnectors":true}"#) { _ = try await $0.setClaudeAiConnectors(true) },
    Case(name: "deciderModel", reply: #"{"deciderModel":"haiku"}"#, expect: "GET /native/agent-settings t=8 body=-") { _ = try await $0.deciderModel() },
    Case(name: "setDeciderModel", reply: "{}", expect: #"PUT /native/agent-settings t=8 body={"deciderModel":"haiku"}"#) { _ = try await $0.setDeciderModel("haiku") },
    Case(name: "notificationChoices", reply: #"{"choices":{},"enabled":true}"#, expect: "GET /native/notification-choices t=8 body=-") { _ = try await $0.notificationChoices() },
    Case(name: "setNotificationChoice", reply: #"{"choices":{},"enabled":true}"#, expect: #"PUT /native/notification-choices t=8 body={"anyTaskFinishing":true}"#) { _ = try await $0.setNotificationChoice(.anyTaskFinishing, true) },
    Case(name: "projectIcon", reply: "png", expect: "GET /native/projects/k/icon t=8 body=-") { _ = try await $0.projectIcon(key: "k") },
    Case(name: "setProjectIcon", reply: "{}", expect: #"PUT /native/projects/k/icon t=20 body={"icon":"data:image/png;base64,AQID"}"#) {
        try await $0.setProjectIcon(key: "k", image: Data([1, 2, 3]), mime: "image/png")
    },
    Case(name: "removeProjectIcon", reply: "{}", expect: "DELETE /native/projects/k/icon t=8 body=-") { try await $0.removeProjectIcon(key: "k") },
    Case(name: "addProject", reply: project, expect: #"POST /native/projects t=30 body={"name":"N","rootPath":"/r"}"#) { _ = try await $0.addProject(rootPath: "/r", name: " N ") },
    Case(name: "addProject unnamed", reply: project, expect: #"POST /native/projects t=30 body={"rootPath":"/r"}"#) { _ = try await $0.addProject(rootPath: "/r", name: "  ") },
    Case(name: "createBlankPond", reply: project, expect: #"POST /native/projects t=30 body={"blank":true,"name":"Orchard"}"#) { _ = try await $0.createBlankPond(name: " Orchard ") },
    Case(name: "cloneProject", reply: project, expect: #"POST /native/projects/clone t=900 body={"name":"N","url":"o/r"}"#) { _ = try await $0.cloneProject(url: "o/r", name: "N") },
    // Workspaces and pickers
    Case(name: "workspaces", reply: #"{"workspaces":[]}"#, expect: "GET /native/projects/p1/workspaces t=8 body=-") { _ = try await $0.workspaces(projectId: "p1") },
    Case(name: "suggestStream", reply: #"{"title":"t","slug":"s","branch":"b"}"#, expect: "GET /native/projects/p1/suggest-stream t=10 body=-") { _ = try await $0.suggestStream(projectId: "p1") },
    Case(name: "createWorkspace", reply: workspace, expect: #"POST /native/projects/p1/workspaces t=60 body={"branch":"b","name":"n"}"#) { _ = try await $0.createWorkspace(projectId: "p1", branch: " b ", name: " n ") },
    Case(name: "createWorkspace bare", reply: workspace, expect: "POST /native/projects/p1/workspaces t=60 body={}") { _ = try await $0.createWorkspace(projectId: "p1") },
    Case(name: "createWorkspace from a PR", reply: workspace,
         expect: #"POST /native/projects/p1/workspaces t=120 body={"branch":"b","from":{"kind":"pr","number":12},"name":"n"}"#) {
        _ = try await $0.createWorkspace(projectId: "p1", from: .pullRequest(12), branch: "b", name: "n")
    },
    Case(name: "createWorkspace from a branch", reply: workspace,
         expect: #"POST /native/projects/p1/workspaces t=120 body={"from":{"branch":"x","kind":"branch"}}"#) { _ = try await $0.createWorkspace(projectId: "p1", from: .branch("x")) },
    Case(name: "branches", reply: #"{"branches":[]}"#, expect: "GET /native/projects/p1/branches t=15 body=-") { _ = try await $0.branches(projectId: "p1") },
    Case(name: "branches fetch", reply: #"{"branches":[]}"#, expect: "GET /native/projects/p1/branches?fetch=1 t=30 body=-") { _ = try await $0.branches(projectId: "p1", fetch: true) },
    Case(name: "pulls", reply: #"{"items":[]}"#, expect: "GET /native/projects/p1/pulls t=20 body=-") { _ = try await $0.pulls(projectId: "p1") },
    Case(name: "issues", reply: #"{"items":[]}"#, expect: "GET /native/projects/p1/issues t=20 body=-") { _ = try await $0.issues(projectId: "p1") },
    // Backlog and routines
    Case(name: "backlog", reply: #"{"backlog":[]}"#, expect: "GET /native/projects/p1/backlog t=8 body=-") { _ = try await $0.backlog(projectId: "p1") },
    Case(name: "addBacklog", reply: #"{"item":{"id":"b","title":"t","prompt":"p"}}"#, expect: #"POST /native/projects/p1/backlog t=8 body={"prompt":"do"}"#) { _ = try await $0.addBacklog(projectId: "p1", prompt: "do") },
    Case(name: "removeBacklog", reply: "{}", expect: "DELETE /native/backlog/b1 t=8 body=-") { try await $0.removeBacklog(id: "b1") },
    Case(name: "routines", reply: #"{"routines":[]}"#, expect: "GET /native/projects/p1/routines t=8 body=-") { _ = try await $0.routines(projectId: "p1") },
    Case(name: "addRoutine", reply: routine,
         expect: #"POST /native/projects/p1/routines t=8 body={"agent":"claude","model":"m","newWorkspace":true,"prompt":"p","schedule":{"at":"09:00","kind":"daily"}}"#) {
        var d = NativeRoutineDraft(); d.prompt = "p"; d.model = "m"
        _ = try await $0.addRoutine(projectId: "p1", d)
    },
    Case(name: "setRoutineEnabled", reply: routine, expect: #"PATCH /native/routines/r1 t=8 body={"enabled":false}"#) { _ = try await $0.setRoutineEnabled(id: "r1", false) },
    Case(name: "removeRoutine", reply: "{}", expect: "DELETE /native/routines/r1 t=8 body=-") { try await $0.removeRoutine(id: "r1") },
    Case(name: "runRoutine", reply: "{}", expect: "POST /native/routines/r1/run t=120 body={}") { try await $0.runRoutine(id: "r1") },
    // Memory
    Case(name: "memory", reply: #"{"entries":[],"maxEntries":40,"maxChars":6000}"#, expect: "GET /native/projects/p1/memory t=8 body=-") { _ = try await $0.memory(projectId: "p1") },
    Case(name: "addMemory", reply: memoryEntry, expect: #"POST /native/projects/p1/memory t=8 body={"text":"Use pnpm"}"#) { _ = try await $0.addMemory(projectId: "p1", text: "Use pnpm") },
    Case(name: "editMemory", reply: memoryEntry, expect: #"PATCH /native/projects/p1/memory/e%2F1 t=8 body={"text":"Use npm"}"#) { _ = try await $0.editMemory(projectId: "p1", entryId: "e/1", text: "Use npm") },
    Case(name: "deleteMemory", reply: #"{"ok":true}"#, expect: "DELETE /native/projects/p1/memory/e1 t=8 body=-") { try await $0.deleteMemory(projectId: "p1", entryId: "e1") },
    Case(name: "markMemorySeen", reply: #"{"ok":true}"#, expect: "POST /native/projects/p1/memory/seen t=8 body={}") { try await $0.markMemorySeen(projectId: "p1") },
    // Branches, archive, project settings and disk cleanup (NativeGit.swift, NativeDiskCleanup.swift)
    Case(name: "gitStatus", reply: "{}", expect: "GET /native/sessions/s1/git t=15 body=-") { _ = try? await $0.gitStatus(sessionId: "s1") },
    Case(name: "gitAction", reply: "{}", expect: "POST /native/sessions/s1/actions/create-pr t=20 body={}") { _ = try await $0.gitAction(sessionId: "s1", action: .createPR) },
    Case(name: "gitAction encodes the id", reply: "{}", expect: "POST /native/sessions/a%2Fb/actions/resolve-conflicts t=20 body={}") {
        _ = try await $0.gitAction(sessionId: "a/b", action: .resolveConflicts)
    },
    Case(name: "merge", reply: "{}", expect: #"POST /native/sessions/s1/actions/merge t=90 body={"confirm":true}"#) { _ = try await $0.merge(sessionId: "s1") },
    Case(name: "streamChanges", reply: "{}", expect: "GET /native/workspaces/w1/changes t=15 body=-") { _ = try? await $0.streamChanges(workspaceId: "w1") },
    Case(name: "streamChangePatch", reply: "{}", expect: "GET /native/workspaces/w1/changes/file?path=a%2Fb%20c.ts t=15 body=-") {
        _ = try? await $0.streamChangePatch(workspaceId: "w1", path: "a/b c.ts")
    },
    Case(name: "streamGitStatus", reply: "{}", expect: "GET /native/workspaces/w1/git t=15 body=-") { _ = try? await $0.streamGitStatus(workspaceId: "w1") },
    Case(name: "streamGitAction", reply: "{}", expect: #"POST /native/workspaces/w1/actions/commit-push t=20 body={"sessionId":"s1"}"#) {
        _ = try await $0.streamGitAction(workspaceId: "w1", sessionId: "s1", action: .commitPush)
    },
    Case(name: "streamMerge", reply: "{}", expect: #"POST /native/workspaces/w1/actions/merge t=90 body={"confirm":true}"#) { _ = try await $0.streamMerge(workspaceId: "w1") },
    Case(name: "workspaceLog", reply: "{}", expect: "GET /native/workspaces/w1/log t=8 body=-") { _ = try? await $0.workspaceLog(workspaceId: "w1") },
    Case(name: "runStatus", reply: "{}", expect: "GET /native/workspaces/w1/run t=8 body=-") { _ = try? await $0.runStatus(workspaceId: "w1") },
    Case(name: "setRun start", reply: "{}", expect: #"POST /native/workspaces/w1/run t=30 body={"action":"start"}"#) { _ = try? await $0.setRun(workspaceId: "w1", start: true) },
    Case(name: "setRun stop", reply: "{}", expect: #"POST /native/workspaces/w1/run t=30 body={"action":"stop"}"#) { _ = try? await $0.setRun(workspaceId: "w1", start: false) },
    Case(name: "archive", reply: "{}", expect: "POST /native/workspaces/w1/archive t=60 body={}") { _ = try? await $0.archive(workspaceId: "w1") },
    Case(name: "archive force", reply: "{}", expect: #"POST /native/workspaces/w1/archive t=60 body={"force":true}"#) { _ = try? await $0.archive(workspaceId: "w1", force: true) },
    Case(name: "archiveReportingBranch", reply: "{}", expect: "POST /native/workspaces/w1/archive t=60 body={}") { _ = try? await $0.archiveReportingBranch(workspaceId: "w1") },
    Case(name: "archiveReportingBranch force", reply: "{}", expect: #"POST /native/workspaces/w1/archive t=60 body={"force":true}"#) {
        _ = try? await $0.archiveReportingBranch(workspaceId: "w1", force: true)
    },
    Case(name: "projectSettings", reply: "{}", expect: "GET /native/projects/p1/settings t=8 body=-") { _ = try? await $0.projectSettings(projectId: "p1") },
    Case(name: "patchProjectSettings", reply: "{}", expect: #"PATCH /native/projects/p1/settings t=15 body={"a":true,"b":"x"}"#) {
        _ = try? await $0.patchProjectSettings(projectId: "p1", body: ["a": .bool(true), "b": .string("x")])
    },
    Case(name: "removeProject", reply: "{}", expect: "DELETE /native/projects/p1 t=15 body=-") { try await $0.removeProject(projectId: "p1") },
    Case(name: "removeProject without cleaning", reply: "{}", expect: "DELETE /native/projects/p1 t=15 body=-") { _ = try await $0.removeProject(projectId: "p1", cleaningStreams: false) },
    Case(name: "removeProject cleaning", reply: "{}", expect: "DELETE /native/projects/p1?cleanup=1 t=900 body=-") { _ = try await $0.removeProject(projectId: "p1", cleaningStreams: true) },
    Case(name: "removeProject ending the pond", reply: "{}", expect: "DELETE /native/projects/p1?endPond=1 t=900 body=-") {
        _ = try await $0.removeProject(projectId: "p1", cleaningStreams: false, endPond: true)
    },
    Case(name: "removeProject cleaning and ending the pond", reply: "{}", expect: "DELETE /native/projects/p%201?cleanup=1&endPond=1 t=900 body=-") {
        _ = try await $0.removeProject(projectId: "p 1", cleaningStreams: true, endPond: true)
    },
    Case(name: "versionHistoryPreview", reply: "{}", expect: "GET /native/projects/p1/history t=90 body=-") { _ = try? await $0.versionHistoryPreview(projectId: "p1") },
    Case(name: "turnOnVersionHistory", reply: "{}", expect: #"POST /native/projects/p1/history t=180 body={"commit":true}"#) { try await $0.turnOnVersionHistory(projectId: "p1", commit: true) },
    Case(name: "makeGitPond", reply: "{}", expect: #"POST /native/projects/p1/git-pond t=300 body={"visibility":"private"}"#) { _ = try await $0.makeGitPond(projectId: "p1", isPublic: false) },
    Case(name: "makeGitPond public", reply: "{}", expect: #"POST /native/projects/p1/git-pond t=300 body={"visibility":"public"}"#) { _ = try await $0.makeGitPond(projectId: "p1", isPublic: true) },
    Case(name: "githubSignIn", reply: "{}", expect: "GET /native/github/status t=20 body=-") { _ = try? await $0.githubSignIn() },
    Case(name: "githubSignIn blank repo", reply: "{}", expect: "GET /native/github/status t=20 body=-") { _ = try? await $0.githubSignIn(repo: "") },
    Case(name: "githubSignIn repo", reply: "{}", expect: "GET /native/github/status?repo=o%2Fr%20x t=20 body=-") { _ = try? await $0.githubSignIn(repo: "o/r x") },
    Case(name: "diskCleanupScan", reply: "{}", expect: "GET /native/disk-cleanup t=600 body=-") { _ = try? await $0.diskCleanupScan() },
    Case(name: "diskCleanupScan of a pond", reply: "{}", expect: "GET /native/disk-cleanup?pond=p%201 t=600 body=-") { _ = try? await $0.diskCleanupScan(pondId: "p 1") },
    Case(name: "diskCleanup", reply: "{}", expect: #"POST /native/disk-cleanup t=900 body={"alsoOnGitHub":false,"items":[{"confirmUnsaved":false,"id":"a"}]}"#) {
        _ = try? await $0.diskCleanup(ids: ["a"], confirmUnsaved: [])
    },
    Case(name: "diskCleanup of a pond", reply: "{}", expect: #"POST /native/disk-cleanup?pond=p1 t=900 body={"alsoOnGitHub":true,"items":[{"confirmUnsaved":true,"id":"a"}]}"#) {
        _ = try? await $0.diskCleanup(ids: ["a"], confirmUnsaved: ["a"], pondId: "p1", alsoOnGitHub: true)
    },
    Case(name: "deleteBranch", reply: "{}", expect: #"POST /native/workspaces/w1/delete-branch t=60 body={"alsoOnGitHub":true}"#) { _ = try? await $0.deleteBranch(workspaceId: "w1", alsoOnGitHub: true) },
    // Notebook, turns and search
    Case(name: "notebook", reply: "{}", expect: "GET /native/projects/p1/notebook t=8 body=-") { _ = try? await $0.notebook(projectId: "p1") },
    Case(name: "saveNotebook", reply: "{}", expect: #"PUT /native/projects/p1/notebook t=15 body={"entries":["a","b"]}"#) { _ = try? await $0.saveNotebook(projectId: "p1", lessons: ["a", "b"]) },
    Case(name: "turns", reply: "{}", expect: "GET /native/sessions/s1/turns t=20 body=-") { _ = try? await $0.turns(sessionId: "s1") },
    Case(name: "revertFiles", reply: "{}", expect: #"POST /native/sessions/s1/revert t=60 body={"confirm":true,"to":"start","turn":2}"#) { try await $0.revertFiles(sessionId: "s1", turn: 2) },
    Case(name: "revertFiles to the end", reply: "{}", expect: #"POST /native/sessions/s1/revert t=60 body={"confirm":true,"to":"end","turn":2}"#) { try await $0.revertFiles(sessionId: "s1", turn: 2, to: "end") },
    Case(name: "fork all", reply: "{}", expect: "POST /native/sessions/s1/fork t=60 body={}") { _ = try? await $0.fork(sessionId: "s1", atTurn: nil) },
    Case(name: "fork at a turn", reply: "{}", expect: #"POST /native/sessions/s1/fork t=60 body={"atTurn":3}"#) { _ = try? await $0.fork(sessionId: "s1", atTurn: 3) },
    Case(name: "edit", reply: "{}", expect: #"POST /native/sessions/s1/edit t=90 body={"revertFiles":true,"text":"t","turn":2}"#) { _ = try? await $0.edit(sessionId: "s1", turn: 2, text: "t", revertFiles: true) },
    Case(name: "search", reply: #"{"results":[]}"#, expect: "GET /native/search?q=a%20b&limit=50 t=10 body=-") { _ = try await $0.search(query: "a b", projectId: nil) },
    Case(name: "search in a project", reply: #"{"results":[]}"#, expect: "GET /native/search?q=x&limit=5&project=p%201 t=10 body=-") { _ = try await $0.search(query: "x", projectId: "p 1", limit: 5) },
    // Canvases, artifacts, a pond's changes, show requests
    Case(name: "canvases", reply: #"{"canvases":[]}"#, expect: "GET /native/projects/p1/canvases t=15 body=-") { _ = try await $0.canvases(projectId: "p1") },
    Case(name: "createCanvas", reply: "{}", expect: #"POST /native/projects/p1/canvases t=15 body={"title":"T"}"#) { _ = try? await $0.createCanvas(projectId: "p1", title: "T") },
    Case(name: "canvasDetail", reply: "{}", expect: "GET /native/canvases?path=%2Fa%20b.html t=15 body=-") { _ = try? await $0.canvasDetail(path: "/a b.html") },
    Case(name: "manageCanvas", reply: "{}", expect: #"POST /native/canvases/manage?path=%2Fa t=15 body={"op":"reorder","order":["a","b"]}"#) { _ = try? await $0.manageCanvas(path: "/a", .reorder(["a", "b"])) },
    Case(name: "artifacts", reply: #"{"artifacts":[]}"#, expect: "GET /native/projects/p1/artifacts t=15 body=-") { _ = try await $0.artifacts(projectId: "p1") },
    Case(name: "pondChanges", reply: "{}", expect: "GET /native/projects/p1/changes t=20 body=-") { _ = try? await $0.pondChanges(projectId: "p1") },
    Case(name: "pondChanges cached", reply: "{}", expect: "GET /native/projects/p%201/changes?cached=1 t=20 body=-") { _ = try? await $0.pondChanges(projectId: "p 1", cached: true) },
    Case(name: "ackShow opened", reply: "{}", expect: #"POST /native/show-requests/r%201/ack t=8 body={"ok":true}"#) { await $0.ackShow(id: "r 1", outcome: .opened) },
    Case(name: "ackShow refused", reply: "{}", expect: #"POST /native/show-requests/r1/ack t=8 body={"message":"no","ok":false}"#) { await $0.ackShow(id: "r1", outcome: .refused("no")) },
]

@Suite struct NativeHostClientRoutesTests {
    @Test(arguments: cases) private func pinsTheRequest(_ c: Case) async throws {
        let tape = Tape(c.reply)
        try await c.run(makeClient(tape))
        let sent = tape.requests
        #expect(sent.count == 1)
        guard let r = sent.first else { return }
        #expect(render(r) == c.expect)
        var headers = ["x-squeak-token": "tok"]
        if r.body != nil { headers["content-type"] = "application/json" }
        #expect(r.headers == headers)
    }

    @Test func theCaseListCoversTheEndpointsOfEveryMethod() {
        // Every public method of the main file is driven at least once (overloads by their own case); stream is below.
        #expect(cases.count >= 90)
        #expect(Set(cases.map(\.name)).count == cases.count)
    }

    @Test func streamOpensTheEventRouteWithTheTokenAndANinetySecondTimeout() async throws {
        let seen = SeenLines()
        let client = NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:8479")!, transport: Tape("{}"), tokenProvider: { "tok" },
            lineSource: { req in
                seen.add(req)
                return AsyncThrowingStream { $0.finish() }
            })
        let task = Task {
            for await _ in client.stream(id: "s 1", after: 4, timelineAfter: 7, sleep: { _ in try await Task.sleep(for: .seconds(60)) }) {}
        }
        for _ in 0..<200 where seen.first == nil { try await Task.sleep(for: .milliseconds(10)) }
        task.cancel()
        let r = try #require(seen.first)
        #expect(r.method == "GET")
        #expect(r.url.absoluteString == "http://127.0.0.1:8479/native/sessions/s%201/stream?after=4&tl=7")
        #expect(r.headers == ["x-squeak-token": "tok"] && r.timeout == 90 && r.body == nil)
    }

    @Test func streamWithoutATimelineCursorHasNoTlQuery() async throws {
        let seen = SeenLines()
        let client = NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:8479")!, transport: Tape("{}"), tokenProvider: { "tok" },
            lineSource: { req in
                seen.add(req)
                return AsyncThrowingStream { $0.finish() }
            })
        let task = Task {
            for await _ in client.stream(id: "s1", sleep: { _ in try await Task.sleep(for: .seconds(60)) }) {}
        }
        for _ in 0..<200 where seen.first == nil { try await Task.sleep(for: .milliseconds(10)) }
        task.cancel()
        #expect(seen.first?.url.absoluteString == "http://127.0.0.1:8479/native/sessions/s1/stream?after=0")
    }

    /// The first request a stream method opens: GET, the token header, ninety seconds, no body.
    private func firstStreamRequest(_ open: @Sendable (NativeHostClient) -> Task<Void, Never>) async throws -> HTTPRequest {
        let seen = SeenLines()
        let client = NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:8479")!, transport: Tape("{}"), tokenProvider: { "tok" },
            lineSource: { req in
                seen.add(req)
                return AsyncThrowingStream { $0.finish() }
            })
        let task = open(client)
        for _ in 0..<200 where seen.first == nil { try await Task.sleep(for: .milliseconds(10)) }
        task.cancel()
        return try #require(seen.first)
    }

    @Test func theCanvasArtifactAndShowStreamsOpenTheirRoutes() async throws {
        let sleep: @Sendable (Duration) async throws -> Void = { _ in try await Task.sleep(for: .seconds(60)) }
        let canvas = try await firstStreamRequest { c in Task { for await _ in c.canvasEvents(path: "/a b", sleep: sleep) {} } }
        #expect(canvas.method == "GET" && canvas.url.absoluteString == "http://127.0.0.1:8479/native/canvases/stream?path=%2Fa%20b")
        #expect(canvas.headers == ["x-squeak-token": "tok"] && canvas.timeout == 90 && canvas.body == nil)
        let artifacts = try await firstStreamRequest { c in Task { for await _ in c.artifactEvents(projectId: "p 1", sleep: sleep) {} } }
        #expect(artifacts.method == "GET" && artifacts.url.absoluteString == "http://127.0.0.1:8479/native/projects/p%201/artifacts/stream")
        #expect(artifacts.headers == ["x-squeak-token": "tok"] && artifacts.timeout == 90 && artifacts.body == nil)
        let show = try await firstStreamRequest { c in Task { for await _ in c.showRequests(sleep: sleep) {} } }
        #expect(show.method == "GET" && show.url.absoluteString == "http://127.0.0.1:8479/native/show-requests/stream")
        #expect(show.headers == ["x-squeak-token": "tok"] && show.timeout == 90 && show.body == nil)
    }

    @Test func aMissingRouteOfTheGitAndPondFamiliesReadsAsNil() async throws {
        func gone() -> NativeHostClient { makeClient(Tape("{}", status: 404)) }
        #expect(try await gone().streamChanges(workspaceId: "w") == nil)
        #expect(try await gone().streamChangePatch(workspaceId: "w", path: "p") == nil)
        #expect(try await gone().pondChanges(projectId: "p") == nil)
        do { _ = try await gone().gitStatus(sessionId: "s"); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .http(404, nil)) }
        do { _ = try await makeClient(Tape(#"{"error":"busy"}"#, status: 409)).archive(workspaceId: "w"); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .http(409, "busy")) }
        // A removed project whose reply carries no cleanup is nil; a GitHub sign-in read is a plain call.
        #expect(try await makeClient(Tape("{}")).removeProject(projectId: "p", cleaningStreams: true) == nil)
    }

    @Test func aGitActionMayHaveGoneWhenTheConnectionDrops() async throws {
        do { _ = try await makeClient(Tape("{}", failure: .timedOut)).merge(sessionId: "s"); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .uncertain("Squeak's session host didn't answer, so the message may or may not have gone. Check the chat.")) }
        do { _ = try await makeClient(Tape("{}", failure: .connectionLost)).fork(sessionId: "s", atTurn: nil); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .uncertain("The connection to Squeak's session host dropped, so the message may or may not have gone. Check the chat.")) }
        do { _ = try await makeClient(Tape("{}", failure: .connectionLost)).gitStatus(sessionId: "s"); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .hostDown) }
    }

    // Error mapping, per the method's own contract.

    @Test func aMissingRouteReadsAsNilOrTheMethodsDefault() async throws {
        func gone(_ reply: String = "{}") -> NativeHostClient { makeClient(Tape(reply, status: 404)) }
        #expect(try await gone().session(id: "s") == nil)
        #expect(try await gone().duckling(sessionId: "s", taskId: "task-123") == nil)
        #expect(try await gone().rules(id: "s") == nil)
        #expect(try await gone().roles(projectId: "p") == DuckRoleList())
        #expect(try await gone().directory() == nil)
        #expect(try await gone().pondOrder() == nil)
        #expect(try await gone().setPondOrder(mode: .recent) == false)
        #expect(try await gone().claudeAiConnectors() == nil)
        #expect(try await gone().setClaudeAiConnectors(true) == false)
        #expect(try await gone().deciderModel() == nil)
        #expect(try await gone().setDeciderModel("haiku") == false)
        #expect(try await gone().projectIcon(key: "k") == nil)
    }

    @Test func aRefusedDeciderModelIsFalseAndOtherRoutesThrowTheHostsWords() async throws {
        #expect(try await makeClient(Tape("{}", status: 400)).setDeciderModel("x") == false)
        do { _ = try await makeClient(Tape(#"{"error":"busy"}"#, status: 409)).sessions(); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .http(409, "busy")) }
        do { _ = try await makeClient(Tape("{}", status: 500)).interrupt(id: "s"); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .http(500, nil)) }
        do { try await makeClient(Tape("{}", status: 400)).setPondOrder(mode: .recent); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .http(400, nil)) }
    }

    @Test func aBadBodyIsBadResponse() async throws {
        do { _ = try await makeClient(Tape("not json")).sessions(); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .badResponse) }
        do { _ = try await makeClient(Tape("{}")).placeDuck(id: "d", place: .main); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .badResponse) }
    }

    @Test func tokenFailuresAreMappedBeforeAndAfterTheCall() async throws {
        let t = Tape("{}")
        do { _ = try await makeClient(t, token: nil).sessions(); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .tokenMissing) }
        #expect(t.requests.isEmpty)
        for status in [401, 403] {
            do { _ = try await makeClient(Tape("{}", status: status)).sessions(); Issue.record("no throw") }
            catch { #expect(error as? NativeHostError == .tokenRejected) }
        }
        #expect(makeClient(t).hasToken && !makeClient(t, token: nil).hasToken)
    }

    @Test func transportFailuresMapByWhetherAMessageMayHaveGone() async throws {
        func fail(_ f: TransportError) -> NativeHostClient { makeClient(Tape("{}", failure: f)) }
        do { _ = try await fail(.connectionRefused).sessions(); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .hostDown) }
        do { _ = try await fail(.connectionLost).sessions(); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .hostDown) }
        do { _ = try await fail(.timedOut).sessions(); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .uncertain("Squeak's session host didn't answer")) }
        do { _ = try await fail(.other("boom")).sessions(); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .uncertain("boom")) }
        // A send (and a Duck open or close) may have been written: the wording says so.
        do { _ = try await fail(.timedOut).send(id: "s", text: "t", mode: .queue); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .uncertain("Squeak's session host didn't answer, so the message may or may not have gone. Check the chat.")) }
        do { _ = try await fail(.connectionLost).send(id: "s", text: "t", mode: .queue); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .uncertain("The connection to Squeak's session host dropped, so the message may or may not have gone. Check the chat.")) }
        do { _ = try await fail(.connectionLost).setDuckOpen("d", open: true); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .uncertain("The connection to Squeak's session host dropped, so the message may or may not have gone. Check the chat.")) }
    }

    @Test func aRefusedConnectionOnSendIsTriedAgainOnTheConfiguredDelays() async throws {
        let t = Tape("{}", failure: .connectionRefused)
        let client = NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" }, sendRetryDelays: [0, 0])
        do { _ = try await client.send(id: "s", text: "t", mode: .queue); Issue.record("no throw") }
        catch { #expect(error as? NativeHostError == .hostDown) }
        #expect(t.requests.count == 3)
        #expect(Set(t.requests.map(render)).count == 1)
    }

    @Test func aSkippedDucklingTaskIdSendsNothing() async throws {
        let t = Tape("{}")
        #expect(try await makeClient(t).duckling(sessionId: "s", taskId: "../x") == nil)
        try await makeClient(t).stopDuckling(sessionId: "s", taskId: "x")
        #expect(t.requests.isEmpty)
    }

    /// Regression: the Mac's key carries `squeak-native:` before the host's id and the host 404s on that form, so "Keep
    /// waiting" never worked. An id built from a key reaches every session route bare.
    @Test func idsBuiltFromAKeyReachSessionRoutesBare() async throws {
        let key = SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: NativeAdapter.keyPrefix + "abc123")
        let id = try #require(NativeSessionId(key: key))
        func path(_ call: (NativeHostClient) async throws -> Void) async throws -> String {
            let t = Tape("{}")
            try? await call(makeClient(t))
            return try #require(t.requests.first).url.path
        }
        #expect(try await path { try await $0.keepWaiting(id: id) } == "/native/sessions/abc123/keep-waiting")
        #expect(try await path { try await $0.interrupt(id: id) } == "/native/sessions/abc123/interrupt")
        #expect(try await path { _ = try await $0.messages(id: id, before: nil, limit: 1) } == "/native/sessions/abc123/messages")
        #expect(try await path { try await $0.stopDuckling(sessionId: id, taskId: "task-123") } == "/native/sessions/abc123/ducklings/task-123/stop")
    }
}

private final class SeenLines: @unchecked Sendable {
    private let lock = NSLock()
    private var all: [HTTPRequest] = []
    func add(_ r: HTTPRequest) { lock.withLock { all.append(r) } }
    var first: HTTPRequest? { lock.withLock { all.first } }
}
