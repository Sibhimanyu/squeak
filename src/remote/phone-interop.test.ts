import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import type { QueueAction, ReplyOptions } from "../fleet/reply-types.js";
import type { FleetSession } from "../fleet/types.js";
import { ChatPresetsStore } from "../fleet/chat-presets.js";
import { ChannelsSetup } from "../squeak/channels-setup.js";
import { TelegramStatus } from "../squeak/telegram-status.js";
import { RemoteBridge, type RemoteConfig } from "./remote-bridge.js";

/**
 * A reply built and signed by the iPhone's own code (ios/SqueakCore,
 * `swift run squeak-fixtures`), fed to the Mac's real verifier. If the two
 * sides ever drift — encoding, signature format, field names — this fails.
 */
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "swift-command.json"), "utf8")) as {
  madeAt: number;
  key: string;
  channelId: string;
  deviceId: string;
  publicKey: string;
  commandId: string;
  command: { box: string; sig: string; device: string };
  steerCommandId: string;
  steerCommand: { box: string; sig: string; device: string };
  startCommandId: string;
  startCommand: { box: string; sig: string; device: string };
  splitStartCommandId: string;
  splitStartCommand: { box: string; sig: string; device: string };
  answerCommandId: string;
  answerCommand: { box: string; sig: string; device: string };
  queuedCommandId: string;
  queuedCommand: { box: string; sig: string; device: string };
  promoteCommandId: string;
  promoteCommand: { box: string; sig: string; device: string };
  stopCommandId: string;
  stopCommand: { box: string; sig: string; device: string };
  prCommandId: string;
  prCommand: { box: string; sig: string; device: string };
  setupCommandId: string;
  setupCommand: { box: string; sig: string; device: string };
  archiveCommandId: string;
  archiveCommand: { box: string; sig: string; device: string };
  unarchiveCommandId: string;
  unarchiveCommand: { box: string; sig: string; device: string };
  diffCommandId: string;
  diffCommand: { box: string; sig: string; device: string };
  workCommandId: string;
  workCommand: { box: string; sig: string; device: string };
  imageCommandId: string;
  imageCommand: { box: string; sig: string; device: string };
  hotspotCommandId: string;
  hotspotCommand: { box: string; sig: string; device: string };
  claudeAccountCommandId: string;
  claudeAccountCommand: { box: string; sig: string; device: string };
  nativeAllowCommandId: string;
  nativeAllowCommand: { box: string; sig: string; device: string };
  nativeAnswerCommandId: string;
  nativeAnswerCommand: { box: string; sig: string; device: string };
  pondHideCommandId: string;
  pondHideCommand: { box: string; sig: string; device: string };
  pondOrderCommandId: string;
  pondOrderCommand: { box: string; sig: string; device: string };
  pondLeaveCommandId: string;
  pondLeaveCommand: { box: string; sig: string; device: string };
  pondRoomPostCommandId: string;
  pondRoomPostCommand: { box: string; sig: string; device: string };
  pondRoomTaskCommandId: string;
  pondRoomTaskCommand: { box: string; sig: string; device: string };
  pondRoomDropCommandId: string;
  pondRoomDropCommand: { box: string; sig: string; device: string };
  pondNewestCommandId: string;
  pondNewestCommand: { box: string; sig: string; device: string };
  pondDuckPlaceCommandId: string;
  pondDuckPlaceCommand: { box: string; sig: string; device: string };
  nativeStartCommandId: string;
  nativeStartCommand: { box: string; sig: string; device: string };
  lidActionsCommandId: string;
  lidActionsCommand: { box: string; sig: string; device: string };
  voiceNaturalCommandId: string;
  voiceNaturalCommand: { box: string; sig: string; device: string };
  voiceSampleCommandId: string;
  voiceSampleCommand: { box: string; sig: string; device: string };
  voiceFavoritesCommandId: string;
  voiceFavoritesCommand: { box: string; sig: string; device: string };
  voicePauseCommandId: string;
  voicePauseCommand: { box: string; sig: string; device: string };
  voicePinPolicyCommandId: string;
  voicePinPolicyCommand: { box: string; sig: string; device: string };
  controlsCommandId: string;
  controlsCommand: { box: string; sig: string; device: string };
  tabCommandId: string;
  tabCommand: { box: string; sig: string; device: string };
  statsCommandId: string;
  statsCommand: { box: string; sig: string; device: string };
  presetsSetupCommandId: string;
  presetsSetupCommand: { box: string; sig: string; device: string };
  presetsNameCommandId: string;
  presetsNameCommand: { box: string; sig: string; device: string };
  presetsResetCommandId: string;
  presetsResetCommand: { box: string; sig: string; device: string };
  telegramTokenCommandId: string;
  telegramTokenCommand: { box: string; sig: string; device: string };
  telegramOffCommandId: string;
  telegramOffCommand: { box: string; sig: string; device: string };
  telegramStartLinkCommandId: string;
  telegramStartLinkCommand: { box: string; sig: string; device: string };
  telegramStopLinkCommandId: string;
  telegramStopLinkCommand: { box: string; sig: string; device: string };
  telegramLinkCommandId: string;
  telegramLinkCommand: { box: string; sig: string; device: string };
  telegramUnlinkCommandId: string;
  telegramUnlinkCommand: { box: string; sig: string; device: string };
  telegramTestCommandId: string;
  telegramTestCommand: { box: string; sig: string; device: string };
  cliqWebhookCommandId: string;
  cliqWebhookCommand: { box: string; sig: string; device: string };
  cliqRemoveWebhookCommandId: string;
  cliqRemoveWebhookCommand: { box: string; sig: string; device: string };
  cliqOwnerCommandId: string;
  cliqOwnerCommand: { box: string; sig: string; device: string };
  cliqOwnerClearedCommandId: string;
  cliqOwnerClearedCommand: { box: string; sig: string; device: string };
};

