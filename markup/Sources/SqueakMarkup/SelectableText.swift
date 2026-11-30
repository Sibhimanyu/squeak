import Foundation
import SwiftUI
#if os(macOS)
import AppKit

/// One selectable text for a run of paragraphs, headings and list items (macOS). SwiftUI's `Text` selects only inside
/// one `Text`, so a message set as one `Text` per block was a row of islands: a drag stopped at the paragraph's edge.
/// A run of those blocks is instead one attributed string in one `NSTextView`, so a drag, ⌘A, ⌘C and right-click Copy
/// work across all of it. Code blocks, tables, images, rules and quotes stay their own views (they are not text flow).
///
/// Why NSTextView and not `.openURL` on `Text`: a `Text` run has no pointer of its own and SwiftUI does not give
/// one to a link. The view sets its own cursor from tracking (`SelectableTextView.cursorKind`): NSTextView cursor
/// rects do not apply inside a SwiftUI scroll view.
public enum SelectableText {
    /// The path as written, on a run that is a link (the menu asks the app what to offer for it).
    public static let pathKey = NSAttributedString.Key("squeak.path")
    /// A link's destination, on its label, for "Copy link" and "Open link".
    public static let destinationKey = NSAttributedString.Key("squeak.destination")
    /// Inline code's chip: the value is `InlineChip.Kind.rawValue`; the fill and border colours ride beside it.
    public static let chipKey = NSAttributedString.Key("squeak.chip")
    public static let chipFillKey = NSAttributedString.Key("squeak.chip.fill")
    public static let chipBorderKey = NSAttributedString.Key("squeak.chip.border")

    /// `s` as an http(s) address when it is entirely one (trimmed, no spaces, a host), else nil. The only thing a
    /// code span, a bare address or a `[text](url)` may open; mailto, file and custom schemes never do.
    public static func webURL(_ s: String) -> URL? {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.contains(where: { $0.isWhitespace }), let u = URL(string: t),
              let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = u.host, !host.isEmpty else { return nil }
        return u
    }

    /// Blocks that flow as text in one view.
    public static func isFlowable(_ block: MessageMarkup.Block) -> Bool {
        switch block {
        case .paragraph, .heading, .listItem: true
        default: false
        }
    }

    /// Groups of consecutive blocks: a `true` group is a run of flowable blocks, a `false` group is one other block.
    public static func groups(_ blocks: [MessageMarkup.Block]) -> [(flow: Bool, range: Range<Int>)] {
        var out: [(Bool, Range<Int>)] = []
        var i = 0
        while i < blocks.count {
            if isFlowable(blocks[i]) {
                var j = i + 1
                while j < blocks.count, isFlowable(blocks[j]) { j += 1 }
                out.append((true, i..<j)); i = j
            } else { out.append((false, i..<(i + 1))); i += 1 }
        }
        return out
    }

    struct Pen {
        var size: CGFloat
        var weight: Font.Weight
        var italic = false
        var color: NSColor
        var strike = false
        var underline = false
        var pathLinks: PathLinks?
        var destination: String?
    }

