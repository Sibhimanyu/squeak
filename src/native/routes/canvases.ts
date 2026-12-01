// The NativeServer's canvas and artifact routes (a pond's canvases, one canvas and its artboards, what ducks showed),
// moved out of its ladder unchanged. It owns parsing and error sentences only; canvases.ts and Artifacts do the work.
// The canvas change stream (SSE) and the artifacts stream stay in the ladder.
import { HttpError, json } from "../../shared/router.js";
import type { Artifacts } from "../artifacts.js";
import {
  applyCanvasOp,
  CANVAS_MAX_HTML_BYTES,
  CanvasError,
  createCanvas,
  isCanvasKind,
  readCanvas,
  saveArtboardHtml,
  summarize,
  type CanvasSummary,
} from "../canvases.js";
import type { NativeStore } from "../store.js";
import { str, type NativeRoutes } from "./http-adapter.js";

export interface CanvasRouteDeps {
  store: NativeStore;
  artifacts: Artifacts;
  /** A pond's canvases from Main and every duck's working copy, newest first. */
  canvasesOf(projectId: string): CanvasSummary[];
  /** The canvas folder a `path` query names, if it is inside a pond (400 without one, 404 outside). */
  canvasDir(candidate: string | null): string;
}

/** A canvas error is the person's to read: 400 with its sentence. */
function asBadRequest<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof CanvasError) throw new HttpError(400, err.message);
    throw err;
  }
}

export function registerCanvasRoutes(routes: NativeRoutes, d: CanvasRouteDeps): void {
  const { store, artifacts } = d;

  routes.route("GET", "/native/projects/:id/artifacts", (c) => {
    // What this pond's ducks made for the person to look at: files they showed, plus design files found in its folders.
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    return json(artifacts.list(id));
  });

  routes.route("GET", "/native/projects/:id/canvases", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    return asBadRequest(() => json({ canvases: d.canvasesOf(id) }));
  });
  routes.route("POST", "/native/projects/:id/canvases", async (c) => {
    const id = c.params.id!;
    const project = store.getProject(id);
    if (!project) throw new HttpError(404, "no such project");
    const body = await c.body();
    return asBadRequest(() => {
      const title = str(body.title);
      if (!title) throw new HttpError(400, "title is required");
      if (body.kind !== undefined && !isCanvasKind(body.kind)) throw new HttpError(400, "unknown canvas kind");
      const made = createCanvas(project.rootPath, title, body.kind);
      artifacts.changed(id);
      return json({ canvas: summarize(made.path), detail: made }, 201);
    });
  });

  routes.route("GET", "/native/canvases", (c) => {
    const dir = d.canvasDir(c.query.get("path"));
    return asBadRequest(() => json(readCanvas(dir)));
  });
  routes.route("PUT", "/native/canvases/artboard", async (c) => {
    // A hand edit: the whole artboard HTML, written atomically (the JSON wrapper is a little over the HTML's own cap).
    const dir = d.canvasDir(c.query.get("path"));
    const board = c.query.get("id") ?? "";
    const body = await c.body(CANVAS_MAX_HTML_BYTES * 2 + 4096);
    return asBadRequest(() => json({ ok: true, modifiedAt: saveArtboardHtml(dir, board, body.html) }));
  });
  routes.route("POST", "/native/canvases/manage", async (c) => {
    // The artboard list's edits (add, rename, duplicate, delete, reorder, resize): canvas.json only.
    const dir = d.canvasDir(c.query.get("path"));
    const body = await c.body();
    return asBadRequest(() => json(applyCanvasOp(dir, body)));
  });
}
