// What the voice daemon reads of the Home Assistant add-on and keeps of its calls (05.12): the add-on's status and
// log, the pairing flows, the call history and its step trace, and the version check. Owns no call placing; the
// line itself stays in voice-host.ts.

import path from "node:path";
import process from "node:process";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { SwitchableStore } from "../cloud/switchable-store.js";
import { OLD_GATEWAY, type RelayLine } from "./relay-line.js";
import { GatewayPairing } from "./pairing-window.js";
import { GatewayClaim } from "./gateway-claim.js";
import { RENDEZVOUS_DATABASE } from "./claim-protocol.js";
import { CallHistory } from "./call-history.js";
import { CallTrace } from "./call-trace.js";
import { GatewayLogReader } from "./gateway-log.js";
import { GatewayStatusReader, gatewayRouteView } from "./gateway-status.js";
import { isNewer } from "./gateway-update.js";
import { GatewayVersionCheck } from "./gateway-version-check.js";
import { setEnvValues } from "../cliq/index.js";
import { resolveSqueakEnvPath } from "../squeak/paths.js";
import { logger } from "../utils/logger.js";
import type { SqueakConfig } from "../squeak/config.js";
import type { VoiceDeps } from "../fleet/control/voice.js";

export interface GatewayLinkDeps {
  config: SqueakConfig;
  cloud: () => SwitchableStore | null;
  /** The relay line when the gateway places the calls; null in direct mode or without a relay. */
  relayLine: () => RelayLine | null;
}

export class GatewayLink {
  private readonly config: SqueakConfig;
  private gatewayPairing: GatewayPairing | null = null;
  private gatewayClaim: GatewayClaim | null = null;
  private gatewayStatus: GatewayStatusReader | null = null;
  private gatewayLog: GatewayLogReader | null = null;
  private callHistory: CallHistory | null = null;

  private callTrace: CallTrace | null = null;
  private traceTimer: NodeJS.Timeout | null = null;
  private traceInterval: NodeJS.Timeout | null = null;
  /** The newest add-on version, looked up by the daemon itself (the add-on's own look is 6-hourly). */
  private readonly gatewayVersions = new GatewayVersionCheck();

  constructor(private readonly deps: GatewayLinkDeps) {
    this.config = deps.config;
  }

  private get cloud(): SwitchableStore | null {
    return this.deps.cloud();
  }

  private get relayLine(): RelayLine | null {
    return this.deps.relayLine();
  }

  callTraceStore(): CallTrace {
    this.callTrace ??= new CallTrace(this.config.supportDir);
    return this.callTrace;
  }

  /** One line in the Calls page's log from this Mac; the add-on's side is read 6 s later, once it has published. */
  traceMac(
    kind: "step" | "said" | "heard" | "key" | "warn",
    text: string,
    extra?: { ms?: number; label?: string },
  ): void {
    this.callTraceStore().mac(kind, text, extra);
    if (this.traceTimer) return;
    this.traceTimer = setTimeout(() => {
      this.traceTimer = null;
      void this.ingestGatewayLog();
    }, 6_000);
    this.traceTimer.unref();
  }

  /** Reads the add-on's log into the trace (and returns it, for the app); never throws. */
  async ingestGatewayLog(): Promise<Awaited<ReturnType<GatewayLogReader["read"]>>> {
    const log = await (this.gatewayLogReader()?.read() ?? Promise.resolve(null)).catch(() => null);
    if (log) this.callTraceStore().ingestGateway(log.lines);
    return log;
  }

  /** At start, and every 90 s while a call was logged in the last 15 min. */
  startTraceWatch(): void {
    void this.ingestGatewayLog();
    this.traceInterval = setInterval(() => {
      if (this.callTraceStore().activeSince(Date.now() - 15 * 60_000)) void this.ingestGatewayLog();
    }, 90_000);
    this.traceInterval.unref();
  }

  stopTraceWatch(): void {
    if (this.traceTimer) clearTimeout(this.traceTimer);
    if (this.traceInterval) clearInterval(this.traceInterval);
    this.traceTimer = null;
    this.traceInterval = null;
  }

  callHistoryStore(): CallHistory {
    this.callHistory ??= new CallHistory(path.join(this.config.supportDir, "voice-calls.json"));
    return this.callHistory;
  }

