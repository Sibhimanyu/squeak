import path from "node:path";

import type { Addon, AddonContext, AddonHandle } from "../../src/addons.js";
import { logger } from "../../src/utils/logger.js";
import { Figcraft, NativeToolSource, findFigcraft } from "./figcraft.js";

/**
 * Figcraft: off until the owner enables it in Settings › Extensions. With it on and `figcraft-cli` installed, Ducks
 * get Figcraft's MCP server, and each finished Figcraft tool call renders the design to a picture the Stage shows
 * (`/state.figcraft`). Without the tool installed it does nothing. Figcraft itself is never bundled.
 */
const addon: Addon = {
  activate(context: AddonContext): AddonHandle {
    const figcraft = new Figcraft({
      dataDir: path.join(context.supportDir, "addons", "figcraft"),
      detect: () => findFigcraft(context.env),
      enabled: () => context.isEnabled(),
      source: new NativeToolSource(path.join(context.supportDir, "native.db")),
      changed: () => context.refresh(),
      log: (message, data) => logger.debug(message, data),
    });
    return {
      duckMcpServers: () => figcraft.mcpServers(),
      stateFields: () => ({ figcraft: figcraft.view() }),
      start: () => figcraft.start(),
      stop: async () => figcraft.stop(),
    };
  },
};

export default addon;
