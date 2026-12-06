import AppKit
import SqueakMacCore
import SwiftUI

// Thumbnail and file chips on a Room card are the Stage's geometry source: the clicked chip's frame grows into the Stage's work
// frame, and Esc shrinks it back onto the chip while that is still on screen (else the Stage fades). The Room page and the Stage
// host share one namespace, owned by `PondRouteView`, like the zoom's `roomZoomNamespace`. `StageGeometry` (Core) decides who is
// the source and whether the Stage shrinks or fades.

extension EnvironmentValues {
    /// The namespace the Room's chips and the Stage's layer share; nil where there is no Room under a Stage (the layer then pops).
    @Entry var stageNamespace: Namespace.ID?
}

/// The chips that are on screen now, by `StageChipID`. Read once, when the Stage opens or closes: never observed.
@MainActor
final class StageChipRegistry {
    static let shared = StageChipRegistry()
    private(set) var mounted: Set<String> = []
    func mount(_ id: String) { mounted.insert(id) }
    func unmount(_ id: String) { mounted.remove(id) }
}

/// What a click on a chip hands the Stage: which chip it was, and its picture (the layer shows it while the work loads).
struct StageChipOrigin {
    let id: String
    let thumbnail: NSImage?
}

/// Marks a chip's frame as the Stage's geometry: the layer grows out of it and shrinks back onto it.
struct StageChipSource: ViewModifier {
    let id: String
    @Environment(\.stageNamespace) private var namespace

    func body(content: Content) -> some View {
        if let namespace {
            content
                .matchedGeometryEffect(id: id, in: namespace, properties: .frame, isSource: true)
                .onAppear { StageChipRegistry.shared.mount(id) }
                .onDisappear { StageChipRegistry.shared.unmount(id) }
        } else {
            content
        }
    }
}

extension View {
    /// The frame the Stage grows out of when this chip is clicked.
    func stageChipSource(_ id: String) -> some View { modifier(StageChipSource(id: id)) }
}
