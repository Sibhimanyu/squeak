import Foundation

/// The `/` list on the New duck page: the daemon's list for the folder the duck will start in.
public enum NewDuckSlash {
    /// Claude: the daemon's list for the folder, as served. Codex has no skills or commands to list before a chat
    /// exists, so it gets none (its built-ins arrive with the running chat).
    public static func list(agent: NewChatAgent, host: () async -> [SlashCommand]) async -> [SlashCommand] {
        guard agent == .claude else { return [] }
        return await host()
    }

    /// Changes with the agent or the folder, so the picker drops its cached list when the model chip or place changes.
    public static func identity(agent: NewChatAgent, folder: String?) -> String {
        "new-duck|" + agent.rawValue + "|" + (folder ?? "")
    }
}

/// Where the New duck page's block sits in the space below the bar: centred, nudged a little above true centre.
public enum NewDuckLayout {
    /// Of the free space, the share above the block (0.5 is true centre); 0.42 puts the middle a touch high.
    public static let above = 0.42

    /// The block's top edge inside a viewport of `viewport` points. Never negative: a block as tall as the viewport or
    /// taller starts at the top and scrolls.
    public static func top(viewport: Double, content: Double) -> Double {
        max(0, (viewport - content) * above)
    }

    /// The scrolled content's height: the viewport when the block fits, else the block.
    public static func height(viewport: Double, content: Double) -> Double { max(viewport, content) }
}
