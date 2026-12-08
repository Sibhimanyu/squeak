// Add-ons with an icon on a Pond's side rail (owner decision 2026-12-08). Core knows nothing about any add-on: each module
// reports itself through a source, and `/state.railAddons` is the list of what answered. The Mac draws one icon per entry
// after its own tools and opens the add-on's popout; every per-Pond control of the add-on lives there and nowhere else.

/** One add-on's entry on `/state.railAddons`. `ponds` absent means every Pond; present means only those Pond ids. */
export interface RailAddonWire {
  id: string;
  title: string;
  /** The add-on's one-time setup is finished. False still shows the icon, whose popout offers to finish it. */
  ready: boolean;
  ponds?: string[];
}

/** A module's answer: its entry, or null when it is not set up on this Mac (no icon). */
export type RailAddonSource = () => RailAddonWire | null;

/** What the sources report now. A source that throws is left out: one add-on never breaks `/state`. */
export function collectRailAddons(sources: readonly RailAddonSource[]): RailAddonWire[] {
  const out: RailAddonWire[] = [];
  for (const source of sources) {
    try {
      const entry = source();
      if (entry && !out.some((e) => e.id === entry.id)) out.push(entry);
    } catch {
      // left out
    }
  }
  return out;
}
