// Everything voice that the daemon wires (05.12): the call line (gateway or direct), the call-in memo inbox, the
// realistic voice and its readiness, the gateway pairing and status readers, the call log, and the voice control
// routes and phone block. Moved out of SqueakApp; owns no decision beyond what the voice modules give it.
import path from "node:path";
import { claudeCliRunner } from "../fleet/assistant.js";
import { NotifySettingsStore, type NotifyChannel } from "../fleet/notify-settings.js";
import { canTakeMessageNow } from "../channels/chat-route.js";
import { BackgroundWorkReader } from "../fleet/background-work.js";
import { FleetReplyRouter, replyTargetFor } from "../fleet/reply-router.js";
import { newChatControl } from "../fleet/new-chat.js";
import { AddonHost } from "../addon-host.js";
import { SwitchableStore } from "../cloud/switchable-store.js";
import { BaresipLine } from "./baresip-line.js";
import { VoiceFillers } from "./fillers.js";
import { DirectLine } from "./direct-line.js";
import { PinKeeper } from "./pin-keeper.js";
import { parsePinAction } from "./relay-protocol.js";
import { relayLineFor, type RelayLine } from "./relay-line.js";
import {
  gatewaySupports,
  FOLLOW_UP_GATEWAY,
  ANSWER_STREAM_GATEWAY,
  VOICE_MENU_GATEWAY,
  READBACK_STREAM_GATEWAY,
  NEW_CHAT_GATEWAY,
  LATE_CLIPS_GATEWAY,
} from "./gateway-update.js";
import { CallPolicy, DEFAULT_MIN_GAP_MIN_MS } from "./policy.js";
import { MacSpeaker, type Speaker } from "./tts.js";
import {
  availableVoices,
  naturalInstalled,
  naturalPaths,
  NaturalSettingsStore,
  NaturalSpeaker,
  NaturalVoice,
  fixedPhrases,
  PromptClipCache,
  ReadBackClips,
  renderCallClips,
  CLIPS_BUDGET_MS,
  OLD_GATEWAY_CLIPS_BUDGET_MS,
} from "./natural-voice.js";
import type { VoiceLine } from "./relay-line.js";
import { setupReadiness, type SetupFacts } from "./setup-readiness.js";
import { ensureReferenceClips, NaturalInstaller } from "./natural-setup.js";
import { engineHasVoice, ENGINE_IDS, isEngineId } from "./voice-engines.js";
import { TEST_SCRIPT } from "./test-script.js";
import { readIdleSeconds } from "../fleet/user-idle.js";
import { MemoInbox } from "./memo-inbox.js";
import { VoiceReadinessTracker } from "./voice-readiness.js";
import { ChatQuestioner, statusReadout } from "./chat-brief.js";
import { VoiceFavoritesStore } from "./favorites.js";
import { applyPhoneVoiceChange, phoneCalls } from "./phone-voice.js";
import { DEFAULT_PERSONA, isTerse, personaInstruction, VoiceSettingsStore } from "./settings.js";
import { findWhisper, WhisperTranscriber } from "./transcribe.js";
import { CallbackRequests } from "./callbacks.js";
import { VoiceChannel } from "./voice-channel.js";
import { callNoteAllowed, callSentText, parseSentNote } from "./call-summary.js";
import { NOTIFY_CHANNELS } from "../fleet/notify-settings.js";
import { logger } from "../utils/logger.js";
import { VoiceFleetViews } from "./voice-fleet-views.js";
import { naturalVoiceKey, naturalVoiceLabel, naturalView } from "./natural-view.js";
import { PinControl } from "./pin-control.js";
import { GatewayLink } from "./gateway-link.js";
import type { StopStep } from "../squeak/shutdown.js";
import type { SqueakConfig } from "../squeak/config.js";
import type { VoiceDeps } from "../fleet/control/voice.js";
import type { RemoteBridgeDependencies } from "../remote/remote-deps.js";
import type { FleetMonitor } from "../fleet/fleet-monitor.js";

/** What the voice wiring takes from the app: the daemon's pieces by name, no reach into the app itself. */
export interface VoiceHostDeps {
  config: SqueakConfig;
  /** The phone channel's store (null when none is set up); read when used, since the app builds it after this host. */
  cloud: () => SwitchableStore | null;
  monitor: () => FleetMonitor;
  router: () => FleetReplyRouter;
  addons: AddonHost;
  notifySettings: NotifySettingsStore;
  backgroundWork: BackgroundWorkReader;
  /** What a surface hears when it asks for a host app's feature and no add-on offers it. */
  hostOff: string;
  /** Phones and the cloud learn that something changed (the remote bridge's `changed`). */
  changed: () => void;
  /** A one-off note to every allowed Telegram chat and to Cliq. */
  announce: (text: string) => void;
  /** One short text to one channel only, counted like a card. */
  pushToChannel: (channel: NotifyChannel, text: string) => void;
}

