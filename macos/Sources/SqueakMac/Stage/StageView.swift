import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md "Stage": big work in FULL VIEW (everything but the sidebar and the right icon toolbar), the Duck present as a floating
// prompt bar. Every decision (what is open, the drawer, Esc, the bar's words, the breadcrumb) is Core (`StageState`, `StageBarPlan`,
// `StageBreadcrumb`, `StageRouting`); this only places it. The work is drawn by today's viewers (`PondItemPage`, without its item
// composer: here the prompt bar IS the composer).

extension EnvironmentValues {
    /// Offscreen shots only: draws a work whose viewer needs the daemon (a diff, a canvas) with fixture content. Nil in the app.
    @Entry var stageWorkStandIn: ((StageWork) -> AnyView?)?
}

/// Mounted where an item page used to be (over a Pond's page): draws the Stage while the Pond's `StageModel` has a layer.
struct StageHost: View {
    let workspace: PondWorkspace
    @Environment(AppModel.self) private var model

    var body: some View {
        let stage = model.stages.model(for: workspace.pond)
        if stage.showsLayer, let work = stage.state.work {
            StageLayer(stage: stage, work: work, workspace: workspace)
                .transition(stage.chip == nil ? Motion.pop : .opacity)
        }
    }
}

/// The Stage's layer. Opened from a Room card's chip, its frame IS the chip's frame growing into the work frame (one namespace,
/// shared with the Room, `StageChipGeometry`), and Esc shrinks it back onto the chip while that is on screen, else it fades. The
/// Stage inside keeps its final size and is only revealed by the growing frame (never resized while it animates); the chip's own
/// picture fills the frame meanwhile and gives way to the work.
private struct StageLayer: View {
    let stage: StageModel
    let work: StageWork
    let workspace: PondWorkspace
    @Environment(\.stageNamespace) private var namespace
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The work is in: the Stage's content fades in over the chip's picture; out again as the layer shrinks home.
    @State private var shown = false

    private static let chipRadius: CGFloat = 8

    var body: some View {
        let chip = stage.chip
        let phase = stage.state.phase
        let mounted = StageChipRegistry.shared.mounted
        let grows = namespace != nil && StageGeometry.growsFromChip(chip: chip?.id, mounted: mounted)
        let leaving = StageGeometry.leaving(chip: chip?.id, mounted: mounted)
        GeometryReader { geo in
            ZStack(alignment: .top) {
                if grows {
                    // The chip's picture (or the plain surface) fills the growing frame until the work is in.
                    Theme.surfaceRaised
                    if let image = chip?.thumbnail {
                        Image(nsImage: image).resizable().scaledToFill().frame(maxWidth: .infinity, maxHeight: .infinity).clipped()
                    }
                }
                StageView(stage: stage, work: work, workspace: workspace)
                    // The final size, always: the growing frame reveals the Stage, it never resizes it.
                    .frame(width: geo.size.width, height: geo.size.height)
                    .opacity(!grows || shown ? 1 : 0)
            }
            .clipShape(RoundedRectangle(cornerRadius: grows && !(phase == .open && shown) ? Self.chipRadius : 0, style: .continuous))
            .modifier(StageLayerGeometry(
                id: chip?.id, namespace: grows ? namespace : nil,
                isSource: StageGeometry.layerIsSource(phase: phase, chip: chip?.id, mounted: mounted)))
            .opacity(phase == .closing && leaving == .fade ? 0 : 1)
        }
        .onAppear { withAnimation(reduceMotion ? nil : Motion.standard) { shown = true } }
        .onChange(of: phase) { _, now in
            if now == .closing, leaving == .shrink { withAnimation(reduceMotion ? nil : Motion.standard) { shown = false } }
        }
    }
}

private struct StageLayerGeometry: ViewModifier {
    let id: String?
    let namespace: Namespace.ID?
    let isSource: Bool

    func body(content: Content) -> some View {
        if let id, let namespace {
            content.matchedGeometryEffect(id: id, in: namespace, properties: .frame, isSource: isSource)
        } else {
            content
        }
    }
}

struct StageView: View {
    let stage: StageModel
    let work: StageWork
    let workspace: PondWorkspace
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @Environment(PondRoomStore.self) private var rooms
    @Environment(\.stageWorkStandIn) private var standIn

