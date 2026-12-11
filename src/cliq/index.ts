// The ONE door into Zoho Cliq (docs/agents/cliq-secrets.md, docs/cliq.md). Everything outside src/cliq and src/mirror
// imports from here and nowhere deeper: the daemon (`SqueakApp`), the control table, the config-writing helpers, the
// CLI and the session host. With Cliq unconfigured the module builds nothing, opens no table, makes no request and
// registers no timer (`cliq-module.test.ts` pins it).
//
// Not under addons/: Telegram and Cliq share channel plumbing (src/channels/); a later move is noted in docs/agents/layout.md.
import path from "node:path";

import { cloudEnabled } from "../cloud/enabled.js";
import type { CliqChannel } from "./channel.js";
import type { CliqWebhook } from "./client.js";
import { buildCliqLinks, createCliqChannel, type CliqHostDeps } from "./cliq-host.js";
import type { CliqLinks } from "./cliq-links.js";
import { CliqStore } from "./cliq-store.js";
import { CliqHandlers } from "./handlers.js";
import { CLIQ_HANDLER_CONTRACT_FILE, HandlerContract } from "./handler-contract.js";
import { LinkedAccounts } from "./linked-accounts.js";
import { CliqMirrorSetup } from "./mirror-setup.js";
import { CliqProbe } from "./probe.js";
import { CliqPondViews, cliqChannelMirrored, type CliqPondView } from "./pond-view.js";
import { CliqInboundJournal } from "./cliq-inbound.js";
import { CliqWizard, type WizardView } from "./wizard.js";
import { runCliqMirror } from "./cliq-mirror-cli.js";
import { runCliqRelay } from "./setup.js";
import type { CloudLocation } from "../cloud/location.js";
import type { RailAddonWire } from "../fleet/rail-addons.js";
import type { RoomMomentKind, RoomMomentSink } from "../fleet/room-moments.js";
import type { SqueakConfig } from "../squeak/config.js";
import { logger } from "../utils/logger.js";

// Shared helpers other setup code uses (the `.env` writer and the webhook rule): same functions, one import path.
export { parseCliqWebhookUrl } from "./client.js";
export { setEnvValues, runCliqRelay } from "./setup.js";
export { runCliqMirror } from "./cliq-mirror-cli.js";
// The session host's side: the Room mirrors start there (src/native/main.ts).
export { manageRoomMirrors, startRoomMirrors, type MirrorLink } from "../squeak/room-mirrors.js";
export type { CliqHandlers } from "./handlers.js";
export type { CliqMirrorSetup } from "./mirror-setup.js";
export type { LinkedAccounts } from "./linked-accounts.js";
export type { CliqWizard, WizardView } from "./wizard.js";
export type { CliqPondView } from "./pond-view.js";

/** What the module needs from the daemon. Everything the fleet owns is a thunk: it is read when Cliq first needs it. */
export interface CliqModuleDeps {
  config: SqueakConfig;
  envPath: string;
  /** The active cloud location (for the handlers' key registration and the link routes). */
  location: () => CloudLocation | null;
  /** The signed-in account's page, offered to someone linking (null: signed out). */
  accountUrl: () => string | null;
  /** The relay inbox's store on Catalyst. */
  cloud: CliqHostDeps["cloud"];
  /** The session host: where the Room lives. `mirrorInbound` hands it what a relay record carried. */
  nativeHost: { mirrorInbound(body: Record<string, unknown>): Promise<unknown> };
  /** After handlers are regenerated: the daemon restarts to verify with the new secret. */
  restart: () => void;
  monitor: CliqHostDeps["monitor"];
  store: CliqHostDeps["store"];
  router: CliqHostDeps["router"];
  claudeLimits: CliqHostDeps["claudeLimits"];
  hookStatus: CliqHostDeps["hookStatus"];
  notifySettings: () => CliqHostDeps["notifySettings"];
  pushCounter: () => CliqHostDeps["pushCounter"];
  roomMoments: () => CliqHostDeps["roomMoments"];
  assistant: () => CliqHostDeps["assistant"];
}

