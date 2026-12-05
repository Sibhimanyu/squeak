import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md, "The Dashboard", header: the Owner's sharing chip is a menu of where the Pond lives (its three rows). What each row says, which one is current and why one is closed is decided in SqueakMacCore
// (`PondPlacement`); this only draws it and runs the choice. Going back to this Mac asks first.

struct PondPlacementChip: View {
    let chip: String
    let placement: PondPlacement
    let pond: PondSummary
    let name: String
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var ponds
    @State private var confirmingBack = false

    var body: some View {
        let busy = ponds.isBusy("share:\(pond.id)") || ponds.isBusy("unshare:\(pond.id)")
        Menu {
            ForEach(placement.options) { option in
                Button { choose(option) } label: {
                    if option.checked { Label(option.title, systemImage: "checkmark") } else { Text(verbatim: option.title) }
                }
                .disabled(option.disabledReason != nil || busy)
                .help(option.disabledReason ?? "")
            }
        } label: {
            HStack(spacing: 5) {
                Lucide(.users, size: 11, color: Theme.ink.opacity(0.8))
                Text(verbatim: busy ? (ponds.actions.line("share:\(pond.id)") ?? ponds.actions.line("unshare:\(pond.id)") ?? chip) : chip)
                    .font(Typo.meta).foregroundStyle(Theme.ink).lineLimit(1)
                Lucide(.chevronRight, size: 9, color: Theme.ink.opacity(0.6)).rotationEffect(.degrees(90))
            }
            .padding(.horizontal, 8).frame(height: 22)
            .background(Theme.surface.opacity(0.55), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
            .contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help("Where this Pond lives").accessibilityLabel("Where this Pond lives: \(chip)")
        .confirmationDialog(placement.unshareTitle, isPresented: $confirmingBack, titleVisibility: .visible) {
            Button(placement.unshareButton, role: .destructive) { Task { await ponds.takeOffMyDevices(pond: pond.id) } }
            Button("Cancel", role: .cancel) {}
        }
        if let failed = ponds.actions.failure("share:\(pond.id)") ?? ponds.actions.failure("unshare:\(pond.id)") {
            HStack(spacing: 6) {
                Text(verbatim: failed).font(Typo.meta).foregroundStyle(Theme.negative).lineLimit(2).textSelection(.enabled)
                Button(PondActionWords.tryAgain) {
                    let key = ponds.actions.failure("share:\(pond.id)") != nil ? "share:\(pond.id)" : "unshare:\(pond.id)"
                    Task { await ponds.retry(action: key, pond: pond.id) }
                }.buttonStyle(.borderless).font(Typo.footnote)
            }
        }
    }

    private func choose(_ option: PondPlacement.Option) {
        switch option.choice {
        case .mac: if !option.checked { confirmingBack = true }
        case .devices: if !option.checked { Task { await ponds.putOnMyDevices(pond: pond.id) } }
        case .people: ponds.startInvite(pondId: pond.id, account: model.account)
        }
    }
}

/// An unfinished way back to this Mac (the daemon recorded it): "Taking Alpha off your devices…", or what failed with Try again.
struct PondUnshareProgress: View {
    let ending: PondEndingProgress
    let pond: PondSummary
    @Environment(PondsModel.self) private var ponds

    var body: some View {
        if let failed = ending.failed {
            HStack(spacing: 6) {
                Text(verbatim: failed).font(Typo.meta).foregroundStyle(Theme.negative).lineLimit(2).textSelection(.enabled)
                Button(PondActionWords.tryAgain) { Task { await ponds.takeOffMyDevices(pond: pond.id) } }.buttonStyle(.borderless).font(Typo.footnote)
            }
        } else {
            Text(verbatim: ending.line).font(Typo.meta).foregroundStyle(Theme.ink.opacity(0.85)).lineLimit(1)
        }
    }
}
