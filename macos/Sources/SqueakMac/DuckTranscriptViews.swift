import SqueakIcons
import SqueakMacCore
import SqueakMarkup
import SwiftUI

// The zoomed Duck's transcript parts (zoom-spec item 3, mock still 06). Every decision (runs, step lines, folds, result
// lines, captions) is `DuckTranscript` in SqueakMacCore; these views only draw it. Tokens only, hairlines, no shadow.

extension AppModel {
    /// Who the zoomed chat belongs to, for `NativeTurnsContent(duck:)`; nil for a chat that is not a Duck's (it draws as before).
    func duckTranscriptIdentity(_ s: HostSession) -> DuckIdentity? {
        guard WorkPaneActions.isDuckView(s), let duckId = s.duckId else { return nil }
        let project = duckPondKey(s).flatMap { PondsModel.shared.entry($0)?.projectId }
        let duck = project.flatMap { RoomRosterStore.shared.model(for: $0).ducks }?.first { $0.id == duckId }
        let name = composerDuckName(s)
        return DuckIdentity(name: name.isEmpty ? "Duck" : name, colourSeed: duck?.colourSeed ?? duckId, agent: s.agent)
    }
}

/// An agent's words in the transcript. A plain message is SwiftUI `Text` from an `AttributedString` parsed once and cached in
/// Core (`ReplyTextCache`), selectable as one block; no AppKit text view per row. One with blocks (code, lists, tables) is a Core
/// block list drawn by `ReplyBlocksView`, also SwiftUI only. The cache is read here, so nothing is parsed while a row scrolls.
struct ReplyText: View {
    let id: String
    let markdown: String

    var body: some View {
        switch ReplyTextCache.shared.plan(id: id, text: markdown) {
        case .paragraphs(let paragraphs):
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(paragraphs.enumerated()), id: \.offset) { _, p in
                    Text(p).font(Typo.reading).foregroundStyle(Theme.ink)
                        .lineSpacing(CGFloat(Tokens.Workbench.readingLine - Tokens.Workbench.readingSize) - 3.6)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
        case .blocks(let blocks):
            ReplyBlocksView(blocks: blocks)
        }
    }
}

/// The Duck's name and avatar over the first message of a run: the Room's own avatar view.
struct DuckReplyHeader: View {
    let duck: DuckIdentity

    var body: some View {
        HStack(spacing: 8) {
            DuckAvatar(sessionId: duck.colourSeed, agent: duck.agent, size: 22)
            Text(verbatim: duck.name).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(duck.name)
    }
}

/// A person's message sent while the Duck works: a small bubble with their avatar, "Sibhi · 9:34 · steer" over the words.
struct DuckSteerView: View {
    let caption: String
    let text: String
    let author: TimelineAuthor?
    let waiting: Bool
    @Environment(\.pathLinker) private var linker
    private var parts: (words: String, paths: [String]) { ImageAttachments.split(text) }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            PersonAvatar(name: author?.name ?? "You", size: 24, tintId: author?.id)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: caption).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1)
                Group {
                    if !parts.paths.isEmpty {
                        InlineMessageText(text: text, folder: linker?.cwd, font: Typo.body, color: waiting ? Theme.muted : Theme.ink)
                    } else {
                        Text(verbatim: parts.words).font(Typo.body).foregroundStyle(waiting ? Theme.muted : Theme.ink).textSelection(.enabled)
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line))
                .opacity(waiting ? SentBubble.sendingOpacity : 1)
                .animation(Motion.standard, value: waiting)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A run of tool steps: compact lines, a bounded diff under an edit, a result line under a test run, quiet steps folded.
struct DuckStepsView: View {
    let items: [DuckTranscript.Item]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(items) { item in
                switch item {
                case .line(let line): DuckStepLine(line: line)
                case .fold(_, let summary, let lines): DuckStepFold(summary: summary, lines: lines)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct DuckStepFold: View {
    let summary: String
    let lines: [DuckTranscript.Line]
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(Motion.standard) { open.toggle() } } label: {
                HStack(spacing: 8) {
                    Text(verbatim: summary).font(.system(size: 14)).foregroundStyle(Theme.muted).lineLimit(1)
                    Lucide(.chevronRight, size: 12, color: Theme.subtle).rotationEffect(.degrees(open ? 90 : 0))
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 2).frame(minHeight: 22).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .accessibilityLabel(summary).accessibilityHint(open ? "Hides the steps" : "Shows the steps")
            if open {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(lines) { DuckStepLine(line: $0) }
                }
                .padding(.leading, 4).transition(.opacity)
            }
        }
    }
}

private struct DuckStepLine: View {
    let line: DuckTranscript.Line
    @State private var showOutput = false
    @State private var showAllDiff = false