    /// The attributed string for a run of flowable blocks (the others are skipped).
    static func attributed(_ blocks: [MessageMarkup.Block], ctx: RenderContext, pathLinks: PathLinks?, muted: Bool) -> NSAttributedString {
        let out = NSMutableAttributedString()
        let base = NSColor(muted ? ctx.style.muted : ctx.style.ink)
        let flow = blocks.enumerated().filter { isFlowable($0.element) }
        for (n, entry) in flow.enumerated() {
            let block = entry.element
            let start = out.length
            let spacing = n + 1 < flow.count ? MessageLayout.gap(from: block, to: flow[n + 1].element, em: ctx.body, style: ctx.style) : 0
            let para = NSMutableParagraphStyle()
            para.lineSpacing = ctx.leading
            para.paragraphSpacing = spacing
            switch block {
            case .paragraph(let inlines):
                append(inlines, to: out, ctx: ctx, pen: Pen(size: ctx.body, weight: .regular, color: base, pathLinks: pathLinks))
            case .heading(let level, let inlines):
                append(inlines, to: out, ctx: ctx, pen: Pen(size: ctx.heading(level), weight: .semibold, color: base, pathLinks: pathLinks))
            case .listItem(let marker, let depth, let inlines):
                let (text, bold) = markerText(marker, depth: depth, ctx: ctx)
                let markerAttrs: [NSAttributedString.Key: Any] = [
                    .font: font(size: ctx.body, weight: bold ? .medium : .regular, italic: false, mono: false),
                    .foregroundColor: NSColor(ctx.style.muted),
                ]
                let markerString = NSAttributedString(string: text, attributes: markerAttrs)
                let column = ctx.body * ctx.style.listIndentEm
                let indent = CGFloat(depth) * column
                let contentStart = indent + column + ctx.body * 0.3
                para.firstLineHeadIndent = indent + max(0, column - markerString.size().width)
                para.headIndent = contentStart
                para.tabStops = [NSTextTab(textAlignment: .left, location: contentStart)]
                para.defaultTabInterval = 0
                out.append(markerString)
                out.append(NSAttributedString(string: "\t", attributes: markerAttrs))
                var struck = false
                if case .task(true) = marker { struck = true }
                var pen = Pen(size: ctx.body, weight: .regular, color: struck ? NSColor(ctx.style.muted) : base, strike: struck, pathLinks: pathLinks)
                pen.strike = struck
                append(inlines, to: out, ctx: ctx, pen: pen)
            default: break
            }
            if n + 1 < flow.count { out.append(NSAttributedString(string: "\n")) }
            out.addAttribute(.paragraphStyle, value: para, range: NSRange(location: start, length: out.length - start))
        }
        return out
    }

    private static func markerText(_ marker: MessageMarkup.ListMarker, depth: Int, ctx: RenderContext) -> (String, Bool) {
        switch marker {
        case .bullet: (ctx.style.solidBullets ? "•" : depth == 0 ? "•" : depth == 1 ? "◦" : "▪︎", false)
        case .letter(let l): ("\(l))", true)
        case .number(let n): ("\(n).", false)
        case .task(let done): (done ? "☑" : "☐", false)
        }
    }

    static func font(size: CGFloat, weight: Font.Weight, italic: Bool, mono: Bool) -> NSFont {
        let w: NSFont.Weight = weight == .semibold ? .semibold : weight == .medium ? .medium : weight == .bold ? .bold : .regular
        var f = mono ? NSFont.monospacedSystemFont(ofSize: size, weight: w) : NSFont.systemFont(ofSize: size, weight: w)
        if italic { f = NSFontManager.shared.convert(f, toHaveTrait: .italicFontMask) }
        return f
    }

    private static func append(_ inlines: [MessageMarkup.Inline], to out: NSMutableAttributedString, ctx: RenderContext, pen: Pen) {
        for inline in inlines {
            switch inline {
            case .text(let s):
                out.append(styled(s, pen))
            case .bold(let inner):
                var p = pen; p.weight = .semibold
                append(inner, to: out, ctx: ctx, pen: p)
            case .italic(let inner):
                var p = pen; p.italic = true
                append(inner, to: out, ctx: ctx, pen: p)
            case .strike(let inner):
                var p = pen; p.strike = true; p.color = NSColor(ctx.style.muted)
                append(inner, to: out, ctx: ctx, pen: p)
            case .code(let s), .path(let s):
                let shown = ctx.style.breakPaths ? MessageLayout.breakablePath(s) : s
                let piece = NSMutableAttributedString(attributedString: mono(shown, ctx: ctx, pen: pen, underline: false))
                // A code span that is one web address opens it; a path only when the file is there.
                let web = webURL(s)
                let url = web ?? pen.pathLinks?.resolve(s)
                let kind = InlineChip.kind(isLinkedPath: url != nil)
                let r = NSRange(location: 0, length: piece.length)
                // A chip, not a flat `.backgroundColor` rectangle: `ChipLayoutManager` draws it (rounded, bordered, baseline-aligned).
                piece.removeAttribute(.backgroundColor, range: r)
                piece.addAttributes([
                    chipKey: kind.rawValue,
                    chipFillKey: NSColor(ctx.style.codeSurface),
                    chipBorderKey: NSColor(ctx.style.inlineCodeBorder ?? ctx.style.line),
                ], range: r)
                if piece.length > 0 { piece.addAttribute(.kern, value: InlineChip.horizontalPadding, range: NSRange(location: piece.length - 1, length: 1)) }
                if let url {
                    if web != nil { piece.addAttributes([.link: url, destinationKey: s.trimmingCharacters(in: .whitespacesAndNewlines)], range: r) }
                    else { piece.addAttributes([.link: url, pathKey: s], range: r) }
                    if let tint = ctx.style.pathTint { piece.addAttribute(.foregroundColor, value: NSColor(tint), range: r) }
                }
                out.append(piece)
            case .url(let s):
                let piece = NSMutableAttributedString(attributedString: mono(s, ctx: ctx, pen: pen, underline: true))
                let whole = NSRange(location: 0, length: piece.length)
                piece.addAttribute(destinationKey, value: s, range: whole)
                if let web = webURL(s) { piece.addAttribute(.link, value: web, range: whole) }
                out.append(piece)
            case .link(let label, let destination):
                var p = pen; p.underline = true; p.destination = destination
                let start = out.length
                append(label, to: out, ctx: ctx, pen: p)
                if let web = webURL(destination) {
                    let r = NSRange(location: start, length: out.length - start)
                    out.enumerateAttribute(.link, in: r) { v, sub, _ in if v == nil { out.addAttribute(.link, value: web, range: sub) } }
                }
                let h = InlineRenderer.host(destination)
                if !out.string.localizedCaseInsensitiveContains(h) {
                    out.append(NSAttributedString(string: " \(h)", attributes: [
                        .font: NSFont.systemFont(ofSize: pen.size * 0.92, weight: .regular),
                        .foregroundColor: NSColor(ctx.style.muted),
                        destinationKey: destination,
                    ]))
                }
            }
        }
    }