const QUEUED_ID = "0f4c8a52-3c1e-4b9e-9a57-6f0e2d1c7b31";

function bridge(turn: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-interop-"));
  const configPath = path.join(dir, "remote.json");
  const config: RemoteConfig = {
    projectId: "squeak-test",
    channelId: fixture.channelId,
    key: fixture.key,
    devices: [{ id: fixture.deviceId, name: "iPhone", publicKey: fixture.publicKey, pairedAt: "2026-09-25T00:00:00Z" }],
  };
  fs.writeFileSync(configPath, JSON.stringify(config));
  const sends: Array<[string, string, string | undefined]> = [];
  const sent: Array<ReplyOptions | undefined> = [];
  const queueActions: Array<[string, string, QueueAction]> = [];
  const stops: string[] = [];
  const archives: Array<[string, boolean]> = [];
  const setups: unknown[][] = [];
  const hotspotRequests: unknown[] = [];
  const claudeAccountRequests: unknown[] = [];
  const awakeRequests: unknown[] = [];
  const controlChanges: unknown[] = [];
  const voiceApplied: unknown[] = [];
  const voicePreviews: string[] = [];
  const pinActions: unknown[] = [];
  const statsRanges: unknown[] = [];
  const starts: Array<{ workspaceId: string; agent: string; text: string; split?: unknown }> = [];
  const answers: Array<[string, unknown]> = [];
  const written: string[] = [];
  const pictures: Array<[string, string]> = [];
  const presets = new ChatPresetsStore(path.join(dir, "chat-presets.json"));
  // The real Telegram/Cliq writer, over a temp .env: a token or webhook the phone signed lands there and nowhere else.
  const envPath = path.join(dir, ".env");
  fs.writeFileSync(envPath, "OTHER=1\n");
  const telegramSent: string[] = [];
  const telegramStatus = new TelegramStatus({
    sender: {
      sendMessage: async (chatId) => {
        telegramSent.push(String(chatId));
      },
    },
    allowedChatIds: new Set([987654321, 5]),
  });
  const channels = new ChannelsSetup({
    envPath,
    namesPath: path.join(dir, "telegram-chats.json"),
    status: telegramStatus,
    live: () => ({ cliqOneWay: false, cliqTwoWay: false }),
    restart: () => {},
    restartDelayMs: 60_000,
  });
  const nativeResponds: Array<[string, unknown]> = [];
  const hostDown = { value: false };
  const nativeStarts: unknown[] = [];
  const pondCalls: unknown[] = [];
  const remote = new RemoteBridge({
    // Squeak's own chats: two open requests (a tool, and a question), a project with one workspace.
    native: {
      detail: () => null,
      projects: () => [
        {
          id: "p1",
          name: "farm",
          rootPath: "/repo/farm",
          workspaces: [{ id: "w1", name: "arm", branch: "arm" }],
          paths: new Map([["w1", "/ws/farm/arm"]]),
        },
      ],
      models: () => [{ agent: "claude", id: "opus-5-5-1m", label: "Opus 5.5 · 1M", levels: ["high"], favorite: true }],
      allowBypass: () => false,
      ponds: async () =>
        hostDown.value
          ? null
          : [
              // The signed fixtures still name a pond "p-shop" (hide) and project keys (order); every id is a pond id now.
              { id: "p-shop", name: "Shop", shared: false, members: [] },
              { id: "proj-shop", name: "Shop", shared: false, members: [], projectId: "proj-shop" },
              { id: "proj-docs", name: "Docs", shared: false, members: [], projectId: "proj-docs" },
              {
                id: "p-theirs",
                pondId: "p-theirs",
                kind: "joined",
                name: "Theirs",
                shared: true,
                members: [],
                access: "remote",
              },
            ],
      setPondHidden: async (key: string, hidden: boolean) => void pondCalls.push(["hide", key, hidden]),
      setPondOrder: async (change: unknown) => void pondCalls.push(["order", change]),
      leavePond: async (id: string) => void pondCalls.push(["leave", id]),
      roomPost: async (pond: { id: string }, text: string) => {
        pondCalls.push(["room-post", pond.id, text]);
        return {};
      },
      roomMakeTask: async (pond: { id: string }, messageId: string) =>
        void pondCalls.push(["room-task", pond.id, messageId]),
      roomDropTask: async (pond: { id: string }, taskId: string) => void pondCalls.push(["room-drop", pond.id, taskId]),
      placeDuck: async (duckId: string, place: unknown, message?: string) => {
        pondCalls.push(["place", duckId, place, message]);
        return { sessionId: "n9" };
      },
      currentRequest: async (sessionId: string) =>
        sessionId === "n1"
          ? { id: "r1", kind: "tool", payload: {} }
          : {
              id: "r2",
              kind: "question",
              payload: {
                input: { questions: [{ question: "Which?", options: [{ label: "Red" }, { label: "Blue" }] }] },
              },
            },
      respond: async (requestId: string, body: unknown) => {
        nativeResponds.push([requestId, body]);
      },
      start: async (spec: unknown) => {
        nativeStarts.push(spec);
        return { id: "n9" };
      },
    },
    presets: {
      state: () => presets.snapshot(),
      apply: (request) => {
        const outcome = presets.apply(request);
        return outcome.ok ? { ok: true as const, state: outcome.doc } : outcome;
      },
    },
    channelsSetup: {
      state: () => channels.state(),
      telegram: (change) => channels.telegram(change),
      cliq: (change) => channels.cliq(change),
    },
    configPath,
    projectId: "squeak-test",
    // A streaming store, as the Realtime Database is: films go only that way.
    store: {
      get: async () => null,
      set: async (doc: string) => {
        written.push(doc);
      },
      list: async () => [],
      delete: async () => {},
      watch: () => () => {},
    },
    replier: {
      // The chat's latest answer, which names the image the phone asks for.
      lastTurnText: () => "![Shot](/w/.context/shot.png)",
      lastTurnId: () => turn,
      send: async (sessionId, text, _onFailed, options) => {
        sends.push([sessionId, text, options?.mode]);
        sent.push(options);
        return { status: "started", via: "conductor", delivery: options?.mode === "steer" ? "steered" : "sent" };
      },
      workBetween: (_sessionId, messageId) =>
        messageId === "42" ? { steps: [{ kind: "tool", text: "Read a.ts" }], more: 0 } : null,
      queue: async () => [{ id: QUEUED_ID, text: "Then add tests", mode: "queue", position: 0 }],
      queueAction: async (sessionId, messageId, action) => {
        queueActions.push([sessionId, messageId, action]);
        return { ok: true };
      },
      stopTurn: async (sessionId) => {
        stops.push(sessionId);
        return { ok: true };
      },
      setSetup: async (sessionId, setup) => {
        setups.push([sessionId, setup]);
        return { ok: true };
      },
    },
    voice: {
      state: () => ({
        mode: "gateway",
        natural: { installed: true, voices: [{ id: "af_heart" }, { id: "am_adam" }] },
      }),
      preview: async (voice: string) => {
        voicePreviews.push(voice);
        return Buffer.from("RIFFwav");
      },
      apply: (change: unknown) => {
        voiceApplied.push(change);
        return { ok: true as const, state: {} };
      },
      test: () => ({ ok: true as const }),
      changePin: async () => ({ ok: true as const }),
      pinAction: async (action) => {
        pinActions.push(action);
        return { ok: true as const };
      },
    },
    image: async (source, cwd) => {
      pictures.push([source, cwd]);
      return { ok: true, image: { mime: "image/jpeg", data: "AAAA" } };
    },
    stats: async (range: unknown, agent?: unknown) => {
      statsRanges.push([range, agent]);
      return { range } as never;
    },
    controls: {
      state: () => ({
        volume: 40,
        muted: false,
        brightness: null,
        screenAwake: false,
        fans: { mode: "auto" as const, choice: "auto" as const, available: true, rpm: [] },
      }),
      apply: async (change: unknown) => {
        controlChanges.push(change);
        return {
          ok: true as const,
          state: {
            volume: 40,
            muted: false,
            brightness: null,
            screenAwake: false,
            fans: { mode: "60" as const, choice: "60" as const, available: true, rpm: [] },
          },
        };
      },
    },
    hotspot: {
      state: () => ({ configured: true, ssid: "Sibhi's iPhone", enabled: true, onHotspot: false, last: null }),
      apply: async (request: unknown) => {
        hotspotRequests.push(request);
        return {
          ok: true,
          state: { configured: true, ssid: "Sibhi's iPhone", enabled: true, onHotspot: false, last: null },
        };
      },
    },
    claudeAccounts: {
      state: () => ({
        available: true,
        current: "work",
        accounts: [
          { name: "home", email: "h@x.com", plan: "claude_max" },
          { name: "work", email: "w@x.com", plan: "claude_team" },
        ],
      }),
      apply: async (request: unknown) => {
        claudeAccountRequests.push(request);
        return { ok: true as const, current: "home" };
      },
    },
    awake: {
      state: () => null,
      lidActions: () => ({ displayOff: true, mute: true, lowPower: true, freezeApps: false }),
      apply: (request: unknown) => {
        awakeRequests.push(request);
        return { ok: true as const, state: null };
      },
    },
    archiver: {
      archive: async (key: string, archived: boolean) => (archives.push([key, archived]), { ok: true as const }),
    },
    diff: {
      readSummary: async () => ({
        baseRef: null,
        files: [{ path: "a.ts", insertions: 1, deletions: 0, binary: false, untracked: false }],
        insertions: 1,
        deletions: 0,
        truncated: false,
      }),
      readFilePatch: async () => "+b",
    },
    // The chat the phone's commands name, as the Mac's own snapshot shows it.
    snapshot: () =>
      ({
        sessions: [
          {
            key: "squeak-native:dk1",
            origin: "squeak",
            sourceId: "dk1",
            agent: "claude",
            state: "finished",
            projectId: "proj-shop",
            duckId: "duck-1",
            cwd: "/repo/shop/ws/cart",
            branch: "cart",
          } as FleetSession,
        ],
        active: [
          { key: "squeak-native:n1", origin: "squeak", sourceId: "n1", agent: "claude", state: "awaiting_approval" },
          { key: "squeak-native:n2", origin: "squeak", sourceId: "n2", agent: "claude", state: "awaiting_input" },
          {
            key: "claude-transcript:s1",
            agent: "claude",
            state: "finished",
            hostSessionId: "s1",
            hostWorkspaceId: "w1",
            cwd: "/w",
            baseRef: null,
          } as FleetSession,
        ],
      }) as unknown as FleetSnapshot,
    newChat: {
      workspaces: () => [
        { id: "w1", repoName: "farm", branch: "arm", lastActivityAt: "", defaultAgent: "claude" as const },
      ],
      models: () => [
        {
          agent: "claude" as const,
          id: "opus-5-5-1m",
          label: "Opus 5.5 · 1M",
          levels: ["low", "high"],
          favorite: true,
        },
      ],
      start: async (args) => {
        starts.push(args);
        return { ok: true, sessionId: "new-1" };
      },
    },
    // Records what the phone's answer asks for; delivery itself is answer-command's business.
    answerer: {
      answer: async (sessionId: string, input: unknown) => {
        answers.push([sessionId, input]);
        return { status: "answered", via: "stopped-and-sent" } as const;
      },
    } as never,
    // As of when the phone made it, so the fixture never expires.
    now: () => fixture.madeAt + 1_000,
  });
  return {
    remote,
    config,
    sends,
    sent,
    starts,
    queueActions,
    answers,
    stops,
    archives,
    setups,
    hotspotRequests,
    nativeResponds,
    hostDown,
    nativeStarts,
    pondCalls,
    refreshPonds: () => (remote as unknown as { refreshPonds(): Promise<void> }).refreshPonds(),
    claudeAccountRequests,
    awakeRequests,
    voiceApplied,
    voicePreviews,
    pinActions,
    controlChanges,
    statsRanges,
    pictures,
    written,
    presets,
    channels,
    envPath,
    telegramStatus,
    telegramSent,
  };
}

