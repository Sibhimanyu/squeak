import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md §8.10: the right zone always draws its tab strip. Beside a stream it is the zone's own strip (`DockZoneStrip`)
// with its first panel pinned, ending in the "+". What is open is decided in `InspectorTabs.swift`; this draws.

/// The "+" : a click makes a terminal, the menu also offers Files and Code.
struct InspectorPlusMenu<Glyph: View>: View {
    let label: Glyph
    let perform: (InspectorPlusItem) -> Void

    var body: some View {
        Menu {
            ForEach(InspectorStrip.plusItems(), id: \.self) { item in
                Button { perform(item) } label: { Label(item.title, systemImage: item.symbol) }
            }
        } label: { label } primaryAction: { perform(InspectorStrip.plusDefault) }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help("New terminal").accessibilityLabel("Add a tab")
    }
}

@MainActor enum InspectorActions {
    /// Beside a duck's stream: a terminal in the chat's folder, or the Code panel (Files = its Files sub-tab) in the zone.
    static func stream(_ item: InspectorPlusItem, model: AppModel) {
        let dock = DockStore.shared
        switch item {
        case .newTerminal: NewTerminalAction.perform(model, in: .right)
        case .artifacts: break  // pond pages only: a duck's stream has no Artifacts strip
        case .files, .code:
            InspectorTabMemory.write(item == .files ? InspectorTab.files.rawValue : InspectorTab.changes.rawValue, workspace: model.focus.workspace)
            if dock.layout.zone(of: .code) == .right { dock.selectPanel(.code, in: .right) } else { dock.update { $0.move(.code, to: .right) } }
        }
    }
}