export class VoiceHost {
  private readonly config: SqueakConfig;
  /** Rings the owner through a SIP extension when an agent waits on them (src/voice/); null unless set up. */
  private voice: VoiceChannel | null = null;
  private voiceSpeaker: Speaker | null = null;
  private readonly naturalSettings: NaturalSettingsStore;
  private readonly naturalVoice: NaturalVoice;
  private readonly naturalInstaller: NaturalInstaller;
  private readonly promptClips: PromptClipCache;
  private readonly readBackClips: ReadBackClips;
  /** The line voice calls go out on (the gateway through the relay, or this Mac), also for a test call from an app. */
  private voiceLine: VoiceLine | null = null;
  /** The relay line when the gateway places the calls: also how a pin change reaches it. */
  private voiceRelayLine: RelayLine | null = null;
  /** Direct mode: the pin lives here, in the support directory (voice/pin-keeper.ts). */
  private voicePins: PinKeeper | null = null;
  /** How the last test call from an app went; shown in the phone view and the Mac app. */
  private voiceTest: {
    at: number;
    status: "ringing" | "answered" | "unanswered" | "failed";
    letter?: string;
    reason?: string;
    /** How the line was on an answered test call (voice/line-quality.ts); absent from an older add-on. */
    quality?: { verdict: "good" | "fair" | "poor"; jitterMs?: number; lossPct?: number; rttMs?: number };
  } | null = null;
  /** Calling in: transcribes a phoned-in message and sends it (src/voice/memo-inbox.ts); null without the relay or Whisper. */
  private memoInbox: MemoInbox | null = null;
  /** Whether the current voice is ready for calls (`voiceView().natural.readiness`). */
  private readonly voiceReadiness = new VoiceReadinessTracker((_value, progressOnly) =>
    this.nudgeReadiness(progressOnly),
  );
  private readinessNudgedAt = 0;
  private readinessNudge: NodeJS.Timeout | null = null;
  private memoUnwatch: (() => void) | null = null;
  private memoTimer: NodeJS.Timeout | null = null;
  /** The extension to ring, edited from the Mac app (voice-settings.json). */
  private readonly voiceSettings: VoiceSettingsStore;
  private readonly voiceFavorites: VoiceFavoritesStore;
  private readonly voiceCallbacks: CallbackRequests;
  /** Answers a spoken question about one chat: `claude` with no tools, a short leash (voice/chat-brief.ts). */
  private chatQuestioner!: ChatQuestioner;
  /** The waiting lines of a call in, in the owner's character; a custom one is made once by the headless model. */
  private voiceFillers!: VoiceFillers;
  private readonly fleetViews: VoiceFleetViews;
  private readonly pin: PinControl;
  /** The add-on's status, log and pairing, the call log and its trace (src/voice/gateway-link.ts). */
  private readonly gateway: GatewayLink;

  constructor(private readonly deps: VoiceHostDeps) {
    const config = deps.config;
    this.config = config;
    this.pin = new PinControl({
      relayLine: () => this.voiceRelayLine,
      keeper: () => this.voicePins,
      changed: () => deps.changed(),
    });
    this.fleetViews = new VoiceFleetViews({
      monitor: () => this.monitor,
      router: () => this.router,
      backgroundWork: deps.backgroundWork,
    });
    this.gateway = new GatewayLink({ config, cloud: () => this.cloud, relayLine: () => this.voiceRelayLine });
    this.voiceSettings = new VoiceSettingsStore(path.join(config.supportDir, "voice-settings.json"), Date.now, () =>
      this.deps.addons.chatModels(),
    );
    this.voiceFavorites = new VoiceFavoritesStore(path.join(config.supportDir, "voice-favorites.json"), (key) =>
      this.fleetViews.workspaceLabel(key),
    );
    this.voiceCallbacks = new CallbackRequests(path.join(config.supportDir, "voice-callbacks.json"));
    this.naturalSettings = new NaturalSettingsStore(
      path.join(config.supportDir, "voice-natural.json"),
      (engine) => naturalInstalled(naturalPaths(config.supportDir, engine)),
      (engine, voice) =>
        availableVoices(naturalPaths(config.supportDir, engine), engine).some((entry) => entry.id === voice) ||
        (engine === "kokoro" && engineHasVoice(engine, voice)),
    );
    this.naturalVoice = new NaturalVoice(
      (engine) => naturalPaths(config.supportDir, engine),
      () => this.naturalSettings.settings,
    );
    this.naturalInstaller = new NaturalInstaller(config.supportDir, {
      log: (detail) => logger.warn("realistic voice setup failed", { detail }),
    });
    this.promptClips = new PromptClipCache(this.naturalVoice, () => naturalVoiceKey(this.naturalSettings));
    this.readBackClips = new ReadBackClips(this.naturalVoice, () => naturalVoiceKey(this.naturalSettings));
  }

  /**
   * What a call in did: the one text after it sent a message ("Call: sent your message to <chat>: ...") goes only to
   * a channel that is not muted and not in its quiet hours; any other note is announced as before.
   */
  private announceCallNote(text: string): void {
    const sent = parseSentNote(text);
    if (!sent) {
      this.deps.announce(text);
      return;
    }
    const line = callSentText(sent.label, sent.message);
    const now = Date.now();
    for (const channel of NOTIFY_CHANNELS) {
      if (callNoteAllowed(this.deps.notifySettings.settings[channel], now)) this.deps.pushToChannel(channel, line);
    }
  }

