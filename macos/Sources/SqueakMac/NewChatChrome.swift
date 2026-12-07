import SqueakMacCore
import SqueakIcons
import SwiftUI

/// A titled field: a small muted label over its control.
struct NCField<Content: View>: View {
    let title: String
    let content: Content
    init(_ title: String, @ViewBuilder _ content: () -> Content) { self.title = title; self.content = content() }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 12)).foregroundStyle(Theme.muted)
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Full-size form input with room around the caret and a focus border matching Squeak's controls.
struct NewPageTextFieldStyle: TextFieldStyle {
    var font: Font = .system(size: 14)
    @FocusState private var focused: Bool
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .textFieldStyle(.plain)
            .font(font)
            .focused($focused)
            .padding(.horizontal, 12).padding(.vertical, 11)
            .frame(minHeight: 44)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control))
            .overlay(RoundedRectangle(cornerRadius: Radius.control)
                .strokeBorder(focused ? Theme.ink.opacity(0.6) : Theme.line, lineWidth: focused ? 2 : 1))
            .contentShape(RoundedRectangle(cornerRadius: Radius.control))
            .onTapGesture { focused = true }
    }
}