/** The `/control/cliq/*` handlers, by the names `src/fleet/control/channels.ts` looks them up. */
export interface CliqControlRoutes {
  cliqHandlers(): Promise<unknown>;
  cliqRetry(): Promise<unknown>;
  cliqRegenerate(): unknown;
  cliqMirror(): unknown;
  cliqMirrorCheck(): unknown;
  cliqProbe(): unknown;
  cliqProbeView(): unknown;
  cliqMirrorBind(request: unknown): unknown;
  cliqMirrorUnbind(request: unknown): unknown;
  cliqLinks(): unknown;
  cliqUnlink(request: unknown): unknown;
  /** The setup wizard (cliq/wizard.ts): one view, and an action per route. Each action answers the new view. */
  cliqWizard(): Promise<WizardView>;
  cliqWizardStart(): Promise<WizardView>;
  cliqWizardHost(request: unknown): Promise<WizardView>;
  cliqWizardBot(request: unknown): Promise<WizardView>;
  cliqWizardBotSettings(request: unknown): Promise<WizardView>;
  cliqWizardConnection(request: unknown): Promise<WizardView>;
  cliqWizardToken(request: unknown): Promise<WizardView>;
  cliqWizardOwner(request: unknown): Promise<WizardView>;
  cliqWizardPondLink(request: unknown): Promise<WizardView>;
  cliqWizardPondUnlink(request: unknown): Promise<WizardView>;
  cliqWizardDisconnect(): Promise<WizardView>;
  cliqWizardPondsSkip(): Promise<WizardView>;
  cliqWizardCheck(): Promise<WizardView>;
  /** The Pond rail's Cliq popout (cliq/pond-view.ts): one view for a Pond, and an action per route that answers the new view. */
  cliqPond(request: unknown): CliqPondView;
  cliqPondLink(request: unknown): Promise<CliqPondView>;
  cliqPondPause(request: unknown): Promise<CliqPondView>;
  cliqPondUnlink(request: unknown): Promise<CliqPondView>;
  cliqPondRepair(request: unknown): Promise<CliqPondView>;
}

export interface CliqModule {
  /** Starts the channel's push subscription and inbox watch. A no-op when Cliq is not configured. */
  start(): void;
  stop(): void;
  controlRoutes: CliqControlRoutes;
  /** What the daemon answers the session host about the Room mirror. */
  nativeRoutes: { mirrorInbound(body: Record<string, unknown>): Promise<unknown> };
  /** The `squeakd cliq-relay` and `squeakd cliq-mirror` commands. They print for the owner's terminal, never to a log. */
  cli: { relay: typeof runCliqRelay; mirror: typeof runCliqMirror };
  /** The two booleans `/state` and the channel settings show. Never a URL, id or secret. */
  state(): { oneWay: boolean; twoWay: boolean };
  /** Whether a Pond has a switched-on Cliq channel: its Needs are announced there, so they get no Cliq DM. */
  channelMirrored(pondId: string): boolean;
  /** A Room moment sink for `RoomMomentNotifier`; `allowed` is the notify-settings rule for a kind. */
  roomSink(allowed: (kind: RoomMomentKind) => boolean): RoomMomentSink;
  /** A one-off note through the bot's webhook (an awake session's end). A no-op when Cliq is not configured. */
  post(text: string): void;
  handlers: CliqHandlers;
  mirrorSetup: CliqMirrorSetup;
  linked: LinkedAccounts;
  wizard: CliqWizard;
  pondViews: CliqPondViews;
  /** This module's entry for the Pond rail (`/state.railAddons`): null until a webhook is saved, `ready` once setup is done. */
  railAddon(): RailAddonWire | null;
  /** True when Cliq is configured and its settings are valid (this builds the channel on first use). */
  active(): boolean;
}

