import SqueakMacCore
import SwiftUI

/// One Duckling's steps, read-only, with Stop for that Duckling. The content of the progress row's popover; a separate
/// view so spec 09.1 can move it into a `.popout`. Words and the button's states come from `DucklingStepsPresentation`
/// and `DucklingProgress`; this only draws them. No composer, no reply field.
struct DucklingStepsView: View {
    let session: HostSession
    let duckling: Duckling
    @Environment(AppModel.self) private var model
    @State private var steps: [DucklingProgress.Row] = []
    @State private var presentation: DucklingStepsPresentation

    init(session: HostSession, duckling: Duckling) {
        self.session = session
        self.duckling = duckling
        _presentation = State(initialValue: DucklingStepsPresentation(duckling))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: presentation.titleLine).font(Typo.heading).foregroundStyle(Theme.ink).lineLimit(2)
            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(steps) { row in
                        Text(verbatim: row.text).font(Typo.meta).foregroundStyle(row.isCurrent ? Theme.ink : Theme.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .frame(maxHeight: 240)
            if let stop = presentation.stopButton(isRunning: duckling.status == .running) {
                Button(stop.label) { stopTapped() }
                    .buttonStyle(.squeakPlain).font(Typo.meta.weight(.medium)).foregroundStyle(Theme.muted)
                    .disabled(!stop.isEnabled)
                    .accessibilityLabel(stop.label)
                if let failure = stop.failure {
                    Text(verbatim: failure).font(Typo.meta).foregroundStyle(Theme.muted)
                }
            }
        }
        .frame(width: 320, alignment: .leading).padding(Space.m)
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

    private func stopTapped() {
        guard presentation.begin() else { return }
        Task {
            let failure = await model.stopDuckling(session: session, taskId: duckling.id)
            presentation.finish(failure: failure)
        }
    }
}
