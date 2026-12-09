import { describe, expect, it } from "vitest";

import { expectedVersions } from "./handler-contract.js";
import {
  CLIQ_MIRROR_SCOPES,
  cliqHandlerBlocks,
  cliqMirrorHandlerBlocks,
  cliqMirrorHandlerScripts,
} from "./setup.js";

const V = expectedVersions();

const text = (code: string): string => code;

describe("cliqMirrorHandlerBlocks", () => {
  const relay = { projectId: "p", relayId: "r".repeat(43), secret: "k".repeat(64), databaseUrl: null, catalyst: null };
  const catalyst = { ...relay, catalyst: { relayUrl: "https://relay.example/server", cliqKey: "CK" } };
  const mirror = { bot: "squeakbot", connection: "squeakmirror", cliqHost: "cliq.zoho.in" };

  it("checks the signature and the age before it does anything", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(incoming).toContain(`zoho.encryption.hmacsha256("${relay.secret}",box,"hex")`);
    expect(incoming.indexOf("bad signature")).toBeLessThan(incoming.indexOf('if(op == "send")'));
    expect(incoming.indexOf("command too old")).toBeLessThan(incoming.indexOf('if(op == "send")'));
  });

  it("posts Ducks as the bot with a bot map through the REST post; no other path posts or reads messages back", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(incoming).toContain('sendbot.put("name",cmd.get("name"))');
    expect(incoming).not.toContain("postToChannel");
    expect(incoming).not.toContain("needrecent");
    expect(incoming).not.toContain('op == "line"');
    expect(incoming).not.toContain("messages?limit=5");
  });

  it("uses only the probed Deluge forms: plain-variable invokeurl url and parameters, the connection, guarded subString", () => {
    for (const text of Object.values(cliqMirrorHandlerBlocks(catalyst, mirror))) {
      for (const m of text.matchAll(/\burl\s*:(\S+)/g)) expect(m[1]).toMatch(/^\w+$|^"https:\/\/[^"]+"$/);
      for (const m of text.matchAll(/\bparameters\s*:(\S+)/g)) expect(m[1]).toMatch(/^\w+$|^payload\.toString\(\)$/);
      // Every subString follows a length check on the same variable.
      for (const m of text.matchAll(/(\w+)\.subString\(/g)) {
        const before = text.slice(0, text.lastIndexOf("\n", m.index));
        expect(before).toMatch(new RegExp(`${m[1]}\\.length\\(\\) > \\d+\\)\\s*\\{\\s*$`));
      }
    }
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(incoming.match(/connection:"squeakmirror"/g)!.length).toBeGreaterThan(10);
    // The ping asks for one channel through the connection: a cheap call that proves the connection works.
    expect(incoming).toContain('"https://cliq.zoho.in/api/v2/channels?limit=1"');
    expect(incoming).toContain('"https://cliq.zoho.in/api/v2/channels"');
    // The REST post: the channel's message endpoint as the bot, the thread chat's, with ids returned (sync_message).
    expect(incoming).toContain(
      '"https://cliq.zoho.in/api/v2/channelsbyname/" + cmd.get("channel") + "/message?bot_unique_name=squeakbot"',
    );
    expect(incoming).toContain(
      '"https://cliq.zoho.in/api/v2/chats/" + cmd.get("threadChat") + "/message?bot_unique_name=squeakbot"',
    );
    expect(incoming).toContain('sendbody.put("sync_message",true)');
    expect(incoming).toContain('sendbody.put("thread_message_id",cmd.get("thread"))');
    expect(incoming).toContain('result.put("message_id",sent.get("message_id"))');
    expect(incoming).toContain('newchannel.put("level","private")');
    // Threads on in the new channel: v2 names the key `config` (v3's `configurations` is ignored); a refusal retries without it.
    expect(incoming).toContain('replycfg.put("reply_mode","threads")');
    expect(incoming).toContain('newchannel.put("config",replycfg)');
    expect(incoming).toContain('newchannel.remove("config")');
    expect(incoming).not.toContain("configurations");
  });

  it("adds the bot to a new channel and turns threads on after it exists, and answers both", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    const create = incoming.slice(
      incoming.indexOf('if(op == "create-channel")'),
      incoming.indexOf('if(op == "repair")'),
    );
    // POST /bots/<bot>/associate {channel_unique_name}, then PUT /channels/<channel id> {config:{reply_mode}}.
    expect(create).toContain('associateurl = "https://cliq.zoho.in/api/v2/bots/squeakbot/associate"');
    expect(create).toContain('associatebody.put("channel_unique_name",wantname)');
    expect(create).toContain('configurl = "https://cliq.zoho.in/api/v2/channels/" + chanid');
    expect(create).toContain("type :PUT");
    expect(create).toContain('configbody.put("config",replycfg)');
    expect(create).toContain('result.put("bot_added",botadded)');
    expect(create).toContain('result.put("threads",threadson)');
    // A refused channel still answers (the Mac must not wait out its timeout).
    expect(create).toContain("Cliq refused the channel");
  });

  it("the repair op adds the bot and turns threads on for an existing channel, and answers when it has no channel", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    const repair = incoming.slice(incoming.indexOf('if(op == "repair")'), incoming.indexOf("if(needrecent"));
    expect(repair).toContain('wantname = cmd.get("channel")');
    expect(repair).toContain('/bots/squeakbot/associate"');
    // The channel id (P...) is found by unique name in GET /channels when the op was not given one.
    expect(repair).toContain('"https://cliq.zoho.in/api/v2/channels?limit=100"');
    expect(repair).toContain('fc.get("unique_name") == wantname');
    expect(repair).toContain("type :PUT");
    expect(repair).toContain('result.put("bot_added",botadded)');
    expect(repair).toContain('result.put("threads",threadson)');
    expect(repair).toContain("repair needs a channel");
    expect(repair.indexOf("repair needs a channel")).toBeLessThan(repair.indexOf("associateurl"));
  });

  it("a REST post that Cliq refuses is refused for good, in a thread or not: nothing is posted another way", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    const send = incoming.slice(incoming.indexOf('if(op == "send")'), incoming.indexOf('if(op == "edit")'));
    expect(send).toContain("Cliq refused the thread post");
    expect(send).toContain("Cliq refused the post");
    expect(send).not.toContain("postToChannelAsBot");
  });

  it("a batch runs posts, edits and deletes in order with the same code as a single command, and stops at the first refusal", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    const batch = incoming.slice(incoming.indexOf('if(op == "batch")'), incoming.indexOf('if(op == "create-channel")'));
    expect(batch).toContain('subs = cmd.get("ops").toJSONList()');
    expect(batch).toContain("if(halted == false)");
    for (const op of ["send", "edit", "delete"]) expect(batch).toContain(`if(subop == "${op}")`);
    expect(batch).toContain('sres.put("error","Cliq refused the post")');
    expect(batch).toContain("halted = true;");
    expect(batch).toContain('result.put("results",results)');
    // A refused sub-op never returns early: the whole run still answers with the results so far.
    expect(batch).not.toContain("return result;");
    expect(text(batch).split("{").length).toBe(text(batch).split("}").length);
  });

  it("v5: an as-you reply starts a thread, falls back to the bot in the SAME thread, never to top level", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    const send = incoming.slice(incoming.indexOf('if(op == "send")'), incoming.indexOf('if(op == "edit")'));
    // The as-user branch sets the thread (only when no thread chat is given).
    expect(send).toContain(
      'if(cmd.get("asUser") != null && cmd.get("thread") != null && cmd.get("threadChat") == null)\n\t{\n\t\tsendbody.put("thread_message_id",cmd.get("thread"));',
    );
    const retry = send.slice(send.indexOf("retrybody = Map()"), send.indexOf("Cliq refused the post as you"));
    expect(retry).toContain('retrybody.put("thread_message_id",cmd.get("thread"))');
    expect(retry).toContain("bot_unique_name=squeakbot");
    expect(retry).toContain('chats/" + cmd.get("threadChat") + "/message?bot_unique_name');
    expect(retry).toContain('retrybot.put("name",retryname)');
    expect(retry).toContain('result.put("fallback",true)');
    // Failing too refuses; nothing in the retry posts top level.
    expect(retry).toContain("Cliq refused the thread post");
    expect(retry).not.toContain("postToChannelAsBot");
  });

  it("v5: the history op reads GET /chats/<chat>/messages with fromtime and a capped limit", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    const history = incoming.slice(incoming.indexOf('if(op == "history")'), incoming.indexOf("if(needrecent"));
    expect(history).toContain(
      'histurl = "https://cliq.zoho.in/api/v2/chats/" + histchat + "/messages?fromtime=" + histfrom + "&limit=" + histlimit',
    );
    expect(history).toContain("histlimit = 100");
    expect(history).toContain("histlimit > 100");
    expect(history).toContain('connection:"squeakmirror"');
    expect(history).toContain("history needs a chat and a fromtime");
    expect(history).toContain('result.put("history",history)');
    for (const key of ["sender_id", "sender_name", "sender_type", "chat_type", "parent_message_id"]) {
      expect(history).toContain(`"${key}"`);
    }
  });

  it("v5: the edit op URL-encodes the message id (Cliq's raw form has a space) into a plain variable", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(incoming).toContain('editid = encodeUrl(cmd.get("messageId"))');
    expect(incoming).toContain('"/messages/" + editid');
    expect(incoming).not.toContain('"/messages/" + cmd.get');
  });

  it("the Button and Reply functions put their own derived version in their records", () => {
    const blocks = cliqHandlerBlocks(catalyst);
    expect(blocks.squeakbutton).toContain(`record.put("v","${V.button}")`);
    expect(blocks.squeakreply).toContain(`record.put("v","${V.reply}")`);
  });

  it("v5: every result echoes the command id and version, and repair reads the thread mode back", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(incoming).toContain('result.put("cmdid",cmd.get("id"))');
    expect(incoming).toContain(`result.put("v","${V.incoming}")`);
    const repair = incoming.slice(incoming.indexOf('if(op == "repair")'), incoming.indexOf('if(op == "history")'));
    expect(repair).toContain('checkcfg.get("reply_mode")');
    expect(repair).toContain('result.put("threads_on",checkcfg.get("reply_mode") == "threads")');
    expect(repair.indexOf("type :PUT")).toBeLessThan(repair.indexOf("type :GET"));
  });

  it("v5: the Deluge puts no bot sender on the as-you path; the fallback uses the command's name", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(incoming).toContain('if(cmd.get("name") != null && cmd.get("asUser") == null)');
    expect(incoming).toContain('retryname = cmd.get("name")');
  });

  it("the participation handler also forwards an edit and a delete with their action, and a delete needs no text", () => {
    const { participation } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(participation).toContain('operation == "message_edited"');
    expect(participation).toContain('operation == "message_deleted"');
    expect(participation).toContain('record.put("action",action)');
    expect(participation).toContain('if(action != "deleted" && text == "")');
  });

  it("the participation handler tells a thread from a channel message", () => {
    const { participation } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(participation).toContain('record.put("chattype",chattype)');
    expect(participation).toContain('record.put("parentchatid",parent.get("id"))');
    // A thread's message carries the message the thread was opened on, so the mirror matches by id, not by title.
    expect(participation).toContain('record.put("parentmessageid",parent.get("message_id"))');
    expect(participation).toContain('record.put("parentmessageid",message.get("parent_message_id"))');
    expect(participation).toContain('record.put("title",title)');
  });

  it("the participation handler writes the fields the inbox reads, and posts through the relay", () => {
    const { participation } = cliqMirrorHandlerBlocks(catalyst, mirror);
    for (const key of [
      "kind",
      "chatid",
      "channelid",
      "orgid",
      "userid",
      "name",
      "body",
      "messageid",
      "sentat",
      "replytoid",
    ]) {
      expect(participation).toContain(`record.put("${key}"`);
    }
    expect(participation).toContain('record.put("kind","room")');
    expect(participation).toContain("https://relay.example/server/doc?path=channels/");
    expect(participation).toContain('"x-squeak-cliq":"CK"');
    // Not for other operations.
    expect(participation.indexOf('operation != "message_sent" && operation != "message_edited"')).toBeLessThan(
      participation.lastIndexOf("record = Map()"),
    );
    // The bot being added to a channel is forwarded as `joined`, before the message_sent gate.
    expect(participation.indexOf('operation == "added"')).toBeLessThan(
      participation.indexOf('operation != "message_sent" && operation != "message_edited"'),
    );
    expect(participation).toContain('record.put("kind","joined")');
  });

  it("always posts a signed, versioned result record to the relay", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(incoming).toContain('record.put("body",result.toString())');
    expect(incoming).toContain('record.put("cmdid",cmd.get("id"))');
    expect(incoming).toContain(`record.put("v","${V.incoming}")`);
    expect(incoming.trimEnd().endsWith("return result;")).toBe(true);
  });

  it("posts a result record before every early refusal after the signature check", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    for (const reason of ["Cliq refused the post as you", "Cliq refused the thread post", "Cliq refused the channel"]) {
      const at = incoming.indexOf(`result.put("error","${reason}")`);
      expect(at).toBeGreaterThan(0);
      const tail = incoming.slice(at, incoming.indexOf("return result;", at));
      expect(tail).toContain('record.put("kind","result")');
      expect(tail).toContain("/doc?path=channels/");
      expect(incoming).not.toContain(`return {"ok":false,"error":"${reason}"}`);
    }
  });

  it("refuses a name that could break out of a Deluge string", () => {
    expect(() => cliqMirrorHandlerBlocks(catalyst, { ...mirror, bot: 'x"; evil' })).toThrow(/bot name/);
    expect(() => cliqMirrorHandlerBlocks(catalyst, { ...mirror, connection: "a b" })).toThrow(/connection/);
  });

  it("v5: the delete op calls DELETE with the encoded message id and answers through the result record", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, mirror);
    const del = incoming.slice(incoming.indexOf('if(op == "delete")'), incoming.indexOf('if(op == "create-channel")'));
    expect(del).toContain('deleteid = encodeUrl(cmd.get("messageId"))');
    expect(del).toContain(
      'deleteurl = "https://cliq.zoho.in/api/v2/chats/" + cmd.get("chat") + "/messages/" + deleteid',
    );
    expect(del).toContain("url :deleteurl");
    expect(del).toContain("type :DELETE");
    expect(del).toContain('connection:"squeakmirror"');
    expect(del).toContain("Cliq refused the delete");
    // The shared result record carries the command id and the version, and runs after every op.
    expect(incoming.lastIndexOf('record.put("cmdid",cmd.get("id"))')).toBeGreaterThan(
      incoming.indexOf('if(op == "delete")'),
    );
    expect(incoming).toContain(`record.put("v","${V.incoming}")`);
    expect(CLIQ_MIRROR_SCOPES).toContain("Messages.DELETE");
    expect(cliqMirrorHandlerScripts(catalyst, mirror)).toContain("Messages.DELETE");
  });

  it("Participation: a cut message says so, a quote-reply forwards replied_message.id, other operations are probed", () => {
    const { participation } = cliqMirrorHandlerBlocks(catalyst, mirror);
    expect(participation).toContain('record.put("truncated",true)');
    expect(participation).toContain('replied = message.get("replied_message")');
    expect(participation).toContain('record.put("replytoid",replied.get("id"))');
    expect(participation).toContain('record.put("kind","op-seen")');
    expect(participation).toContain('record.put("operation",operation)');
    // The probe record carries no text and no ids.
    const probe = participation.slice(participation.indexOf('record.put("kind","op-seen")'));
    expect(probe.slice(0, probe.indexOf("return Map();"))).not.toMatch(/messageid|chatid|userid|"body"/);
  });

  it("the file names the connection scopes and holds the secret only inside the handlers", () => {
    const text = cliqMirrorHandlerScripts(catalyst, mirror);
    expect(text).toContain("Channels.CREATE");
    expect(text).toContain("Messages.UPDATE");
    expect(text).toContain("Webhooks.CREATE");
    expect(text).toContain("name squeakmirror");
    // The signature check in handler 1, and the relay post in handler 2 (sig and doc id): never anywhere else.
    expect(text).toContain("Incoming Webhook handler");
    expect(text).toContain("Participation handler");
    expect(text.split("===== 0.")[1]!.split("===== 1.")[0]).not.toContain(relay.secret);
  });
});