    /// The bar's width (the zoom's column is narrower than the window; the mock's bar is 720).
    private static let barWidth: CGFloat = 720
    private static let barBottom: CGFloat = 24

    private var state: StageState { stage.state }
    private var session: HostSession? {
        state.duckSessionKey.flatMap { SessionKey(stringValue: $0) }.flatMap { model.session($0) }
    }

    var body: some View {
        GeometryReader { geo in
            let window = Double(geo.size.height)
            // The bar and the drawer are one card: how far it has grown (the finger's, while it is down) sets the work's room.
            let fraction = StageMorph.fraction(drawer: state.drawer, dragTranslation: stage.dragTranslation, window: window)
            ZStack(alignment: .bottom) {
                VStack(spacing: 0) {
                    StageHeader(stage: stage, work: work, session: session, workspace: workspace)
                    Rectangle().fill(Theme.line).frame(height: 1)
                    workArea
                        // The work steps back to fit above the card, in step with it: a smaller frame, never a scaled picture.
                        .padding(.bottom, CGFloat(StageMorph.workInset(fraction: fraction, window: window, gap: Double(Self.barBottom))))
                }
                if StagePromptBarPlan.shows(work) {
                    StagePromptBar(
                        stage: stage, session: session, work: work, projectId: workspace.project.id,
                        pondName: pondsModel.name(key: workspace.pond), window: geo.size.height)
                        .frame(maxWidth: Self.barWidth)
                        .padding(.bottom, Self.barBottom).padding(.horizontal, Space.l)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .pondWashContinued()
        // ⌘↑ lifts the Duck's chat under the work, ⌘↓ folds it away (the registry's chords).
        .background {
            ZStack {
                Button("") { _ = stage.openDrawer() }.registryShortcut(.stageChatOpen)
                Button("") { _ = stage.closeDrawer() }.registryShortcut(.stageChatClose)
            }
            .frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Stage, \(StageBreadcrumb.title(of: work))")
        .heresayPrivate()
    }

    // MARK: The work

    /// The Duck on this Stage when it is the one that drove the render (the render's session is the Duck's): its name for "driven by",
    /// its colour seed, and "<Duck> is editing" while its own running step is a Figcraft tool. Nil when the Duck is another one or unknown:
    /// the pill then says only "Rendered by Figcraft".
    private func figcraftDriver(_ render: FigcraftState.Render) -> (name: String, seed: String, editing: String?)? {
        guard let session else { return nil }
        let ids = [NativeAdapter.nativeId(session), session.key.hostSessionId].compactMap { $0 }
        guard render.isDriven(by: ids) else { return nil }
        let name = model.composerDuckName(session)
        let running = model.timeline(for: session.key).current?.steps.last(where: { $0.status == .running && $0.kind == .tool })?.label
        let step = running ?? StageBarModel.card(sessionId: ids[0], projectId: workspace.project.id, rooms: rooms)?.card.currentStep
        let shows = StageFigcraftPlan.showsEditing(render: render, duckSessionIds: ids, runningStep: step)
        return (name, session.duckId ?? ids[0], shows ? StageFigcraftPlan.editingText(duckName: name) : nil)
    }

    /// Empty for the opening turn (the layer animates first), then the work: Figcraft's live render when one matches the open
    /// artifact, else today's viewer for it.
    @ViewBuilder private var workArea: some View {
        Group {
            if !state.loadsWork {
                Theme.bg
            } else if let standIn = standIn?(work) {
                standIn
            } else if case .artifact(_, let path) = work, let figcraft = model.figcraft, let render = figcraft.render(forArtifact: path) {
                let driver = figcraftDriver(render)
                StageFigcraftView(
                    render: render, openApp: figcraft.openApp, title: StageBreadcrumb.title(of: work), duckName: driver?.name, duckSeed: driver?.seed,
                    editing: driver?.editing
                ) {
                    model.openInFigcraft(render, app: figcraft.openApp)
                }
            } else if case .stream(_, let streamId, _) = work {
                StreamPageView(workspace: workspace, streamId: streamId) { stage.dismiss(app: model) }
            } else if let item = work.tabItem {
                PondItemPage(item: item, workspace: workspace, composer: false, onClose: { stage.close(app: model) })
            } else {
                StageUnavailable(message: "This view is not available here.") { stage.close(app: model) }
            }
        }
        .id(work.id)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The work's first frame: the interval began at the open request.
        .onAppear { if state.loadsWork { PerfSignpost.end(.stageOpen) } }
    }
}

private struct StageUnavailable: View {
    let message: String
    let close: () -> Void

    var body: some View {
        VStack(spacing: Space.s) {
            Text(verbatim: message).font(Typo.body).foregroundStyle(Theme.muted)
            Button("Close", action: close).buttonStyle(SecondaryButtonStyle()).fixedSize()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: Header

/// `← Esc · Pond / Duck / item`, and the Duck's status with the chat hint on the right.
private struct StageHeader: View {
    let stage: StageModel
    let work: StageWork
    let session: HostSession?
    let workspace: PondWorkspace
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @Environment(PondRoomStore.self) private var rooms

    private var duckName: String? { session.map { model.composerDuckName($0) } }

    var body: some View {
        let crumb = StageBreadcrumb(pondName: pondsModel.name(key: workspace.pond), duckName: duckName, work: work, pondRoot: workspace.project.rootPath)
        HStack(spacing: 12) {
            Button { stage.close(app: model) } label: {
                HStack(spacing: 6) {
                    Image(systemName: "arrow.left").font(.system(size: 12, weight: .medium))
                    StageKeycap(text: "Esc", color: Theme.ink)
                }
                .foregroundStyle(Theme.ink)
                .padding(.horizontal, 10).frame(height: 28).contentShape(Rectangle())
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
            }
            .buttonStyle(.squeakPlain)
            .help("Back (Esc)").accessibilityLabel("Back")
            breadcrumb(crumb)
            Spacer(minLength: 8)
            if let session { trailing(session) }
            if let item = work.pinItem {
                if ExpandedHeaderPlan(pinItem: item, host: .stage, alreadyTab: model.isPinned(item)).showsOpenAsTab {
                    OpenAsTabButton { model.openAsTab(item) }
                }
                moreMenu(item)
            }
        }
        .padding(.horizontal, Space.l).frame(height: Metrics.header)
        .background(WindowDragArea())
    }

    /// ⋯: "Open as tab" pins the work (ADR 0014); the Stage leaves and the pin takes its place.
    private func moreMenu(_ item: TabItem) -> some View {
        Menu {
            Button("Open as tab") { model.openAsTab(item) }
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.muted)
                .frame(width: 28, height: 28).contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help("More").accessibilityLabel("More")
    }

    private func breadcrumb(_ crumb: StageBreadcrumb) -> some View {
        HStack(spacing: 8) {
            ForEach(Array(crumb.segments.enumerated()), id: \.offset) { index, text in
                let last = index == crumb.segments.count - 1
                if index > 0 { Text("/").font(.system(size: 14)).foregroundStyle(Theme.subtle) }
                if index == 1, crumb.duckName != nil, let session {
                    DuckAvatar(session: NativeAdapter.nativeId(session) ?? session.key.hostSessionId, size: 20).duckLooks(project: workspace.project.id)
                }
                Text(verbatim: text).font(.system(size: 14, weight: last ? .semibold : .regular))
                    .foregroundStyle(last ? Theme.ink : Theme.muted).lineLimit(1).truncationMode(.middle)
            }
        }
        .accessibilityElement(children: .ignore).accessibilityLabel(crumb.text)
    }

    private func trailing(_ session: HostSession) -> some View {
        let plan = StageBarModel.plan(session: session, projectId: workspace.project.id, drawer: stage.state.drawer, model: model, rooms: rooms)
        return HStack(spacing: 12) {
            Text(verbatim: plan.headerLine).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
            if !stage.state.drawerIsOpen {
                // The mock's hint: a keycap and the word, "\u{2318}\u{2191} chat".
                HStack(spacing: 5) {
                    StageKeycap(text: plan.chatKeycap, color: Theme.muted)
                    Text(verbatim: StageBarPlan.chatHint).font(.system(size: 11)).foregroundStyle(Theme.subtle)
                }
                .accessibilityElement(children: .ignore).accessibilityLabel(plan.chatAffordance)
            }
        }
    }
}

/// The Stage's one keycap: a mono 11pt label in a 1pt `line-strong` box (the header's `Esc` and `\u{2318}\u{2191}`).
struct StageKeycap: View {
    let text: String
    var color: Color = Theme.muted

    var body: some View {
        Text(verbatim: text).font(.system(size: 11, design: .monospaced)).foregroundStyle(color).padding(.horizontal, 4)
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(Theme.lineStrong))
    }
}

// MARK: Figcraft

/// The mock's canvas ground: `bg` with a dot every 22pt (the ink at 10%), so a picture sits on a surface rather than in a void.
struct StageDotGround: View {
    private static let pitch: CGFloat = 22

    var body: some View {
        Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Theme.bg))
            let dot = Theme.ink.opacity(0.10)
            var y = Self.pitch / 2
            while y < size.height {
                var x = Self.pitch / 2
                while x < size.width {
                    context.fill(Path(ellipseIn: CGRect(x: x - 0.65, y: y - 0.65, width: 1.3, height: 1.3)), with: .color(dot))
                    x += Self.pitch
                }
                y += Self.pitch
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// A Figcraft design shown as the add-on's live render (`/state.figcraft`) on the dotted ground, with the pills that say so and the
/// button that opens the real app, and a "Fit 62%" control (`StageZoom`: Fit resets, pinch and ⌘+ ⌘− zoom the picture). Not
/// drawn at all when no render matches: the normal artifact viewer is.
struct StageFigcraftView: View {
    let render: FigcraftState.Render
    let openApp: String
    let title: String
    /// The Duck that drove the render (its name), when the render's session is known.
    var duckName: String?
    /// The Duck's colour seed for the editing pill.
    var duckSeed: String?
    /// "Bean is editing" while that Duck has a Figcraft tool running on this render; nil otherwise.
    var editing: String?
    let open: () -> Void
    @State private var image: CGImage?
    @State private var failed = false
    @State private var zoom = StageZoom()
    @State private var pinchBase: Double?

    /// The strip the pills own at the top, and the breathing room round the picture.
    private static let topStrip: CGFloat = 56
    private static let margin: CGFloat = 24
    private static let bottomStrip: CGFloat = 170

    private var contentSize: CGSize { image.map { CGSize(width: $0.width, height: $0.height) } ?? .zero }

    private struct FitKey: Equatable { var viewport: CGSize; var content: CGSize }

    var body: some View {
        GeometryReader { geo in
            let area = CGSize(width: geo.size.width, height: max(1, geo.size.height - Self.topStrip))
            let fitViewport = CGSize(width: area.width, height: max(1, area.height - Self.bottomStrip + Self.margin))
            ZStack(alignment: .topLeading) {
                StageDotGround()
                picture(area: area)
                    .padding(.top, Self.topStrip)
                if let editing { editingPill(editing).frame(maxWidth: .infinity).padding(.top, Self.topStrip + 8) }
                topBar
                zoomControl.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing).padding(20)
                // ⌘+ and ⌘− zoom the picture (the Canvas tab's own chords).
                ZStack {
                    Button("") { zoom.zoomIn() }.keyboardShortcut("=", modifiers: .command)
                    Button("") { zoom.zoomOut() }.keyboardShortcut("-", modifiers: .command)
                }
                .frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
            }
            .onChange(of: FitKey(viewport: fitViewport, content: contentSize), initial: true) { _, key in
                zoom.updateFit(content: key.content, viewport: key.viewport, margin: Self.margin)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The picture is replaced in place whenever the Duck's next Figcraft step finishes (a new `renderedAt`).
        .task(id: render.renderPath + "|" + String(render.renderedAt?.timeIntervalSince1970 ?? 0)) {
            let path = render.renderPath
            let decoded = await Task.detached(priority: .userInitiated) { () -> CGImage? in
                guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
                return CGImageSourceCreateImageAtIndex(source, 0, nil)
            }.value
            if let decoded { image = decoded; failed = false } else if image == nil { failed = true }
        }
    }

    // MARK: The picture

    @ViewBuilder private func picture(area: CGSize) -> some View {
        if let image {
            let scale = CGFloat(zoom.scale)
            ScrollView([.horizontal, .vertical]) {
                Image(decorative: image, scale: 1).resizable().interpolation(.high)
                    .frame(width: CGFloat(image.width) * scale, height: CGFloat(image.height) * scale)
                    .frame(minWidth: area.width, minHeight: area.height, alignment: .top).padding(.top, 8)
                    .accessibilityLabel("\(title), rendered by Figcraft")
            }
            .scrollIndicators(.hidden)
            .gesture(
                MagnifyGesture()
                    .onChanged { value in
                        if pinchBase == nil { pinchBase = zoom.scale }
                        zoom.pinch(from: pinchBase ?? zoom.scale, magnification: Double(value.magnification))
                    }
                    .onEnded { _ in pinchBase = nil })
        } else {
            Text(failed ? "The render could not be read." : "Reading the render\u{2026}")
                .font(Typo.body).foregroundStyle(Theme.muted).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    // MARK: Pills

    private func pill<Content: View>(radius: CGFloat = Radius.control, @ViewBuilder _ content: () -> Content) -> some View {
        content()
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Theme.lineStrong))
    }

    private var topBar: some View {
        HStack(alignment: .top) {
            pill {
                HStack(spacing: 8) {
                    Circle().fill(Theme.success).frame(width: 7, height: 7)
                    Text(verbatim: title).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1)
                    Text("Live from Figcraft").font(.system(size: 12)).foregroundStyle(Theme.subtle)
                }
                .padding(.horizontal, 12).frame(height: 34)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 12)
            pill {
                HStack(spacing: 8) {
                    Text(verbatim: StageFigcraftPlan.pillText(duckName: duckName)).font(.system(size: 11)).foregroundStyle(Theme.subtle).lineLimit(1)
                    Button(action: open) {
                        HStack(spacing: 6) {
                            Text("Open in Figcraft").font(.system(size: 12, weight: .medium))
                            Image(systemName: "arrow.up.right").font(.system(size: 10, weight: .semibold))
                        }
                        .foregroundStyle(Theme.ink)
                        .padding(.horizontal, 10).frame(height: 26)
                        .background(Theme.selectedStrong, in: RoundedRectangle(cornerRadius: Radius.control - 2, style: .continuous))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.squeakPlain)
                    .accessibilityLabel("Open in \(openApp)")
                }
                .padding(.leading, 12).padding(.trailing, 4).frame(height: 36)
            }
        }
        .padding(.horizontal, 20).padding(.top, 15)
    }

    /// "Fit 62%": Fit resets the zoom to the fit, the percent is the scale now.
    private var zoomControl: some View {
        pill {
            HStack(spacing: 12) {
                Button { zoom.fit() } label: {
                    Text("Fit").font(.system(size: 12)).foregroundStyle(zoom.isFit ? Theme.ink : Theme.muted).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .help("Fit the picture in the window").accessibilityLabel("Fit")
                Text(verbatim: zoom.percentText).font(.system(size: 12, weight: .medium).monospacedDigit()).foregroundStyle(Theme.ink)
            }
            .padding(.horizontal, 12).frame(height: 34)
        }
        .accessibilityElement(children: .contain)
    }

    /// While the Duck that drove this render has a Figcraft tool running: the daemon names no frame, so this is a pill on the canvas
    /// (the Duck's colour, the pixel glyph), never a cursor placed on a frame.
    private func editingPill(_ text: String) -> some View {
        let c = ThreadDuck.rgb(for: duckSeed ?? title, dark: true)
        let ink = Color(nsColor: NSColor(hex: Tokens.duckOutline))
        return HStack(spacing: 6) {
            WorkingGlyph(color: ink, slot: 14, alignment: .center, grid: .micro)
            Text(verbatim: text).font(.system(size: 11.5, weight: .semibold))
        }
        .foregroundStyle(ink)
        .padding(.horizontal, 10).frame(height: 22)
        .background(Color(red: c.r, green: c.g, blue: c.b), in: Capsule())
        .shadow(color: .black.opacity(0.4), radius: 7, y: 4)
        .accessibilityElement(children: .ignore).accessibilityLabel(text)
    }
}
