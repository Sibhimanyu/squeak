import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import SqueakMacCore

// The quick-send popup (double-tap Control): it sends only to a Pond's Room, an @mention reaches a Duck by the Room's rule (the daemon
// decides, the Mac only posts), a clicked notification opens on that Task's card and answers through the Room's own act route, and a
// capture becomes a chip and then the Room's upload. The transport is scripted, so the requests the client sends are asserted as they go
// out; nothing here opens a window or touches the live machine.

private final class Script: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var replies: [String]
    private var log: [HTTPRequest] = []
    init(_ replies: [String]) { self.replies = replies }
    var requests: [HTTPRequest] { lock.withLock { log } }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        let body: String = lock.withLock {
            log.append(request)
            return replies.isEmpty ? "{}" : replies.removeFirst()
        }
        return HTTPResponse(status: 200, body: Data(body.utf8))
    }
}

private func host(_ t: Script) -> NativeHostClient {
    NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" }, sendRetryDelays: [], keyGenerator: { "key-0001" })
}

private func json(_ r: HTTPRequest) -> NativeJSON? { r.body.flatMap { try? JSONDecoder().decode(NativeJSON.self, from: $0) } }

private let postReply = #"{"post":{"seq":9,"id":"post-9","author":{"kind":"person","name":"Me"},"kind":"message","level":"room","text":"hi","at":1}}"#

