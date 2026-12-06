import AppKit
import SqueakMacCore
import SwiftUI

/// A reply with structure (headings, lists, quotes, code, tables), drawn with SwiftUI only. The blocks are parsed once in Core
/// (`ReplyTextCache` / `ReplyBlock`); this view holds no state and owns no AppKit text view, so a row that scrolls into
/// view costs a few `Text`s. The whole reply is one selectable block (`.textSelection` on the container).
struct ReplyBlocksView: View {
    let blocks: [ReplyBlock]
    private let bodyLeading = CGFloat(Tokens.Workbench.readingLine - Tokens.Workbench.readingSize) - 3.6
    private let size = CGFloat(Tokens.Workbench.readingSize)

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                row(block).padding(.top, index == 0 ? 0 : gap(before: block, after: blocks[index - 1]))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    /// Reading rhythm (DESIGN.md §8.10), in points from the em tokens.
    private func gap(before block: ReplyBlock, after previous: ReplyBlock) -> CGFloat {
        switch (previous, block) {
        case (.listItem, .listItem): return CGFloat(Tokens.Workbench.listItemGap)
        case (_, .heading): return size * CGFloat(Tokens.Workbench.headingAboveEm)
        case (.heading, _): return size * CGFloat(Tokens.Workbench.headingBelowEm)
        case (.listItem, _), (_, .listItem): return size * CGFloat(Tokens.Workbench.listGapEm)
        default: return size * CGFloat(Tokens.Workbench.paragraphGapEm)
        }
    }

    @ViewBuilder private func row(_ block: ReplyBlock) -> some View {
        switch block {
        case .paragraph(let text): paragraph(text)
        case .heading(let level, let text):
            Text(text).font(.system(size: [17, 15.5, 14.5, 14][min(max(level, 1), 4) - 1], weight: .semibold)).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
        case .listItem(let marker, let depth, let text):
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(verbatim: marker).font(Typo.reading).foregroundStyle(Theme.muted)
                    .frame(width: size * CGFloat(Tokens.Workbench.listIndentEm), alignment: .leading)
                paragraph(text)
            }
            .padding(.leading, CGFloat(depth) * size * CGFloat(Tokens.Workbench.listIndentEm))
        case .quote(let inner):
            HStack(alignment: .top, spacing: 12) {
                Rectangle().fill(Theme.lineStrong).frame(width: 2)
                ReplyBlocksQuote(blocks: inner)
            }
        case .code(let language, let code): CodeBlock(language: language, code: code)
        case .rule: Rectangle().fill(Theme.line).frame(height: 1)
        case .table(let header, let alignments, let rows): TableBlock(header: header, alignments: alignments, rows: rows)
        case .image(let alt, _): Text(verbatim: alt.isEmpty ? "Image" : alt).font(Typo.meta).foregroundStyle(Theme.muted)
        }
    }

    private func paragraph(_ text: AttributedString) -> some View {
        Text(text).font(Typo.reading).foregroundStyle(Theme.ink.opacity(0.9)).lineSpacing(bodyLeading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A quote's inner blocks: the same drawing, one level in (no second selection scope).
private struct ReplyBlocksQuote: View {
    let blocks: [ReplyBlock]
    var body: some View { ReplyBlocksView(blocks: blocks).foregroundStyle(Theme.muted) }
}

/// A fenced code block: monospaced, wrapping (no horizontal scroll view, which is an AppKit scroller), with a Copy that is always visible.
private struct CodeBlock: View {
    let language: String?
    let code: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(verbatim: language ?? "").font(Typo.meta).foregroundStyle(Theme.subtle)
                Spacer(minLength: 0)
                Button(copied ? "Copied" : "Copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code, forType: .string)
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
                }
                .buttonStyle(.squeakPlain).font(Typo.meta).foregroundStyle(Theme.muted)
                .accessibilityLabel("Copy code")
            }
            Text(verbatim: code).font(Typo.code).foregroundStyle(Theme.ink.opacity(0.9))
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
    }
}

/// A table as a grid: a header row on the `selected` wash, hairlines between rows.
private struct TableBlock: View {
    let header: [AttributedString]
    let alignments: [ReplyBlock.Align]
    let rows: [[AttributedString]]

    private func alignment(_ column: Int) -> Alignment {
        guard column < alignments.count else { return .leading }
        switch alignments[column] {
        case .leading: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }

    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
            GridRow {
                ForEach(Array(header.enumerated()), id: \.offset) { c, cell in
                    Text(cell).font(Typo.body.weight(.semibold)).foregroundStyle(Theme.ink).gridColumnAlignment(horizontal(c))
                }
            }
            .padding(.vertical, 2)
            .background(Theme.selected)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                Divider().gridCellUnsizedAxes(.horizontal)
                GridRow {
                    ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                        Text(cell).font(Typo.body).foregroundStyle(Theme.ink.opacity(0.9))
                    }
                }
            }
        }
        .padding(8)
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
    }

    private func horizontal(_ column: Int) -> HorizontalAlignment {
        switch alignment(column) {
        case .center: return .center
        case .trailing: return .trailing
        default: return .leading
        }
    }
}
