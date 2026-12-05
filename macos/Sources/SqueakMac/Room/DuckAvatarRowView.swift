import SwiftUI
import SqueakMacCore

// DESIGN.md 8.12, New layout: the centre top of a Pond is the Duck strip (`PondWorkspaceTabStrip`). What is in it, in what order
// and what is selected comes from `DuckAvatarRow` (SqueakMacCore). This file keeps the two things the strip's callers share.

@MainActor enum DuckAvatarRowView {
    /// Whether this Mac has a host project for the Pond: a Member's remote Pond has no Duck strip.
    static func isAvailable(pond key: String, in pondsModel: PondsModel) -> Bool { pondsModel.native(key: key) != nil }
}

enum DuckRowMetrics {
    static let height: CGFloat = 56
    static let avatar: CGFloat = 34
}