private func png(width: Int = 64, height: Int = 48, gray: UInt8 = 120) -> Data {
    let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.setFillColor(CGColor(red: CGFloat(gray) / 255, green: 0.4, blue: 0.7, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let out = NSMutableData()
    let dest = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
    CGImageDestinationFinalize(dest)
    return out as Data
}

// MARK: Routing: only the Pond's Room

@Suite struct QuickSendRoutingTests {
    @Test func aMessageIsOneRoomPostAndNothingElse() async throws {
        let t = Script([postReply])
        let tray = QuickSendAttachments()
        let post = try #require(QuickSendRouting.post(pondId: "pond-1", text: "  Where did the invite flow land?  ", attachments: tray))
        let receipt = try await QuickSendRouting.send(post, via: RoomClient(host: host(t)))
        #expect(t.requests.count == 1)
        let r = try #require(t.requests.first)
        #expect(r.method == "POST" && r.url.path == "/native/projects/pond-1/room")
        let body = try #require(json(r))
        #expect(body["level"]?.string == "room" && body["text"]?.string == "Where did the invite flow land?" && body["key"]?.string == "key-0001")
        #expect(body["attachments"] == nil)
        #expect(receipt.postId == "post-9" && receipt.pondId == "pond-1" && receipt.mentioned.isEmpty)
    }

    @Test func thereIsNoPostWithoutAPondOrAnything() {
        #expect(QuickSendRouting.post(pondId: nil, text: "hi", attachments: QuickSendAttachments()) == nil)
        #expect(QuickSendRouting.post(pondId: "", text: "hi", attachments: QuickSendAttachments()) == nil)
        #expect(QuickSendRouting.post(pondId: "p", text: "  \n ", attachments: QuickSendAttachments()) == nil)
    }

    @Test func anAtMentionReachesTheDuckThroughTheRoomPostNotItsChat() async throws {
        let t = Script([postReply])
        let post = try #require(QuickSendRouting.post(pondId: "pond-1", text: "@Hazel the retry backoff looks wrong again", attachments: QuickSendAttachments()))
        let receipt = try await QuickSendRouting.send(post, names: ["Hazel", "Bean", "Priya"], via: RoomClient(host: host(t)))
        // The only request is the Room post, with the mention in its words: the daemon's Room rule routes it to Hazel.
        #expect(t.requests.map { $0.url.path } == ["/native/projects/pond-1/room"])
        let first = try #require(t.requests.first)
        #expect(json(first)?["text"]?.string == "@Hazel the retry backoff looks wrong again")
        #expect(!t.requests.contains { $0.url.path.contains("/native/sessions") })
        #expect(receipt.mentioned == ["Hazel"])
        #expect(QuickSendRouting.mentionLine(receipt.mentioned) == "Hazel was mentioned")
    }

    @Test func mentionsAreOnlyKnownNamesAtAWordStart() {
        #expect(QuickSendRouting.mentioned(in: "@Hazel and @Priya, look; mail me@Bean.dev; @nobody", names: ["Hazel", "Priya", "Bean"]) == ["Hazel", "Priya"])
        #expect(QuickSendRouting.mentioned(in: "@Hazel @Hazel", names: ["Hazel"]) == ["Hazel"])
        #expect(QuickSendRouting.mentionLine(["A", "B"]) == "A and B were mentioned")
        #expect(QuickSendRouting.mentionLine([]) == nil)
    }
}

// MARK: @ autocomplete and the Pond picker

@Suite struct QuickSendListsTests {
    private func mentionables() -> QuickSendInputs.Mentionables {
        QuickSendInputs.Mentionables(
            ducks: [.init(id: "d1", name: "Hazel", colourSeed: "h", open: true), .init(id: "d2", name: "Bean", open: true), .init(id: "d3", name: "Old", open: false)],
            members: [.init(name: "Priya")])
    }

    private func duck(_ id: String, working: Bool, changedMinutesAgo: Double, now: Date) -> Work.DuckView {
        let ms = Int64((now.timeIntervalSince1970 - changedMinutesAgo * 60) * 1000)
        return Work.DuckView(id: id, pond: "p", sessionId: "s-" + id, working: working, changedAt: ms)
    }

    @Test func theListIsOpenDucksThenPeopleWithStatus() {
        let now = Date()
        let ducks = ["d1": duck("d1", working: true, changedMinutesAgo: 3, now: now), "d2": duck("d2", working: false, changedMinutesAgo: 30, now: now)]
        let rows = QuickSendMentions.rows(prefix: "", in: mentionables(), ducks: ducks, now: now)
        #expect(rows.map(\.name) == ["Hazel", "Bean", "Priya"])
        #expect(rows.map(\.status) == ["Working \u{00B7} 3m", "Idle 30m", "Member"])
        #expect(rows.map(\.working) == [true, false, false])
        #expect(QuickSendMentions.rows(prefix: "h", in: mentionables(), now: now).map(\.name) == ["Hazel"])
        #expect(QuickSendMentions.rows(prefix: "o", in: mentionables(), now: now).isEmpty)
    }

    @Test func theTriggerIsAnAtAtAWordStartAtTheCaret() {
        #expect(QuickSendMentions.active(in: "Can you @ha", caret: 11) == .init(query: "ha", range: NSRange(location: 8, length: 3)))
        #expect(QuickSendMentions.active(in: "@", caret: 1)?.query == "")
        #expect(QuickSendMentions.active(in: "mail me@ha", caret: 10) == nil)
        #expect(QuickSendMentions.active(in: "@Hazel done", caret: 11) == nil)
        #expect(QuickSendMentions.active(in: "no trigger", caret: 10) == nil)
    }

    @Test func pickingReplacesTheTypedWordAndPutsTheCaretAfterIt() throws {
        let active = try #require(QuickSendMentions.active(in: "Can you @ha", caret: 11))
        let done = QuickSendMentions.complete("Can you @ha", active: active, with: "Hazel")
        #expect(done.text == "Can you @Hazel " && done.caret == 15)
        #expect(QuickSendMentions.names(mentionables()) == ["Hazel", "Bean", "Priya"])
    }

    private func ponds() -> [QuickSendInputs.Pond] {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func ago(_ s: Double) -> Int64 { Int64((now.timeIntervalSince1970 - s) * 1000) }
        return [.init(id: "p1", name: "heresay", lastActiveAt: ago(60)), .init(id: "p2", name: "squeak", lastActiveAt: ago(12 * 60)),
                .init(id: "p3", name: "rasanai", lastActiveAt: ago(2 * 3600)), .init(id: "p4", name: "atlas", lastActiveAt: ago(30 * 3600)),
                .init(id: "p5", name: "ledger", lastActiveAt: ago(3 * 86_400)), .init(id: "p6", name: "harbor", lastActiveAt: ago(3 * 86_400)),
                .init(id: "p7", name: "fieldnotes", lastActiveAt: ago(9 * 86_400)), .init(id: "p8", name: "kiln", lastActiveAt: ago(16 * 86_400)),
                .init(id: "p9", name: "extra", lastActiveAt: ago(40 * 86_400))]
    }

    @Test func thePondPickerListsPondsOnlyNewestFirstAtMostEight() {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let rows = QuickSendPondList.rows(ponds(), query: "", now: now, calendar: cal, locale: Locale(identifier: "en_US"))
        #expect(rows.count == 8 && rows.map(\.pond.name).first == "heresay" && rows.last?.pond.name == "kiln")
        #expect(Array(rows.map(\.age).prefix(4)) == ["1m ago", "12m ago", "2h ago", "Yesterday"])
        #expect(rows[4].age.count == 3 && rows[7].age.contains(" "))
        #expect(QuickSendPondList.rows(ponds(), query: "LED", now: now).map(\.pond.name) == ["ledger"])
        #expect(QuickSendPondList.rows(ponds(), query: "zzz", now: now).isEmpty)
    }

    @Test func theStartingPondIsThePreferredThenOpenThenLastThenNewest() {
        let p = ponds()
        #expect(QuickSendPondList.initial(p, preferred: "p3", open: "p2", last: "p4")?.id == "p3")
        #expect(QuickSendPondList.initial(p, preferred: "gone", open: "p2", last: "p4")?.id == "p2")
        #expect(QuickSendPondList.initial(p, open: nil, last: "p4")?.id == "p4")
        #expect(QuickSendPondList.initial(p, last: "gone")?.id == "p1")
        #expect(QuickSendPondList.initial([]) == nil)
    }
}

// MARK: A notification's Task: card state, acting, the stamp

@Suite struct QuickSendNotificationTests {
    private struct Mock: Decodable { var now: Int64; var cards: [WorkWire.Lenient<WorkCard>] }

    private func cards() throws -> [String: WorkCard] {
        let url = try #require(Bundle.module.url(forResource: "mock-cards", withExtension: "json", subdirectory: "room-cards"))
        let mock = try JSONDecoder().decode(Mock.self, from: Data(contentsOf: url))
        return Dictionary(uniqueKeysWithValues: mock.cards.compactMap(\.value).map { ($0.id, $0) })
    }

    @Test func theNotificationCarriesPondTaskAndKind() throws {
        let ref = NotificationWorkRef(pondId: "pond-1", taskId: "t-ask", kind: .question)
        #expect(NotificationWorkRef.parse(ref.userInfo()) == ref)
        #expect(NotificationWorkRef.parse(["session": "x"]) == nil)
        #expect(NotificationWorkRef.parse(["workPond": "p", "workTask": "t", "workKind": "nope"]) == nil)
        // Opaque ids only: nothing of the Task's words is in it.
        #expect(Set(ref.userInfo().keys) == ["workPond", "workTask", "workKind"])
        // It rides the click's request.
        let open = NotificationRouting.openRequest(dismissed: false, session: "squeak:local::squeak-native:s1", anchor: nil, work: ref)
        #expect(open?.work == ref)
        #expect(NotificationRouting.openRequest(dismissed: true, session: "squeak:local::squeak-native:s1", anchor: nil, work: ref) == nil)
    }

    @Test func eachKindOfEventHasItsCardKind() {
        #expect(NotificationWorkRef.kind(of: .finished) == .finished)
        #expect(NotificationWorkRef.kind(of: .question) == .question)
        #expect(NotificationWorkRef.kind(of: .blocked) == .approval)
        #expect(NotificationWorkRef.kind(of: .plan) == nil && NotificationWorkRef.kind(of: .error) == nil)
    }

    @MainActor @Test func theTaskIsFoundFromWorkStateForTheChat() {
        let store = WorkStore()
        let need = Work.Need.question(requestId: "r", text: "q?", options: ["a"], recommended: nil)
        _ = store.apply(task: Work.TaskView(id: "t-old", pond: "pond-1", status: .done(Work.Outcome(sentence: "done")), sessionId: "s1", changedAt: 10))
        _ = store.apply(task: Work.TaskView(id: "t-ask", pond: "pond-1", status: .needsYou(need: need, ducklings: []), sessionId: "s1", changedAt: 20))
        _ = store.apply(task: Work.TaskView(id: "t-other", pond: "pond-2", status: .done(Work.Outcome(sentence: "x")), sessionId: "s2", changedAt: 30))
        #expect(NotificationWorkRef.resolve(event: .question, sessionId: "s1", in: store) == NotificationWorkRef(pondId: "pond-1", taskId: "t-ask", kind: .question))
        #expect(NotificationWorkRef.resolve(event: .finished, sessionId: "s1", in: store) == NotificationWorkRef(pondId: "pond-1", taskId: "t-old", kind: .finished))
        #expect(NotificationWorkRef.resolve(event: .blocked, sessionId: "s1", in: store) == nil)
        #expect(NotificationWorkRef.resolve(event: .plan, sessionId: "s1", in: store) == nil)
        #expect(NotificationWorkRef.resolve(event: .finished, sessionId: "unknown", in: store) == nil)
    }

    @Test func theCardStateFollowsTheKind() throws {
        let c = try cards()
        #expect(QuickSendTask.phase(nil, kind: .question, me: nil) == .loading)
        #expect(QuickSendTask.phase(try #require(c["t-ask"]), kind: .question, me: "Sibhimanyu") == .question)
        #expect(QuickSendTask.phase(try #require(c["t-approve"]), kind: .approval, me: "Sibhimanyu") == .approval)
        #expect(QuickSendTask.phase(try #require(c["t-done-1"]), kind: .finished, me: "Sibhimanyu") == .finished)
        #expect(QuickSendTask.prefill(duckName: "Hazel") == "@Hazel " && QuickSendTask.prefill(duckName: " ") == "")
        #expect(QuickSendTask.subtitle(try #require(c["t-done-1"]), phase: .finished) == "Finished \u{00B7} Architecture review")
        #expect(QuickSendTask.subtitle(try #require(c["t-ask"]), phase: .question) == "Audit fees and access before launch")
    }

    private func answered(_ card: WorkCard, _ d: WorkDecision) -> WorkCard {
        var c = card
        switch card.moment {
        case .question(let id, let text, let options, let free, _)?: c.moment = .question(requestId: id, text: text, options: options, freeText: free, answered: d)
        case .approval(let id, let text, let command, _)?: c.moment = .approval(requestId: id, text: text, command: command, answered: d)
        default: break
        }
        return c
    }

    @Test func anAnsweredCardIsStampedLikeTheRoomsWithWhereItWent() throws {
        let c = try cards()
        let me = WorkDecision.By(id: "owner", name: "Sibhimanyu")
        let q = answered(try #require(c["t-ask"]), WorkDecision(kind: .answer, choice: "Money first: fees and refunds", by: me, at: 1))
        #expect(QuickSendTask.phase(q, kind: .question, me: "Sibhimanyu") == .acted(stamp: "You chose Money first: fees and refunds \u{00B7} sent to Hazel"))
        let typed = answered(try #require(c["t-ask"]), WorkDecision(kind: .answer, choice: "Refunds only", by: me, at: 1))
        #expect(QuickSendTask.phase(typed, kind: .question, me: "Sibhimanyu") == .acted(stamp: "You replied \u{201C}Refunds only\u{201D} \u{00B7} sent to Hazel"))
        let allow = answered(try #require(c["t-approve"]), WorkDecision(kind: .allow, by: me, at: 1))
        #expect(QuickSendTask.phase(allow, kind: .approval, me: "Sibhimanyu") == .acted(stamp: "You allowed once \u{00B7} sent to Bean"))
        let deny = answered(try #require(c["t-approve"]), WorkDecision(kind: .deny, by: me, at: 1))
        #expect(QuickSendTask.phase(deny, kind: .approval, me: "Sibhimanyu") == .acted(stamp: "You denied \u{00B7} sent to Bean"))
        // Someone else's answer says their name.
        let other = answered(try #require(c["t-ask"]), WorkDecision(kind: .answer, choice: "Messaging", by: .init(id: "u2", name: "Priya"), at: 1))
        #expect(QuickSendTask.phase(other, kind: .question, me: "Sibhimanyu") == .acted(stamp: "Priya chose Messaging \u{00B7} sent to Hazel"))
    }

    @Test func actingFromThePopupSendsTheRoomsActRequestAndTheCardThenShowsTheStamp() async throws {
        let c = try cards()
        let ask = try #require(c["t-ask"])
        // The popup presses what the Room card presses: the same buttons, the same route.
        let p = WorkCardPresentation(ask)
        guard case .question(let q)? = p.sections.first(where: { if case .question = $0 { true } else { false } }) else { Issue.record("no question"); return }
        let option = try #require(q.options.first)
        guard case .act(let taskId, let action) = WorkCardPress.resolve(option, on: ask) else { Issue.record("not an act"); return }
        #expect(taskId == "t-ask")

        // The host's answer is the Task with its card answered: the card shows the stamp.
        let answeredCard = answered(ask, WorkDecision(kind: .answer, choice: option.title, by: .init(id: "owner", name: "Sibhimanyu"), at: 1))
        let reply = try taskReply(card: ask, answered: option.title)
        let t = Script([reply])
        let acted = try await RoomClient(host: host(t)).decide(project: "pond-1", jobId: taskId, action: action)
        let r = try #require(t.requests.first)
        #expect(t.requests.count == 1 && r.method == "POST" && r.url.path == "/native/projects/pond-1/room/tasks/t-ask")
        let body = try #require(json(r))
        #expect(body["action"]?.string == "answer" && body["requestId"]?.string == "r1" && body["choice"]?.string == option.title)
        guard case .task(let job) = acted else { Issue.record("not a task"); return }
        var feed = RoomFeed()
        feed.upsert(job: job)
        let shown = try #require(feed.jobs.first?.card)
        #expect(QuickSendTask.phase(shown, kind: .question, me: "Sibhimanyu") == .acted(stamp: "You chose \(option.title) \u{00B7} sent to Hazel"))
        #expect(QuickSendTask.phase(answeredCard, kind: .question, me: "Sibhimanyu") == QuickSendTask.phase(shown, kind: .question, me: "Sibhimanyu"))
    }

    /// `{ task: { ...a Room Task..., card } }` with the card's question answered by the owner.
    private func taskReply(card: WorkCard, answered choice: String) throws -> String {
        let url = try #require(Bundle.module.url(forResource: "mock-cards", withExtension: "json", subdirectory: "room-cards"))
        var root = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        var cards = try #require(root["cards"] as? [[String: Any]])
        var raw = try #require(cards.first { ($0["id"] as? String) == card.id })
        var moment = try #require(raw["moment"] as? [String: Any])
        moment["answered"] = ["kind": "answer", "choice": choice, "by": ["id": "owner", "name": "Sibhimanyu"], "at": 1800000000000]
        raw["moment"] = moment
        cards = [raw]
        root = [:]
        let task: [String: Any] = ["id": card.id, "messageId": card.postId, "text": "t", "title": card.title, "state": "working", "proposed": false, "createdAt": 1, "updatedAt": 2, "card": raw]
        return String(decoding: try JSONSerialization.data(withJSONObject: ["task": task]), as: UTF8.self)
    }
}

// MARK: Capture to attachment

@Suite struct QuickSendCapturePathTests {
    @Test func aCaptureThatWorksBecomesAChipAndTheRoomsUpload() async throws {
        let result = QuickSendCaptureResult.from(allowed: true, png: png(), region: false, sourceApp: "Xcode")
        var tray = QuickSendAttachments()
        let added = tray.add(result)
        let id = try #require(added)
        let chip = try #require(tray.chips.first)
        #expect(chip.id == id && chip.kind == .screen && chip.label == "Screen \u{00B7} Xcode" && chip.thumbnail != nil)
        tray.addFile(name: "backoff-trace.log", data: Data(repeating: 65, count: 14 * 1024))
        #expect(tray.chips.map(\.kind) == [.screen, .file] && tray.chips[1].sizeLabel == "14 KB")

        // The upload body: both attachments, in the Room's shape, in one post.
        let t = Script([postReply])
        let post = try #require(QuickSendRouting.post(pondId: "pond-1", text: "see this", attachments: tray))
        _ = try await QuickSendRouting.send(post, via: RoomClient(host: host(t)))
        let sent = try #require(t.requests.first)
        let body = try #require(json(sent))
        guard case .array(let list)? = body["attachments"] else { Issue.record("no attachments"); return }
        #expect(list.count == 2)
        guard case .object(let first) = list[0], case .object(let second) = list[1] else { Issue.record("shape"); return }
        #expect(first["name"]?.string == "Screen \u{00B7} Xcode.png" && first["data"]?.string == tray.outgoing[0].data.base64EncodedString())
        #expect(second["name"]?.string == "backoff-trace.log")
    }

    @Test func aChipComesOffWithItsXAndTheUploadFollows() throws {
        var tray = QuickSendAttachments()
        let screenAdded = tray.add(QuickSendCaptureResult.captured(QuickSendCapture(png: png(), sourceApp: "Safari")))
        let fileAdded = tray.addFile(name: "a.txt", data: Data("hi".utf8))
        let screen = try #require(screenAdded)
        let file = try #require(fileAdded)
        tray.remove(screen)
        #expect(tray.chips.map(\.id) == [file] && tray.outgoing.map(\.id) == [file])
        tray.remove(file)
        #expect(tray.isEmpty && QuickSendRouting.post(pondId: "p", text: "", attachments: tray) == nil)
    }

    @Test func aFailureIsOneSentenceInPlainWords() {
        let denied = QuickSendCaptureResult.from(allowed: false, png: png(), region: false, sourceApp: "Safari")
        #expect(denied == .failed(.noPermission))
        var tray = QuickSendAttachments()
        #expect(tray.add(denied) == nil)
        #expect(tray.error?.contains("Screen Recording") == true && tray.isEmpty)
        tray.clearError()
        #expect(tray.error == nil)

        #expect(QuickSendCaptureResult.from(allowed: true, png: nil, region: false, sourceApp: nil) == .failed(.failed))
        #expect(QuickSendCaptureResult.from(allowed: true, png: Data(), region: false, sourceApp: nil) == .failed(.failed))
        #expect(QuickSendCaptureResult.from(allowed: true, png: png(), region: false, sourceApp: "X", windowFound: false) == .failed(.noWindow))
        // Esc during an area pick is quiet.
        #expect(QuickSendCaptureResult.from(allowed: true, png: nil, region: true, sourceApp: nil) == .cancelled)
        #expect(tray.add(QuickSendCaptureResult.cancelled) == nil && tray.error == nil)
        // Bytes that are not a picture say so instead of attaching nothing.
        #expect(tray.add(QuickSendCaptureResult.from(allowed: true, png: Data("nope".utf8), region: false, sourceApp: "X")) == nil && tray.error != nil)
    }

    @Test func aRegionPickIsNamedRegion() throws {
        var tray = QuickSendAttachments()
        _ = tray.add(QuickSendCaptureResult.from(allowed: true, png: png(), region: true, sourceApp: nil))
        #expect(tray.chips.first?.name == "Region.png")
        #expect(QuickSendChip(id: UUID(), kind: .file, name: "x", size: 900, thumbnail: nil).sizeLabel == "900 B")
        #expect(QuickSendChip(id: UUID(), kind: .file, name: "x", size: 3 * 1_048_576 / 2, thumbnail: nil).sizeLabel == "1.5 MB")
    }
}