  /** The add-on's log reader, or null without a relay (the call list is still served). */
  gatewayLogReader(): GatewayLogReader | null {
    const { voiceRelay } = this.config;
    if (!voiceRelay || !this.cloud) return null;
    this.gatewayLog ??= new GatewayLogReader({
      store: this.cloud,
      relay: () => {
        const { voiceRelay: relay } = this.config;
        return relay && this.cloud ? { channel: relay.channel, key: relay.key } : null;
      },
    });
    return this.gatewayLog;
  }

  /** The pairing window's owner, made on first use; null unless the phone channel's own database is set up. */
  gatewayPairingFor(): GatewayPairing | null {
    const { remoteDatabaseUrl } = this.config;
    if (!this.cloud) return null;
    this.gatewayPairing ??= new GatewayPairing({
      store: this.cloud,
      databaseUrl: remoteDatabaseUrl ?? "",
      location: () => this.cloud?.location ?? null,
      current: () =>
        this.config.voiceRelay ? { channel: this.config.voiceRelay.channel, key: this.config.voiceRelay.key } : null,
      save: (channel, key) =>
        setEnvValues(resolveSqueakEnvPath(), { SQUEAK_VOICE_RELAY_CHANNEL: channel, SQUEAK_VOICE_RELAY_KEY: key }),
      // launchd's KeepAlive starts the daemon again, now with the relay.
      restart: () => {
        logger.info("gateway paired; restarting to use it");
        process.exit(0);
      },
    });
    return this.gatewayPairing;
  }

  /** The short-code claim's owner; null unless the phone channel's own database is set up. */
  gatewayClaimFor(): GatewayClaim | null {
    const { remoteDatabaseUrl } = this.config;
    if (!this.cloud) return null;
    this.gatewayClaim ??= new GatewayClaim({
      store: new RtdbRest(RENDEZVOUS_DATABASE),
      databaseUrl: remoteDatabaseUrl ?? "",
      location: () => this.cloud?.location ?? null,
      current: () =>
        this.config.voiceRelay ? { channel: this.config.voiceRelay.channel, key: this.config.voiceRelay.key } : null,
      save: (channel, key) =>
        setEnvValues(resolveSqueakEnvPath(), { SQUEAK_VOICE_RELAY_CHANNEL: channel, SQUEAK_VOICE_RELAY_KEY: key }),
      restart: () => {
        logger.info("gateway paired; restarting to use it");
        process.exit(0);
      },
    });
    return this.gatewayClaim;
  }

  gatewayStatusReader(): GatewayStatusReader {
    this.gatewayStatus ??= new GatewayStatusReader({
      store: this.cloud ?? new RtdbRest("https://unset.firebaseio.com"),
      relay: () => {
        const { voiceRelay } = this.config;
        return voiceRelay && this.cloud ? { channel: voiceRelay.channel, key: voiceRelay.key } : null;
      },
    });
    return this.gatewayStatus;
  }

  gatewayView() {
    const { state, version, latestVersion: reported, sipRegistered, sipError } = this.gatewayStatusReader().peek();
    // Look in the background when the last look is old; the view never waits for it.
    const checkedAt = this.gatewayVersions.checkedAt();
    if (checkedAt === undefined || Date.now() - checkedAt > 30 * 60_000) void this.gatewayVersions.latest();
    const fetched = this.gatewayVersions.peek();
    const latestVersion = isNewer(fetched, reported) || (reported === undefined && fetched) ? fetched : reported;
    return {
      state,
      ...(version !== undefined ? { version } : {}),
      ...(latestVersion != null ? { latestVersion } : {}),
      // Computed here so every surface agrees: strictly newer than the running version, false when either is unknown.
      updateAvailable: isNewer(latestVersion, version),
      ...(checkedAt !== undefined ? { checkedAt } : {}),
      ...(sipRegistered !== undefined ? { sipRegistered } : {}),
      ...(sipError ? { sipError } : {}),
    };
  }

