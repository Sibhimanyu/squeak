// The NativeServer's settings and sidebar routes (a pond's settings, the agent's settings, the pond list's order, labels,
// a pond's preferences and icon removal, the pond directory, which chat is in front), moved out of its ladder unchanged.
// It owns parsing and error sentences only. The icon's bytes (GET and PUT with an image body) stay in the ladder.
import type { PondDirectory } from "../../flotilla/directory.js";
import { mapOrder } from "../../flotilla/directory.js";
import { HttpError, json } from "../../shared/router.js";
import type { AgentSettings } from "../agent-settings.js";
import { flag } from "../../squeak/flags.js";
import type { ChatFocus } from "../focus.js";
import { NotificationChoicesError, type NotificationChoicesStore } from "../notification-choices.js";
import type { ProjectPrefs } from "../project-prefs.js";
import { patchSettings } from "../project-settings.js";
import type { RoomTasks } from "../room-tasks.js";
import type { NativeStore } from "../store.js";
import type { WorkspaceManager } from "../workspaces.js";
import { decodeKey, type NativeRoutes } from "./http-adapter.js";

export interface SettingsRouteDeps {
  store: NativeStore;
  workspaces: WorkspaceManager;
  tasks: RoomTasks;
  focus: ChatFocus;
  /** Null without a support folder: the preference routes then answer 404. */
  prefs: ProjectPrefs | null;
  agentSettings: AgentSettings | null;
  /** Null without a support folder: the notification-choices routes then answer 404. */
  notificationChoices: NotificationChoicesStore | null;
  directory(): Promise<PondDirectory>;
  /** What the sidebar keeps for a project: hidden, labels, and the icon's URL and time. */
  prefsView(key: string): Record<string, unknown>;
}

export function registerSettingsRoutes(routes: NativeRoutes, d: SettingsRouteDeps): void {
  const { store, workspaces } = d;

  routes.route("GET", "/native/directory", async () => json(await d.directory()));

  routes.route("GET", "/native/focus", () => json({ sessionId: d.focus.current() }));
  routes.route("POST", "/native/focus", async (c) => {
    const b = await c.body();
    const keys = Object.keys(b);
    const sid = b.sessionId;
    if (
      keys.length !== 1 ||
      keys[0] !== "sessionId" ||
      (sid !== null && (typeof sid !== "string" || !sid || sid.length > 200))
    ) {
      throw new HttpError(400, "sessionId must be a string or null");
    }
    d.focus.set(sid);
    return json({ ok: true });
  });

  routes.route("GET", "/native/agent-settings", () => {
    const settings = d.agentSettings;
    if (!settings) throw new HttpError(404, "not found");
    return json(settings.get());
  });
  routes.route("PUT", "/native/agent-settings", async (c) => {
    const settings = d.agentSettings;
    if (!settings) throw new HttpError(404, "not found");
    try {
      return json(settings.set(await c.body()));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, error instanceof Error ? error.message : "bad settings");
    }
  });

  // 19.14: the person's notification choices. Stored always; the daemon filters notices by them only with the flag on.
  routes.route("GET", "/native/notification-choices", () => {
    const store = d.notificationChoices;
    if (!store) throw new HttpError(404, "not found");
    return json({ choices: store.get(), enabled: flag("notificationChoices") });
  });
  routes.route("PUT", "/native/notification-choices", async (c) => {
    const store = d.notificationChoices;
    if (!store) throw new HttpError(404, "not found");
    try {
      return json({ choices: store.set(await c.body()), enabled: flag("notificationChoices") });
    } catch (error) {
      if (error instanceof NotificationChoicesError) throw new HttpError(400, error.message);
      throw error;
    }
  });

  routes.route("GET", "/native/pond-order", async () => {
    const { prefs } = d;
    if (!prefs) throw new HttpError(404, "not found");
    // An order saved before the directory may hold a pond record's id: read it as the id of the row it stands for.
    const order = prefs.getOrder();
    const rows = (await d.directory()).ponds;
    return json({ ...order, order: mapOrder(order.order, rows, true) });
  });
  routes.route("PUT", "/native/pond-order", async (c) => {
    const { prefs } = d;
    if (!prefs) throw new HttpError(404, "not found");
    return json(prefs.setOrder(await c.body()));
  });
  routes.route("GET", "/native/labels", () => json({ labels: d.prefs?.labels() ?? [] }));

  // `/native/projects/clone/...` is not a project key: the ladder never served it, so neither does a route.
  routes.route("PATCH", "/native/projects/:id/prefs", async (c) => {
    const key = prefsKey(c.params.id!, d.prefs);
    d.prefs!.patch(key, await c.body());
    return json(d.prefsView(key));
  });
  routes.route("DELETE", "/native/projects/:id/icon", (c) => {
    const key = prefsKey(c.params.id!, d.prefs);
    d.prefs!.clearIcon(key);
    return json(d.prefsView(key));
  });

  routes.route("GET", "/native/projects/:id/settings", (c) => {
    const project = store.getProject(c.params.id!);
    if (!project) throw new HttpError(404, "no such project");
    return json(workspaces.settingsFor(project));
  });
  routes.route("PATCH", "/native/projects/:id/settings", async (c) => {
    const id = c.params.id!;
    const project = store.getProject(id);
    if (!project) throw new HttpError(404, "no such project");
    store.saveProjectSettings(patchSettings(store.getProjectSettings(id), await c.body()));
    // A raised limit, or Ask before starting turned off, lets Tasks that are waiting in line start.
    d.tasks.startWaiting(id);
    return json(workspaces.settingsFor(project));
  });
}

/** The key a preferences route acts on, or the ladder's refusal: no support folder, a bad escape, an over-long key. */
export function prefsKey(raw: string, prefs: ProjectPrefs | null): string {
  if (raw === "clone" || !prefs) throw new HttpError(404, "not found");
  const key = decodeKey(raw);
  if (key.length > 300) throw new HttpError(400, "bad project key");
  return key;
}
