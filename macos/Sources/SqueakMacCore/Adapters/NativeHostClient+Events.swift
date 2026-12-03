import Foundation

// The events family of the host client: a chat's live event stream (SSE) and the line source that reads it.
// Route: `NativeRoutes.sessionStream`. Must not name a path: the request is built from the `NativeRoutes` entry.

extension NativeHostClient {
    /// A chat's live events from `after`, reconnecting with the last seq it saw (the host replays what was missed).
    /// A `reset` means the host no longer has what the reader asked for: refetch, and the replay that follows is
    /// every message again, so consumers dedupe by `seq`. The stream ends only when the consumer stops iterating.
    public func stream(
        id: NativeSessionId, after: Int = 0, timelineAfter: Int? = nil, minBackoff: Duration = .milliseconds(500), maxBackoff: Duration = .seconds(5),
        idleTimeout: Duration = .seconds(30),
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) -> AsyncStream<NativeEvent> {
        AsyncStream { continuation in
            let task = Task {
                var last = after
                var lastTimeline = timelineAfter
                var connections = 0
                var backoff = minBackoff
                while !Task.isCancelled {
                    guard let token = tokenProvider() else {
                        try? await sleep(maxBackoff)
                        continue
                    }
                    let request = HTTPRequest(
                        url: url(NativeRoutes.sessionStream.path(id.rawValue) + "?after=\(last)" + (lastTimeline.map { "&tl=\($0)" } ?? "")), headers: ["x-squeak-token": token], timeout: 90)
                    var parser = SSEParser()
                    var announced = false
                    do {
                        for try await line in Self.withIdleTimeout(lineSource, idleTimeout)(request) {
                            guard let frame = parser.feed(line), let event = NativeEvent.from(frame) else { continue }
                            if !announced { announced = true; if connections > 0 { continuation.yield(.connected) }; connections += 1 }
                            backoff = minBackoff
                            switch event {
                            case .message(let m): last = max(last, m.seq)
                            case .timeline(let t): lastTimeline = max(lastTimeline ?? 0, t.seq)
                            case .reset: last = 0
                            default: break
                            }
                            continuation.yield(event)
                        }
                    } catch NativeHostError.tokenRejected {
                        // A wrong token will not fix itself on the next try; wait the long time.
                        backoff = maxBackoff
                    } catch {}
                    if Task.isCancelled { break }
                    try? await sleep(backoff)
                    backoff = min(maxBackoff, backoff * 2)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// The real line source: URLSession bytes, split by hand because `bytes.lines` drops the blank lines SSE needs.
    @Sendable public static func urlSessionLines(_ request: HTTPRequest) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                var r = URLRequest(url: request.url, timeoutInterval: request.timeout)
                for (k, v) in request.headers { r.setValue(v, forHTTPHeaderField: k) }
                r.setValue("text/event-stream", forHTTPHeaderField: "accept")
                let config = URLSessionConfiguration.ephemeral
                config.urlCache = nil
                config.waitsForConnectivity = false
                do {
                    let (bytes, response) = try await URLSession(configuration: config).bytes(for: r)
                    guard let http = response as? HTTPURLResponse else { throw NativeHostError.badResponse }
                    if http.statusCode == 401 || http.statusCode == 403 { throw NativeHostError.tokenRejected }
                    guard http.statusCode == 200 else { throw NativeHostError.http(http.statusCode, nil) }
                    var buffer: [UInt8] = []
                    for try await byte in bytes {
                        if byte == 10 {
                            if buffer.last == 13 { buffer.removeLast() }
                            continuation.yield(String(decoding: buffer, as: UTF8.self))
                            buffer.removeAll(keepingCapacity: true)
                        } else {
                            buffer.append(byte)
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