    private static func styled(_ s: String, _ pen: Pen) -> NSAttributedString {
        var attrs: [NSAttributedString.Key: Any] = [
            .font: font(size: pen.size, weight: pen.weight, italic: pen.italic, mono: false),
            .foregroundColor: pen.color,
        ]
        if pen.strike { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        if pen.underline { attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        if let d = pen.destination { attrs[destinationKey] = d }
        return NSAttributedString(string: s, attributes: attrs)
    }

    private static func mono(_ s: String, ctx: RenderContext, pen: Pen, underline: Bool) -> NSAttributedString {
        let size = ctx.style.inlineCodeScale.map { pen.size * $0 } ?? max(pen.size - 1, pen.size * 0.9)
        var attrs: [NSAttributedString.Key: Any] = [
            .font: font(size: size, weight: pen.weight == .regular ? .regular : .medium, italic: false, mono: true),
            .foregroundColor: pen.color,
            .backgroundColor: NSColor(ctx.style.codeSurface),
        ]
        if underline || pen.underline { attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        if pen.strike { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        return NSAttributedString(string: s, attributes: attrs)
    }
}

/// The run as one SwiftUI view. Its body builds the string, so a finished path check (which `resolve` reads) redraws it.
struct SelectableRun: View {
    let blocks: [MessageMarkup.Block]
    let ctx: RenderContext
    @Environment(\.messageMuted) private var muted
    @Environment(\.messagePathLinks) private var pathLinks
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL

    var body: some View {
        let key = AttributedCache.key(blocks, ctx: ctx, pathLinks: pathLinks, muted: muted, scheme: scheme)
        SelectableTextRepresentable(
            text: AttributedCache.string(key) { SelectableText.attributed(blocks, ctx: ctx, pathLinks: pathLinks, muted: muted) },
            key: key, pathLinks: pathLinks, scheme: scheme, open: { openURL($0) })
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Built attributed strings by what they depend on, so scrolling a run back into view (or a body re-evaluating) never
/// rebuilds one. The key holds the blocks, the style, the scale, muted, the colour scheme and what each path span
/// currently resolves to (a finished path check changes the string); it holds nothing about width (the string has none).
enum AttributedCache {
    nonisolated(unsafe) private static let cache: NSCache<NSString, NSAttributedString> = { let c = NSCache<NSString, NSAttributedString>(); c.countLimit = 2048; return c }()
    nonisolated(unsafe) private static var builds = 0
    /// How many strings were built, for tests.
    static var buildCount: Int { builds }

    static func key(_ blocks: [MessageMarkup.Block], ctx: RenderContext, pathLinks: PathLinks?, muted: Bool, scheme: ColorScheme) -> String {
        var h = Hasher()
        h.combine(blocks)
        let s = ctx.style
        h.combine(ctx.scale); h.combine(s.bodySize); h.combine(s.codeSize); h.combine(s.headingSizes); h.combine(s.lineSpacing)
        h.combine(s.paragraphGap); h.combine(s.listGap); h.combine(s.headingGapAbove); h.combine(s.headingGapBelow)
        h.combine(s.listItemGap); h.combine(s.listIndentEm); h.combine(s.solidBullets); h.combine(s.inlineCodeScale)
        h.combine(s.breakPaths); h.combine(s.letteredOptions)
        for c in [s.ink, s.muted, s.line, s.codeSurface] { h.combine("\(c)") }
        h.combine(s.inlineCodeBorder.map { "\($0)" }); h.combine(s.pathTint.map { "\($0)" })
        h.combine(muted); h.combine(scheme == .dark)
        if let pathLinks {
            h.combine(true)
            for b in blocks { resolveSpans(b, pathLinks, &h) }
        }
        return "\(h.finalize())"
    }

    private static func resolveSpans(_ block: MessageMarkup.Block, _ links: PathLinks, _ h: inout Hasher) {
        switch block {
        case .paragraph(let i), .heading(_, let i), .listItem(_, _, let i): spans(i, links, &h)
        default: break
        }
    }

    private static func spans(_ inlines: [MessageMarkup.Inline], _ links: PathLinks, _ h: inout Hasher) {
        for i in inlines {
            switch i {
            case .code(let s), .path(let s): h.combine(SelectableText.webURL(s) == nil ? links.resolve(s) : nil)
            case .bold(let x), .italic(let x), .strike(let x), .link(let x, _): spans(x, links, &h)
            default: break
            }
        }
    }

    static func string(_ key: String, build: () -> NSAttributedString) -> NSAttributedString {
        if let hit = cache.object(forKey: key as NSString) { return hit }
        builds += 1
        let s = build()
        cache.setObject(s, forKey: key as NSString)
        return s
    }
}

struct SelectableTextRepresentable: NSViewRepresentable {
    let text: NSAttributedString
    /// What `text` was built from; an unchanged key means an unchanged string.
    let key: String
    let pathLinks: PathLinks?
    let scheme: ColorScheme
    let open: (URL) -> Void

    func makeNSView(context: Context) -> SelectableTextView {
        let v = SelectableTextView()
        v.delegate = context.coordinator
        return v
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func updateNSView(_ v: SelectableTextView, context: Context) {
        context.coordinator.open = open
        v.pathLinks = pathLinks
        // Replace only what changed, so a selection survives a redraw (a streamed message re-renders often).
        // The key says it cheaply: no comparison of the whole string on each pass.
        if v.contentKey != key {
            v.contentKey = key
            let selected = v.selectedRange()
            v.setText(text)
            if NSMaxRange(selected) <= text.length { v.setSelectedRange(selected) }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView v: SelectableTextView, context: Context) -> CGSize? {
        // An unspecified width measures at the last real one (a cache hit, the same height), so it never makes a
        // second, different pass; 480 is only the first guess, before any real width has been seen.
        let real = proposal.width.flatMap { $0.isFinite ? $0 : nil }
        if let real { v.lastRealWidth = real }
        let w = real ?? v.lastRealWidth ?? 480
        return CGSize(width: w, height: v.height(forWidth: w))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var open: (URL) -> Void = { _ in }
        func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
            if let url = link as? URL { open(url) } else if let s = link as? String, let url = URL(string: s) { open(url) } else { return false }
            return true
        }
    }
}

/// Non-editable, selectable, transparent, sized to its text. ⌘C and the menu's Copy give the plain text with no wrap hints.
/// Measured heights by the text's content and the width. A chat that is left and opened again (a tab opened from a pond, then
/// closed) rebuilds every run's view; the lines were already laid out, so the layout is not done a second time.
enum HeightCache {
    nonisolated(unsafe) private static let cache: NSCache<NSString, NSNumber> = { let c = NSCache<NSString, NSNumber>(); c.countLimit = 4096; return c }()
    /// The characters and every run's size-bearing attributes (font, paragraph style, kern, attachment): what a height depends on.
    static func key(for text: NSAttributedString) -> String {
        var h = Hasher()
        h.combine(text.string)
        text.enumerateAttributes(in: NSRange(location: 0, length: text.length), options: []) { attrs, range, _ in
            h.combine(range.length)
            for k in [NSAttributedString.Key.font, .paragraphStyle, .kern, .attachment, .baselineOffset] {
                if let v = attrs[k] as? NSObject { h.combine(v) }
            }
        }
        return "\(text.length)|\(h.finalize())"
    }
    static func height(_ key: String, width: CGFloat) -> CGFloat? { cache.object(forKey: "\(key)|\(width)" as NSString).map { CGFloat($0.doubleValue) } }
    static func store(_ h: CGFloat, _ key: String, width: CGFloat) { cache.setObject(NSNumber(value: Double(h)), forKey: "\(key)|\(width)" as NSString) }
}

final class SelectableTextView: NSTextView {
    var pathLinks: PathLinks?
    /// The key of the string now in the storage (see `AttributedCache`).
    var contentKey: String?
    private var measured: (width: CGFloat, height: CGFloat)?

    init() {
        // TextKit 1 on purpose: `layoutManager` gives a cheap, exact height and the link rects.
        let storage = NSTextStorage()
        let manager = ChipLayoutManager()
        let container = NSTextContainer(size: NSSize(width: 400, height: CGFloat.greatestFiniteMagnitude))
        storage.addLayoutManager(manager)
        manager.addTextContainer(container)
        super.init(frame: .zero, textContainer: container)
        isEditable = false
        isSelectable = true
        drawsBackground = false
        isRichText = true
        importsGraphics = false
        textContainerInset = .zero
        container.lineFragmentPadding = 0
        container.widthTracksTextView = false
        isHorizontallyResizable = false
        isVerticallyResizable = false
        linkTextAttributes = [:]  // keep our colours; the cursor is set by `cursorKind`
        isAutomaticLinkDetectionEnabled = false
        isAutomaticDataDetectionEnabled = false
        usesFontPanel = false
        usesRuler = false
        usesFindBar = false
        isAutomaticQuoteSubstitutionEnabled = false
        isAutomaticDashSubstitutionEnabled = false
        isAutomaticTextReplacementEnabled = false
        isAutomaticSpellingCorrectionEnabled = false
        isContinuousSpellCheckingEnabled = false
        isGrammarCheckingEnabled = false
        layerContentsRedrawPolicy = .onSetNeedsDisplay
        setAccessibilityRole(.staticText)
    }

    required init?(coder: NSCoder) { fatalError() }

    override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: NSView.noIntrinsicMetric) }

    // A private layout stack for measuring, so a height never depends on what the view itself is doing.
    // Built on the first measure that misses `HeightCache`: a chat opened again measures nothing, so most views never pay for it.
    private lazy var measureStorage = NSTextStorage()
    private lazy var measureManager = NSLayoutManager()
    private lazy var measureContainer = NSTextContainer(size: NSSize(width: 400, height: CGFloat.greatestFiniteMagnitude))
    private var pendingText: NSAttributedString?

    var currentText: NSAttributedString { textStorage ?? NSAttributedString() }

    func setText(_ text: NSAttributedString) {
        textStorage?.setAttributedString(text)
        pendingText = text
        measured = nil
        heightKey = nil
    }

    private var heightKey: String?
    /// The last finite width SwiftUI proposed, for a proposal that names none.
    var lastRealWidth: CGFloat?

    func height(forWidth width: CGFloat) -> CGFloat {
        if let m = measured, m.width == width { return m.height }
        let key = heightKey ?? HeightCache.key(for: currentText)
        heightKey = key
        if let h = HeightCache.height(key, width: width) { measured = (width, h); return h }
        if let text = pendingText { measureStorage.setAttributedString(text); pendingText = nil }
        if measureStorage.layoutManagers.isEmpty {
            measureContainer.lineFragmentPadding = 0
            measureStorage.addLayoutManager(measureManager)
            measureManager.addTextContainer(measureContainer)
        }
        measureContainer.containerSize = NSSize(width: width, height: CGFloat.greatestFiniteMagnitude)
        _ = measureManager.glyphRange(for: measureContainer)
        let h = ceil(measureManager.usedRect(for: measureContainer).height)
        measured = (width, h)
        HeightCache.store(h, key, width: width)
        return h
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        if let c = textContainer, c.containerSize.width != newSize.width {
            c.containerSize = NSSize(width: newSize.width, height: CGFloat.greatestFiniteMagnitude)
            measured = nil
        }
    }

    /// Which cursor the pointer should show at `point` (the view's coordinates). Pure layout: no AppKit side effects.
    /// Hand over a run that acts (a `.link`, which every web address and resolved path carries), I-beam over other
    /// text, arrow past the end of a line or the text.
    enum CursorKind: Equatable { case hand, iBeam, arrow }

    func cursorKind(at point: NSPoint) -> CursorKind {
        guard let manager = layoutManager, let container = textContainer, let storage = textStorage, storage.length > 0 else { return .arrow }
        let origin = textContainerOrigin
        let p = NSPoint(x: point.x - origin.x, y: point.y - origin.y)
        var fraction: CGFloat = 0
        let glyph = manager.glyphIndex(for: p, in: container, fractionOfDistanceThroughGlyph: &fraction)
        guard glyph < manager.numberOfGlyphs,
              manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container).contains(p) else { return .arrow }
        let index = manager.characterIndexForGlyph(at: glyph)
        guard index < storage.length else { return .arrow }
        if storage.attribute(.link, at: index, effectiveRange: nil) != nil
            || storage.attribute(SelectableText.pathKey, at: index, effectiveRange: nil) != nil
            || storage.attribute(SelectableText.destinationKey, at: index, effectiveRange: nil) != nil { return .hand }
        return .iBeam
    }

    /// The kind last set by this view, so leaving it can hand the cursor back only if it left a hand or I-beam.
    private var appliedCursor: CursorKind = .arrow

    private func applyCursor(at point: NSPoint) {
        let kind = cursorKind(at: point)
        appliedCursor = kind
        switch kind {
        case .hand: NSCursor.pointingHand.set()
        case .iBeam: NSCursor.iBeam.set()
        case .arrow: NSCursor.arrow.set()
        }
    }

    // Cursor rects do not apply to a text view hosted in a SwiftUI scroll view, so the view sets the cursor itself
    // from tracking (`cursorUpdate` on entry, `mouseMoved` while inside) and registers no rects to fight it.
    override func resetCursorRects() {}

    override func cursorUpdate(with event: NSEvent) {
        applyCursor(at: convert(event.locationInWindow, from: nil))
    }

    // A path chip is underlined only under the pointer.
    private var hovered: NSRange?
    private var hoverArea: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverArea { removeTrackingArea(hoverArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .cursorUpdate, .activeInKeyWindow, .inVisibleRect], owner: self)
        addTrackingArea(area)
        hoverArea = area
    }

    override func mouseMoved(with event: NSEvent) {
        super.mouseMoved(with: event)
        let point = convert(event.locationInWindow, from: nil)
        applyCursor(at: point)
        setHover(at: point)
    }

    override func mouseExited(with event: NSEvent) {
        super.mouseExited(with: event)
        setHover(at: nil)
        if appliedCursor != .arrow { NSCursor.arrow.set(); appliedCursor = .arrow }
    }

    private func setHover(at point: NSPoint?) {
        var range: NSRange?
        if let point, let manager = layoutManager, let container = textContainer, let storage = textStorage, storage.length > 0 {
            var fraction: CGFloat = 0
            let glyph = manager.glyphIndex(for: point, in: container, fractionOfDistanceThroughGlyph: &fraction)
            if manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container).contains(point) {
                let index = manager.characterIndexForGlyph(at: glyph)
                var effective = NSRange()
                if index < storage.length, storage.attribute(SelectableText.pathKey, at: index, effectiveRange: &effective) != nil { range = effective }
            }
        }
        guard range != hovered, let manager = layoutManager else { return }
        if let old = hovered { manager.removeTemporaryAttribute(.underlineStyle, forCharacterRange: old) }
        if let range { manager.addTemporaryAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, forCharacterRange: range) }
        hovered = range
    }

    override func copy(_ sender: Any?) {
        let r = selectedRange()
        guard r.length > 0 else { return }
        let text = MessageLayout.strippingWrapHints((string as NSString).substring(with: r))
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    /// One selection at a time: leaving a message clears its highlight.
    override func resignFirstResponder() -> Bool {
        let ok = super.resignFirstResponder()
        if ok, selectedRange().length > 0 { setSelectedRange(NSRange(location: 0, length: 0)) }
        return ok
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        let point = convert(event.locationInWindow, from: nil)
        guard let manager = layoutManager, let container = textContainer, let storage = textStorage, storage.length > 0 else { return menu }
        var fraction: CGFloat = 0
        let glyph = manager.glyphIndex(for: point, in: container, fractionOfDistanceThroughGlyph: &fraction)
        let rect = manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container)
        guard rect.contains(point) else { return menu }
        let index = manager.characterIndexForGlyph(at: glyph)
        guard index < storage.length else { return menu }
        var items: [NSMenuItem] = []
        if let raw = storage.attribute(SelectableText.pathKey, at: index, effectiveRange: nil) as? String, let pathLinks {
            for entry in pathLinks.menu(raw) { items.append(Self.item(entry.title) { entry.run() }) }
        } else if let dest = storage.attribute(SelectableText.destinationKey, at: index, effectiveRange: nil) as? String {
            if let web = SelectableText.webURL(dest) { items.append(Self.item("Open link") { NSWorkspace.shared.open(web) }) }
            items.append(Self.item("Copy link") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(dest, forType: .string)
            })
        }
        for (n, item) in items.enumerated() { menu.insertItem(item, at: n) }
        if !items.isEmpty { menu.insertItem(.separator(), at: items.count) }
        return menu
    }

