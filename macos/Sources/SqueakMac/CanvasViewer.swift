import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// The canvas viewer: a canvas opened as a tab of its pond's chat strip (an artifact of kind canvas). Left, a slim list
// of the artboards; right, the pasteboard (the artifact canvas viewer's scroll view, so pan and zoom are the same);
// above, one compact line with the tools. There is no hand editing: people change a canvas by asking a duck, which
// changes the same files and the open canvas redraws. A remote pond's canvas is the owner's copy, unpacked here: view and export only.

struct CanvasViewerPage: View {
    @Environment(PondsModel.self) private var pondsModel
    @Environment(ArtifactsStore.self) private var artifacts
    let pond: String
    let path: String
    var sidebarHidden = false
    var inspectorOpen = false
    /// The body of an artifact tab: the chat's own header and strip are above, so there is no header or back control.
    var embedded = false
    /// The artifact tab of the Pond workspace: one header (name, Duck, edit tools, Export menu).
    var tab = false
    /// A remote pond's canvas, unpacked into a folder on this Mac: drawn and exported, never edited.
    var fixed: CanvasDetail?
    @Environment(AppModel.self) private var model
    @State private var canvas: CanvasModel?

    var body: some View {
        VStack(spacing: 0) {
            if !embedded { header }
            if tab { tabHeader } else { toolbar }
            Rectangle().fill(Theme.line).frame(height: 1)
            content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg)
        .task(id: path) {
            let m = CanvasModel(path: path, host: model.nativeHost, readOnly: fixed != nil, fixed: fixed)
            canvas = m
            m.start()
        }
        .onDisappear { canvas?.stop() }
    }

    private var title: String { canvas?.title ?? ((path as NSString).lastPathComponent as NSString).deletingPathExtension }

