import SqueakIcons
import SqueakMacCore
import SwiftUI

/// Under a running subagent's Agent row: the step it is on, how many it has taken and "last update 4s ago" (amber after
/// a minute); the chevron lists its steps. Words and colour come from `DucklingProgress`; this only draws them. Only the
/// age text sits in a TimelineView, so the clock never re-renders the chat.
struct DucklingProgressRow: View {
    let session: HostSession
    let duckling: Duckling
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var open = false
    @State private var steps: [DucklingProgress.Row] = []
    @State private var popoverOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                HStack(spacing: 8) {
                    if let step = duckling.currentStep {
                        Text(verbatim: step).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                    }
                    if let count = DucklingProgress.make(duckling, now: Date())?.countText {
                        Text(verbatim: "· \(count)").font(Typo.meta).foregroundStyle(Theme.subtle).fixedSize()
                    }
                    Spacer(minLength: 8)
                    // Ticks only while there is an age to show (a running subagent); an idle row owns no timer.
                    if DucklingProgress.ticks(duckling) {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            if let p = DucklingProgress.make(duckling, now: context.date), let age = p.ageText {
                                Text(verbatim: age).font(Typo.meta).monospacedDigit()
                                    .foregroundStyle(p.isStale ? Theme.warning : Theme.subtle).lineLimit(1).fixedSize()
                            }
                        }
                    }
                }
                .contentShape(Rectangle())
                .clickable { popoverOpen = true }
                .squeakPopover(isPresented: $popoverOpen, arrowEdge: .bottom) {
                    DucklingStepsView(session: session, duckling: duckling)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityHint("Opens this helper\u{2019}s steps")
                Button {
                    withAnimation(reduceMotion ? nil : Motion.standard) { open.toggle() }
                } label: {
                    Lucide(.chevronRight, size: 12, color: Theme.subtle).rotationEffect(.degrees(open ? 90 : 0))
                }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel(open ? "Hide steps" : "Show steps")
            }
            if open {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(steps) { row in
                        Text(verbatim: row.text).font(Typo.meta).foregroundStyle(row.isCurrent ? Theme.ink : Theme.muted).lineLimit(1)
                    }
                }
                .padding(.top, 2)
                .task(id: duckling.id) {
                    while !Task.isCancelled {
                        if case .success(let detail?) = await model.ducklingDetail(session: session, taskId: duckling.id) {
                            let next = DucklingProgress.rows(from: detail.steps.map { ActivityStep(kind: $0.kind, text: $0.text, at: $0.at) })
                            if next != steps { steps = next }
                        }
                        try? await Task.sleep(for: .seconds(2))
                    }
                }
            }
        }
        .padding(.leading, 30).padding(.trailing, 2)
        .accessibilityElement(children: .contain)
    }
}
