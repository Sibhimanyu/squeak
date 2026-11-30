import SqueakIcons
import SqueakMacCore
import SwiftUI

/// Window-owned navigation survives sidebar collapse, including keyboard navigation.
struct WorkbenchNavigation: View {
    let sidebarHidden: Bool
    @Environment(AppModel.self) private var model

    var body: some View {
        HStack(spacing: 4) {
            button(.arrowLeft, "Back (⌘[)", enabled: model.navHistory.canGoBack, action: model.goBack)
            button(.arrowRight, "Forward (⌘])", enabled: model.navHistory.canGoForward, action: model.goForward)
        }
        .offset(x: TitleBarInset.arrowsX(fullScreen: true, lightsRevealed: model.fullScreenLightsRevealed, sidebarShown: !sidebarHidden),
                y: (Metrics.header - PaneToggle.size) / 2)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(alignment: .top) {
            // The row's real rectangle, read by the full-screen controls (never a fixed distance from the screen's top).
            ScreenViewReader { FullScreenLightsController.shared.register(row: $0, lights: nil) }
                .frame(height: Metrics.header).allowsHitTesting(false)
        }
        .overlay(alignment: .topLeading) {
            // Full screen: the window controls slide in from the left, into this row, ahead of the arrows (which the
            // clearance above has pushed right). Reduce Motion: they fade in place.
            if model.conversationFullScreen {
                FullScreenLightsView()
                    .offset(x: lightsX, y: FullScreenLights.lightY(rowHeight: Metrics.header))
                    .opacity(model.fullScreenLightsRevealed ? 1 : 0)
                    .allowsHitTesting(model.fullScreenLightsRevealed)
            }
        }
        .onAppear { model.recordLocation() }
        .onReceive(NotificationCenter.default.publisher(for: .squeakNavigateBack)) { _ in model.goBack() }
        .onReceive(NotificationCenter.default.publisher(for: .squeakNavigateForward)) { _ in model.goForward() }
    }

    private var lightsX: Double {
        FullScreenLights.groupX(revealed: Motion.reduceMotion || model.fullScreenLightsRevealed)
    }

    private func button(_ icon: LucideName, _ label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Lucide(icon, size: 16, color: enabled ? Theme.muted : Theme.subtle.opacity(0.5))
                .frame(width: PaneToggle.size, height: PaneToggle.size).contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).disabled(!enabled).help(label).accessibilityLabel(label)
    }
}

extension AppModel {
    /// What a centre page's top bar leaves free at its left for the sidebar toggle and the arrows (TitleBarInset).
    /// The lights count as full screen's, as the toggle and arrows already do.
    func titleBarInset(sidebarHidden: Bool, barPadding: CGFloat = 0) -> CGFloat {
        CGFloat(TitleBarInset.leading(fullScreen: true, lightsRevealed: fullScreenLightsRevealed, sidebarShown: !sidebarHidden, barPadding: Double(barPadding)))
    }
}
