import Foundation
import SqueakMarkup

/// One block of a reply that has structure (a code fence, a list, a heading, a quote, a table), as plain values: the text of
/// every block is an `AttributedString` made once, so the view draws it with SwiftUI `Text` and nothing parses, typesets in
/// AppKit or owns a text view while a row scrolls. Parsed by `MessageMarkup` (the package the iPhone shares), turned into this
/// by `ReplyBlock.blocks(from:)`, cached by message id and content in `ReplyTextCache`.
public enum ReplyBlock: Equatable, Sendable {
    public enum Align: Equatable, Sendable { case leading, center, trailing }

    case paragraph(AttributedString)
    case heading(level: Int, AttributedString)
    /// One list item; `marker` is the drawn glyph ("•", "3.", "A)", a task box), `depth` the nesting level (0...4).
    case listItem(marker: String, depth: Int, AttributedString)
    case quote([ReplyBlock])
    case code(language: String?, code: String)
    case rule
    case table(header: [AttributedString], alignments: [Align], rows: [[AttributedString]])
    case image(alt: String, source: String)

    public static func blocks(from markdown: String) -> [ReplyBlock] {
        MessageMarkup.parse(markdown, letteredOptions: true).map(convert)
    }

    private static func convert(_ block: MessageMarkup.Block) -> ReplyBlock {
        switch block {
        case .paragraph(let i): return .paragraph(attributed(i))
        case .heading(let level, let i): return .heading(level: level, attributed(i))
        case .listItem(let marker, let depth, let i): return .listItem(marker: glyph(marker), depth: depth, attributed(i))
        case .codeBlock(let language, let code): return .code(language: language, code: code)
        case .quote(let inner): return .quote(inner.map(convert))
        case .rule: return .rule
        case .table(let header, let alignments, let rows):
            return .table(
                header: header.map(attributed),
                alignments: alignments.map { a in
                    switch a {
                    case .leading: return Align.leading
                    case .center: return Align.center
                    case .trailing: return Align.trailing
                    }
                },
                rows: rows.map { $0.map(attributed) })
        case .image(let alt, let source): return .image(alt: alt, source: source)
        }
    }

    static func glyph(_ marker: MessageMarkup.ListMarker) -> String {
        switch marker {
        case .bullet: return "\u{2022}"
        case .number(let n): return "\(n)."
        case .letter(let l): return "\(l))"
        case .task(let done): return done ? "\u{2611}" : "\u{2610}"
        }
    }

    /// The inline marks as Foundation presentation intents (bold, italic, strike, code), which SwiftUI `Text` draws; a path
    /// is code. Only an http(s) address is a link (a click opens it); any other destination stays words.
    static func attributed(_ inlines: [MessageMarkup.Inline]) -> AttributedString {
        var out = AttributedString()
        func leaf(_ text: String, _ intent: InlinePresentationIntent, _ link: URL?) {
            var a = AttributedString(text)
            if !intent.isEmpty { a.inlinePresentationIntent = intent }
            if let link { a.link = link }
            out.append(a)
        }
        func walk(_ inline: MessageMarkup.Inline, _ intent: InlinePresentationIntent, _ link: URL?) {
            switch inline {
            case .text(let t): leaf(t, intent, link)
            case .bold(let c): c.forEach { walk($0, intent.union(.stronglyEmphasized), link) }
            case .italic(let c): c.forEach { walk($0, intent.union(.emphasized), link) }
            case .strike(let c): c.forEach { walk($0, intent.union(.strikethrough), link) }
            // A code span that is one web address is a link too.
            case .code(let t): leaf(t, intent.union(.code), webURL(t) ?? link)
            case .path(let t): leaf(t, intent.union(.code), link)
            case .url(let t): leaf(t, intent, webURL(t) ?? link)
            case .link(let label, let destination):
                let url = webURL(destination)
                label.forEach { walk($0, intent, url ?? link) }
            }
        }
        inlines.forEach { walk($0, [], nil) }
        return out
    }

    static func webURL(_ s: String) -> URL? {
        guard let u = URL(string: s.trimmingCharacters(in: .whitespaces)), let scheme = u.scheme?.lowercased(),
              scheme == "http" || scheme == "https", u.host != nil else { return nil }
        return u
    }
}
