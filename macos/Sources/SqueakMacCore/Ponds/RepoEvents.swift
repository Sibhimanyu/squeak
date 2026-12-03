import Foundation

/// What the repository stream says: git's answer about a folder may have changed.
public enum RepoStreamEvent: Sendable, Equatable {
    /// A commit, checkout, stage or fetch moved, or the host saw a Duck edit or run a command in a Pond's or Stream's folder:
    /// read `git` and `changes` again. The host answers an unchanged read from its cache, so over-asking costs no git process.
    case changed(projectId: String, workspaceId: String?)
    /// The stream (re)connected: read once, in case something happened while it was down.
    case connected
}

extension RepoStreamEvent {
    /// The `repo` frame's payload: `{"projectId": "...", "workspaceId": "..."}` (the workspace is absent for a Pond's own folder).
    static func parse(_ data: String) -> RepoStreamEvent? {
        guard let raw = data.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let projectId = object["projectId"] as? String else { return nil }
        return .changed(projectId: projectId, workspaceId: object["workspaceId"] as? String)
    }
}

extension NativeHostClient {
    /// `GET /native/repo-events/stream`: `connected` on every (re)connect, `changed` whenever git's answer about a folder may
    /// have changed. Reconnects until iteration stops. A host without the route (404) ends the stream: the caller keeps its
    /// slow fallback poll, which is all it had before.
    public func repoEvents(
        minBackoff: Duration = .seconds(1), maxBackoff: Duration = .seconds(10),
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) -> AsyncStream<RepoStreamEvent> {
        let host = self
        return AsyncStream { continuation in
            let task = Task {
                var backoff = minBackoff
                while !Task.isCancelled {
                    guard let token = host.tokenProvider() else {
                        do { try await sleep(maxBackoff) } catch { break }
                        continue
                    }
                    let request = HTTPRequest(url: host.url(NativeRoutes.repoStream.path()), headers: ["x-squeak-token": token], timeout: 90)
                    var parser = SSEParser()
                    var absent = false
                    do {
                        for try await line in host.lineSource(request) {
                            guard let frame = parser.feed(line) else { continue }
                            backoff = minBackoff
                            switch frame.event {
                            case "hello": continuation.yield(.connected)
                            case "repo": if let event = RepoStreamEvent.parse(frame.data) { continuation.yield(event) }
                            default: break
                            }
                        }
                    } catch where PondsClient.isAbsent(error) {
                        absent = true
                    } catch {}
                    if Task.isCancelled || absent { break }
                    do { try await sleep(backoff) } catch { break }
                    backoff = min(maxBackoff, backoff * 2)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
