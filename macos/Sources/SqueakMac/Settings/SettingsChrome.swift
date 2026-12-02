import SqueakMacCore
import SwiftUI

extension View {
    /// Keep the page on the app canvas while retaining native Form controls and section behavior.
    func settingsForm() -> some View {
        modifier(SettingsFormPresentation())
    }
}

private struct SettingsFormPresentation: ViewModifier {
    func body(content: Content) -> some View {
        content
            .scrollContentBackground(.hidden)
            .formStyle(.grouped)
            .toggleStyle(.switch)
            // Native grouped Forms inset their sections by 20 points; cards use 24.
            .padding(.horizontal, 4)
            .squeakWindowCanvas()
    }
}

struct SettingSubsectionHeader: View {
    let title: String
    let symbol: String
    var color: Color = Theme.success

    var body: some View {
        Label {
            Text(title).foregroundStyle(Theme.ink)
        } icon: {
            Image(systemName: symbol).foregroundStyle(color)
        }
        .font(Typo.heading)
        .padding(.vertical, 4)
        .accessibilityAddTraits(.isHeader)
    }
}

/// Native-style section footer: leading-aligned, secondary, wraps.
struct SectionFootnote: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text)
            .font(.callout).foregroundStyle(.secondary)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}