    private var header: some View {
        HStack(spacing: Space.s) {
            if sidebarHidden { Color.clear.frame(width: model.titleBarInset(sidebarHidden: sidebarHidden, barPadding: Space.l)) }
            Button { model.closeArtifact() } label: {
                Lucide(.arrowLeft, size: 14, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("Back").accessibilityLabel("Close the canvas")
            Lucide(.layers, size: 15, color: Theme.muted)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: title).font(Typo.heading).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                Text(verbatim: meta).font(Typo.meta).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.tail)
            }
            Spacer(minLength: Space.m)
            if !inspectorOpen { Color.clear.frame(width: PaneToggle.size) }
        }
        .padding(.leading, Space.l).padding(.trailing, Space.m)
        .frame(height: Metrics.header)
        .background(WindowDragArea())
    }

    private var meta: String {
        guard let d = canvas?.detail else { return CanvasWords.name }
        return [CanvasWords.name, CanvasBoards.countText(d.artboards.count)].joined(separator: " \u{00B7} ")
    }

    // MARK: Toolbar

    private var toolbar: some View {
        let board = canvas?.pasteboard
        let url = URL(fileURLWithPath: path)
        return HStack(spacing: Space.s) {
            // No previous/next here: the Pad list beside the pasteboard is always shown and does the same.
            if canvas?.readOnly == true { Text("View only").font(Typo.meta).foregroundStyle(Theme.subtle) }
            if embedded { Text(verbatim: meta).font(Typo.meta).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.tail).layoutPriority(-1) }
            exportStatus
            Spacer(minLength: 0)
            reloadButton
            if let board, let z = board.zoomLevel {
                ToolIcon(.minus, help: "Zoom out (\u{2318}-)") { board.zoomStep(in: false) }
                Text(verbatim: CanvasZoom.percentText(z)).font(Typo.meta).monospacedDigit().foregroundStyle(Theme.muted).frame(minWidth: 38)
                ToolIcon(.plus, help: "Zoom in (\u{2318}+)") { board.zoomStep(in: true) }
                Button("Fit") { board.fit() }.buttonStyle(CompactToolStyle()).help("Fit everything (\u{2318}0)")
                Rectangle().fill(Theme.line).frame(width: 1, height: 14).padding(.horizontal, 2)
            }
            exportMenu
            if canvas?.readOnly != true {
                Button { model.askDuck(pond: pond, prefill: CanvasBoards.askPrefill(title: title)) } label: {
                    HStack(spacing: 4) { Lucide(.messageSquare, size: 13, color: Theme.ink); Text("Ask a duck\u{2026}") }
                }
                .buttonStyle(CompactToolStyle()).help("Ask the pond\u{2019}s duck to change this canvas").accessibilityLabel("Ask a duck about this canvas")
                ToolIcon(.folder, help: "Reveal in Finder") { NSWorkspace.shared.activateFileViewerSelecting([url]) }
                ArtifactCopyPath(path: path)
            }
        }
        .padding(.horizontal, Space.m).frame(height: 36)
    }

    /// "Reload" for the selected Pad when it is a page or a live view; nothing for a design.
    @ViewBuilder private var reloadButton: some View {
        if let canvas, let d = canvas.detail, d.artboards.indices.contains(canvas.pasteboard.index), d.artboards[canvas.pasteboard.index].source.canReload {
            let id = d.artboards[canvas.pasteboard.index].id
            Button("Reload") { canvas.reload(id) }
                .buttonStyle(CompactToolStyle()).fixedSize().help("Load this Pad again").accessibilityLabel("Reload this Pad")
        }
    }

    /// The tab's one header. Ask a duck is the way to change the canvas (the flow: change it without leaving it). Zoom, Fit, folder and Copy are gone: zoom is Cmd+=, Cmd+-, Cmd+0.
    private var tabHeader: some View {
        let board = canvas?.pasteboard
        let item = ArtifactViewerPage.item(pond: pond, path: path, remote: fixed != nil, in: pondsModel, artifacts: artifacts)
        let busy: Bool = { if case .running = canvas?.export { true } else { false } }()
        let groups = ArtifactTabMenu.groups(kind: .canvas, canExportCanvas: !(canvas?.detail?.artboards.isEmpty ?? true) && !busy)
        let zoom = board.map { b in ArtifactZoomKeys(zoomIn: { b.zoomStep(in: true) }, zoomOut: { b.zoomStep(in: false) }, fit: { b.fit() }) }
        return ArtifactTabHeader(
            name: title, duck: ArtifactTabMenu.duckLabel(item), kind: .canvas, zoom: zoom,
            leading: {
                if canvas?.readOnly == true { Text("View only").font(Typo.meta).foregroundStyle(Theme.subtle).fixedSize() }
                exportStatus
            },
            trailing: {
                reloadButton
                if canvas?.readOnly != true {
                    Button { model.askDuck(pond: pond, prefill: CanvasBoards.askPrefill(title: title)) } label: {
                        HStack(spacing: 4) { Lucide(.messageSquare, size: 13, color: Theme.ink); Text("Ask a duck\u{2026}") }
                    }
                    .buttonStyle(CompactToolStyle()).fixedSize().help("Ask the pond\u{2019}s duck to change this canvas").accessibilityLabel("Ask a duck about this canvas")
                }
            }
        ) {
            ForEach(Array(groups.enumerated()), id: \.offset) { index, group in
                if index > 0 { Divider() }
                ForEach(group, id: \.title) { entry in
                    Button(entry.title) {
                        switch entry {
                        case .pdfAllBoards: canvas?.exportPDF()
                        case .png(let scale, let all): canvas?.exportPNG(scale: scale, all: all)
                        case .reveal: ArtifactTabActions.reveal(path)
                        case .copyPath: ArtifactTabActions.copyPath(path)
                        case .saveCopy: break
                        }
                    }
                }
            }
        }
    }

    private var exportMenu: some View {
        let busy: Bool = { if case .running = canvas?.export { true } else { false } }()
        let empty = canvas?.detail?.artboards.isEmpty ?? true
        return Menu {
            Button("PDF, all Pads\u{2026}") { canvas?.exportPDF() }
            Divider()
            Button("This Pad as PNG at 1x\u{2026}") { canvas?.exportPNG(scale: .one, all: false) }
            Button("This Pad as PNG at 2x\u{2026}") { canvas?.exportPNG(scale: .two, all: false) }
            Button("All Pads as PNG at 1x\u{2026}") { canvas?.exportPNG(scale: .one, all: true) }
            Button("All Pads as PNG at 2x\u{2026}") { canvas?.exportPNG(scale: .two, all: true) }
        } label: {
            HStack(spacing: 4) { Text("Export"); Lucide(.chevronDown, size: 11, color: Theme.ink) }
        }
        .menuStyle(.button).buttonStyle(CompactToolStyle()).menuIndicator(.hidden).fixedSize()
        .disabled(busy || empty).help("Export as PDF or PNG").accessibilityLabel("Export")
    }

    @ViewBuilder private var exportStatus: some View {
        switch canvas?.export {
        case .running(let done, let total)?:
            HStack(spacing: Space.s) {
                ProgressView(value: Double(done), total: Double(max(total, 1))).frame(width: 72).controlSize(.small)
                Text(verbatim: CanvasExport.progressText(done: done, total: total)).font(Typo.meta).foregroundStyle(Theme.muted)
            }
        case .finished(let url)?:
            HStack(spacing: Space.s) {
                Text("Exported").font(Typo.meta).foregroundStyle(Theme.muted)
                Button("Reveal") { NSWorkspace.shared.activateFileViewerSelecting([url]) }.buttonStyle(QuietButtonStyle())
            }
        case .failed(let why)?:
            Text(verbatim: why).font(Typo.meta).foregroundStyle(Theme.negative).lineLimit(1)
        default:
            EmptyView()
        }
    }

    // MARK: Body

    @ViewBuilder private var content: some View {
        if let canvas {
            if let why = canvas.failure {
                message(why)
            } else if let d = canvas.detail, d.artboards.isEmpty {
                VStack(spacing: Space.s) {
                    message(canvas.readOnly ? "This canvas has no Pads." : "This canvas has no Pads yet. Add one, or ask a duck.")
                    if !canvas.readOnly {
                        Button("Add a Pad") { Task { await canvas.manage(.add(name: nil, width: nil, height: nil)) } }.buttonStyle(SecondaryButtonStyle())
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VStack(spacing: 0) {
                    HStack(spacing: 0) {
                        if let d = canvas.detail, d.artboards.count > 0 { ArtboardList(canvas: canvas, boards: d.artboards) }
                        CanvasPasteboardHost(view: canvas.pasteboard.view)
                    }
                    // A blank canvas: its one Pad takes a size from a shortcut (the canvas keeps no kind).
                    if !canvas.readOnly, let only = canvas.detail?.artboards.first, canvas.detail?.artboards.count == 1 {
                        PadSizeChips(canvas: canvas, board: only)
                    }
                }
            }
        } else {
            Text("Opening\u{2026}").font(Typo.body).foregroundStyle(Theme.muted).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func message(_ text: String) -> some View {
        Text(verbatim: text).font(Typo.body).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            .padding(Space.l).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// A canvas of a remote pond: the owner's Mac sends it as one bundle file (through the pond, like any artifact); it is
/// unpacked into a folder here and drawn by the same viewer, view and export only.
struct RemoteCanvasViewer: View {
    @Environment(PondsModel.self) private var pondsModel
    let pond: String
    /// The owner's wire id of the canvas (never a path).
    let id: String
    var sidebarHidden = false
    var inspectorOpen = false
    var embedded = false
    var tab = false
    @Environment(AppModel.self) private var model
    @State private var phase: Phase = .loading(nil)
    @State private var attempt = 0

    private enum Phase: Equatable { case loading(Double?), failed(String), ready(CanvasDetail) }
    private var ownerMac: String { pondsModel.chrome(key: pond).ownerMac }

    var body: some View {
        Group {
            switch phase {
            case .ready(let detail):
                CanvasViewerPage(pond: pond, path: detail.path, sidebarHidden: sidebarHidden, inspectorOpen: inspectorOpen, embedded: embedded, tab: tab, fixed: detail)
                    .id(detail.path)
            case .loading(let progress):
                status(RemoteArtifacts.downloading(progress), retry: false)
            case .failed(let why):
                status(why, retry: true)
            }
        }
        .task(id: "\(id)#\(attempt)") { await load() }
    }

    private func status(_ text: String, retry: Bool) -> some View {
        VStack(spacing: Space.s) {
            Text(verbatim: text).font(Typo.body).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            if retry { Button("Try again") { attempt += 1 }.buttonStyle(SecondaryButtonStyle()) }
        }
        .padding(Space.l).frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.bg)
    }

    private func load() async {
        phase = .loading(nil)
        guard let pondId = pondsModel.pond(key: pond)?.id else { phase = .failed("This pond is not available."); return }
        do {
            let answer = try await RemoteArtifacts.waitForFile(
                PondsClient(host: model.nativeHost), pond: pondId, id: id, progress: { p in Task { @MainActor in if case .loading = phase { phase = .loading(p) } } })
            switch answer {
            case .failed(let why): phase = .failed(why)
            case .pending: phase = .failed(RemoteArtifacts.offline(ownerMac))
            case .ready(let file):
                let detail = try await Task.detached(priority: .userInitiated) {
                    try CanvasBundle.unpack(try Data(contentsOf: URL(fileURLWithPath: file.path)), into: CanvasBundle.folder(forBundle: file.path))
                }.value
                phase = .ready(detail)
            }
        } catch is CancellationError {
        } catch {
            phase = .failed("Squeak couldn\u{2019}t open this canvas.")
        }
    }
}

private struct CanvasPasteboardHost: NSViewRepresentable {
    let view: CanvasScrollView
    func makeNSView(context: Context) -> CanvasScrollView { view }
    func updateNSView(_ v: CanvasScrollView, context: Context) {}
}

/// Size shortcuts under a canvas with one Pad: a chip fills the Pad's width and height, nothing else.
private struct PadSizeChips: View {
    let canvas: CanvasModel
    let board: CanvasArtboardInfo

    var body: some View {
        HStack(spacing: Space.s) {
            Text("Size").font(Typo.meta).foregroundStyle(Theme.subtle)
            ForEach(ArtboardPresets.all) { p in
                let current = Int(board.width) == Int(p.width) && Int(board.height) == Int(p.height)
                Button { Task { await canvas.manage(.resize(id: board.id, width: p.width, height: p.height)) } } label: {
                    Text(verbatim: p.name).font(Typo.meta).foregroundStyle(Theme.ink)
                        .padding(.horizontal, Space.s).padding(.vertical, 3)
                        .background(current ? Theme.selectedStrong : Theme.surface, in: Capsule())
                        .overlay(Capsule().strokeBorder(Theme.line))
                }
                .buttonStyle(.squeakPlain).help(p.detail).accessibilityLabel("\(p.name), \(p.detail)")
                .accessibilityAddTraits(current ? .isSelected : [])
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Space.m).padding(.vertical, Space.xs)
        .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
    }
}

/// The slim Pad list: a thumbnail and a name per Pad; a click scrolls the pasteboard to it. Rows drag to reorder, "+"
/// adds a Pad (the sizes are only shortcuts), a right-click renames, moves, resizes, duplicates or deletes.
private struct ArtboardList: View {
    let canvas: CanvasModel
    let boards: [CanvasArtboardInfo]
    @State private var renaming: CanvasArtboardInfo?
    @State private var newName = ""
    /// The row being dragged, and the row the pointer is over: the drop line says which edge the row will land on.
    @State private var draggingID: String?
    @State private var dropTarget: String?

    var body: some View {
        let current = canvas.pasteboard.index
        HStack(spacing: 0) {
            VStack(spacing: 0) {
                if !canvas.readOnly { header }
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: Space.xs) {
                            ForEach(Array(boards.enumerated()), id: \.element.id) { i, b in
                                rowButton(b, index: i, selected: i == current)
                            }
                        }
                        .padding(Space.s)
                    }
                    .scrollIndicators(.hidden)
                    .onChange(of: current) { _, now in if boards.indices.contains(now) { withAnimation(Motion.quick) { proxy.scrollTo(boards[now].id) } } }
                }
                if let notice = canvas.notice {
                    Text(verbatim: notice).font(Typo.meta).foregroundStyle(Theme.negative).padding(Space.s).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .frame(width: 148)
            Rectangle().fill(Theme.line).frame(width: 1)
        }
        .background(Theme.bg)
        .alert("Rename Pad", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Rename") {
                if let b = renaming, !newName.trimmingCharacters(in: .whitespaces).isEmpty { Task { await canvas.manage(.rename(id: b.id, name: newName)) } }
                renaming = nil
            }
            Button("Cancel", role: .cancel) { renaming = nil }
        }
    }

    private var header: some View {
        HStack {
            Text("Pads").font(Typo.meta).foregroundStyle(Theme.subtle)
            Spacer(minLength: 0)
            Menu {
                ForEach(ArtboardPresets.all) { p in
                    Button("\(p.name)  \u{00B7}  \(p.detail)") { add(p) }
                }
            } label: { Image(systemName: "plus").font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.muted).frame(width: 22, height: 22).contentShape(Rectangle()) }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("Add a Pad").accessibilityLabel("Add a Pad")
        }
        .padding(.horizontal, Space.s).padding(.top, Space.xs).frame(height: 28)
    }

    private func add(_ p: ArtboardPresets.Preset) {
        Task {
            if await canvas.manage(.add(name: nil, width: p.width, height: p.height)) {
                canvas.pasteboard.go(to: max(0, (canvas.detail?.artboards.count ?? 1) - 1))
            }
        }
    }

    @ViewBuilder private func rowButton(_ b: CanvasArtboardInfo, index i: Int, selected: Bool) -> some View {
        let button = Button { canvas.pasteboard.go(to: i) } label: { row(b, index: i, selected: selected) }
            .buttonStyle(.squeakPlain).id(b.id)
            .accessibilityLabel("Pad \(i + 1), \(b.name)")
        if canvas.readOnly {
            button.contextMenu { reloadItem(b) }
        } else {
            button
                .opacity(draggingID == b.id && dropTarget != nil ? 0.4 : 1)
                .onDrag {
                    draggingID = b.id
                    return NSItemProvider(object: b.id as NSString)
                }
                .overlay(alignment: dropEdge(for: b.id, index: i)) {
                    if dropTarget == b.id, draggingID != b.id {
                        Capsule().fill(PondColour.accent).frame(height: 2).padding(.horizontal, Space.xs)
                            .offset(y: dropEdge(for: b.id, index: i) == .top ? -(Space.xs / 2 + 1) : Space.xs / 2 + 1)
                            .allowsHitTesting(false).transition(.opacity)
                    }
                }
                .animation(Motion.quick, value: dropTarget == b.id)
                .dropDestination(for: String.self) { ids, _ in
                    defer { draggingID = nil; dropTarget = nil }
                    guard let from = ids.first.flatMap({ id in boards.firstIndex { $0.id == id } }), from != i else { return false }
                    canvas.reorder(CanvasOrder.moved(boards.map(\.id), from: from, to: from < i ? i + 1 : i))
                    return true
                } isTargeted: { on in
                    if on { dropTarget = b.id } else if dropTarget == b.id { dropTarget = nil; if draggingID == b.id { draggingID = nil } }
                }
                .contextMenu {
                    reloadItem(b)
                    Button(ArtboardMenu.rename) { newName = b.name; renaming = b }
                    Button(ArtboardMenu.duplicate) { Task { await canvas.manage(.duplicate(id: b.id)) } }
                    Button(ArtboardMenu.moveEarlier) { canvas.reorder(CanvasOrder.shifted(boards.map(\.id), id: b.id, by: -1)) }.disabled(i == 0)
                    Button(ArtboardMenu.moveLater) { canvas.reorder(CanvasOrder.shifted(boards.map(\.id), id: b.id, by: 1)) }.disabled(i == boards.count - 1)
                    Menu("Size") {
                        ForEach(ArtboardPresets.all) { p in
                            Button("\(p.name)  \u{00B7}  \(p.detail)") { Task { await canvas.manage(.resize(id: b.id, width: p.width, height: p.height)) } }
                        }
                    }
                    Divider()
                    Button(ArtboardMenu.delete, role: .destructive) { Task { await canvas.manage(.delete(id: b.id)) } }
                        .disabled(!ArtboardMenu.canDelete(count: boards.count))
                }
        }
    }

    @ViewBuilder private func reloadItem(_ b: CanvasArtboardInfo) -> some View {
        if b.source.canReload { Button("Reload") { canvas.reload(b.id) } }
    }

    /// A row dragged down lands after the row under it, one dragged up lands before it (as `CanvasOrder.moved` does).
    private func dropEdge(for id: String, index i: Int) -> Alignment {
        guard let dragged = draggingID, let from = boards.firstIndex(where: { $0.id == dragged }) else { return .top }
        return from < i ? .bottom : .top
    }

    private func row(_ b: CanvasArtboardInfo, index: Int, selected: Bool) -> some View {
        VStack(spacing: 4) {
            Group {
                if let image = canvas.images[b.id] {
                    Image(nsImage: image).resizable().scaledToFit()
                } else {
                    Color.white.aspectRatio(b.width / max(b.height, 1), contentMode: .fit)
                }
            }
            .frame(maxWidth: 124, maxHeight: 84)
            .overlay(Rectangle().strokeBorder(Theme.line))
            HStack(spacing: 4) {
                Text(verbatim: "\(index + 1)").font(Typo.meta).monospacedDigit().foregroundStyle(Theme.subtle)
                Text(verbatim: b.name).font(Typo.meta).foregroundStyle(selected ? Theme.ink : Theme.muted).lineLimit(1).truncationMode(.tail)
                if let tag = b.source.tag {
                    Text(verbatim: tag).font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.subtle)
                        .padding(.horizontal, 5).overlay(Capsule().strokeBorder(Theme.line))
                        .help(CanvasViewports.caption(width: b.width, height: b.height))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(Space.xs)
        .modifier(ArtboardRowFill(selected: selected))
        .contentShape(Rectangle())
    }
}

/// An artboard row's fill: `selected` when it is the board on screen, a lighter one under the pointer, easing at `quick`.
private struct ArtboardRowFill: ViewModifier {
    let selected: Bool
    @State private var hovering = false

    func body(content: Content) -> some View {
        content
            .background(selected ? Theme.selected : (hovering ? Theme.selected.opacity(0.5) : Color.clear), in: RoundedRectangle(cornerRadius: Radius.row))
            .onHover { hovering = $0 }
            .animation(Motion.quick, value: selected)
            .animation(Motion.quick, value: hovering)
    }
}
