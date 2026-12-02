import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

/// The main NavigationSplitView owns the window chrome for both sessions and Settings.
/// This is only the detail content shown when the Settings sidebar is active.
struct SettingsDetail: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            Color.clear.frame(height: 44).background(WindowDragArea())   // the workbench's title area
            ScrollView {
                SettingsPage(section: model.settingsSection ?? .general)
            }
        }
        .squeakWindowCanvas()
        .scrollIndicators(.automatic)
    }
}

extension SettingsSection {
    var symbol: LucideName {
        switch self {
        case .account: .users
        case .ponds: .layers
        case .models: .sparkles
        case .messages: .messageSquare
        case .general: .settings
        case .service: .wrench
        case .notifications: .bell
        case .awake: .moon
        case .addons: .layers
        case .hostLink, .rasanai: .layers
        case .connections: .link
        case .telegram: .send
        case .cliq: .messageSquare
        case .iphone: .smartphone
        case .voice: .phone
        case .privacy: .hand
        case .about: .info
        }
    }

    var headerColor: Color {
        switch self {
        case .general, .models: Theme.info
        case .account, .ponds: Theme.success
        case .notifications, .awake: Theme.negative
        case .addons, .hostLink, .rasanai, .connections, .messages, .service: Theme.success
        case .telegram, .cliq, .iphone, .voice: Color(red: 0.45, green: 0.62, blue: 1.0)
        case .privacy: Theme.muted
        case .about: Color(red: 0.72, green: 0.55, blue: 0.95)
        }
    }
}

/// One page: its title, then the form. Capped in width so rows stay readable in a wide window.
struct SettingsPage: View {
    let section: SettingsSection

    var body: some View {
        VStack(alignment: .center, spacing: 0) {
            HStack(alignment: .center, spacing: Space.m) {
                Group {
                    switch section {
                    case .telegram: ServiceMark(service: .telegram, size: 26)
                    case .cliq: ServiceMark(service: .cliq, size: 26)
                    default: Lucide(section.symbol, size: 18, color: section.headerColor)
                    }
                }
                    .frame(width: 38, height: 38)
                    .background(section.headerColor.opacity(0.14), in: RoundedRectangle(cornerRadius: Radius.control))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(section.title).font(Typo.title).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
                    Text(section.subtitle).font(Typo.body).foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24).padding(.top, 18).padding(.bottom, 16)
            page
        }
        // Constrain the whole page once, so title and content receive the same width.
        // Capping the title before padding makes it 48 points wider than the cards.
        .frame(maxWidth: 680)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .id(section)
        .screen("Settings: \(section.title)")
    }

    @ViewBuilder private var page: some View {
        switch section {
        case .account: AccountSettings()
        case .ponds: PondsSettings()
        case .models: ModelsSettings()
        case .messages: MessagesSettings()
        case .general: GeneralSettings()
        case .service: ServiceSettings()
        case .notifications: NotificationsSettings()
        case .awake: AwakeSettings()
        case .addons: AddonsSettings()
        case .hostLink: ExtensionPageView(id: "conductor")
        case .rasanai: ExtensionPageView(id: "rasanai")
        case .connections: ConnectionsSettings()
        case .telegram: TelegramSettings()
        case .cliq: CliqSettings()
        case .iphone: IPhoneSettings()
        case .voice: VoiceSettingsPage()
        case .privacy: PrivacySettings()
        case .about: AboutSettings()
        }
    }
}
