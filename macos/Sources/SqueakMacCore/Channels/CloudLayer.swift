import Foundation

// The Squeak cloud's Mac side: one relay for everyone, reached by signing in (docs/cloud-layer.md).
// Decoding is tolerant on purpose: the daemon sends the `hosted` block only on a cloud that has one, and several fields come and go with the phase.

/// The daemon's hosted-cloud block (`GET /control/cloud` `hosted`, `/state` `cloud.hosted`).
public struct HostedCloud: Decodable, Sendable, Equatable {
    public enum Phase: String, Sendable { case needsSignIn = "needs-sign-in", connecting, ready, error }
    public enum Legacy: String, Sendable { case firebase, shared, catalystOwn = "catalyst-own" }

    public var phase: Phase?
    public var email: String?
    public var error: String?
    public var legacy: Legacy?
    public var moving: Bool?
    /// The key is held but the move onto Squeak's cloud is on hold (sent only while it is).
    public var moveDeferred: Bool?
    /// The page the browser opens to sign in on Squeak's cloud (the daemon's own relay, which may not be the account's old one).
    public var signInUrl: String?
    /// The web app's home. "Copy web link" and the QR for a browser prefer it to `signInUrl`'s origin.
    public var webUrl: String?

    public init(phase: Phase? = nil, email: String? = nil, error: String? = nil, legacy: Legacy? = nil, moving: Bool? = nil, moveDeferred: Bool? = nil, signInUrl: String? = nil, webUrl: String? = nil) {
        self.phase = phase; self.email = email; self.error = error; self.legacy = legacy; self.moving = moving; self.moveDeferred = moveDeferred; self.signInUrl = signInUrl; self.webUrl = webUrl
    }

    private enum Keys: String, CodingKey { case state, email, error, legacy, moving, moveDeferred, signInUrl, webUrl }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        // `state`, `signInUrl` and `webUrl` are in every hosted view the daemon builds (`HostedCloud.view`): required.
        phase = Phase(rawValue: try c.decode(String.self, forKey: .state))
        email = (try? c.decode(String.self, forKey: .email)).flatMap { $0.isEmpty ? nil : $0 }
        error = (try? c.decode(String.self, forKey: .error)).flatMap { $0.isEmpty ? nil : $0 }
        legacy = (try? c.decode(String.self, forKey: .legacy)).flatMap(Legacy.init(rawValue:))
        moving = try? c.decode(Bool.self, forKey: .moving)
        moveDeferred = try? c.decode(Bool.self, forKey: .moveDeferred)
        signInUrl = Optional(try c.decode(String.self, forKey: .signInUrl)).flatMap { $0.isEmpty ? nil : $0 }
        webUrl = Optional(try c.decode(String.self, forKey: .webUrl)).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The status line: what the cloud is doing. Nil when the daemon sent no state.
    /// `accountKnown`: the Mac app already knows the signed-in account, so "sign in" would contradict it.
    public func statusSentence(accountKnown: Bool = false) -> String? {
        switch phase {
        case .needsSignIn: accountKnown ? "This Mac isn't connected yet" : "Sign in to connect"
        case .connecting: "Connecting…"
        case .ready: "Connected: your iPhone can reach this Mac"
        case .error: error ?? "Couldn't connect."
        case nil: nil
        }
    }

    /// Shown only while a pre-account setup is still in use and nothing is moving it yet.
    public func legacySentence(accountKnown: Bool = false) -> String? {
        guard let legacy, moving != true else { return nil }
        let what: String
        switch legacy {
        case .firebase: what = "your own Firebase setup"
        case .shared: what = "Squeak's old shared setup"
        case .catalystOwn: what = "your own Catalyst setup"
        }
        return "This Mac still uses \(what). \(accountKnown ? "Connect" : "Sign in") to move it; your devices follow."
    }