  /** The enabled add-on's new-chat pieces, or null when none is on. */
  private newChatHost() {
    return this.deps.addons.newChat();
  }

  private get cloud(): SwitchableStore | null {
    return this.deps.cloud();
  }

  private get monitor(): FleetMonitor {
    return this.deps.monitor();
  }

  private get router(): FleetReplyRouter {
    return this.deps.router();
  }

  /**
   * Builds the call line, the call-in inbox and the waiting lines, then starts the realistic voice's worker and
   * renders the fixed call phrases while no call waits on them. Readiness starts as preparing: it is ready once the
   * first publish to the add-on is out.
   */
  init(): void {
    const config = this.config;
    const persona = (): string => personaInstruction(this.voiceSettings.settings.persona);
    this.chatQuestioner = new ChatQuestioner(
      claudeCliRunner(config.claudeBin, path.join(config.supportDir, "assistant"), null, 40_000),
      persona,
    );
    this.voiceFillers = new VoiceFillers(
      path.join(config.supportDir, "voice-fillers.json"),
      claudeCliRunner(config.claudeBin, path.join(config.supportDir, "assistant"), null, 30_000),
      () => void this.memoInbox?.publish().catch(() => undefined),
    );
    this.voiceFillers.refresh(this.voiceSettings.settings.persona);
    this.voice = this.createVoice();
    this.memoInbox = this.createMemoInbox();
    this.prepareVoice();
    this.makeMissingReferenceClips();
  }

  /** The line starts ringing for waiting chats, the call-in inbox answers when calls are on, and the call log is read. */
  start(): void {
    this.voice?.start();
    if (this.voiceEnabled()) this.startMemoInbox();
    this.gateway.startTraceWatch();
  }

  /** The voice's stop steps, in the order the app stops them (each logged by name if it fails or hangs). */
  stopSteps(): StopStep[] {
    return [
      { name: "voice", run: () => this.voice?.stop() },
      { name: "memo inbox", run: () => this.stopMemoInbox() },
      {
        name: "readiness nudge",
        run: () => {
          if (this.readinessNudge) clearTimeout(this.readinessNudge);
        },
      },
      { name: "trace watch", run: () => this.gateway.stopTraceWatch() },
      { name: "voice speaker", run: () => this.voiceSpeaker?.dispose() },
      { name: "natural voice", run: () => this.naturalVoice.stop() },
      { name: "natural installer", run: () => this.naturalInstaller.stop() },
      { name: "reference clips", run: () => this.stopReferenceClips() },
    ];
  }

  /** The phone's signed voice commands (`RemoteBridge` `voice`). */
  phone(): NonNullable<RemoteBridgeDependencies["voice"]> {
    return {
      state: () => this.voiceView(),
      apply: (request) => this.applyVoiceSettings(request),
      // The recent calls and their steps; sent only to a phone that says it reads them (`calls`).
      calls: () => {
        const trace = this.gateway.callTraceStore();
        const history = this.gateway.callHistoryStore();
        trace.deriveIncoming(history);
        return phoneCalls(history, trace);
      },
      test: () => this.testVoiceCall(),
      // The same function the Mac app's `POST /control/voice/preview` ends in.
      preview: (voice, engine, speed) => this.previewVoice(voice, engine, speed),
      changePin: (current, next) => this.pin.changeVoicePin(current, next),
      gatewayUpdate: async () => {
        const outcome = await this.gateway.updateGatewayAddon();
        return outcome.ok ? { ok: true as const } : { ok: false as const, reason: outcome.reason };
      },
      pinAction: async (action) => {
        const outcome = await this.pin.runPinAction(action);
        return outcome.ok ? { ok: true as const } : outcome;
      },
    };
  }

  /** The Mac app's `/control/voice*` routes. */
  control(): VoiceDeps {
    return {
      ...this.gateway.control(),
      voice: {
        read: () => this.voiceView(),
        apply: (request) => this.applyVoice(request),
        preview: (voice, engine, speed) => this.previewVoice(voice, engine, speed),
      },
      // The Mac app's "Set up realistic voice": the install runs here, in the background, one at a time.
      voiceNatural: {
        status: (engine) => this.naturalInstaller.status(engine),
        start: (engine) => this.naturalInstaller.start(engine),
        remove: (engine) => this.naturalInstaller.remove(engine, this.naturalSettings.settings.engine),
      },
      voiceBusy: () => {
        const inbox = this.memoInbox?.busy() ?? { busy: false };
        if (this.voice?.isCalling()) return { busy: true, since: inbox.since ?? Date.now() };
        return inbox;
      },
    };
  }

