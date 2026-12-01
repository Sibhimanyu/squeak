import AppKit
import PDFKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// Squeak's own viewer for a PDF or a document (docs/specs/09-popouts-expand-to-tab.md, 15-image-chips.md): PDFs in
// PDFKit, rich and plain text documents as attributed text, everything else a card with Open. Never Quick Look.

/// What a document's bytes become on screen.
private enum DocumentBody: @unchecked Sendable {
    case pdf(PDFDocument)
    case text(NSAttributedString)
    case card
}

struct DocumentViewer: View {
    let url: URL
    @State private var body_: DocumentBody?

    var body: some View {
        Group {
            switch body_ {
            case nil: Color.clear
            case .pdf(let doc)?: PDFPageView(document: doc)
            case .text(let text)?: AttributedTextPage(text: text)
            case .card?: DocumentCard(url: url)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg)
        .task(id: url) { body_ = await Self.load(url) }
    }

    private static func load(_ url: URL) async -> DocumentBody {
        await Task.detached(priority: .userInitiated) { () -> DocumentBody in
            let ext = url.pathExtension.lowercased()
            if ext == "pdf" { return PDFDocument(url: url).map { .pdf($0) } ?? .card }
            let types: [String: NSAttributedString.DocumentType] = [
                "rtf": .rtf, "rtfd": .rtfd, "doc": .docFormat, "docx": .officeOpenXML, "odt": .openDocument,
                "txt": .plain, "csv": .plain, "text": .plain,
            ]
            guard let type = types[ext] else { return .card }
            var options: [NSAttributedString.DocumentReadingOptionKey: Any] = [.documentType: type]
            if type == .plain { options[.characterEncoding] = String.Encoding.utf8.rawValue }
            guard let text = try? NSAttributedString(url: url, options: options, documentAttributes: nil), text.length > 0 else { return .card }
            return .text(text)
        }.value
    }
}

/// PDFKit's page view with a page indicator and zoom buttons.
private struct PDFPageView: View {
    let document: PDFDocument
    @State private var page = 1
    @State private var scale = 1.0
    @State private var pdf = PDFView()

    var body: some View {
        ZStack(alignment: .bottom) {
            PDFRepresentable(view: pdf, document: document)
            HStack(spacing: Space.s) {
                zoomButton("minus", "Zoom out") { pdf.autoScales = false; pdf.zoomOut(nil) }
                Text(verbatim: "Page \(page) of \(document.pageCount)").font(Typo.meta).foregroundStyle(Theme.muted).monospacedDigit()
                zoomButton("plus", "Zoom in") { pdf.autoScales = false; pdf.zoomIn(nil) }
            }
            .padding(.horizontal, Space.m).padding(.vertical, Space.xs + 2)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control))
            .overlay(RoundedRectangle(cornerRadius: Radius.control).stroke(Theme.line, lineWidth: 1))
            .padding(.bottom, Space.l)
        }
        .onReceive(NotificationCenter.default.publisher(for: .PDFViewPageChanged, object: pdf)) { _ in
            if let p = pdf.currentPage { page = document.index(for: p) + 1 }
        }
    }

    private func zoomButton(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: symbol).font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.muted) }
            .buttonStyle(.squeakPlain).help(label).accessibilityLabel(label)
    }
}

private struct PDFRepresentable: NSViewRepresentable {
    let view: PDFView
    let document: PDFDocument
    func makeNSView(context: Context) -> PDFView {
        view.displayMode = .singlePageContinuous
        view.autoScales = true
        view.displaysPageBreaks = true
        view.backgroundColor = NSColor(Theme.pasteboard)
        view.document = document
        return view
    }
    func updateNSView(_ v: PDFView, context: Context) {
        if v.document !== document { v.document = document }
    }
}

/// A rich or plain text document as a read-only, selectable page.
private struct AttributedTextPage: NSViewRepresentable {
    let text: NSAttributedString

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        if let view = scroll.documentView as? NSTextView {
            view.isEditable = false
            view.isSelectable = true
            view.drawsBackground = false
            view.textContainerInset = NSSize(width: 32, height: 24)
            view.textStorage?.setAttributedString(Self.themed(text))
        }
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {}

    /// Plain runs take Squeak's ink so they read in both appearances; a document's own colours and fonts stay.
    private static func themed(_ text: NSAttributedString) -> NSAttributedString {
        let out = NSMutableAttributedString(attributedString: text)
        let whole = NSRange(location: 0, length: out.length)
        out.enumerateAttribute(.foregroundColor, in: whole) { value, range, _ in
            if value == nil || (value as? NSColor) == .black { out.addAttribute(.foregroundColor, value: NSColor(Theme.ink), range: range) }
        }
        return out
    }
}

/// A document Squeak cannot draw: its name and kind, and one way out.
private struct DocumentCard: View {
    let url: URL

    var body: some View {
        let kind = (try? url.resourceValues(forKeys: [.localizedTypeDescriptionKey]))?.localizedTypeDescription
        VStack(spacing: Space.m) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: url.path)).resizable().frame(width: 64, height: 64)
            Text(verbatim: url.lastPathComponent).font(Typo.heading).foregroundStyle(Theme.ink).lineLimit(2).multilineTextAlignment(.center)
            if let kind { Text(verbatim: kind).font(Typo.footnote).foregroundStyle(Theme.muted) }
            Text("Squeak cannot show this one yet.").font(Typo.footnote).foregroundStyle(Theme.subtle)
            Button("Open in default app") { NSWorkspace.shared.open(url) }
                .buttonStyle(.squeakPlain).font(Typo.label).foregroundStyle(Theme.primaryText)
                .padding(.horizontal, Space.l).padding(.vertical, Space.s)
                .background(Theme.primaryFill, in: RoundedRectangle(cornerRadius: Radius.control))
        }
        .padding(Space.xl)
        .frame(maxWidth: 360)
    }
}