    private final class Action: NSObject {
        let run: () -> Void
        init(_ run: @escaping () -> Void) { self.run = run }
        @objc func fire() { run() }
    }

    private static func item(_ title: String, _ run: @escaping () -> Void) -> NSMenuItem {
        let action = Action(run)
        let item = NSMenuItem(title: title, action: #selector(Action.fire), keyEquivalent: "")
        item.target = action
        item.representedObject = action  // the target is weak; this keeps it alive
        return item
    }
}

/// Draws inline code as a chip: a rounded, bordered, lightly filled box around the run, baseline-aligned, per line
/// when the run wraps. The text stays plain text in the storage, so selection and copy are untouched.
final class ChipLayoutManager: NSLayoutManager {
    override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) {
        super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
        guard let storage = textStorage, let view = firstTextView else { return }
        let chars = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
        let appearance = view.effectiveAppearance
        storage.enumerateAttribute(SelectableText.chipKey, in: chars) { value, run, _ in
            guard value != nil else { return }
            let fill = storage.attribute(SelectableText.chipFillKey, at: run.location, effectiveRange: nil) as? NSColor
            let border = storage.attribute(SelectableText.chipBorderKey, at: run.location, effectiveRange: nil) as? NSColor
            let font = storage.attribute(.font, at: run.location, effectiveRange: nil) as? NSFont ?? .monospacedSystemFont(ofSize: 12, weight: .regular)
            let glyphs = glyphRange(forCharacterRange: run, actualCharacterRange: nil)
            var fragments: [InlineChip.Fragment] = []
            enumerateLineFragments(forGlyphRange: glyphs) { rect, _, container, fragGlyphs, _ in
                let part = NSIntersectionRange(fragGlyphs, glyphs)
                guard part.length > 0 else { return }
                let box = self.boundingRect(forGlyphRange: part, in: container)
                let baseline = self.location(forGlyphAt: part.location).y
                fragments.append(.init(x: box.minX, width: box.width, baselineY: rect.minY + baseline, containerWidth: container.size.width))
            }
            let rects = InlineChip.rects(fragments: fragments, ascender: font.ascender, descender: font.descender)
            appearance.performAsCurrentDrawingAppearance {
                for r in rects {
                    let box = NSRect(x: r.minX + origin.x, y: r.minY + origin.y, width: r.width, height: r.height)
                    let path = NSBezierPath(roundedRect: box.insetBy(dx: 0.5, dy: 0.5), xRadius: InlineChip.cornerRadius, yRadius: InlineChip.cornerRadius)
                    if let fill { fill.setFill(); path.fill() }
                    if let border { border.setStroke(); path.lineWidth = 1; path.stroke() }
                }
            }
        }
    }
}
#endif