  /**
   * Calling in: the gateway answers your call and checks the PIN; this publishes who can take a message,
   * transcribes the recording with Whisper and sends it through the same replier as every other surface.
   * Off without the relay, or without whisper-cli, ffmpeg and the model (a warning says which).
   */
  private createMemoInbox(): MemoInbox | null {
    const { voiceRelay, voiceWhisperModel } = this.config;
    if (!voiceRelay || !this.cloud) return null;
    const whisper = findWhisper(voiceWhisperModel);
    if (!whisper) {
      logger.warn("calling in is off: needs whisper-cli, ffmpeg and a speech model", { model: voiceWhisperModel });
      return null;
    }
    return new MemoInbox({
      store: this.cloud,
      channel: voiceRelay.channel,
      key: voiceRelay.key,
      transcriber: new WhisperTranscriber(whisper),
      targets: () => this.fleetViews.memoTargets(),
      canSend: (target) => {
        const session = this.monitor.snapshot.sessions.find((s) => replyTargetFor(s) === target);
        return Boolean(session) && canTakeMessageNow(session!, this.router);
      },
      send: (target, text, onFailed) => this.router.send(target, text, onFailed),
      caller: () => this.voiceSettings.settings.callee,
      enabled: () => this.voiceEnabled(),
      favorites: () =>
        this.voiceFavorites.list().map((fav) => ({ ...fav, label: this.fleetViews.spokenFavoriteLabel(fav) })),
      // No "the last one you used" offer: a call in goes straight to the workspaces (owner's call, 2026-11-01).
      stateFile: path.join(this.config.supportDir, "voice-call-state.json"),
      // The call-in dialog in the Mac's own voice: every prompt, and the read-back of each message.
      audioClips: async (texts) => {
        const key = this.promptVoiceKey();
        const clips = await this.promptClips.clips(
          texts,
          (done, total) => this.voiceReadiness.progress(key, done, total),
          "background",
        );
        this.voiceReadiness.sending(key, clips.length, new Set(texts).size);
        return clips;
      },
      voiceKey: () => this.promptVoiceKey(),
      audioPublished: (_version, voiceKey) => {
        if (voiceKey !== null) this.voiceReadiness.ready(voiceKey);
      },
      // Only what was heard is rendered per call; the fixed suffix per chat is kept, and the two are joined.
      readBack: (text, label, ask) => this.readBackClips.clip(text, label, ask),
      prepareReadBack: (labels, ask) => this.readBackClips.prepare(labels, ask),
      // An add-on from 0.19.0 plays the read-back part by part as it is made: head and tail are made ahead.
      speechParts: (parts, onPart) => this.naturalVoice.partClips(parts, onPart),
      streamsReadBack: () =>
        this.naturalVoice.usable &&
        gatewaySupports(this.gateway.gatewayStatusReader().peek().version, READBACK_STREAM_GATEWAY),
      prepareSpeech: (texts) => this.readBackClips.prepareTexts(texts),
      // An add-on from 0.20.0 plays the Mac's clip on a refusal: the lines the Mac says are made ahead, locally.
      refusalAudio: () =>
        this.naturalVoice.usable &&
        gatewaySupports(this.gateway.gatewayStatusReader().peek().version, VOICE_MENU_GATEWAY),
      prepareMacSays: (texts) => this.naturalVoice.prewarm(texts).then(() => undefined),
      // Questions and status by phone: read-only, from the chat's own transcript; nothing reaches the replier.
      describe: (target, label) => {
        const input = this.fleetViews.chatBriefInputs(target, label);
        return input ? statusReadout(input) : null;
      },
      answer: async (target, label, question) => {
        const input = this.fleetViews.chatBriefInputs(target, label);
        if (!input) throw new Error("chat not found");
        return this.chatQuestioner.ask(question, input);
      },
      terse: () => isTerse(this.voiceSettings.settings.persona),
      // Waiting lines in the owner's character, for an add-on from 0.20.0 (it ignores them before).
      fillers: () =>
        gatewaySupports(this.gateway.gatewayStatusReader().peek().version, VOICE_MENU_GATEWAY)
          ? this.voiceFillers.current(this.voiceSettings.settings.persona)
          : null,
      // The newest chat waiting on the person offered first on a call in (an owner's setting, off by default).
      offerWaitingChat: () => this.voiceSettings.offerWaitingChat(),
      // A new chat from a call in: the same `startChat` as the phone app, with the owner's model pick for calls.
      newChat: {
        supported: () => gatewaySupports(this.gateway.gatewayStatusReader().peek().version, NEW_CHAT_GATEWAY),
        workspaceId: (key) => {
          try {
            return this.newChatHost()?.find(key)?.id ?? null;
          } catch {
            return null;
          }
        },
        model: () => this.newChatCallModel(),
        start: async (args) =>
          !this.newChatHost()
            ? { ok: false, reason: this.deps.hostOff }
            : newChatControl(this.newChatHost()!).startChat({
                workspaceId: args.workspaceId,
                text: args.text,
                ...(args.model
                  ? {
                      agent: args.model.agent,
                      model: args.model.id,
                      ...(args.model.level ? { thinking: args.model.level } : {}),
                    }
                  : {}),
              }),
      },
      speech: async (text) => (await this.promptClips.clips([text]))[0],
      // An add-on from 0.17.0 plays an answer sentence by sentence as it is made; an older one gets one whole clip.
      speechStream: (text, onPart, laterMin) =>
        this.naturalVoice.sentenceClips(text, onPart, laterMin === undefined ? {} : { laterMin }),
      speechPace: () => this.naturalVoice.pace(),
      streamsAnswers: () =>
        this.naturalVoice.usable &&
        gatewaySupports(this.gateway.gatewayStatusReader().peek().version, ANSWER_STREAM_GATEWAY),
      note: (text) => this.announceCallNote(text),
      trace: (kind, text, extra) => this.gateway.traceMac(kind, text, extra),
    });
  }