    var body: some View {
        if line.style == .classic {
            ToolCallRow(preview: line.preview, running: line.running, detail: line.detail, toolId: line.id)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                head
                if let diff = line.diff { DuckDiffBox(diff: diff, all: allLines, showAll: $showAllDiff) }
                if let result = line.result { DuckResultLine(result: result) }
                if showOutput, let detail = line.detail { ToolDetailView(detail: detail).transition(.opacity) }
            }
        }
    }

    private var allLines: [InlineDiffLine] {
        if case .diff(_, let lines)? = line.detail { lines.filter { $0.kind != .hunk } } else { [] }
    }

    @ViewBuilder private var head: some View {
        let row = HStack(spacing: 8) {
            Lucide(Self.icon(line.preview.kind), size: 14, color: Theme.muted).frame(width: 18)
            Text(verbatim: DuckTranscript.shownVerb(line.preview, running: line.running)).font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1).fixedSize()
            Text(verbatim: line.preview.target).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(Theme.muted).lineLimit(1)
                .truncationMode(line.preview.kind == .run ? .middle : (line.preview.targetIsPath ? .head : .tail))
            if line.running { TideGlyph(color: Theme.muted, grid: .mini) }
            if let meta = line.preview.meta {
                Text(verbatim: meta).font(Typo.meta).monospacedDigit().foregroundStyle(Theme.subtle).lineLimit(1).fixedSize()
            }
            if line.opensOutput { Lucide(.chevronRight, size: 12, color: Theme.subtle).rotationEffect(.degrees(showOutput ? 90 : 0)) }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 2).frame(minHeight: 22).contentShape(Rectangle())
        if line.opensOutput {
            Button { withAnimation(Motion.standard) { showOutput.toggle() } } label: { row }
                .buttonStyle(.squeakPlain).pointerHand(true)
                .accessibilityLabel("\(DuckTranscript.shownVerb(line.preview, running: line.running)) \(line.preview.target)").accessibilityHint(showOutput ? "Hides the output" : "Shows the output")
        } else {
            row.accessibilityElement(children: .combine)
        }
    }

    static func icon(_ kind: ToolKind) -> LucideName {
        switch kind {
        case .edit: .pencil
        case .read: .file
        default: ToolCallRow.icon(kind)
        }
    }
}

/// The edit's own small box: file name and `+N −M` over the first few changed lines, red and green.
private struct DuckDiffBox: View {
    let diff: DuckTranscript.Diff
    let all: [InlineDiffLine]
    @Binding var showAll: Bool

    var body: some View {
        let shown = showAll ? all : diff.lines
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(verbatim: diff.fileName).font(Typo.code).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.head)
                Spacer(minLength: 0)
                Text(verbatim: "+\(diff.added)").font(Typo.code).foregroundStyle(Theme.success)
                Text(verbatim: "\u{2212}\(diff.removed)").font(Typo.code).foregroundStyle(Theme.negative)
            }
            .padding(.horizontal, 10).frame(height: 26)
            .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(shown.enumerated()), id: \.offset) { _, l in row(l) }
            }
            .padding(.vertical, 2)
            if diff.hidden > 0 {
                Button(showAll ? "Show less" : "\(diff.hidden) more \(diff.hidden == 1 ? "line" : "lines")") { withAnimation(Motion.standard) { showAll.toggle() } }
                    .buttonStyle(.squeakPlain).font(Typo.meta).foregroundStyle(Theme.muted).padding(.horizontal, 10).padding(.vertical, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
        .clipShape(RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .textSelection(.enabled)
    }

    private func row(_ l: InlineDiffLine) -> some View {
        let sign = l.kind == .added ? "+" : l.kind == .removed ? "\u{2212}" : " "
        return HStack(alignment: .top, spacing: 0) {
            Text(verbatim: sign).font(Typo.code).foregroundStyle(l.kind == .added ? Theme.success : l.kind == .removed ? Theme.negative : Theme.subtle)
                .frame(width: 26)
            Text(verbatim: l.text).font(Typo.code).foregroundStyle(Theme.ink).lineLimit(1)
            Spacer(minLength: 0)
        }
        .frame(height: 18)
        .background(l.kind == .added ? Theme.success.opacity(0.12) : l.kind == .removed ? Theme.negative.opacity(0.12) : .clear)
    }
}

/// "6 passed, 0 failed · Suite" under a Run line, with a check (or a cross when it failed).
private struct DuckResultLine: View {
    let result: DuckTranscript.Result

    var body: some View {
        HStack(spacing: 8) {
            Lucide(result.ok ? .circleCheck : .circleX, size: 14, color: result.ok ? Theme.success : Theme.negative).frame(width: 18)
            (Text(verbatim: result.lead).fontWeight(.semibold).foregroundColor(result.ok ? Theme.ink : Theme.negative)
                + Text(verbatim: result.rest).foregroundColor(Theme.muted))
                .font(.system(size: 14)).lineLimit(2).textSelection(.enabled)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(result.ok ? "Passed: \(result.text)" : "Failed: \(result.text)")
    }
}
