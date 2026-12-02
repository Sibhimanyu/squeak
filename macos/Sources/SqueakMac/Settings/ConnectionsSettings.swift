import SqueakMacCore
import SwiftUI

struct ConnectionsSettings: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let r = model.connectionsReport
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                Card {
                    VStack(alignment: .leading, spacing: Space.m) {
                        HStack(spacing: Space.s) {
                            Image(systemName: "point.3.connected.trianglepath.dotted")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(Theme.success)
                                .frame(width: 30, height: 30)
                                .background(Theme.success.opacity(0.12), in: RoundedRectangle(cornerRadius: Radius.control))
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Local connection").font(Typo.heading).foregroundStyle(Theme.ink)
                                Text("Squeak reads agent chats locally and only sends replies when you choose.")
                                    .font(Typo.body).foregroundStyle(Theme.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        VStack(alignment: .leading, spacing: Space.m) {
                            ForEach(Array(r.addonRows.enumerated()), id: \.offset) { _, a in row(a, name: a.title, okWord: "Reading chats", okColor: Theme.success) }
                            row(r.daemon, name: "Squeak service", okWord: "Connected", okColor: Theme.success)
                            row(r.sending, name: "Sending", okWord: "Available", okColor: Theme.info)
                        }
                        .padding(.top, Space.xs)
                    }
                }

                VStack(alignment: .leading, spacing: Space.s) {
                    SectionLabel("Channels")
                    Card {
                        VStack(alignment: .leading, spacing: Space.m) {
                            ForEach(model.channels.summary) { channelRow($0) }
                        }
                    }
                    Text("Manage Telegram, Zoho Cliq and iPhone in Settings.")
                        .font(.callout).foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, Space.xs)
                }

                VStack(alignment: .leading, spacing: Space.s) {
                    SectionLabel("Service details")
                    Card {
                        VStack(alignment: .leading, spacing: Space.m) {
                            detailRow("Address", value: model.client.baseURL.absoluteString, selectable: true)
                            if let synced = model.lastSyncedText { detailRow("Last sync", value: synced) }
                            HStack {
                                Button("Check again") { model.recheck() }.buttonStyle(SecondaryButtonStyle())
                                Spacer()
                            }
                            if let help = model.connectionHelp {
                                Text(help).font(.callout).foregroundStyle(Theme.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, Space.xxl)
        }
        .scrollIndicators(.automatic)
        .task { await model.channels.refresh() }
    }

    private func detailRow(_ title: String, value: String, selectable: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.l) {
            Text(title).font(Typo.body).foregroundStyle(Theme.ink)
            Spacer(minLength: Space.s)
            valueText(value, selectable: selectable)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func valueText(_ value: String, selectable: Bool) -> some View {
        if selectable {
            Text(verbatim: value).font(Typo.body).foregroundStyle(Theme.muted)
                .textSelection(.enabled).multilineTextAlignment(.trailing)
        } else {
            Text(verbatim: value).font(Typo.body).foregroundStyle(Theme.muted)
                .multilineTextAlignment(.trailing)
        }
    }

    private func channelRow(_ r: ChannelsModel.SummaryRow) -> some View {
        HStack(spacing: 12) {
            // Only a real state gets a dot (§3.3); "not set up" and "one-way" are plain text.
            switch r.dot {
            case .working: Circle().fill(Theme.success).frame(width: 9, height: 9).accessibilityHidden(true)
            case .error: Circle().fill(Theme.negative).frame(width: 9, height: 9).accessibilityHidden(true)
            case .none: EmptyView()
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(r.name).font(Typo.label).foregroundStyle(Theme.ink)
                Text(r.value).font(Typo.body).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }

    private func row(_ r: ConnectionsReport.Row, name: String, okWord: String, okColor: Color) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Circle().fill(color(r.level, ok: okColor)).frame(width: 9, height: 9)
                .padding(.top, 5)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(Typo.label).foregroundStyle(Theme.ink)
                Text(r.shownValue(okWord: okWord))
                    .font(Typo.body).foregroundStyle(Theme.muted)
                if let d = r.shownDetail {
                    Text(d).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(name), \(r.shownValue(okWord: okWord))")
    }

    private func color(_ l: ConnectionsReport.Level, ok: Color) -> Color {
        switch l {
        case .ok: ok
        case .warning: Theme.negative
        case .problem: Theme.negative
        case .neutral: Theme.subtle
        }
    }
}
