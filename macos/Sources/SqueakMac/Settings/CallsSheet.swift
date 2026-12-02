import SqueakMacCore
import SwiftUI

/// Call history and the gateway log, refreshed while the sheet is open.
struct CallsSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var tab = Tab.calls
    @State private var selectedID: String?
    @State private var copied = false
    private var m: ChannelsModel { app.channels }

    private enum Tab: String, CaseIterable { case calls = "Calls", log = "Gateway log" }
    private var selectedCall: CallEntry? {
        guard let calls = m.calls?.calls else { return nil }
        let id = VoiceRules.selectedCallID(ids: calls.map(\.id), selected: selectedID)
        return calls.first { $0.id == id }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Call history").font(Typo.title).foregroundStyle(Theme.ink)
                    Text("Review calls and what happened on each one.")
                        .font(Typo.body).foregroundStyle(Theme.muted)
                }
                Spacer()
                Picker("View", selection: $tab) {
                    ForEach(Tab.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented).labelsHidden().frame(width: 210)
            }
            .padding(20)
            Divider().overlay(Theme.line)
            content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            Divider().overlay(Theme.line)
            HStack {
                Button(copied ? "Copied" : (tab == .calls ? "Copy call list" : "Copy gateway log")) { copy() }
                    .buttonStyle(SecondaryButtonStyle()).disabled(exportText.isEmpty)
                Spacer()
                Button("Done") { dismiss() }.buttonStyle(PrimaryButtonStyle()).keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
        }
        .frame(width: 780, height: 580)
        .background(Theme.bg)
        .onAppear { m.startCallsRefresh() }
        .onDisappear { m.stopCallsRefresh() }
        .onChange(of: tab) { _, _ in copied = false }
    }

    private var exportText: String {
        guard let v = m.calls else { return "" }
        switch tab {
        case .calls: return CallText.callsExport(v.calls)
        case .log: return v.gatewayLog.map { CallText.logExport($0) } ?? ""
        }
    }

    private func copy() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(exportText, forType: .string)
        copied = true
        Task { try? await Task.sleep(for: .seconds(2)); copied = false }
    }

    @ViewBuilder private var content: some View {
        if !m.callsAvailable {
            emptyState("Call history unavailable", CallText.unavailable, icon: "phone.badge.exclamationmark")
        } else if let v = m.calls {
            switch tab {
            case .calls:
                if v.calls.isEmpty {
                    emptyState("No calls yet", "Calls and test calls will appear here.", icon: "phone.arrow.up.right")
                } else {
                    HStack(spacing: 0) {
                        callList(v.calls).frame(width: 280)
                        Rectangle().fill(Theme.line).frame(width: 1)
                        if let selectedCall { CallDetail(entry: selectedCall).id(selectedCall.id) }
                    }
                }
            case .log: logList(v.gatewayLog)
            }
        } else {
            HStack(spacing: 10) { ProgressView().controlSize(.small); Text("Loading call history…").foregroundStyle(Theme.muted) }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func callList(_ calls: [CallEntry]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("RECENT CALLS").font(.system(size: 10, weight: .semibold)).tracking(0.8).foregroundStyle(Theme.muted)
                Spacer()
                Text("\(calls.count)").font(Typo.meta).foregroundStyle(Theme.muted)
            }
            .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 8)
            ScrollView {
                LazyVStack(spacing: 3) {
                    ForEach(calls) { entry in
                        Button { selectedID = entry.id } label: {
                            CallSummaryRow(entry: entry, selected: selectedCall?.id == entry.id)
                        }
                        .buttonStyle(.squeakPlain)
                        .accessibilityLabel(CallText.callRow(entry))
                        .accessibilityAddTraits(selectedCall?.id == entry.id ? .isSelected : [])
                    }
                }.padding(.horizontal, 8).padding(.bottom, 8)
            }
        }
        .background(Theme.surface.opacity(0.55))
    }

    @ViewBuilder private func logList(_ log: GatewayLog?) -> some View {
        if let log, !log.lines.isEmpty {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(log.lines.reversed()) { line in
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: line.level == .warn ? "exclamationmark.triangle.fill" : "circle.fill")
                                .font(.system(size: line.level == .warn ? 12 : 6))
                                .foregroundStyle(line.level == .warn ? Theme.negative : Theme.subtle)
                                .frame(width: 14).padding(.top, 4)
                            Text(CallText.logLine(line)).font(.system(.caption, design: .monospaced))
                                .foregroundStyle(line.level == .warn ? Theme.negative : Theme.ink)
                                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .padding(.vertical, 8)
                        Divider().overlay(Theme.line)
                    }
                }.padding(20)
            }
        } else {
            emptyState("No gateway activity yet", "Activity appears here after the Home Assistant add-on is paired and running.", icon: "text.alignleft")
        }
    }

    private func emptyState(_ title: String, _ message: String, icon: String) -> some View {
        VStack(spacing: 8) {
            Image(systemName: icon).font(.system(size: 26)).foregroundStyle(Theme.muted).padding(.bottom, 4)
            Text(title).font(.headline).foregroundStyle(Theme.ink)
            Text(message).font(Typo.body).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                .frame(maxWidth: 310)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct CallSummaryRow: View {
    let entry: CallEntry
    let selected: Bool

    private var color: Color {
        switch entry.outcome {
        case .answered: Theme.success
        case .failed: Theme.negative
        case .unanswered, .movedOn: Theme.muted
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: entry.kind == .incoming ? "phone.arrow.down.left" : (entry.kind == .test ? "phone.badge.checkmark" : "phone.arrow.up.right"))
                .font(.system(size: 13, weight: .medium)).foregroundStyle(color)
                .frame(width: 30, height: 30).background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
            VStack(alignment: .leading, spacing: 4) {
                Text(CallText.what(entry)).font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.ink).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
                Text(CallText.outcomeSentence(entry)).font(.caption).foregroundStyle(color).lineLimit(2)
                Text(CallText.when(ms: entry.at)).font(.caption).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
        }
        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(selected ? Theme.selected : Color.clear, in: RoundedRectangle(cornerRadius: 10))
        .contentShape(Rectangle())
    }
}

private struct CallDetail: View {
    let entry: CallEntry
    @State private var showTechnical = false
    @State private var copied = false

    private var conversationEvents: [CallEvent] { entry.events.filter { $0.kind != .step } }
    private var visibleEvents: [CallEvent] { showTechnical || conversationEvents.isEmpty ? entry.events : conversationEvents }
    private var technicalCount: Int { entry.events.count - conversationEvents.count }
    private var outcomeColor: Color {
        switch entry.outcome {
        case .answered: Theme.success
        case .failed: Theme.negative
        case .unanswered, .movedOn: Theme.muted
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(entry.kind == .incoming ? "INCOMING CALL" : (entry.kind == .test ? "TEST CALL" : "OUTGOING CALL"))
                        .font(.system(size: 10, weight: .semibold)).tracking(1).foregroundStyle(Theme.muted)
                    Text(CallText.what(entry)).font(.system(size: 20, weight: .semibold)).foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 12) {
                        Label(CallText.when(ms: entry.at), systemImage: "calendar")
                        Label(CallText.duration(ms: entry.durationMs), systemImage: "clock")
                    }.font(.caption).foregroundStyle(Theme.muted)
                    Text(CallText.outcomeSentence(entry)).font(.callout.weight(.medium))
                        .foregroundStyle(outcomeColor)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Divider().overlay(Theme.line)
                HStack(alignment: .center) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Call timeline").font(.headline).foregroundStyle(Theme.ink)
                        Text("What happened during this call").font(.caption).foregroundStyle(Theme.muted)
                    }
                    Spacer()
                    Button(copied ? "Copied" : "Copy timeline") { copy() }
                        .buttonStyle(SecondaryButtonStyle())
                }
                if entry.events.isEmpty {
                    Text("No detail was recorded for this call.").font(Typo.body).foregroundStyle(Theme.muted)
                } else {
                    if technicalCount > 0, !conversationEvents.isEmpty {
                        Toggle("Show technical events (\(technicalCount))", isOn: $showTechnical)
                            .toggleStyle(.checkbox).font(.caption).foregroundStyle(Theme.muted)
                    }
                    LazyVStack(alignment: .leading, spacing: 16) {
                        ForEach(visibleEvents) { event in CallTimelineEvent(event: event) }
                    }
                }
            }
            .padding(20).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func copy() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(CallText.timelineExport(entry), forType: .string)
        copied = true
        Task { try? await Task.sleep(for: .seconds(2)); copied = false }
    }
}

