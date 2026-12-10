import Foundation

// The session host client's core: the transport, the token and the one request path (`call`, `exchange`). Squeak's own session
// host (`squeakd host`, 127.0.0.1:8479, src/native/server.ts) takes the same token file and header as the daemon's control
// routes, with no CORS. Transport and token are injected so tests never touch the network or the real token file. The routes
// are listed in `NativeHostRoutes.swift` and called from `NativeHostClient+<family>.swift`; this file adds no route of its own.

public struct NativeHostClient: Sendable {
    public static let defaultPort = 8479
    /// A fresh Room action key: a UUID without dashes (32 hex characters; the host takes 8 to 64 of A-Za-z0-9_-).
    public static func randomActionKey() -> String { UUID().uuidString.replacingOccurrences(of: "-", with: "") }
    /// Two re-tries, 300 ms then 1 s, only for a connection that never opened (see `send`).
    public static let defaultSendRetryDelays: [Double] = [0.3, 1.0]

    public let baseURL: URL
    let transport: any HTTPTransport
    let tokenProvider: @Sendable () -> String?
    /// The lines of a streaming GET, empty lines included; ends (or throws) when the connection does.
    let lineSource: @Sendable (HTTPRequest) -> AsyncThrowingStream<String, Error>
    /// Pauses (seconds) before each re-try of a send the host never received; tests pass zeros.
    let sendRetryDelays: [Double]
    /// The keys of Room actions still waiting for a sure answer (21.7b); shared by every copy of this client.
    let actionKeys: ActionKeyStore

    public init(
        baseURL: URL, transport: any HTTPTransport = URLSessionTransport(), tokenProvider: @escaping @Sendable () -> String?,
        lineSource: @escaping @Sendable (HTTPRequest) -> AsyncThrowingStream<String, Error> = NativeHostClient.urlSessionLines,
        sendRetryDelays: [Double] = NativeHostClient.defaultSendRetryDelays,
        keyGenerator: @escaping @Sendable () -> String = NativeHostClient.randomActionKey
    ) {
        self.actionKeys = ActionKeyStore(generate: keyGenerator)
        self.sendRetryDelays = sendRetryDelays
        self.baseURL = baseURL
        self.transport = transport
        self.tokenProvider = tokenProvider
        self.lineSource = lineSource
    }

    /// Port from `SQUEAK_HOST_PORT`, else 8479; the token from the same file as the daemon's control routes.
    public static func live(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        tokenFile: URL = DaemonClient.defaultTokenFile,
        transport: any HTTPTransport = URLSessionTransport()
    ) -> NativeHostClient {
        let port = environment["SQUEAK_HOST_PORT"].flatMap { Int($0) } ?? defaultPort
        return NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:\(port)")!, transport: transport,
            tokenProvider: { DaemonClient.readToken(at: tokenFile) })
    }

    /// The host beside a given daemon client: same token source (and so the same fake in tests).
    public static func beside(
        _ daemon: DaemonClient, environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> NativeHostClient {
        let port = environment["SQUEAK_HOST_PORT"].flatMap { Int($0) } ?? defaultPort
        return NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:\(port)")!, transport: daemon.transportForControl,
            tokenProvider: daemon.tokenProvider)
    }

    public var hasToken: Bool { tokenProvider() != nil }

    // MARK: Plumbing

    /// A typed value, trimmed; nil when it is blank.
    static func typed(_ s: String?) -> String? {
        let t = s?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return t.isEmpty ? nil : t
    }

    /// A path segment: ids are plain tokens; anything else is percent-encoded so it can never add a segment.
    static func id(_ s: String) -> String { DaemonClient.encode(s) }

    func url(_ pathAndQuery: String) -> URL {
        URL(string: baseURL.absoluteString + pathAndQuery) ?? baseURL
    }

    func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) } catch { throw NativeHostError.badResponse }
    }

    /// A call to a route of the table: its method and path (the `segments` fill the `{name}`s in order), then `query`.
    func call(
        _ route: NativeRoute, _ segments: String..., query: String = "", body: NativeJSON? = nil, timeout: TimeInterval = 8, maybeSent: Bool = false
    ) async throws -> Data {
        try await call(route.method, route.path(segments) + query, body: body, timeout: timeout, maybeSent: maybeSent)
    }

    func call(
        _ method: String, _ path: String, body: NativeJSON? = nil, timeout: TimeInterval = 8, maybeSent: Bool = false,
        headers extra: [String: String] = [:]
    ) async throws -> Data {
        let response = try await exchange(method, path, body: body, timeout: timeout, maybeSent: maybeSent, headers: extra)
        guard (200..<300).contains(response.status) else {
            let message = (try? JSONDecoder().decode(NativeJSON.self, from: response.body))?["error"]?.string
            throw NativeHostError.http(response.status, message)
        }
        return response.body
    }

    /// The host's answer whatever its status (a refusal can carry a body the caller reads); only a transport failure or a
    /// rejected token throws.
    func exchange(
        _ method: String, _ path: String, body: NativeJSON? = nil, timeout: TimeInterval = 8, maybeSent: Bool = false,
        headers extra: [String: String] = [:]
    ) async throws -> HTTPResponse {
        guard let token = tokenProvider() else { throw NativeHostError.tokenMissing }
        var headers = ["x-squeak-token": token]
        for (k, v) in extra { headers[k] = v }
        var payload: Data?
        if let body {
            headers["content-type"] = "application/json"
            payload = try? JSONEncoder().encode(body)
        }
        let response: HTTPResponse
        do {
            response = try await transport.send(HTTPRequest(method: method, url: url(path), headers: headers, body: payload, timeout: timeout))
        } catch let e as TransportError {
            switch e {
            case .connectionRefused: throw NativeHostError.hostDown
            case .timedOut: throw maybeSent ? NativeHostError.uncertain("Squeak's session host didn't answer, so the message may or may not have gone. Check the chat.") : NativeHostError.uncertain("Squeak's session host didn't answer")
            case .connectionLost: throw maybeSent ? NativeHostError.uncertain("The connection to Squeak's session host dropped, so the message may or may not have gone. Check the chat.") : NativeHostError.hostDown
            case .other(let m): throw NativeHostError.uncertain(m)
            }
        }
        // A 403 that says why is the host's own refusal (not the sender, not the Owner); a bare one is the token gate.
        let hostSentence = response.status == 403 && (try? JSONDecoder().decode(NativeJSON.self, from: response.body))?["error"]?.string != nil
        if response.status == 401 || (response.status == 403 && !hostSentence) { throw NativeHostError.tokenRejected }
        return response
    }
}
