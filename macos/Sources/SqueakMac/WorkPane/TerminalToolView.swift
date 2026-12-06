import SqueakIcons
import SqueakMacCore
import SwiftUI

// Spec 09.3 / DESIGN.md 8.12: the Terminal's content, drawn by `ToolHost` in either container (the popout from the rail, or
// the expanded Pond tab). It owns no shell: the sessions belong to `TerminalHost`, one set per folder, so closing the popout,
// reopening it or expanding it shows the same processes.

/// The Duck's (or the Pond's folder's) terminal. Shell chips appear with a second shell.
/// Flows: "+" opens another shell in the folder; a chip switches between shells; the Terminal icon, ⌘J, Esc or a click outside
/// closes the popout (the shells keep running); closing a shell itself ends its process.
struct TerminalToolView: View {
    @Environment(PondsModel.self) private var pondsModel
    let scope: WorkPaneScope
    private let host = TerminalHost.shared

    private var cwd: String? {
        switch scope {
        case .duck(let s):
            TerminalToggle.folder(page: .duck(paneKey: scope.key, cwd: s.cwd, pondFolder: pondsModel.key(of: s).flatMap { pondsModel.terminalFolder($0) })) ?? s.cwd
        case .pond(let p): p.root
        }
    }

    var body: some View {
        let folder = TerminalWorkspace.availability(cwd: cwd).folder
        let tabs = folder.map { host.registry.tabs($0) } ?? []
        let selected = folder.flatMap { host.registry.selected($0)?.id }
        VStack(spacing: 0) {
            if let folder {
                header(folder: folder, tabs: tabs, selected: selected)
                Rectangle().fill(Theme.line).frame(height: 1)
            }
            switch scope {
            case .duck(let session):
                // The Duck's folder, else its Pond's (a Pond-wide Duck has none): the same answer ⌘J decided on.
                let pondFolder = pondsModel.key(of: session).flatMap { pondsModel.terminalFolder($0) }
                if let f = TerminalToggle.folder(page: .duck(paneKey: scope.key, cwd: session.cwd, pondFolder: pondFolder)) {
                    TerminalPanelView(session: nil, cwd: f)
                } else {
                    TerminalPanelView(session: session)
                }
            case .pond(let p): TerminalPanelView(session: nil, cwd: p.root)
            }
        }
        .onAppear {
            host.focusPending = true
            KeyFocus.shared.setTerminalOpen(true)
        }
        .onDisappear { KeyFocus.shared.setTerminalOpen(false) }
    }

    /// Shell name and folder at the left, a chip per shell only with a second one, "+" at the right. No "Terminal" title.
    private func header(folder: String, tabs: [TerminalTab], selected: UUID?) -> some View {
        let shell = TerminalShell.launch().name
        return TerminalHeaderRow(
            shell: shell, folder: folder, chips: TerminalHeaderPlan.chips(shellName: shell, count: tabs.count),
            tabIds: tabs.map(\.id), selected: selected,
            select: { host.select(workspace: folder, $0) }, add: { host.add(workspace: folder, folder: folder) })
    }
}

/// The Terminal's header row (drawn once, by the popout, the tab and the offscreen shot): shell name and folder, a chip per shell
/// only with a second one, "+" at the right.
struct TerminalHeaderRow: View {
    let shell: String
    let folder: String
    let chips: [String]
    let tabIds: [UUID]
    let selected: UUID?
    /// The folder shows as ~/... under this home.
    var home = NSHomeDirectory()
    let select: (UUID) -> Void
    let add: () -> Void

    var body: some View {
        HStack(spacing: Space.s) {
            Text(verbatim: shell).font(Typo.footnoteMono).foregroundStyle(Theme.ink).lineLimit(1).fixedSize()
            Text(verbatim: TerminalHeaderPlan.cwdLabel(folder, home: home)).font(Typo.footnoteMono).foregroundStyle(Theme.muted)
                .lineLimit(1).truncationMode(.head)
            if !chips.isEmpty {
                HStack(spacing: 4) {
                    ForEach(Array(zip(tabIds, chips)), id: \.0) { id, title in
                        Button { select(id) } label: {
                            Text(verbatim: title).font(Typo.meta).lineLimit(1).fixedSize()
                                .foregroundStyle(selected == id ? Theme.ink : Theme.muted)
                                .padding(.horizontal, 8).frame(height: 22)
                                .background(selected == id ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.control))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.squeakPlain)
                    }
                }
            }
            Spacer(minLength: 0)
            Button(action: add) {
                Lucide(.plus, size: 14, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("New shell").accessibilityLabel("New shell")
        }
        .padding(.horizontal, Space.m).frame(height: 32)
    }
}