export function cliqModule(deps: CliqModuleDeps): CliqModule {
  const { config } = deps;
  let links: CliqLinks | null = null;
  let linksBuilt = false;
  let store: CliqStore | null = null;
  let journal: CliqInboundJournal | null = null;
  let channel: CliqChannel | null = null;
  let built = false;
  let webhook: CliqWebhook | null = null;

  function cliqLinks(): CliqLinks | null {
    if (!linksBuilt) {
      linksBuilt = true;
      links = buildCliqLinks({ config, cloud: deps.location, accountUrl: deps.accountUrl });
    }
    return links;
  }

  // What each pasted handler last reported. The daemon hears the records and writes it; the session host reads it. When
  // the Incoming Webhook handler becomes current the host is told, so its waiting lanes go and Cliq's history is read.
  const contract = new HandlerContract({
    file: path.join(config.supportDir, CLIQ_HANDLER_CONTRACT_FILE),
    onChange: (piece, current) => {
      if (piece === "incoming" && current) {
        void Promise.resolve()
          .then(() => deps.nativeHost.mirrorInbound({ kind: "contract" }))
          .catch(() => undefined);
      }
    },
  });
  const handlers = new CliqHandlers({
    envPath: deps.envPath,
    supportDir: config.supportDir,
    cloud: deps.location,
    restart: () => {
      logger.info("cliq handlers regenerated; restarting to verify with the new secret");
      deps.restart();
    },
  });
  /** The session host reads Cliq's settings only when asked: ask it, so its mirror follows without a host restart. */
  function reloadHostMirror(): void {
    void Promise.resolve()
      .then(() => deps.nativeHost.mirrorInbound({ kind: "reload" }))
      .catch(() => undefined);
  }
  const mirrorSetup = new CliqMirrorSetup({
    envPath: deps.envPath,
    supportDir: config.supportDir,
    handlers,
    pollNow: () => channel?.wake(),
    reloadHost: reloadHostMirror,
    hostMirrorRunning: () =>
      deps.nativeHost.mirrorInbound({ kind: "status" }).then(
        () => true,
        () => false,
      ),
  });
  const probe = new CliqProbe({
    supportDir: config.supportDir,
    bridge: () => mirrorSetup.probeBridge(),
    contract,
    ownerEmail: () => config.cliqTwoWay?.ownerEmail ?? null,
  });
  const linked = new LinkedAccounts(cliqLinks);
  const wizard = new CliqWizard({
    contract,
    envPath: deps.envPath,
    supportDir: config.supportDir,
    handlers,
    mirrorSetup,
    cloudUrl: () => {
      const cloud = deps.location();
      return cloud?.provider === "catalyst" ? cloud.relayUrl : null;
    },
    restart: () => deps.restart(),
  });

  /** The inbound journal and its dead letters (squeak.db); built on first need. */
  const theJournal = (): CliqInboundJournal => (journal ??= new CliqInboundJournal(deps.store().sharedDb()));
  const pondViews = new CliqPondViews({
    envPath: deps.envPath,
    supportDir: config.supportDir,
    mirrorSetup,
    deadLetters: () => (config.cliqTwoWay ? theJournal().deadLetters() : null),
  });

  /** Built on first need, once. Null (and nothing else touched) when no webhook is set. */
  function theChannel(): CliqChannel | null {
    if (built) return channel;
    built = true;
    // Cliq's channel reads the cloud's inbox and mirrors the Room: off with the `cloud` switch.
    if (!cloudEnabled() || !config.cliqWebhookUrl) return null;
    channel = createCliqChannel({
      links: cliqLinks(),
      config,
      cloud: deps.cloud,
      monitor: deps.monitor,
      store: deps.store,
      cliqStore: () => (store ??= new CliqStore(deps.store().sharedDb())),
      journal: theJournal,
      router: deps.router,
      claudeLimits: deps.claudeLimits,
      notifySettings: deps.notifySettings(),
      pushCounter: deps.pushCounter(),
      roomMoments: deps.roomMoments(),
      cliqHandlers: handlers,
      contract,
      probe,
      mirrorInbound: (body) => deps.nativeHost.mirrorInbound(body),
      mirrorSetup,
      wizard,
      assistant: deps.assistant(),
      hookStatus: deps.hookStatus,
      onWebhook: (w) => {
        webhook = w;
      },
    });
    return channel;
  }

  return {
    start: () => {
      // A daemon restarted by the wizard (new token or owner) tells the host, which kept running with no mirror.
      if (!cloudEnabled()) return;
      if (config.cliqTwoWay) reloadHostMirror();
      theChannel()?.start();
    },
    stop: () => channel?.stop(),
    controlRoutes: {
      cliqHandlers: async () => {
        await handlers.ensure();
        return handlers.view();
      },
      cliqRetry: async () => {
        await handlers.ensure(true);
        return handlers.view();
      },
      cliqRegenerate: () => handlers.regenerate(),
      cliqMirror: () => mirrorSetup.view(),
      cliqMirrorCheck: () => mirrorSetup.check(),
      cliqProbe: () => probe.start(),
      cliqProbeView: () => probe.view(),
      cliqMirrorBind: (request) => mirrorSetup.bind(pondIdOf(request)),
      cliqMirrorUnbind: (request) => mirrorSetup.unbind(pondIdOf(request)),
      cliqLinks: () => linked.view(),
      cliqUnlink: (request) => linked.unlink(request),
      cliqWizard: () => wizard.view(),
      cliqWizardStart: () => wizard.start(),
      cliqWizardHost: (request) => wizard.host(request),
      cliqWizardBot: (request) => wizard.bot(request),
      cliqWizardBotSettings: (request) => wizard.botSettings(request),
      cliqWizardConnection: (request) => wizard.connection(request),
      cliqWizardToken: (request) => wizard.token(request),
      cliqWizardOwner: (request) => wizard.owner(request),
      cliqWizardPondLink: (request) => wizard.pondLink(request),
      cliqWizardPondUnlink: (request) => wizard.pondUnlink(request),
      cliqWizardDisconnect: () => wizard.disconnect(),
      cliqWizardPondsSkip: () => wizard.pondsSkip(),
      cliqWizardCheck: () => wizard.check(),
      cliqPond: (request) => pondViews.view(pondIdOf(request)),
      cliqPondLink: (request) => pondViews.link(pondIdOf(request)),
      cliqPondPause: (request) =>
        pondViews.pause(pondIdOf(request), (request as { paused?: unknown } | null)?.paused === true),
      cliqPondUnlink: (request) => pondViews.unlink(pondIdOf(request)),
      cliqPondRepair: (request) => pondViews.repair(pondIdOf(request)),
    },
    nativeRoutes: { mirrorInbound: (body) => deps.nativeHost.mirrorInbound(body) },
    cli: { relay: runCliqRelay, mirror: runCliqMirror },
    state: () =>
      cloudEnabled()
        ? { oneWay: Boolean(config.cliqWebhookUrl), twoWay: Boolean(config.cliqTwoWay) }
        : { oneWay: false, twoWay: false },
    channelMirrored: cliqChannelMirrored(config.supportDir),
    roomSink: (allowed) => ({
      channel: "cliq",
      allowed: (kind) => theChannel() !== null && allowed(kind),
      push: (card) => theChannel()!.pushRoomCard(card.text, card.buttons),
    }),
    post: (text) => {
      if (!cloudEnabled()) return;
      theChannel();
      void webhook?.post(text).catch(() => null);
    },
    handlers,
    mirrorSetup,
    linked,
    wizard,
    pondViews,
    railAddon: () =>
      cloudEnabled() && pondViews.started() ? { id: "cliq", title: "Cliq", ready: pondViews.setup() } : null,
    active: () => theChannel() !== null,
  };
}

/** `{ pondId }` from a mirror route's body; anything else is an empty id, which the setup refuses. */
function pondIdOf(request: unknown): string {
  const id = (request as { pondId?: unknown } | null)?.pondId;
  return typeof id === "string" ? id.slice(0, 200) : "";
}
