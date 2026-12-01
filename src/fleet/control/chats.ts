// The HookIngress new-chat control routes (`/control/workspaces`, `/control/chats`, `/control/workspace-repos`,
// `/control/workspace-action`, `/control/models`), moved out of its ladder unchanged. It owns parsing and error sentences
// only; what a workspace, repository or model is lives behind `ChatsDeps`. It must never put an error's text on the wire.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import { errorText, type ControlRoutes } from "./http-adapter.js";

export interface ChatsDeps {
  /** Workspaces that can take a new chat, recent first. */
  workspaces?(): unknown;
  /** Start a new chat in a workspace (validated by the implementation). */
  startChat?(body: { workspaceId?: unknown; agent?: unknown; text?: unknown }): Promise<unknown>;
  /** The models a chat can run, as the host's picker lists them (`GET /control/models`). */
  chatModels?(): unknown;
  /** Repositories a new workspace can be made in. */
  workspaceRepos?(): unknown;
  /** `{ action: "archive", workspaceId }` or `{ action: "create", repoId }`, through the host's relay. */
  workspaceAction?(body: Record<string, unknown>): Promise<unknown>;
}

export function registerChatsRoutes(routes: ControlRoutes<ChatsDeps>): void {
  routes.route(["GET"], "/control/workspaces", (c) => {
    if (c.method !== "GET") return text("method not allowed", 405);
    if (!c.control.workspaces) return text("workspaces unavailable", 503);
    try {
      return json(c.control.workspaces());
    } catch (error) {
      logger.warn("control workspaces failed", { error: errorText(error) });
      return text("unavailable", 500);
    }
  });

  routes.route(["POST"], "/control/chats", async (c) => {
    if (c.method !== "POST") return text("method not allowed", 405);
    if (!c.control.startChat) return text("new chats unavailable", 503);
    const read = await c.body("object");
    if (!read.ok) return read.reply;
    try {
      return json(await c.control.startChat(read.value as { workspaceId?: unknown; agent?: unknown; text?: unknown }));
    } catch (error) {
      logger.warn("control new chat failed", { error: errorText(error) });
      return text("new chat failed", 500);
    }
  });

  routes.route(["GET"], "/control/workspace-repos", (c) => {
    if (c.method !== "GET") return text("method not allowed", 405);
    if (!c.control.workspaceRepos) return text("workspace actions unavailable", 503);
    try {
      return json(c.control.workspaceRepos());
    } catch {
      return text("unavailable", 500);
    }
  });

  routes.route(["POST"], "/control/workspace-action", async (c) => {
    if (c.method !== "POST") return text("method not allowed", 405);
    if (!c.control.workspaceAction) return text("workspace actions unavailable", 503);
    const read = await c.body("object");
    if (!read.ok) return read.reply;
    try {
      return json(await c.control.workspaceAction(read.value as Record<string, unknown>));
    } catch (error) {
      logger.warn("control workspace action failed", { error: errorText(error) });
      return text("workspace action failed", 500);
    }
  });

  routes.route(["GET"], "/control/models", (c) => {
    if (c.method !== "GET" || !c.control.chatModels) {
      return c.control.chatModels ? text("method not allowed", 405) : text("models unavailable", 503);
    }
    try {
      return json({ models: c.control.chatModels() });
    } catch {
      return text("unavailable", 500);
    }
  });
}