describe("a reply made on the iPhone", () => {
  it("is accepted by the Mac and sent exactly as typed", async () => {
    const { remote, config, sends } = bridge("turn-1");
    const verdict = await remote.handleCommand(config, fixture.commandId, fixture.command);
    expect(verdict.result).toMatchObject({ status: "sent" });
    expect(sends).toEqual([["s1", "B", "steer"]]);
  });

  it("carries a signed steer mode through to the replier and reports the delivery", async () => {
    const { remote, config, sends } = bridge("turn-1");
    const verdict = await remote.handleCommand(config, fixture.steerCommandId, fixture.steerCommand);
    expect(verdict.result).toMatchObject({ status: "sent", delivery: "steered" });
    expect(sends).toEqual([["s1", "Use the timer instead", "steer"]]);
  });

  it("delivers an answer the phone signed, picks and its own words as typed", async () => {
    const { remote, config, answers } = bridge("turn-9");
    const verdict = await remote.handleCommand(config, fixture.answerCommandId, fixture.answerCommand);
    expect(verdict.result).toMatchObject({ id: fixture.answerCommandId, status: "answered", via: "stopped-and-sent" });
    expect(answers).toHaveLength(1);
    expect(answers[0]![0]).toBe("s1");
    expect(JSON.stringify(answers[0]![1])).toContain("toolu_fixture");
    expect(JSON.stringify(answers[0]![1])).toContain("Red");
    expect(JSON.stringify(answers[0]![1])).toContain("and a bit of blue");
  });

  it("starts a new chat when the phone signs a start command", async () => {
    const { remote, config, sends, starts } = bridge("turn-9");
    const verdict = await remote.handleCommand(config, fixture.startCommandId, fixture.startCommand);
    expect(verdict.result).toEqual({ id: fixture.startCommandId, status: "sent", sessionId: "new-1" });
    expect(starts).toEqual([{ workspaceId: "w1", agent: "codex", text: "Add a timer" }]);
    expect(sends).toEqual([]);
  });

  it("starts a split chat exactly as the phone signed it", async () => {
    const { remote, config, starts } = bridge("turn-9");
    const verdict = await remote.handleCommand(config, fixture.splitStartCommandId, fixture.splitStartCommand);
    expect(verdict.result).toMatchObject({ status: "sent" });
    expect(starts).toEqual([
      {
        workspaceId: "w1",
        agent: "claude",
        text: "Add a timer",
        split: { code: "sonnet", run: "haiku", planFirst: true },
      },
    ]);
  });

  it("carries the phone's own message id for a queued reply", async () => {
    const { remote, config, sends, sent } = bridge("turn-1");
    const verdict = await remote.handleCommand(config, fixture.queuedCommandId, fixture.queuedCommand);
    expect(verdict.result).toMatchObject({ status: "sent" });
    expect(sends).toEqual([["s1", "Then add tests", "steer"]]);
    expect(sent).toEqual([{ mode: "steer", messageId: QUEUED_ID }]);
  });

  it("steers a queued message in when the phone signs a queue command", async () => {
    const { remote, config, sends, queueActions } = bridge("turn-1");
    const verdict = await remote.handleCommand(config, fixture.promoteCommandId, fixture.promoteCommand);
    expect(verdict.result).toEqual({ id: fixture.promoteCommandId, status: "sent" });
    expect(queueActions).toEqual([["s1", QUEUED_ID, "promote"]]);
    expect(sends).toEqual([]);
  });

  it("stops a working chat when the phone signs a stop for the turn it saw", async () => {
    const { remote, config, sends, stops } = bridge("turn-1");
    const verdict = await remote.handleCommand(config, fixture.stopCommandId, fixture.stopCommand);
    expect(verdict.result).toEqual({ id: fixture.stopCommandId, status: "sent" });
    expect(stops).toEqual(["s1"]);
    expect(sends).toEqual([]);
  });

  it("asks a chat for a PR when the phone signs a workspace createPr request", async () => {
    const { remote, config, sends } = bridge("turn-1");
    (remote as unknown as { deps: { workspaceActions: unknown } }).deps.workspaceActions = {
      repos: () => [],
      archive: async () => ({ ok: true }),
      create: async () => ({ ok: true }),
      prPrompt: (workspaceId: string) => `PR for ${workspaceId}`,
    };
    const verdict = await remote.handleCommand(config, fixture.prCommandId, fixture.prCommand);
    expect(verdict.result).toMatchObject({ id: fixture.prCommandId, status: "sent" });
    expect(sends.map((send) => send.slice(0, 2))).toEqual([["s1", "PR for w1"]]);
  });

  it("changes a chat's model when the phone signs a setup request", async () => {
    const { remote, config, setups } = bridge("turn-1");
    const verdict = await remote.handleCommand(config, fixture.setupCommandId, fixture.setupCommand);
    expect(verdict.result).toEqual({ id: fixture.setupCommandId, status: "sent" });
    expect(setups).toEqual([["s1", { model: "opus-5-5-1m", thinkingLevel: "high", fastMode: false }]]);
  });

  it("posts to a Room, makes a Task and drops one when the phone signs them", async () => {
    const { remote, config, pondCalls, refreshPonds } = bridge("turn-1");
    await refreshPonds();
    const post = await remote.handleCommand(config, fixture.pondRoomPostCommandId, fixture.pondRoomPostCommand);
    expect(post.result).toEqual({ id: fixture.pondRoomPostCommandId, status: "sent" });
    const task = await remote.handleCommand(config, fixture.pondRoomTaskCommandId, fixture.pondRoomTaskCommand);
    expect(task.result).toEqual({ id: fixture.pondRoomTaskCommandId, status: "sent" });
    const drop = await remote.handleCommand(config, fixture.pondRoomDropCommandId, fixture.pondRoomDropCommand);
    expect(drop.result).toEqual({ id: fixture.pondRoomDropCommandId, status: "sent" });
    expect(pondCalls).toEqual([
      ["room-post", "proj-shop", "Make the icons crisp"],
      ["room-task", "proj-shop", "post-1"],
      ["room-drop", "proj-shop", "task:1"],
    ]);
  });

  it("keeps the last good pond directory when the host goes down, so chats do not drop to Other", async () => {
    const { remote, hostDown, refreshPonds } = bridge("turn-1");
    const cache = () =>
      (remote as unknown as { pondsCache: { at: number; value: Array<{ id: string }> | null } }).pondsCache;
    await refreshPonds();
    expect(cache().value?.map((p) => p.id)).toEqual(["p-shop", "proj-shop", "proj-docs", "p-theirs"]);
    hostDown.value = true;
    cache().at = 0;
    await refreshPonds();
    expect(cache().value?.map((p) => p.id)).toEqual(["p-shop", "proj-shop", "proj-docs", "p-theirs"]);
  });

  it("answers and starts Squeak chats when the phone signs native requests", async () => {
    const { remote, config, nativeResponds, nativeStarts } = bridge("turn-1");
    const allow = await remote.handleCommand(config, fixture.nativeAllowCommandId, fixture.nativeAllowCommand);
    expect(allow.result).toEqual({ id: fixture.nativeAllowCommandId, status: "sent" });
    const answer = await remote.handleCommand(config, fixture.nativeAnswerCommandId, fixture.nativeAnswerCommand);
    expect(answer.result).toEqual({ id: fixture.nativeAnswerCommandId, status: "sent" });
    expect(nativeResponds).toEqual([
      ["r1", { decision: "allow", scope: "session" }],
      ["r2", { decision: "allow", answers: { "Which?": "Blue" } }],
    ]);
    const start = await remote.handleCommand(config, fixture.nativeStartCommandId, fixture.nativeStartCommand);
    expect(start.result).toEqual({ id: fixture.nativeStartCommandId, status: "sent", sessionKey: "squeak-native:n9" });
    expect(nativeStarts).toEqual([
      {
        projectId: "p1",
        where: "workspace",
        workspaceId: "w1",
        agent: "claude",
        model: "opus-5-5-1m",
        effort: "high",
        permissionMode: "acceptEdits",
        text: "Add a timer",
        cwd: "/ws/farm/arm",
      },
    ]);
  });

  it("sends an image the chat showed when the phone signs an image request", async () => {
    const { remote, config } = bridge("turn-1");
    const verdict = await remote.handleCommand(config, fixture.imageCommandId, fixture.imageCommand);
    expect(verdict.result).toEqual({
      id: fixture.imageCommandId,
      status: "sent",
      image: { mime: "image/jpeg", data: "AAAA" },
    });
  });

  it("archives a chat when the phone signs an archive, and refuses an unarchive of one not archived", async () => {
    const { remote, config, archives } = bridge("turn-1");
    const done = await remote.handleCommand(config, fixture.archiveCommandId, fixture.archiveCommand);
    expect(done.result).toEqual({ id: fixture.archiveCommandId, status: "sent" });
    expect(archives).toEqual([["claude-transcript:s1", true]]);
    const back = await remote.handleCommand(config, fixture.unarchiveCommandId, fixture.unarchiveCommand);
    expect(back.result).toMatchObject({ status: "refused" });
    expect(archives).toHaveLength(1);
  });

  it("answers the steps behind a Worked row when the phone signs a work request", async () => {
    const { remote, config } = bridge("turn-1");
    const verdict = await remote.handleCommand(config, fixture.workCommandId, fixture.workCommand);
    expect(verdict.result).toEqual({
      id: fixture.workCommandId,
      status: "sent",
      work: { steps: [{ kind: "tool", text: "Read a.ts" }], more: 0 },
    });
  });

  it("is refused once the chat has moved to another turn", async () => {
    const { remote, config, sends } = bridge("turn-2");
    const verdict = await remote.handleCommand(config, fixture.commandId, fixture.command);
    expect(verdict.result).toMatchObject({ status: "refused" });
    expect(sends).toEqual([]);
  });

  it("is ignored if a single byte of it is changed", async () => {
    const { remote, config, sends } = bridge("turn-1");
    const raw = Buffer.from(fixture.command.box, "base64");
    raw[20] = raw[20]! ^ 1;
    await remote.handleCommand(config, fixture.commandId, { ...fixture.command, box: raw.toString("base64") });
    expect(sends).toEqual([]);
  });
});