  /** The "New chats from calls use" pick as a preset the host still offers; null (the workspace's usual model) when unset or gone. */
  private newChatCallModel(): { id: string; level?: string; agent: "claude" | "codex"; label: string } | null {
    const pick = this.voiceSettings.settings.newChatModel;
    if (!pick) return null;
    try {
      const preset = this.deps.addons.chatModels().find((model) => model.id === pick.id);
      if (!preset) return null;
      const level = pick.level && preset.levels.includes(pick.level) ? pick.level : undefined;
      return { id: preset.id, agent: preset.agent, label: preset.label, ...(level ? { level } : {}) };
    } catch {
      return null;
    }
  }

  /** The model presets for the picker in both apps (`voiceView().chatModels`); empty when the host cannot be read. */
  private callChatModels() {
    try {
      return this.deps.addons.chatModels().map((model) => ({
        id: model.id,
        label: model.label,
        agent: model.agent,
        levels: model.levels,
        ...(model.defaultLevel ? { defaultLevel: model.defaultLevel } : {}),
      }));
    } catch {
      return [];
    }
  }

  private startMemoInbox(): void {
    const inbox = this.memoInbox;
    if (!inbox) return;
    inbox.start();
    // The list follows the fleet: a short pause so a burst of changes is one write.
    this.memoUnwatch = this.monitor.onSnapshot(() => {
      if (this.memoTimer) return;
      this.memoTimer = setTimeout(() => {
        this.memoTimer = null;
        void inbox.publish().catch(() => undefined);
      }, 3000);
    });
  }

  private stopMemoInbox(): void {
    this.memoUnwatch?.();
    this.memoUnwatch = null;
    if (this.memoTimer) clearTimeout(this.memoTimer);
    this.memoTimer = null;
    this.memoInbox?.stop();
  }

  private previewingVoice = false;

  private async previewVoice(voice: string, engine?: string, speed?: number): Promise<Buffer | null> {
    if (engine !== undefined && !isEngineId(engine)) return null;
    if (this.previewingVoice) return null;
    this.previewingVoice = true;
    try {
      return await this.naturalVoice.preview(voice, engine, speed);
    } finally {
      this.previewingVoice = false;
    }
  }

  /** What the prompt and read-back caches key a voice by: another engine, voice, emotion level or speed never reuses a clip. */
  /** The voice call-in prompts are recorded in: the Mac's when it can speak, else the add-on's own. */
  private promptVoiceKey(): string {
    return this.naturalVoice.usable ? naturalVoiceKey(this.naturalSettings) : "add-on";
  }

  /**
   * The one place the realistic voice's settings change (the Mac app's route and the phone's signed command). A new
   * engine, voice or emotion level starts the engine and makes the fixed call phrases again while no call waits.
   */
  private applyNatural(request: unknown): { ok: true } | { ok: false; reason: string } {
    const before = this.promptVoiceKey();
    const outcome = this.naturalSettings.apply(request);
    if (outcome.ok && this.promptVoiceKey() !== before) {
      // The call-in prompts were recorded in the old voice: publish them again (the list's version names the voice).
      this.prepareVoice();
      void this.memoInbox?.publish().catch(() => undefined);
    }
    return outcome;
  }

  /**
   * Gets the current voice ready for calls and tracks it in `voiceReadiness`: loads the engine and renders the fixed
   * phrases while no call waits, then (with a memo inbox) the prompts are recorded and sent to the add-on, which makes
   * it ready. Without one, ready once the engine is warm. A newer change restarts it; the old voice's reports are
   * ignored by key.
   */
  private prepareVoice(): void {
    const key = this.promptVoiceKey();
    const usable = this.naturalVoice.usable;
    const publishes = this.memoInbox !== null;
    const label = usable ? naturalVoiceLabel(this.naturalSettings) : "the add-on's voice";
    if (!usable) {
      if (publishes) this.voiceReadiness.begin(key, label, "sending");
      else this.voiceReadiness.beginReady(key, label);
      return;
    }
    this.voiceReadiness.begin(key, label);
    void this.naturalVoice
      .warm()
      .then(async (warmed) => {
        if (!warmed) {
          this.voiceReadiness.fail(key);
          return;
        }
        if (this.memoInbox) this.voiceReadiness.recording(key);
        await this.naturalVoice.prewarm(fixedPhrases());
        if (!this.memoInbox) this.voiceReadiness.ready(key);
      })
      .catch(() => this.voiceReadiness.fail(key));
  }