    /// The button the page shows, or nil when none is needed: connect when the account is known, sign in when not.
    public func actionTitle(accountKnown: Bool) -> String? {
        switch phase {
        case .needsSignIn: accountKnown ? "Connect…" : "Sign in…"
        case .error: "Reconnect"
        case .ready, .connecting, nil: nil
        }
    }

    /// The quiet line under the Account card's identity row: how this Mac reaches Squeak's cloud. Nil when signed
    /// out (the card shows Sign in) or when the daemon did not say. `retry` is set when a press can help.
    public func connectionLine(accountKnown: Bool) -> AccountConnection? {
        switch phase {
        case .ready: return AccountConnection(text: "Connected: your iPhone can reach this Mac", tone: .ok, retry: false)
        case .connecting:
            if moving == true { return AccountConnection(text: "Moving this Mac to your account…", tone: .working, retry: false) }
            if moveDeferred == true { return AccountConnection(text: "Connected. Moving this Mac to your account is on hold.", tone: .quiet, retry: false) }
            return AccountConnection(text: "Connecting…", tone: .working, retry: false)
        case .error: return AccountConnection(text: error ?? "Couldn't connect.", tone: .error, retry: true)
        case .needsSignIn:
            guard accountKnown else { return nil }
            if moveDeferred == true { return AccountConnection(text: "Connected. Moving this Mac to your account is on hold.", tone: .quiet, retry: false) }
            return AccountConnection(text: "One more step to connect this Mac.", tone: .quiet, retry: true, actionTitle: "Finish connecting")
        case nil: return nil
        }
    }

    public var isReady: Bool { phase == .ready }
    public var needsSignIn: Bool { phase == .needsSignIn }
}

/// One quiet status line for the Account card.
public struct AccountConnection: Sendable, Equatable {
    public enum Tone: Sendable { case quiet, working, ok, error }
    public var text: String
    public var tone: Tone
    public var retry: Bool
    /// The button's title when `retry` is set.
    public var actionTitle: String = "Retry"
}

public struct CloudState: Decodable, Sendable, Equatable {
    public var hosted: HostedCloud?
    public init(hosted: HostedCloud? = nil) { self.hosted = hosted }
    private enum Keys: String, CodingKey { case hosted }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        hosted = try? c.decode(HostedCloud.self, forKey: .hosted)
    }
}

/// What a write route answers.
public struct CloudAck: Sendable, Equatable {
    public var ok: Bool
    public var error: String?
    public static let routeMissing = CloudAck(ok: false, error: "Update the Squeak service on this Mac to do that.")
    public static func failed(_ s: String) -> CloudAck { CloudAck(ok: false, error: s) }
}

extension DaemonClient {
    /// nil when the daemon has no `/control/cloud` (404): the cloud is off.
    public func cloudState() async throws -> CloudState? {
        let r = try await getControl("/control/cloud")
        if r.status == 404 { return nil }
        if r.status == 401 || r.status == 403 { throw AdapterError.tokenRejected }
        guard (200..<300).contains(r.status) else { throw AdapterError.http(r.status) }
        guard let s = try? JSONDecoder().decode(CloudState.self, from: r.body) else { throw AdapterError.badResponse("unreadable CloudState") }
        return s
    }

    /// `POST /control/cloud/hosted/connect`: 202 started, 409 not signed in.
    public func connectHosted() async -> CloudAck {
        guard let t = tokenProvider() else { return .failed("Squeak's access token was not found") }
        do {
            let r = try await transportForControl.send(HTTPRequest(
                method: "POST", url: controlURL("/control/cloud/hosted/connect"),
                headers: ["x-squeak-token": t, "content-type": "application/json"], body: Data("{}".utf8), timeout: 30))
            switch r.status {
            case 200..<300: return CloudAck(ok: true, error: nil)
            case 404, 410: return .routeMissing
            case 401, 403: return .failed("Squeak rejected the access token")
            case 409: return .failed("Sign in to Squeak first.")
            default: return .failed("That didn't work.")
            }
        } catch {
            return .failed("Squeak isn't running.")
        }
    }
}
