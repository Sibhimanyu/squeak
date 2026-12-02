// The voice PIN, in both modes (05.12): direct mode asks the local keeper, gateway mode asks the add-on through the
// relay and remembers its last answer. One place a pin action ends; a pin is never logged.
import { PinKeeper, type PinPolicy, type PinState } from "./pin-keeper.js";
import { type PinAction } from "./relay-protocol.js";
import { type RelayLine } from "./relay-line.js";

export interface PinControlDeps {
  /** The relay line when the gateway places the calls. */
  relayLine: () => RelayLine | null;
  /** Direct mode: the pin keeper in the support directory. */
  keeper: () => PinKeeper | null;
  /** Phones and the cloud learn that something changed. */
  changed: () => void;
}

export class PinControl {
  /** Gateway mode: the last state the add-on told us, and when; "unknown" until the first answer. */
  private voicePinCache: { state: PinState | "unknown"; at: number } = { state: "unknown", at: 0 };
  private voicePinAsking = false;
  /** The add-on's last answer on when the pin is asked; null until it says (an older add-on never does). */
  private voicePolicyCache: PinPolicy | null = null;

  constructor(private readonly deps: PinControlDeps) {}

  private get relayLine(): RelayLine | null {
    return this.deps.relayLine();
  }

  private get keeper(): PinKeeper | null {
    return this.deps.keeper();
  }

  /** Where the pin stands, never the pin. Gateway: the add-on's last answer, refreshed when older than a minute. */
  voicePinState(): PinState | "unknown" {
    if (this.keeper) return this.keeper.status();
    if (this.relayLine && Date.now() - this.voicePinCache.at > 60_000) void this.refreshVoicePin();
    return this.voicePinCache.state;
  }

  /** `policy` when known; absent from an older add-on. */
  voicePolicyView(): { policy?: PinPolicy } {
    const policy = this.keeper ? this.keeper.policy() : this.voicePolicyCache;
    return policy ? { policy: { outgoing: policy.outgoing, incoming: policy.incoming } } : {};
  }

  /** Asks the add-on where the pin stands (fire and forget); a silent or old add-on leaves the last state. */
  async refreshVoicePin(): Promise<void> {
    const line = this.relayLine;
    if (!line || this.voicePinAsking) return;
    this.voicePinAsking = true;
    // Stamp first: a failure is retried in a minute, not on every read.
    this.voicePinCache = { ...this.voicePinCache, at: Date.now() };
    try {
      const answer = await line.pinControl({ action: "status" });
      if (answer.ok) {
        const before = `${this.voicePinCache.state}|${JSON.stringify(this.voicePolicyCache)}`;
        this.voicePinCache = { state: answer.state, at: Date.now() };
        if (answer.policy) this.voicePolicyCache = answer.policy;
        if (before !== `${answer.state}|${JSON.stringify(this.voicePolicyCache)}`) this.deps.changed();
      }
    } catch {
      // Unknown stays unknown.
    } finally {
      this.voicePinAsking = false;
    }
  }

  /**
   * One place a pin action ends: the Mac app's `POST /control/voice` and the phone's signed command. Direct mode asks
   * the local keeper, gateway mode the add-on through the relay. A pin is never logged.
   */
  async runPinAction(action: PinAction): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.keeper) {
      const keeper = this.keeper;
      const outcome =
        action.action === "change"
          ? keeper.change(action.current, action.next)
          : action.action === "policy"
            ? keeper.setPolicy({ outgoing: action.outgoing, incoming: action.incoming })
            : action.action === "disable"
              ? keeper.disable(action.current)
              : action.action === "enable"
                ? keeper.enable(action.next)
                : keeper.reset(action.next);
      if (outcome.ok) this.deps.changed();
      return outcome.ok ? { ok: true } : outcome;
    }
    const line = this.relayLine;
    if (!line) return { ok: false, reason: "Phone calls are not set up on this Mac." };
    const outcome = await line.pinControl(action);
    if (outcome.ok) {
      this.voicePinCache = { state: outcome.state, at: Date.now() };
      if (outcome.policy) this.voicePolicyCache = outcome.policy;
      else if (action.action === "policy")
        this.voicePolicyCache = { outgoing: action.outgoing, incoming: action.incoming };
      this.deps.changed();
      return { ok: true };
    }
    return outcome;
  }

  /** A new pin for the gateway, from an app: only through the relay, and only with the current pin. */
  async changeVoicePin(current: string, next: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    return this.runPinAction({ action: "change", current, next });
  }
}