  /** `POST /control/voice/gateway/check`: look up the newest add-on version now. */
  async checkGatewayAddon(): Promise<
    | { ok: true; latestVersion?: string; updateAvailable: boolean; checkedAt?: number }
    | { ok: false; reason: string; status: 502 | 503 }
  > {
    if (!this.relayLine) {
      return { ok: false, reason: "Phone calls don't go through a Home Assistant add-on on this Mac.", status: 503 };
    }
    // Best effort, in parallel with the daemon's own look: the add-on asks Home Assistant to refresh and reads the
    // repo itself. A silent or old add-on changes nothing here; its answer is never the route's.
    const asked = this.relayLine.gatewayCommand("check", 10_000).catch(() => ({ ok: false as const }));
    await this.gatewayVersions.latest(true);
    if ((await asked).ok)
      await this.gatewayStatusReader()
        .read(true)
        .catch(() => undefined);
    if (!this.gatewayVersions.lastOk()) {
      return {
        ok: false,
        reason: "Could not look up the newest version. Check your internet connection.",
        status: 502,
      };
    }
    const view = this.gatewayView();
    return {
      ok: true,
      ...(view.latestVersion !== undefined ? { latestVersion: view.latestVersion } : {}),
      updateAvailable: view.updateAvailable,
      ...(view.checkedAt !== undefined ? { checkedAt: view.checkedAt } : {}),
    };
  }

  /**
   * Tells the add-on to update itself (Home Assistant restarts it): the Mac app's route and the phone's signed
   * command end here. Only when the add-on reported a newer version; the add-on checks again itself.
   */
  async updateGatewayAddon(): Promise<{ ok: true } | { ok: false; reason: string; status: 400 | 503 }> {
    const line = this.relayLine;
    if (!line) {
      return { ok: false, reason: "Phone calls don't go through a Home Assistant add-on on this Mac.", status: 503 };
    }
    if (!this.gatewayView().updateAvailable) {
      return { ok: false, reason: "The add-on is already on the newest version.", status: 400 };
    }
    // The add-on writes its reply BEFORE Home Assistant stops it, but the checks before that (reload the add-on list,
    // read its record) take time, and the stop can cut the reply off. No reply at all is therefore "probably
    // updating": the Mac confirms by the add-on coming back with the new version, and says so after ~2 minutes if not.
    const outcome = await line.gatewayCommand("update", 60_000);
    if (outcome.ok) return outcome;
    if (outcome.reason === OLD_GATEWAY) return { ok: true };
    return { ok: false, reason: outcome.reason, status: 400 };
  }

  /** The Mac app's pairing, call-list and add-on update routes. */
  control(): Pick<VoiceDeps, "voiceGateway" | "voiceCalls"> {
    return {
      // Not behind voiceRelay: pairing is how the Mac gets one.
      voiceGateway: {
        read: () =>
          gatewayRouteView(
            this.gatewayClaim?.view() ?? this.gatewayPairing?.view() ?? null,
            this.gatewayStatusReader().peek(),
            this.gatewayView(),
          ),
        check: () => this.checkGatewayAddon(),
        pair: () => {
          const pairing = this.gatewayPairingFor();
          if (!pairing) {
            return {
              ok: false as const,
              unavailable: true,
              reason: "Pairing needs the phone channel's own Firebase database to be set up first.",
            };
          }
          this.gatewayClaim?.stop();
          return { ok: true as const, ...pairing.start() };
        },
        claim: async (code: string) => {
          const claim = this.gatewayClaimFor();
          if (!claim) {
            return {
              ok: false as const,
              status: 503 as const,
              reason: "Phone calls need your own Firebase (Settings > iPhone)",
            };
          }
          const started = await claim.start(code);
          if (started.ok) this.gatewayPairing?.stop();
          return started;
        },
        // The same function the phone's signed `gatewayUpdate` ends in.
        update: () => this.updateGatewayAddon(),
        // Whichever flow is open: a code typed on the Mac, or the older code made on the Mac.
        approve: (approve) =>
          this.gatewayClaim?.view()
            ? this.gatewayClaim.approve(approve)
            : this.gatewayPairing
              ? this.gatewayPairing.approve(approve)
              : Promise.resolve({ ok: false as const, reason: "No gateway is waiting to pair." }),
      },
      voiceCalls: async () => {
        const gatewayLog = await this.ingestGatewayLog();
        const trace = this.callTraceStore();
        const history = this.callHistoryStore();
        trace.deriveIncoming(history);
        return {
          calls: history.list(100).map((entry) => ({ ...entry, events: trace.eventsFor(entry) })),
          gatewayLog,
        };
      },
    };
  }
}