  /**
   * Ming and Chatterbox installed before the shared voice list have no reference clips for it: Kokoro makes them in the
   * background (installing Kokoro first if it is missing). Their voices appear as each clip does, and a call meanwhile
   * uses Heart or the add-on's voice; once they exist the call phrases are made again for the new voice.
   */
  private makeMissingReferenceClips(): void {
    const stop = new AbortController();
    this.stopReferenceClips = () => stop.abort();
    void ensureReferenceClips(this.config.supportDir, {
      signal: stop.signal,
      log: (detail) => logger.warn("voice reference clips", { detail }),
    })
      .then((engines) => {
        if (engines.length > 0 && !stop.signal.aborted) this.prepareVoice();
      })
      .catch(() => undefined);
  }
  private stopReferenceClips: () => void = () => undefined;

  /** Phones and the cloud learn of a readiness change; progress alone at most every 2 s, the last one never lost. */
  private nudgeReadiness(progressOnly: boolean): void {
    const send = () => {
      this.readinessNudgedAt = Date.now();
      if (this.readinessNudge) clearTimeout(this.readinessNudge);
      this.readinessNudge = null;
      this.deps.changed();
    };
    if (!progressOnly) return send();
    const wait = 2_000 - (Date.now() - this.readinessNudgedAt);
    if (wait <= 0) return send();
    if (!this.readinessNudge) {
      this.readinessNudge = setTimeout(send, wait);
      this.readinessNudge.unref?.();
    }
  }

  /** Phone calls are on: the owner's switch, else on whenever this Mac is set up for calls. */
  private voiceEnabled(): boolean {
    const { voice, voiceRelay } = this.config;
    return this.voiceSettings.enabled(Boolean(voiceRelay || voice));
  }

  /** After the switch changes: the call-in inbox stops answering when off, and starts again when on. */
  private syncMemoInbox(): void {
    if (!this.memoInbox) return;
    if (this.voiceEnabled()) this.startMemoInbox();
    else this.stopMemoInbox();
  }

  /** Whether voice is set up and who it rings: what `GET /control/voice` carries. */
  private voiceView() {
    const { voice, voiceRelay } = this.config;
    const mode = voiceRelay && this.cloud ? "gateway" : voice ? "direct" : "off";
    return {
      mode,
      callee: this.voiceSettings.settings.callee,
      defaultCallee: voice?.callee ?? null,
      pin: this.pin.voicePinState(),
      ...this.pin.voicePolicyView(),
      pause: this.voiceSettings.pause(),
      // The owner's on/off switch: on by default where calls are set up, off where they are not (setup is kept either way).
      enabled: this.voiceEnabled(),
      persona: {
        ...(this.voiceSettings.settings.persona ?? DEFAULT_PERSONA),
        // A custom character's waiting lines are written by `claude -p` (voice/fillers.ts), so a UI can say so.
        customLinesByClaude: true,
      },
      offerWaitingChat: this.voiceSettings.offerWaitingChat(),
      menusByVoice: this.voiceSettings.menusByVoice(),
      // When a question rings the phone: every key present, the defaults where the owner changed nothing.
      hold: this.voiceSettings.hold(),
      // The model a chat started from a call uses (null: the workspace's usual one) and the presets to pick from.
      newChatModel: this.voiceSettings.settings.newChatModel ?? null,
      chatModels: this.callChatModels(),
      favorites: this.voiceFavorites.list(),
      workspaces: this.fleetViews.voiceWorkspaces(),
      // The realistic voice this Mac makes for calls (`squeakd voice-tts-setup` installs it).
      natural: { ...naturalView(this.naturalSettings, this.config.supportDir), ...this.readinessView() },
      ...(mode === "gateway" ? { gateway: this.gateway.gatewayView() } : {}),
      // Absent until a test has been asked for.
      ...(this.voiceTest ? { lastTest: this.voiceTest } : {}),
      // Which setup steps are done and whether calls are ready (05.25); the Mac words and draws them.
      setup: this.setupView(mode),
    };
  }

  private setupView(mode: "gateway" | "direct" | "off") {
    let gateway: SetupFacts["gateway"] = null;
    if (mode !== "direct") {
      try {
        const g = this.gateway.gatewayView();
        gateway = { state: g.state, updateAvailable: g.updateAvailable };
      } catch {
        gateway = null;
      }
    }
    const natural = naturalView(this.naturalSettings, this.config.supportDir);
    return setupReadiness({
      mode,
      gateway,
      callee: this.voiceSettings.settings.callee ?? null,
      defaultCallee: this.config.voice?.callee ?? null,
      pin: this.pin.voicePinState(),
      naturalInstalled: typeof natural.installed === "boolean" ? natural.installed : null,
      ...(this.voiceTest ? { lastTestStatus: this.voiceTest.status } : {}),
    });
  }

  private readinessView(): { readiness?: NonNullable<VoiceReadinessTracker["state"]> } {
    const readiness = this.voiceReadiness.state;
    return readiness ? { readiness } : {};
  }

