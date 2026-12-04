import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI
import UniformTypeIdentifiers

// Attachments in the pond room: the composer's tray (a + beside the mic, paste, drop), the thumbnails and chips above the
// field, and the pictures and files in a message's bubble. The limits and the format are `RoomAttachmentDraft` (Core).

/// Pictures and files waiting to go with the next room message. Nothing is written to disk: a thumbnail is dropped with
/// the app, and the host stores what is sent.
@MainActor @Observable
final class RoomAttachmentTray {
    private(set) var draft = RoomAttachmentDraft()
    private(set) var thumbs: [UUID: NSImage] = [:]

    var items: [OutgoingAttachment] { draft.items }

    /// Files and pictures from the file picker, a drop or a copied file: a picture is prepared like a chat's, anything
    /// else is read as it is (a folder is refused).
    func add(_ urls: [URL]) {
        for url in urls {
            let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .fileSizeKey, .contentTypeKey])
            if values?.isDirectory == true { draft.fail("Folders can't be attached. Choose files."); continue }
            guard values?.isRegularFile == true else { draft.fail("\u{201C}\(url.lastPathComponent)\u{201D} can't be read."); continue }
            if values?.contentType?.conforms(to: .image) == true { addImage(.file(url), name: url.lastPathComponent) } else { addFile(url, size: values?.fileSize ?? 0) }
        }
    }

    /// Pictures from the pasteboard (⌘V with an image) or the field's own drops.
    func addImages(_ sources: [ImageSource], name: String? = nil) {
        for source in sources {
            switch source {
            case .data: addImage(source, name: name ?? "Pasted image")
            case .file(let url): addImage(source, name: url.lastPathComponent)
            }
        }
    }

    private func addImage(_ source: ImageSource, name: String) {
        guard draft.beginImage() else { return }
        Task { [weak self] in
            let prepared = await Task.detached(priority: .userInitiated) { () -> PreparedImage? in
                switch source {
                case .data(let d): return ImageAttachments.prepare(d)
                case .file(let url):
                    guard let v = try? url.resourceValues(forKeys: [.fileSizeKey]), (v.fileSize ?? 0) <= ImageAttachments.maxSourceBytes,
                          let d = try? Data(contentsOf: url) else { return nil }
                    return ImageAttachments.prepare(d)
                }
            }.value
            guard let self else { return }
            let thumb = prepared.flatMap { NSImage(data: $0.data) }
            draft.finishImage(prepared, name: name, size: thumb?.size)
            if let thumb, let last = draft.items.last, last.kind == .image, thumbs[last.id] == nil { thumbs[last.id] = thumb }
        }
    }

    private func addFile(_ url: URL, size: Int) {
        if draft.isFull(.file) { draft.fail("Up to \(RoomAttachmentLimits.maxFiles) files per message."); return }
        if let problem = RoomAttachmentLimits.fileProblem(name: url.lastPathComponent, size: size) { draft.fail(problem); return }
        guard let data = try? Data(contentsOf: url) else { draft.fail("\u{201C}\(url.lastPathComponent)\u{201D} can't be read."); return }
        draft.addFile(name: url.lastPathComponent, data: data)
    }

    func remove(_ id: UUID) { draft.remove(id); thumbs[id] = nil }
    func clear() { draft.clear(); thumbs = [:] }

    /// The + button: the system open panel for pictures and files.
    func pick() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.message = "Choose pictures or files to attach"
        guard panel.runModal() == .OK else { return }
        add(panel.urls)
    }

    func fail(_ message: String) { draft.fail(message) }
}

/// Thumbnails and file chips above the composer's field, each with a remove button, and any problem in one line.
struct RoomAttachmentStrip: View {
    let tray: RoomAttachmentTray

