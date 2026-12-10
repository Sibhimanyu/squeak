import { describe, expect, it } from "vitest";

import { check } from "./room-voice.js";
import type { RoomCard } from "../shared/pond-documents.js";

describe("check(card): a Room card, field by field (17.1)", () => {
  const good: RoomCard = {
    headline: "Greenroom 1.11.0 is out",
    status: "Ready to try",
    points: ["Full-screen editor", "Separate voices, and chat with each take", "Recordings survive a crash"],
    forYou: "Update from the app, or download from the website.",
    details: "A longer write-up for people who want it.",
  };
  const why = (card: RoomCard): string => {
    const v = check(card);
    return v.ok ? "" : v.rewrite;
  };

  it("passes the spec's example and a bare card", () => {
    expect(check(good)).toEqual({ ok: true });
    expect(check({ headline: "Done", status: "Done", points: [] })).toEqual({ ok: true });
  });

  it("refuses a paragraph in the headline or a point", () => {
    const prose = "Greenroom 1.11.0 is out. It brings the new editor and separate voices.";
    expect(why({ ...good, headline: prose })).toMatch(/^the headline: it reads as a paragraph/);
    expect(why({ ...good, points: ["Fine", prose] })).toMatch(/^point 2: it reads as a paragraph/);
  });

  it("runs the technical-shape check on every field, details included", () => {
    expect(why({ ...good, headline: "Merged 831a4d9" })).toMatch(/^the headline: it has a commit code/);
    expect(why({ ...good, points: ["Fine", "Edited CameraLook.swift"] })).toMatch(/^point 2: it names a file/);
    expect(why({ ...good, forYou: "Rebase your branch" })).toMatch(/^the For you line: it says "rebase"/);
    expect(why({ ...good, details: "1,859 tests pass" })).toMatch(/^the details: it counts tests/);
  });
});

// The two real posts a Duck made in the owner's Room, and a plain rewrite of each.
const POST_ONE =
  "main moved to 831a4d9 with source-of-truth, small-fixes-mute-zoom-remove and meeting-audio-probe merged in; 1,859 tests pass. In CoordinatorController, the meeting-setup rewrite replaced resetPresenceBubbleToLayoutDefault with noteSetupMoment, and the R49.13 video flags now clear there. If your branch touches that code, rebase onto origin/main. Nothing has been released or tried in a live meeting yet.";
const POST_TWO =
  "main is now at a5027cf with two refactors that shouldn't change behaviour. CameraLook (App/Stage/CameraLook.swift) is now the one owner of background, picture, removal and mirror. 1,890 tests pass.";
const PLAIN_ONE =
  "The shared version now has the new meeting setup, the audio check and the small fixes (mute, zoom, remove). It is not released and nobody has tried it in a live meeting yet. If you were changing the meeting setup, tell me and I will help you catch up.";
const PLAIN_TWO =
  "I tidied up how the camera look is handled (background, picture, removal and mirror) so it lives in one place. It should work exactly as before, and everything we check automatically still passes.";

describe("RoomVoice.check", () => {
  it("refuses the two real posts, with a reason", () => {
    for (const post of [POST_ONE, POST_TWO]) {
      const v = check(post);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.rewrite.length).toBeGreaterThan(5);
    }
  });

  it("passes their plain rewrites", () => {
    expect(check(PLAIN_ONE)).toEqual({ ok: true });
    expect(check(PLAIN_TWO)).toEqual({ ok: true });
  });

  it("never refuses ordinary plain sentences", () => {
    const fine = [
      "Zoom setup is ready to try; open the meeting and tell me what you see.",
      "Version 1.10.8 of the app is out, with the new login screen.",
      "The release note for 1.10.8 is ready for you to read.",
      "I found 3 problems with the 12 pictures you sent, and fixed 2 of them.",
      "We have 24/7 cover and yes/no answers are fine.",
      "Please check it on your iPhone, your iPad and your Mac (macOS 15).",
      "It works with YouTube, GitHub, LinkedIn, WhatsApp and PowerPoint files.",
      "Node.js and Next.js are what the site is made with.",
      "The live stream and the video stream both play now.",
      "This is state-of-the-art, up-to-date and easy-to-use.",
      "Ask JoAnn or McDonald or DeShawn to try it. Order 4821 has shipped.",
      "See https://example.com/docs/guide.html or write to me@example.com.",
      "I ran the checks twice and they all passed, so it is ready to try.",
      "The meeting is at 3:30 and the budget is $1,859.",
      "Does the deadline (July 4) still work? Tell me what you need.",
      "It cost 1859 dollars, which was 4% less than the quote.",
    ];
    for (const t of fine) expect(check(t), t).toEqual({ ok: true });
  });
});

describe("startedLine (16.3)", () => {
  it("words a Duck starting a Duck, and a chat with no Duck name yet", async () => {
    const { startedLine } = await import("./room-voice.js");
    expect(startedLine("Upma", "Kiwi", "Check the tests.")).toBe("Upma started Kiwi to check the tests");
    expect(startedLine("Upma", undefined, "Fix API docs")).toBe("Upma started a new chat to fix API docs");
  });
});
