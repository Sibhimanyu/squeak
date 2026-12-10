// In-app addresses live after the `#`, so a static host needs no redirect rules: `#/ponds`, `#/ponds/<id>`, `#/ponds/<id>/tasks`, `#/ponds/<id>/room` (the full Room).
export type Tab = "board" | "tasks" | "people" | "room";
export type Route = { name: "ponds" } | { name: "pond"; id: string; tab: Tab };

const TABS: Tab[] = ["board", "tasks", "people", "room"];

export function parseRoute(hash: string): Route {
  const m = /^#?\/ponds\/([A-Za-z0-9_-]{1,80})(?:\/(board|tasks|people|room))?\/?$/.exec(hash);
  if (m) return { name: "pond", id: m[1]!, tab: (TABS.find((t) => t === m[2]) ?? "board") as Tab };
  return { name: "ponds" };
}

export const routeHash = (r: Route): string => (r.name === "ponds" ? "#/ponds" : `#/ponds/${r.id}/${r.tab}`);