  /**
   * A test call from an app: rings with a made-up question and answers at once; the outcome lands in `lastTest`
   * (the phone and Mac app read it from the view). It touches no chat, and one at a time, 15 s apart.
   */
  private testVoiceCall(): { ok: true } | { ok: false; reason: string } {
    const line = this.voiceLine;
    if (!line) return { ok: false, reason: "Phone calls are not set up on this Mac." };
    if (!this.voiceEnabled()) return { ok: false, reason: "Phone calls are off. Add them in Extensions first." };
    if (this.voiceTest?.status === "ringing") return { ok: false, reason: "A test call is already ringing." };
    if (this.voiceTest && Date.now() - this.voiceTest.at < 15_000) {
      return { ok: false, reason: "Wait a few seconds before another test call." };
    }
    const placedAt = Date.now();
    this.voiceTest = { at: placedAt, status: "ringing" };
    this.deps.changed();
    const history = this.gateway.callHistoryStore();
    const writeDown = (outcome: "answered" | "unanswered" | "failed", extra: { letter?: string; failure?: string }) =>
      history.record({ at: placedAt, kind: "test", outcome, durationMs: Date.now() - placedAt, ...extra });
    void line
      .call(TEST_SCRIPT, true)
      .then((result) => {
        if (result.status === "failed") writeDown("failed", { failure: result.reason });
        else if (result.status === "unanswered") writeDown("unanswered", {});
        else writeDown("answered", result.letter ? { letter: result.letter } : {});
        this.voiceTest =
          result.status === "failed"
            ? { at: Date.now(), status: "failed", reason: result.reason }
            : result.status === "unanswered"
              ? { at: Date.now(), status: "unanswered" }
              : {
                  at: Date.now(),
                  status: "answered",
                  ...(result.letter ? { letter: result.letter } : {}),
                  ...(result.quality ? { quality: result.quality } : {}),
                };
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        writeDown("failed", { failure: reason });
        this.voiceTest = { at: Date.now(), status: "failed", reason };
      })
      .finally(() => this.deps.changed());
    return { ok: true };
  }

  /** The callee setting only (the phone's signed command, which handles pin actions itself). */
  private applyVoiceSettings(request: unknown) {
    // The realistic voice and the quick workspaces end in the same stores as the Mac app's route.
    const phone = applyPhoneVoiceChange(request, {
      natural: {
        installed: () => ENGINE_IDS.some((id) => naturalInstalled(naturalPaths(this.config.supportDir, id))),
        apply: (natural) => this.applyNatural(natural),
      },
      favorites: this.voiceFavorites,
      knownWorkspaces: () => new Set(this.fleetViews.voiceWorkspaces().map((w) => w.key)),
      currentFavorites: () => this.voiceFavorites.list(),
    });
    if (phone) {
      if (phone.ok && typeof request === "object" && request !== null && "favorites" in request) {
        void this.memoInbox?.publish().catch(() => undefined);
      }
      return phone.ok ? { ok: true as const, state: this.voiceView() } : phone;
    }
    const wasEnabled = this.voiceEnabled();
    const outcome = this.voiceSettings.apply(request);
    if (outcome.ok && wasEnabled !== this.voiceEnabled()) this.syncMemoInbox();
    // A persona change decides what the next call in says first: publish the list again so the add-on sees it. A custom
    // one's waiting lines are made in the background (the friendly set stands in until they are), then published again.
    if (outcome.ok) {
      this.voiceFillers.refresh(this.voiceSettings.settings.persona);
      void this.memoInbox?.publish().catch(() => undefined);
    }
    return outcome.ok ? { ok: true as const, state: this.voiceView() } : outcome;
  }

  private applyVoice(request: unknown) {
    // `{ test: true }`: a test call, the same function as the phone's signed `test` command.
    if (
      typeof request === "object" &&
      request !== null &&
      !Array.isArray(request) &&
      Object.keys(request).join(",") === "test" &&
      (request as { test: unknown }).test === true
    ) {
      const outcome = this.testVoiceCall();
      return Promise.resolve(outcome.ok ? { ok: true as const, state: this.voiceView() } : outcome);
    }
    // `{ pin: PinAction }`: the pin controls (the Mac app does Touch ID before a reset). Nothing else rides along.
    if (typeof request === "object" && request !== null && !Array.isArray(request) && "pin" in request) {
      const keys = Object.keys(request);
      const action = keys.length === 1 ? parsePinAction((request as { pin: unknown }).pin) : null;
      if (!action) return Promise.resolve({ ok: false as const, reason: "A pin is 4 to 12 digits." });
      return this.pin
        .runPinAction(action)
        .then((outcome) => (outcome.ok ? { ok: true as const, state: this.voiceView() } : outcome));
    }
    if (typeof request === "object" && request !== null && !Array.isArray(request) && "natural" in request) {
      const keys = Object.keys(request);
      const natural = keys.length === 1 ? (request as { natural: unknown }).natural : null;
      const outcome = this.applyNatural(natural);
      return Promise.resolve(outcome.ok ? { ok: true as const, state: this.voiceView() } : outcome);
    }
    if (typeof request === "object" && request !== null && !Array.isArray(request) && "favorites" in request) {
      const outcome = this.voiceFavorites.apply(request);
      if (outcome.ok) void this.memoInbox?.publish().catch(() => undefined);
      return Promise.resolve(outcome.ok ? { ok: true as const, state: this.voiceView() } : outcome);
    }
    const wasEnabled = this.voiceEnabled();
    const outcome = this.voiceSettings.apply(request);
    if (outcome.ok && wasEnabled !== this.voiceEnabled()) this.syncMemoInbox();
    // Who may call in is the same setting: tell the gateway now.
    if (outcome.ok) {
      this.voiceFillers.refresh(this.voiceSettings.settings.persona);
      void this.memoInbox?.publish().catch(() => undefined);
    }
    return outcome.ok ? { ok: true as const, state: this.voiceView() } : outcome;
  }