    var body: some View {
        if !tray.draft.isEmpty || tray.draft.error != nil {
            VStack(alignment: .leading, spacing: 6) {
                if !tray.draft.isEmpty {
                    HStack(spacing: 8) {
                        ForEach(tray.items) { item in
                            Group {
                                if item.kind == .image { thumb(item) } else { chip(item) }
                            }
                            .overlay(alignment: .topTrailing) { remove(item) }
                        }
                        if tray.draft.preparing > 0 { ProgressView().controlSize(.small).frame(width: 44, height: 44) }
                        Spacer(minLength: 0)
                    }
                    .padding(.top, 5).padding(.trailing, 5)
                }
                if let e = tray.draft.error {
                    Text(e).font(.system(size: 12)).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.leading, 4)
        }
    }

    private func thumb(_ item: OutgoingAttachment) -> some View {
        Group {
            if let image = tray.thumbs[item.id] { Image(nsImage: image).resizable().scaledToFill() } else { Theme.surfaceRaised }
        }
        .frame(width: 44, height: 44)
        .clipShape(RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Attached image")
    }

    private func chip(_ item: OutgoingAttachment) -> some View {
        HStack(spacing: 6) {
            Lucide(.fileText, size: 14, color: Theme.muted)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: item.name).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                Text(verbatim: RoomAttachmentText.size(item.data.count)).font(.system(size: 12)).foregroundStyle(Theme.subtle)
            }
        }
        .padding(.horizontal, 8).frame(maxWidth: 180, minHeight: 44, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Attached file, \(item.name), \(RoomAttachmentText.size(item.data.count))")
    }

    private func remove(_ item: OutgoingAttachment) -> some View {
        Button { tray.remove(item.id) } label: {
            Lucide(.x, size: 10, color: Theme.ink)
                .frame(width: 16, height: 16)
                .background(Circle().fill(Theme.surfaceRaised))
                .overlay(Circle().strokeBorder(Theme.lineStrong))
        }
        .buttonStyle(.squeakPlain).offset(x: 5, y: -5)
        .accessibilityLabel("Remove \(item.kind == .image ? "image" : item.name)")
    }
}

/// The paperclip beside the mic: opens the picker.
struct RoomAttachButton: View {
    let tray: RoomAttachmentTray

    var body: some View {
        Button { tray.pick() } label: {
            Lucide(.paperclip, size: 15, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .help("Attach pictures or files")
        .shortcutHint("Attach", .attach)
        .accessibilityLabel("Attach pictures or files")
    }
}

// MARK: In a message

/// Downloads an attachment from the host once and keeps it in the temp folder, so a picture and Quick Look share one copy.
@MainActor
final class RoomAttachmentStore {
    static let shared = RoomAttachmentStore()
    private var images: [String: NSImage] = [:]
    private var inflight: [String: Task<URL?, Never>] = [:]

    private var folder: URL { FileManager.default.temporaryDirectory.appendingPathComponent("squeak-room-attachments", isDirectory: true) }

    func cachedImage(_ a: RoomAttachment) -> NSImage? { images[a.id] }

    /// The local copy of `a` (fetched if needed); nil when the host cannot be reached.
    func file(for a: RoomAttachment, host: NativeHostClient) async -> URL? {
        let dir = folder.appendingPathComponent(a.id.filter { $0.isLetter || $0.isNumber || $0 == "-" }, isDirectory: true)
        let url = dir.appendingPathComponent(RoomAttachmentFiles.cleanName(a.name))
        if FileManager.default.fileExists(atPath: url.path) { return url }
        if let t = inflight[a.id] { return await t.value }
        let task = Task<URL?, Never> {
            guard let data = try? await RoomClient(host: host).attachment(a) else { return nil }
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            return (try? data.write(to: url, options: .atomic)) != nil ? url : nil
        }
        inflight[a.id] = task
        let result = await task.value
        inflight[a.id] = nil
        return result
    }

    func image(for a: RoomAttachment, host: NativeHostClient) async -> NSImage? {
        if let i = images[a.id] { return i }
        guard let url = await file(for: a, host: host), let i = NSImage(contentsOf: url) else { return nil }
        images[a.id] = i
        return i
    }
}

/// A message's pictures and files, under its words: one chip each (`RoomAttachmentChip`), a thumbnail, the name and the size.
struct RoomAttachmentsView: View {
    let attachments: [RoomAttachment]
    let pending: Bool
    var alignment: HorizontalAlignment = .leading
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: alignment, spacing: 6) {
            ForEach(attachments) { a in RoomAttachmentChip(attachment: a, pending: pending, open: { open(a) }, reveal: { reveal(a) }) }
        }
        .opacity(pending ? 0.6 : 1)
    }

    /// Images, PDFs and documents open as a Pond tab in Squeak's viewer (`ImageChipOpen`); other files in the system's app.
    private func open(_ a: RoomAttachment) {
        guard RoomChipPlan.opens(a) else { return }
        let route = RoomChipPlan.route(for: a)
        Task {
            guard let url = await RoomAttachmentStore.shared.file(for: a, host: model.nativeHost) else { return }
            switch route {
            case .pondTab: if !model.openImage(path: url.path) { NSWorkspace.shared.open(url) }
            case .system: NSWorkspace.shared.open(url)
            }
        }
    }

    private func reveal(_ a: RoomAttachment) {
        Task { if let url = await RoomAttachmentStore.shared.file(for: a, host: model.nativeHost) { NSWorkspace.shared.activateFileViewerSelecting([url]) } }
    }
}
