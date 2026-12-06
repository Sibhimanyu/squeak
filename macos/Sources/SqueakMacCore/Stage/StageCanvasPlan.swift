import Foundation

// The Stage canvas's two Figcraft lines, decided here (surfaces decide nothing). Both read only what the daemon sends: the render's
// session in `/state.figcraft`, and the Duck's own running step in the timeline. Neither invents a frame or a region: the daemon
// does not say which frame a Figcraft tool is changing, so there is no cursor or dashed outline (DESIGN.md "Stage").

public enum StageFigcraftPlan {
    /// The pill by the "Open in Figcraft" button: "Rendered by Figcraft, driven by Bean over MCP". Without a known Duck it says only
    /// what is true: "Rendered by Figcraft".
    public static func pillText(duckName: String?) -> String {
        let name = duckName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? "Rendered by Figcraft" : "Rendered by Figcraft, driven by \(name) over MCP"
    }

    /// Whether a Duck step is a Figcraft tool call: the daemon words an MCP tool "Use <server> <tool>" and the add-on's server is
    /// `figcraft` (`mcp__figcraft__<tool>`).
    public static func isFigcraftStep(_ label: String?) -> Bool {
        guard let label else { return false }
        let words = label.split(whereSeparator: \.isWhitespace)
        if words.count >= 2, words[0] == "Use", words[1].lowercased() == "figcraft" { return true }
        return label.hasPrefix("mcp__figcraft__")
    }

    /// "Bean is editing", shown on the canvas while the Duck that drives the render has a Figcraft tool running.
    public static func editingText(duckName: String?) -> String {
        let name = duckName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return (name.isEmpty ? "Duck" : name) + " is editing"
    }

    /// The pill shows when the render belongs to the Duck whose step is running (`render.sessionId` is one of the Duck's ids) and
    /// that step is a Figcraft tool. A render with no session never matches.
    public static func showsEditing(render: FigcraftState.Render, duckSessionIds: [String], runningStep: String?) -> Bool {
        isFigcraftStep(runningStep) && render.isDriven(by: duckSessionIds)
    }
}

extension FigcraftState.Render {
    /// The render was made by one of these sessions (the Duck's native id and host id are both tried).
    public func isDriven(by sessionIds: [String]) -> Bool {
        guard let sessionId, !sessionId.isEmpty else { return false }
        return sessionIds.contains(sessionId)
    }
}
