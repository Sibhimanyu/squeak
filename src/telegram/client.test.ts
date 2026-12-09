import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AVATAR_FILE, TelegramAvatar } from "./avatar.js";
import { isTransientTelegramError, summarizeTelegramError, TelegramApiError, TelegramClient } from "./client.js";

function telegramErrorResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function telegramSuccessResponse(result: unknown): Response {
  return telegramErrorResponse(200, { ok: true, result });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TelegramClient", () => {
  it("parses getUpdates conflict responses and marks them retryable", async () => {
    const description =
      "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: false, error_code: 409, description }), {
          status: 409,
          headers: {
            "content-type": "application/json",
          },
        }),
      ),
    );

    const client = new TelegramClient("token");

    let thrown: unknown;
    try {
      await client.getUpdates(101, 30);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(TelegramApiError);
    expect(thrown).toMatchObject({
      method: "getUpdates",
      status: 409,
      description,
    });
    expect(isTransientTelegramError(thrown)).toBe(true);
    expect(summarizeTelegramError(thrown)).toEqual({
      code: "409",
      message: description,
    });
  });

  it("retries sendMessage after Telegram rate limits", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        telegramErrorResponse(429, {
          ok: false,
          error_code: 429,
          description: "Too Many Requests",
          parameters: {
            retry_after: 2,
          },
        }),
      )
      .mockResolvedValueOnce(telegramSuccessResponse({ message_id: 42 }));
    vi.stubGlobal("fetch", fetch);

    const client = new TelegramClient("token");
    const messageIdPromise = client.sendMessage(7, "hello");

    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(messageIdPromise).resolves.toBe(42);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("shares the Telegram retry window across write requests", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        telegramErrorResponse(429, {
          ok: false,
          error_code: 429,
          description: "Too Many Requests: retry after 3",
        }),
      )
      .mockResolvedValueOnce(telegramSuccessResponse({ message_id: 99 }))
      .mockResolvedValueOnce(telegramSuccessResponse({ message_id: 99 }));
    vi.stubGlobal("fetch", fetch);

    const client = new TelegramClient("token");
    const firstMessagePromise = client.sendMessage(7, "first");

    await vi.advanceTimersByTimeAsync(0);

    const secondMessagePromise = client.sendMessage(7, "second");

    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(firstMessagePromise).resolves.toBe(99);
    await expect(secondMessagePromise).resolves.toBe(99);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("does not block callback acknowledgements on the write retry window", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        telegramErrorResponse(429, {
          ok: false,
          error_code: 429,
          description: "Too Many Requests: retry after 3",
        }),
      )
      .mockResolvedValueOnce(telegramSuccessResponse(true))
      .mockResolvedValueOnce(telegramSuccessResponse({ message_id: 99 }));
    vi.stubGlobal("fetch", fetch);

    const client = new TelegramClient("token");
    const sendPromise = client.sendMessage(7, "first");

    await vi.advanceTimersByTimeAsync(0);

    const callbackPromise = client.answerCallbackQuery("callback-1");

    await vi.advanceTimersByTimeAsync(0);
    await expect(callbackPromise).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(3_000);
    await expect(sendPromise).resolves.toBe(99);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("ignores expired callback query errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        telegramErrorResponse(400, {
          ok: false,
          error_code: 400,
          description: "Bad Request: query is too old and response timeout expired or query ID is invalid",
        }),
      ),
    );

    const client = new TelegramClient("token");

    await expect(client.answerCallbackQuery("callback-1")).resolves.toBeUndefined();
  });
});

describe("TelegramClient.setMyProfilePhoto", () => {
  it("posts multipart: an InputProfilePhotoStatic JSON part pointing at the attached JPG", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, result: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await new TelegramClient("tok").setMyProfilePhoto(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/setMyProfilePhoto$/);
    expect(init.method).toBe("POST");
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(JSON.parse(form.get("photo") as string)).toEqual({ type: "static", photo: "attach://avatar" });
    const file = form.get("avatar") as File;
    expect(file.type).toBe("image/jpeg");
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    // No hand-set content-type: fetch adds the multipart boundary itself.
    expect(init.headers).toBeUndefined();
  });
});

describe("TelegramAvatar", () => {
  function logo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avatar-"));
    const file = path.join(dir, AVATAR_FILE);
    fs.writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    return file;
  }

  it("sets the photo, then rate-limits for 30 s", async () => {
    const setMyProfilePhoto = vi.fn().mockResolvedValue(undefined);
    let now = 1_000_000;
    const avatar = new TelegramAvatar({ telegram: { setMyProfilePhoto }, logoPath: logo(), now: () => now });
    expect(await avatar.apply({})).toEqual({ ok: true, message: "Done" });
    expect(setMyProfilePhoto).toHaveBeenCalledTimes(1);
    now += 29_000;
    expect(await avatar.apply({ which: "logo" })).toEqual({ ok: false, reason: "Try again in a minute", retry: true });
    expect(setMyProfilePhoto).toHaveBeenCalledTimes(1);
    now += 1_000;
    expect((await avatar.apply({})).ok).toBe(true);
    expect(setMyProfilePhoto).toHaveBeenCalledTimes(2);
  });
});
