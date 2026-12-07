import SqueakIcons
import SqueakMacCore
import SwiftUI

// The Streams tool (right toolbar, second icon; mock stream-page 09): Main first, then the Active Streams, then "Finished \u{00B7} N"
// folded. Two-line rows (name, branch in mono), the open Ducks' avatars, a working or needs-you mark, the age, a check on the
// current Stream. A row opens the Stream's page. Everything is the daemon's `pondStreams` through `StreamsToolPlan`.

struct StreamsToolView: View {
    let container: ToolContainer
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @State private var finishedOpen = false

    private var projectId: String? { model.pondWorkspace?.project.id }

    var body: some View {
        let streams = StreamLookup.streams(in: model.pondStreams, projectId: projectId)
        let plan = StreamsToolPlan(streams)
        let current = model.currentStreamId(streams)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let main = plan.main { StreamsToolRow(row: main, current: current == main.id) { open(main) } }
                ForEach(plan.active) { row in StreamsToolRow(row: row, current: current == row.id) { open(row) } }
                if let finishedTitle = plan.finishedTitle {
                    PopoverSeparator().padding(.vertical, 4)
                    Button { withAnimation(Motion.standard) { finishedOpen.toggle() } } label: {
                        HStack(spacing: 8) {
                            Lucide(.chevronRight, size: 12, color: Theme.subtle).rotationEffect(.degrees(finishedOpen ? 90 : 0)).frame(width: 16)
                            Text(verbatim: finishedTitle).font(.system(size: 13)).foregroundStyle(Theme.muted)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, Space.m).frame(height: 34).contentShape(Rectangle())
                    }
                    .buttonStyle(.squeakPlain)
                    .accessibilityLabel(finishedTitle).accessibilityValue(finishedOpen ? "Expanded" : "Collapsed")
                    if finishedOpen {
                        ForEach(plan.finished) { row in StreamsToolRow(row: row, current: current == row.id) { open(row) }.transition(Motion.fold) }
                    }
                }
                if model.canStartStream(projectId: projectId) {
                    PopoverSeparator().padding(.vertical, 4)
                    PopoverRow(action: newStream) {
                        HStack(spacing: 10) {
                            Lucide(.plus, size: 14, color: Theme.muted).frame(width: 16)
                            Text(verbatim: StreamsToolPlan.newStream)
                        }
                    }
                }
            }
            .padding(.vertical, 6)
        }
        .frame(maxWidth: container == .tab ? 640 : .infinity, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .top)
    }

    private func open(_ row: StreamRow) {
        guard let projectId else { return }
        RailPopoverState.shared.close()
        model.openStreamDestination(StreamsToolPlan.destination(row, pondId: projectId), pondKey: model.pondWorkspace?.pond ?? pondsModel.key(forProject: projectId))
    }

    private func newStream() {
        guard let projectId else { return }
        RailPopoverState.shared.close()
        model.openNewBranch(projectId: projectId, source: .newFromDefault)
    }
}

private struct StreamsToolRow: View {
    let row: StreamRow
    let current: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Lucide(.gitBranch, size: 14, color: Theme.subtle).frame(width: 16)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: row.title).font(.system(size: 13)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    if !row.branch.isEmpty {
                        Text(verbatim: row.branch).font(.system(size: 11, design: .monospaced)).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.middle)
                    }
                }
                Spacer(minLength: 8)
                HStack(spacing: -4) { ForEach(row.shownAvatars) { a in DuckAvatar(sessionId: a.colourSeed, size: 16) } }.accessibilityHidden(true)
                Group {
                    if row.mark == .working || row.mark == .waiting || row.mark == .failed { StreamStateMark(state: row.mark, slotWidth: 20) }
                    else { Text(verbatim: RelativeAge.short(row.lastActiveAt)).font(.system(size: 11)).foregroundStyle(Theme.muted) }
                }
                .frame(width: 28, alignment: .trailing)
                Group {
                    if current { Lucide(.check, size: 13, color: Theme.ink) } else { Color.clear }
                }
                .frame(width: 14)
            }
            .padding(.horizontal, Space.m).frame(height: 48)
            .background(hovering ? Theme.ink.opacity(0.06) : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .padding(.horizontal, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .help("Open \(row.title)")
        .accessibilityLabel("\(row.title), \(row.branch)")
        .accessibilityAddTraits(current ? .isSelected : [])
    }
}
