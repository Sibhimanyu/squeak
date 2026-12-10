import CoreGraphics
import Foundation
import Testing

@testable import SqueakMacCore

@Suite("Room attachments")
struct RoomAttachmentsTests {
    private let png = PreparedImage(data: Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1]), ext: "png")

    @Test func imageLimitCountsPicturesStillBeingPrepared() {
        var d = RoomAttachmentDraft()
        for _ in 0..<RoomAttachmentLimits.maxImages { let ok = d.beginImage(); #expect(ok) }
        let over = d.beginImage()
        #expect(!over)
        #expect(d.error?.contains("Up to 4 images") == true)
        #expect(!d.canSend(text: "hi"))  // still preparing
        for i in 0..<RoomAttachmentLimits.maxImages { d.finishImage(png, name: "p\(i)") }
        #expect(d.images.count == 4 && d.preparing == 0 && d.error == nil)
        #expect(d.canSend(text: ""))
        #expect(d.isFull(.image))
    }

    @Test func aPictureThatCannotBeReadIsAnInlineErrorAndFreesItsPlace() {
        var d = RoomAttachmentDraft()
        _ = d.beginImage()
        d.finishImage(nil, name: "x")
        #expect(d.items.isEmpty && d.preparing == 0 && d.error != nil)
        #expect(!d.canSend(text: "  "))
        let again = d.beginImage()
        #expect(again)  // the place is free again and the error is cleared
        #expect(d.error == nil)
    }

    @Test func filesAreCheckedForSizeEmptinessCountAndTotal() {
        var d = RoomAttachmentDraft()
        d.addFile(name: "empty.txt", data: Data())
        #expect(d.items.isEmpty && d.error?.contains("empty") == true)
        d.addFile(name: "big.bin", data: Data(count: RoomAttachmentLimits.maxFileBytes + 1))
        #expect(d.items.isEmpty && d.error?.contains("over 5 MB") == true)
        d.addFile(name: "ok.pdf", data: Data(count: 10))
        #expect(d.files.count == 1 && d.error == nil)
        for i in 0..<RoomAttachmentLimits.maxFiles { d.addFile(name: "f\(i)", data: Data(count: 1)) }
        #expect(d.files.count == RoomAttachmentLimits.maxFiles && d.error?.contains("Up to 4 files") == true)

        var t = RoomAttachmentDraft()
        for i in 0..<3 { t.addFile(name: "b\(i)", data: Data(count: RoomAttachmentLimits.maxFileBytes)) }
        #expect(t.files.count == 3)
        t.addFile(name: "b3", data: Data(count: RoomAttachmentLimits.maxFileBytes))
        #expect(t.files.count == 3 && t.error?.contains("16 MB") == true)
    }

    @Test func removeAndClearAndSendRule() {
        var d = RoomAttachmentDraft()
        #expect(!d.canSend(text: "  \n"))
        #expect(d.canSend(text: "hi"))
        d.addFile(name: "a.txt", data: Data(count: 3))
        #expect(d.canSend(text: ""))  // an attachment alone is a message
        d.remove(d.items[0].id)
        #expect(d.isEmpty && !d.canSend(text: ""))
        d.addFile(name: "a.txt", data: Data(count: 3))
        d.clear()
        #expect(d.isEmpty && d.error == nil)
    }

    @Test func wireCarriesNameAndBase64() {
        let items = [OutgoingAttachment(kind: .file, name: "a.txt", data: Data("hi".utf8))]
        #expect(RoomAttachmentDraft.wire(items) == .array([.object(["name": .string("a.txt"), "data": .string("aGk=")])]))
    }

    @Test func aPendingPostShowsItsAttachmentsAndTheHostsCopyReplacesThem() {
        let item = OutgoingAttachment(kind: .image, name: "p.png", data: png.data, width: 10, height: 20)
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: [], latestSeq: 0))
        let id = f.addPending(text: "look", level: .room, author: RoomAuthor(kind: .person, name: "You"), at: 1, attachments: [item.placeholder])
        #expect(f.rows[0].post.attachments.count == 1 && f.rows[0].post.attachments[0].isLocal)
        #expect(f.rows[0].post.attachments[0].pixelSize == CGSize(width: 10, height: 20))
        let real = RoomPost(seq: 1, id: "p1", author: RoomAuthor(kind: .person, name: "Sam"), text: "look",
                            attachments: [RoomAttachment(id: "x", kind: .image, name: "image-1.png", url: "/native/x")], at: 2)
        #expect(f.receive(real) == .none)
        #expect(f.rows.count == 1 && f.rows[0].id == id && !f.rows[0].pending)
        #expect(f.rows[0].post.attachments[0].isLocal == false)
    }

    @Test func refusesASymlinkedContextFolder() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("room-att-\(UUID().uuidString)")
        let elsewhere = FileManager.default.temporaryDirectory.appendingPathComponent("room-else-\(UUID().uuidString)")
        for d in [dir, elsewhere] { try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
        defer { for d in [dir, elsewhere] { try? FileManager.default.removeItem(at: d) } }
        try FileManager.default.createSymbolicLink(at: dir.appendingPathComponent(".context"), withDestinationURL: elsewhere)
        #expect(throws: ImageAttachmentError.folderUnsafe) { try RoomAttachmentFiles.save([("a", Data("x".utf8))], into: dir.path) }
        #expect(try FileManager.default.contentsOfDirectory(atPath: elsewhere.path).isEmpty)
    }
}