private struct CallTimelineEvent: View {
    let event: CallEvent

    private var icon: String {
        switch event.kind {
        case .step: "gearshape"
        case .said: "speaker.wave.2.fill"
        case .heard: "mic.fill"
        case .key: "number"
        case .warn: "exclamationmark.triangle.fill"
        }
    }
    private var color: Color {
        switch event.kind {
        case .said: Theme.info
        case .heard: Theme.success
        case .warn: Theme.negative
        case .step, .key: Theme.muted
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon).font(.system(size: 11, weight: .semibold)).foregroundStyle(color)
                .frame(width: 28, height: 28).background(color.opacity(0.12), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Text(CallText.kindLabel(event.kind)).font(.caption.weight(.semibold)).foregroundStyle(color)
                    Text("·").foregroundStyle(Theme.subtle)
                    Text(Date(timeIntervalSince1970: event.at / 1000), style: .time).font(.caption.monospacedDigit()).foregroundStyle(Theme.muted)
                    Spacer(minLength: 0)
                    Text(CallText.sourceTag(event.source)).font(.caption2).foregroundStyle(Theme.muted)
                    if let ms = event.ms { Text(CallText.eventDuration(ms: ms)).font(.caption2).foregroundStyle(Theme.muted) }
                }
                Text(CallText.eventBody(event)).font(event.kind == .step ? .system(.caption, design: .monospaced) : .callout)
                    .foregroundStyle(event.kind == .warn ? Theme.negative : Theme.ink)
                    .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }.accessibilityElement(children: .contain)
    }
}