  /**
   * Voice goes through the Home Assistant gateway when the relay is set up (any network), else the Mac
   * places the call itself (needs a route to the PBX). A bad setting was already turned into "off" by the config.
   */
  private createVoice(): VoiceChannel | null {
    const { voice, voiceRelay } = this.config;
    const base = {
      monitor: this.monitor,
      replier: this.router,
      note: (text: string) => this.deps.announce(text),
      history: this.gateway.callHistoryStore(),
      trace: (kind: "step" | "said" | "warn" | "key", text: string, extra?: { ms?: number; label?: string }) =>
        this.gateway.traceMac(kind, text, extra),
      paused: () => this.voiceSettings.pause() !== null || !this.voiceEnabled(),
      // A missed call: the one retry, and the question as a text where the notify rules allow it and it has not gone.
      notify: {
        settings: () => this.deps.notifySettings.settings,
        push: (channel: NotifyChannel, text: string) => this.deps.pushToChannel(channel, text),
      },
    };
    if (voiceRelay && this.cloud) {
      // An add-on from 0.11.0 takes the Mac's voice while the phone rings; an older one needs it in the request, so
      // that render is kept short (the ring is silent for as long as it takes).
      const lateClips = (): boolean =>
        gatewaySupports(this.gateway.gatewayStatusReader().peek().version, LATE_CLIPS_GATEWAY);
      const line = relayLineFor(
        this.cloud,
        voiceRelay,
        this.voiceSettings,
        async (script, _answerable, onClip) => {
          // Whether the add-on asks for a pin decides which of the dialog's words are worth recording.
          const pin = this.pin.voicePinState();
          const began = Date.now();
          const clips = await renderCallClips(
            this.naturalVoice,
            script,
            pin === "set" ? "ask" : pin === "unknown" ? "both" : "none",
            onClip ? CLIPS_BUDGET_MS : OLD_GATEWAY_CLIPS_BUDGET_MS,
            Date.now,
            onClip,
          );
          const took = Date.now() - began;
          this.gateway.traceMac("step", `Rendered ${clips?.length ?? 0} voice clips in ${(took / 1000).toFixed(1)} s`, {
            ms: took,
          });
          return clips;
        },
        {
          lateClips,
          trace: (text) => this.gateway.traceMac("step", text),
          // A call out names the chat that asked, so 9 (a message) and 0 (its status) work on it.
          registerFollowUp: (callId, follow) => this.memoInbox?.registerCall(callId, follow.target, follow.label),
        },
      );
      this.voiceLine = line;
      this.voiceRelayLine = line;
      // Ask the add-on where the pin stands; the view says "unknown" until it answers.
      void this.pin.refreshVoicePin();
      return new VoiceChannel({
        ...base,
        line,
        canTakeKeys: true,
        idleSeconds: () => readIdleSeconds(),
        followUp: () =>
          this.memoInbox !== null &&
          gatewaySupports(this.gateway.gatewayStatusReader().peek().version, FOLLOW_UP_GATEWAY),
        policy: new CallPolicy({ minGapMs: DEFAULT_MIN_GAP_MIN_MS, quiet: voiceRelay.quiet }),
        terse: () => isTerse(this.voiceSettings.settings.persona),
        hold: () => this.voiceSettings.hold(),
        callbacks: this.voiceCallbacks,
      });
    }
    if (voiceRelay) {
      logger.warn("voice relay needs SQUEAK_REMOTE_DATABASE_URL; voice is off");
    }
    if (!voice) {
      return null;
    }
    if (!voice.callee && !this.voiceSettings.settings.callee) {
      logger.warn("voice needs SQUEAK_VOICE_CALLEE or an extension in Settings; voice is off");
      return null;
    }
    this.voiceSpeaker = new NaturalSpeaker(this.naturalVoice, new MacSpeaker(voice.speechVoice));
    const pins = new PinKeeper(voice.pin, path.join(this.config.supportDir, "voice-pin.json"));
    this.voicePins = pins;
    const direct = new DirectLine(
      new BaresipLine(voice.line, this.voiceSpeaker),
      () => this.voiceSettings.settings.callee ?? voice.callee ?? "",
      () => pins.current(),
      () => pins.requiresPin(),
    );
    this.voiceLine = direct;
    return new VoiceChannel({
      ...base,
      line: direct,
      canTakeKeys: () => pins.answerable(),
      hold: () => this.voiceSettings.hold(),
      policy: new CallPolicy({ minGapMs: DEFAULT_MIN_GAP_MIN_MS, quiet: voice.quiet }),
    });
  }
}
