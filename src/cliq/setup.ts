import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { CloudLocation } from "../cloud/location.js";
import { databaseUrl as remoteDatabaseUrl } from "../squeak/config.js";
import { registerSecret } from "../utils/log-redact.js";

/** Longest message a handler forwards; the relay's rules cap a record at 12000 characters. */
export const CLIQ_MAX_MESSAGE_CHARS = 4000;

/**
 * Set keys in an env file in place, appending the ones it lacks. Every
 * other line — comments, keys this does not know — is kept as it was.
 */
export function setEnvValues(envPath: string, values: Record<string, string>): void {
  const lines = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8").split("\n") : [];
  const pending = new Map(Object.entries(values));
  const updated = lines.map((line) => {
    const match = /^\s*#?\s*([A-Z0-9_]+)=/.exec(line);
    const key = match?.[1];
    if (key && pending.has(key)) {
      const value = pending.get(key)!;
      pending.delete(key);
      return `${key}=${value}`;
    }
    return line;
  });
  while (updated.length > 0 && updated[updated.length - 1] === "") {
    updated.pop();
  }
  for (const [key, value] of pending) {
    updated.push(`${key}=${value}`);
  }
  fs.writeFileSync(envPath, `${updated.join("\n")}\n`, { mode: 0o600 });
  // `mode` only applies to a new file; this one holds secrets either way.
  fs.chmodSync(envPath, 0o600);
}

export interface RelaySettings {
  projectId: string;
  relayId: string;
  secret: string;
  /** The Realtime Database, when the relay lives there (SQUEAK_REMOTE_DATABASE_URL). */
  databaseUrl?: string | null;
  /** The Catalyst relay the handlers post to (cloud.json): its base URL and key. Wins over the Firebase fields. */
  catalyst?: { relayUrl: string; cliqKey: string } | null;
}

/**
 * The Deluge that ends every handler: sign the record and post it to the
 * relay. The Realtime Database answers a create with a `name`, the new key.
 */
function postToRelay(settings: RelaySettings, failure: string): string {
  if (settings.catalyst) {
    const { relayUrl, cliqKey } = settings.catalyst;
    // One PUT per record to the relay's `cliq` kind; the doc id is a keyed hash over the record and the time, so it is
    // unique, url-safe (64 hex) and needs no Deluge feature the handlers do not already use. The relay answers 200 {"ok":true}.
    return `box = record.toString();
sig = zoho.encryption.hmacsha256("${settings.secret}",box,"hex");
docid = zoho.encryption.hmacsha256("${settings.secret}",box + zoho.currenttime.toLong().toString(),"hex");
payload = {"doc":{"box":box,"sig":sig,"at":zoho.currenttime.toLong()}};
endpoint = "${relayUrl}/doc?path=channels/${settings.relayId}/cliq/" + docid;
response = invokeurl
[
	url :endpoint
	type :PUT
	parameters:payload.toString()
	headers:{"Content-Type":"application/json","x-squeak-cliq":"${cliqKey}"}
];
if(response.get("ok") == null)
{
	${failure}
}`;
  }
  if (settings.databaseUrl) {
    return `box = record.toString();
sig = zoho.encryption.hmacsha256("${settings.secret}",box,"hex");
payload = {"box":box,"sig":sig,"at":zoho.currenttime.toLong()};
response = invokeurl
[
	url :"${settings.databaseUrl}/cliq/${settings.relayId}/inbox.json"
	type :POST
	parameters:payload.toString()
	headers:{"Content-Type":"application/json"}
];
if(response.get("name") == null)
{
	${failure}
}`;
  }
  throw new Error("Cliq's relay needs Squeak's cloud or SQUEAK_REMOTE_DATABASE_URL.");
}

/** The three handlers' code, with this Mac's relay filled in (docs/cliq.md explains each). */
export function cliqHandlerBlocks(settings: RelaySettings): {
  message: string;
  squeakbutton: string;
  squeakreply: string;
} {
  const messageHandler = `record = Map();
record.put("kind","message");
record.put("src","message");
record.put("body",message);
record.put("userid",user.get("id"));
record.put("orgid",user.get("organization_id"));
record.put("name",user.get("first_name"));
if(user.get("last_name") != null)
{
	record.put("lastname",user.get("last_name"));
}
if(user.get("email") != null)
{
	record.put("email",user.get("email"));
}
record.put("sentat",zoho.currenttime.toLong());
if(message_details != null && message_details.get("message") != null)
{
	replied = message_details.get("message").get("replied_message");
	if(replied != null)
	{
		record.put("msgid",replied.get("id"));
	}
}
if(message.length() > ${CLIQ_MAX_MESSAGE_CHARS})
{
	return {"text":"That is over ${CLIQ_MAX_MESSAGE_CHARS} characters. Send it from Squeak on the Mac instead."};
}
${postToRelay(settings, `return {"text":"Squeak could not queue that: " + response};`)}
return Map();`;

  const buttonFunction = `key = arguments.get("key");
if(key == "reply" || key.startsWith("rc:q:r:"))
{
	inputs = list();
	inputs.add({"type":"textarea","name":"text","label":"Reply","placeholder":"What should the agent do?","mandatory":true,"max_length":"${CLIQ_MAX_MESSAGE_CHARS}"});
	return {"type":"form","title":"Reply","name":"squeakreply","button_label":"Send","inputs":inputs,"action":{"type":"invoke.function","name":"squeakreply"}};
}
record = Map();
record.put("kind","button");
record.put("src","squeakbutton");
record.put("v",${CLIQ_INCOMING_VERSION});
record.put("arg",key);
record.put("msgid",message.get("id"));
record.put("userid",user.get("id"));
record.put("orgid",user.get("organization_id"));
record.put("name",user.get("first_name"));
record.put("sentat",zoho.currenttime.toLong());
${postToRelay(settings, `return {"type":"banner","text":"Squeak could not queue that tap.","status":"failure"};`)}
return {"type":"banner","text":"Sent to your Mac","status":"success"};`;

  const formFunction = `record = Map();
record.put("kind","reply");
record.put("src","squeakreply");
record.put("v",${CLIQ_INCOMING_VERSION});
record.put("body",form.get("values").get("text"));
record.put("msgid",message.get("id"));
record.put("userid",user.get("id"));
record.put("orgid",user.get("organization_id"));
record.put("name",user.get("first_name"));
record.put("sentat",zoho.currenttime.toLong());
${postToRelay(settings, `return {"type":"banner","text":"Squeak could not queue that reply.","status":"failure"};`)}
return {"type":"banner","text":"Sent to your Mac","status":"success"};`;

  return { message: messageHandler, squeakbutton: buttonFunction, squeakreply: formFunction };
}

/** The three handlers as one private file (docs/cliq.md explains each). */
export function cliqHandlerScripts(settings: RelaySettings): string {
  const {
    message: messageHandler,
    squeakbutton: buttonFunction,
    squeakreply: formFunction,
  } = cliqHandlerBlocks(settings);
  return [
    settings.catalyst
      ? "Squeak's Cliq handlers. They hold the signing secret and the write-only Cliq key (it can only add Cliq records): keep this file to yourself."
      : "Squeak's Cliq handlers. They hold the relay's signing secret: keep this file to yourself.",
    "",
    "===== 1. Bots → Squeak → Edit Handlers → Message handler (replace everything) =====",
    messageHandler,
    "",
    "===== 2. Integrations → Functions → Create: name squeakbutton, type Button =====",
    buttonFunction,
    "",
    "===== 3. Integrations → Functions → Create: name squeakreply, type Form =====",
    formFunction,
    "",
  ].join("\n");
}

/** What the Room mirror's two handlers need beyond the relay: the bot, the Cliq connection, the data centre's host. */
export interface MirrorHandlerSettings {
  /** The bot's unique name (`/bots/<name>/message` in the webhook URL). */
  bot: string;
  /** The Cliq connection (Default Services, Zoho Cliq) the person makes; its name as it was saved. */
  connection: string;
  /** The data centre's Cliq host, e.g. `cliq.zoho.in`. */
  cliqHost: string;
}

/** The connection's default name, and the scopes it needs (the setup text tells the person both). */
/**
 * The Incoming Webhook handler's version, carried by every result record as `v`. Bump it when the generated code
 * changes in a way the owner must re-paste; the wizard treats an older (or missing) `v` as not heard yet.
 */
export const CLIQ_INCOMING_VERSION = 5;

export const CLIQ_MIRROR_CONNECTION = "squeakmirror";
export const CLIQ_MIRROR_SCOPES = [
  "Channels.CREATE",
  "Channels.READ",
  "Channels.UPDATE",
  "Chats.READ",
  "Messages.READ",
  "Messages.UPDATE",
  // Deletes a Squeak-origin post's copy in Cliq (the `delete` op, handler v5).
  "Messages.DELETE",
  // Posts through the REST message API: returns the message id and can start or join a thread.
  "Webhooks.CREATE",
];

/** A Deluge string literal's content: the names the generator fills in never carry a quote or a backslash. */
function delugeSafe(value: string, what: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(value)) {
    throw new Error(`${what} may only use letters, digits, dot, dash and underscore.`);
  }
  return value;
}

/**
 * The Room mirror's two handlers, with this Mac's relay filled in. Only Deluge forms the 2026-12-07 probe ran are used:
 * `postToChannelAsBot` with a bot map, `invokeurl` with plain-variable url and parameters and a connection, and
 * `subString` only after a length check. Two things are NOT probed: the incoming-webhook handler's variable names
 * (`body`) and `toMap()` (docs/cliq.md).
 */
export function cliqMirrorHandlerBlocks(
  settings: RelaySettings,
  mirror: MirrorHandlerSettings,
): { incoming: string; participation: string } {
  const bot = delugeSafe(mirror.bot, "The bot name");
  const connection = delugeSafe(mirror.connection, "The connection name");
  const host = delugeSafe(mirror.cliqHost, "The Cliq host");
  const base = `https://${host}/api/v2`;
  // Cliq's incoming webhook never hands the handler's return to the HTTP caller (proven 2026-12-08: always
  // 200 {"user_ids":[..]}), so every command answers with a signed `result` record on the relay.
  const resultRecord = `record = Map();
record.put("kind","result");
record.put("src","incoming");
record.put("v",${CLIQ_INCOMING_VERSION});
record.put("cmdid",cmd.get("id"));
record.put("body",result.toString());
record.put("sentat",zoho.currenttime.toLong());
${postToRelay(settings, `return {"ok":false,"error":"relay"};`)}
`;
  /** An early exit after the signature check still tells the Mac why: post the result record, then return it. */
  const refuse = (error: string, indent: string): string =>
    `result.put("ok",false);\nresult.put("error","${error}");\n${resultRecord}return result;`
      .split("\n")
      .map((line) => (line ? indent + line : line))
      .join("\n");
  // Adds the bot to the channel named in `wantname`: POST /bots/<bot>/associate {channel_unique_name}
  // (Channels.UPDATE, 204 on success; an error is a JSON body with "code"). Docs only, not run live.
  const associate = `associateurl = "${base}/bots/${bot}/associate";
associatebody = Map();
associatebody.put("channel_unique_name",wantname);
associateparams = associatebody.toString();
associated = invokeurl
[
	url :associateurl
	type :POST
	parameters:associateparams
	headers:hdrs
	connection:"${connection}"
];
botadded = true;
if(associated != null && associated.toString().contains("code"))
{
	botadded = false;
}
result.put("bot_added",botadded);`;
  // Turns threads on for the channel: PUT /channels/<channel id> {config:{reply_mode:"threads"}} (v2 names the key
  // `config`; the v3 `configurations` is ignored by v2). The channel id (P...) is `chanid` when the create answered
  // it, else found in GET /channels by unique name. Docs only, not run live.
  const threads = `if(chanid == null)
{
	findurl = "${base}/channels?limit=100";
	listing = invokeurl
	[
		url :findurl
		type :GET
		connection:"${connection}"
	];
	foundlist = null;
	if(listing != null)
	{
		foundlist = listing.get("channels");
	}
	if(foundlist != null)
	{
		for each fc in foundlist
		{
			if(fc.get("unique_name") == wantname)
			{
				chanid = fc.get("channel_id");
			}
		}
	}
}
threadson = false;
if(chanid != null)
{
	configurl = "${base}/channels/" + chanid;
	replycfg = Map();
	replycfg.put("reply_mode","threads");
	configbody = Map();
	configbody.put("config",replycfg);
	configparams = configbody.toString();
	configured = invokeurl
	[
		url :configurl
		type :PUT
		parameters:configparams
		headers:hdrs
		connection:"${connection}"
	];
	threadson = true;
	if(configured != null && configured.toString().contains("code"))
	{
		threadson = false;
	}
	checkurl = "${base}/channels/" + chanid;
	checked = invokeurl
	[
		url :checkurl
		type :GET
		connection:"${connection}"
	];
	checkcfg = null;
	if(checked != null)
	{
		checkcfg = checked.get("config");
	}
	if(checkcfg != null && checkcfg.get("reply_mode") != null)
	{
		result.put("threads_on",checkcfg.get("reply_mode") == "threads");
	}
}
result.put("threads",threadson);`;
  const indented = (code: string, indent: string): string =>
    code
      .split("\n")
      .map((line) => (line ? indent + line : line))
      .join("\n");
  const incoming = `box = body.get("box");
sig = body.get("sig");
expected = zoho.encryption.hmacsha256("${settings.secret}",box,"hex");
if(expected != sig)
{
	return {"ok":false,"error":"bad signature"};
}
cmd = box.toMap();
age = zoho.currenttime.toLong() - cmd.get("at").toLong();
if(age > 600000 || age < -600000)
{
	return {"ok":false,"error":"command too old"};
}
op = cmd.get("op");
result = Map();
result.put("ok",true);
result.put("src","incoming");
result.put("v",${CLIQ_INCOMING_VERSION});
result.put("cmdid",cmd.get("id"));
hdrs = Map();
hdrs.put("Content-Type","application/json");
if(op == "ping")
{
	pingurl = "${base}/channels?limit=1";
	pinged = invokeurl
	[
		url :pingurl
		type :GET
		connection:"${connection}"
	];
	result.put("connection",pinged != null && pinged.get("code") == null);
}
needrecent = false;
if(op == "send")
{
	result.put("rest",true);
	sendbody = Map();
	sendbody.put("text",cmd.get("text"));
	if(cmd.get("buttons") != null)
	{
		sendbody.put("buttons",cmd.get("buttons").toJSONList());
	}
	sendbody.put("sync_message",true);
	if(cmd.get("replyTo") != null)
	{
		sendbody.put("reply_to",cmd.get("replyTo"));
	}
	if(cmd.get("name") != null && cmd.get("asUser") == null)
	{
		sendbot = Map();
		sendbot.put("name",cmd.get("name"));
		if(cmd.get("image") != null)
		{
			sendbot.put("image",cmd.get("image"));
		}
		sendbody.put("bot",sendbot);
	}
	sendurl = "${base}/channelsbyname/" + cmd.get("channel") + "/message?bot_unique_name=${bot}";
	if(cmd.get("threadChat") != null)
	{
		sendurl = "${base}/chats/" + cmd.get("threadChat") + "/message?bot_unique_name=${bot}";
	}
	if(cmd.get("asUser") != null)
	{
		sendurl = "${base}/channelsbyname/" + cmd.get("channel") + "/message";
		if(cmd.get("threadChat") != null)
		{
			sendurl = "${base}/chats/" + cmd.get("threadChat") + "/message";
		}
	}
	else if(cmd.get("thread") != null)
	{
		sendbody.put("thread_message_id",cmd.get("thread"));
	}
	if(cmd.get("asUser") != null && cmd.get("thread") != null && cmd.get("threadChat") == null)
	{
		sendbody.put("thread_message_id",cmd.get("thread"));
	}
	sendparams = sendbody.toString();
	sent = invokeurl
	[
		url :sendurl
		type :POST
		parameters:sendparams
		headers:hdrs
		connection:"${connection}"
	];
	if(sent != null && sent.get("message_id") != null)
	{
		result.put("message_id",sent.get("message_id"));
	}
	else if(cmd.get("replyTo") != null)
	{
${refuse("Cliq refused the quoted post", "\t\t")}
	}
	else if(cmd.get("asUser") != null && (cmd.get("thread") != null || cmd.get("threadChat") != null))
	{
		retrybody = Map();
		retrybody.put("text",cmd.get("text"));
		retrybody.put("sync_message",true);
		retryname = cmd.get("name");
		if(retryname == null)
		{
			retryname = "${bot}";
		}
		retrybot = Map();
		retrybot.put("name",retryname);
		if(cmd.get("image") != null)
		{
			retrybot.put("image",cmd.get("image"));
		}
		retrybody.put("bot",retrybot);
		retryurl = "${base}/channelsbyname/" + cmd.get("channel") + "/message?bot_unique_name=${bot}";
		if(cmd.get("threadChat") != null)
		{
			retryurl = "${base}/chats/" + cmd.get("threadChat") + "/message?bot_unique_name=${bot}";
		}
		else
		{
			retrybody.put("thread_message_id",cmd.get("thread"));
		}
		retryparams = retrybody.toString();
		retried = invokeurl
		[
			url :retryurl
			type :POST
			parameters:retryparams
			headers:hdrs
			connection:"${connection}"
		];
		if(retried != null && retried.get("message_id") != null)
		{
			result.put("message_id",retried.get("message_id"));
			result.put("fallback",true);
		}
		else
		{
${refuse("Cliq refused the thread post", "\t\t\t")}
		}
	}
	else if(cmd.get("asUser") != null)
	{
${refuse("Cliq refused the post as you", "\t\t")}
	}
	else if(cmd.get("thread") != null || cmd.get("threadChat") != null)
	{
${refuse("Cliq refused the thread post", "\t\t")}
	}
	else
	{
		fallback = Map();
		fallback.put("text",cmd.get("text"));
		if(cmd.get("replyTo") != null)
		{
			fallback.put("reply_to",cmd.get("replyTo"));
		}
		if(cmd.get("buttons") != null)
		{
			fallback.put("buttons",cmd.get("buttons").toJSONList());
		}
		if(cmd.get("name") != null)
		{
			fallback.put("bot",sendbot);
		}
		zoho.cliq.postToChannelAsBot(cmd.get("channel"),"${bot}",fallback);
		needrecent = true;
	}
}
if(op == "line" || op == "card")
{
	needrecent = true;
	msg = Map();
	msg.put("text",cmd.get("text"));
	if(cmd.get("replyTo") != null)
	{
		msg.put("reply_to",cmd.get("replyTo"));
	}
	if(cmd.get("buttons") != null)
	{
		msg.put("buttons",cmd.get("buttons").toJSONList());
	}
	if(op == "line")
	{
		botinfo = Map();
		botinfo.put("name",cmd.get("name"));
		if(cmd.get("image") != null)
		{
			botinfo.put("image",cmd.get("image"));
		}
		msg.put("bot",botinfo);
	}
	zoho.cliq.postToChannelAsBot(cmd.get("channel"),"${bot}",msg);
}
if(op == "edit")
{
	editid = encodeUrl(cmd.get("messageId"));
	editurl = "${base}/chats/" + cmd.get("chat") + "/messages/" + editid;
	editbody = Map();
	editbody.put("text",cmd.get("text"));
	if(cmd.get("buttons") != null)
	{
		editbody.put("buttons",cmd.get("buttons").toJSONList());
	}
	editparams = editbody.toString();
	editresp = invokeurl
	[
		url :editurl
		type :PUT
		parameters:editparams
		headers:hdrs
		connection:"${connection}"
	];
	if(editresp != null && editresp.toString().contains("code") && editresp.get("code") != null)
	{
		result.put("ok",false);
		result.put("error","Cliq refused the edit: " + editresp.get("code"));
${resultRecord}		return result;
	}
}
if(op == "delete")
{
	deleteid = encodeUrl(cmd.get("messageId"));
	deleteurl = "${base}/chats/" + cmd.get("chat") + "/messages/" + deleteid;
	deleteresp = invokeurl
	[
		url :deleteurl
		type :DELETE
		connection:"${connection}"
	];
	if(deleteresp != null && deleteresp.toString().contains("code"))
	{
		result.put("ok",false);
		result.put("error","Cliq refused the delete: " + deleteresp.get("code"));
${resultRecord}		return result;
	}
}
if(op == "create-channel")
{
	createurl = "${base}/channels";
	newchannel = Map();
	newchannel.put("name",cmd.get("name"));
	newchannel.put("description",cmd.get("description"));
	newchannel.put("level","private");
	replycfg = Map();
	replycfg.put("reply_mode","threads");
	newchannel.put("config",replycfg);
	createparams = newchannel.toString();
	created = invokeurl
	[
		url :createurl
		type :POST
		parameters:createparams
		headers:hdrs
		connection:"${connection}"
	];
	if(created.get("chat_id") == null)
	{
		newchannel.remove("config");
		plainparams = newchannel.toString();
		created = invokeurl
		[
			url :createurl
			type :POST
			parameters:plainparams
			headers:hdrs
			connection:"${connection}"
		];
	}
	if(created.get("chat_id") == null)
	{
${refuse("Cliq refused the channel", "\t\t")}
	}
	result.put("chat_id",created.get("chat_id"));
	result.put("unique_name",created.get("unique_name"));
	wantname = created.get("unique_name");
	chanid = created.get("channel_id");
${indented(associate, "\t")}
${indented(threads, "\t")}
}
if(op == "repair")
{
	wantname = cmd.get("channel");
	chanid = null;
	if(wantname == null)
	{
${refuse("repair needs a channel", "\t\t")}
	}
${indented(associate, "\t")}
${indented(threads, "\t")}
}
if(op == "history")
{
	histchat = cmd.get("chat");
	histfrom = cmd.get("fromtime");
	if(histchat == null || histfrom == null)
	{
${refuse("history needs a chat and a fromtime", "\t\t")}
	}
	histlimit = 100;
	if(cmd.get("limit") != null)
	{
		histlimit = cmd.get("limit").toLong();
		if(histlimit > 100 || histlimit < 1)
		{
			histlimit = 100;
		}
	}
	histto = cmd.get("totime");
	discover = cmd.get("discover");
	if(discover != null)
	{
		// Channel thread metadata names the parent message and the thread's own chat.
		threadquery = "?fromtime=" + histfrom + "&limit=" + histlimit;
		if(histto != null)
		{
			threadquery = threadquery + "&totime=" + histto;
		}
		histtoken = cmd.get("nexttoken");
		if(histtoken != null)
		{
			threadquery = threadquery + "&next_token=" + encodeUrl(histtoken);
		}
		threadurl = "${base}/chats/" + histchat + "/threads" + threadquery;
		threadret = invokeurl
		[
			url :threadurl
			type :GET
			connection:"${connection}"
		];
		if(threadret == null || threadret.get("data") == null)
		{
			histchannels = invokeurl
			[
				url :"${base}/channels?limit=100"
				type :GET
				connection:"${connection}"
			];
			if(histchannels != null && histchannels.get("channels") != null)
			{
				for each histchannel in histchannels.get("channels")
				{
					if(histchannel.get("unique_name") == discover && histchannel.get("channel_id") != null)
					{
						threadurl = "${base}/channels/" + histchannel.get("channel_id") + "/threads" + threadquery;
						threadret = invokeurl
						[
							url :threadurl
							type :GET
							connection:"${connection}"
						];
					}
				}
			}
		}
		if(threadret == null || threadret.get("data") == null)
		{
${refuse("Cliq refused to list the channel's threads", "\t\t\t")}
		}
		histthreads = List();
		for each histthread in threadret.get("data")
		{
			htrow = Map();
			htrow.put("chat_id",histthread.get("chat_id"));
			htrow.put("thread_message_id",histthread.get("thread_message_id"));
			histthreads.add(htrow);
		}
		result.put("history_threads",histthreads);
		result.put("history_next_token",threadret.get("next_token"));
	}
	else
	{
	histurl = "${base}/chats/" + histchat + "/messages?fromtime=" + histfrom + "&limit=" + histlimit;
	if(histto != null)
	{
		histurl = histurl + "&totime=" + histto;
	}
	histresp = invokeurl
	[
		url :histurl
		type :GET
		connection:"${connection}"
	];
	if(histresp == null || histresp.get("code") != null)
	{
${refuse("Cliq refused the history read", "\t\t")}
	}
	history = List();
	histitems = histresp.get("data");
	if(histitems != null)
	{
		for each hitem in histitems
		{
			hrow = Map();
			hrow.put("id",hitem.get("id"));
			hrow.put("time",hitem.get("time"));
			hsender = hitem.get("sender");
			if(hsender != null)
			{
				hrow.put("sender_id",hsender.get("id"));
				hrow.put("sender_name",hsender.get("name"));
				hrow.put("sender_type",hsender.get("type"));
			}
			if(hitem.get("content") != null)
			{
				htext = hitem.get("content").get("text");
				if(htext != null && htext.length() > 500)
				{
					htext = htext.subString(0,500);
					hrow.put("truncated",true);
				}
				hrow.put("text",htext);
			}
			hrow.put("chat_type",hitem.get("chat_type"));
			hrow.put("parent_message_id",hitem.get("parent_message_id"));
			if(hitem.get("replied_message") != null)
			{
				hrow.put("reply_to_id",hitem.get("replied_message").get("id"));
			}
			history.add(hrow);
		}
	}
	result.put("history",history);
	}
}
if(needrecent || op == "recent")
{
	listurl = "${base}/chats/" + cmd.get("chat") + "/messages?limit=5";
	listed = invokeurl
	[
		url :listurl
		type :GET
		connection:"${connection}"
	];
	recent = List();
	items = listed.get("data");
	if(items != null)
	{
		for each item in items
		{
			row = Map();
			row.put("id",item.get("id"));
			if(item.get("sender") != null)
			{
				row.put("sender",item.get("sender").get("name"));
			}
			if(item.get("content") != null)
			{
				shown = item.get("content").get("text");
				if(shown != null && shown.length() > 200)
				{
					shown = shown.subString(0,200);
				}
				row.put("text",shown);
			}
			recent.add(row);
		}
	}
	result.put("recent",recent);
}
${resultRecord}return result;`;

  const participation = `if(operation == "added")
{
	record = Map();
	record.put("kind","joined");
	record.put("src","participation");
	record.put("chatid",chat.get("id"));
	record.put("channelid",chat.get("channel_id"));
	record.put("userid",user.get("id"));
	record.put("sentat",zoho.currenttime.toLong());
${postToRelay(settings, "return Map();").replace(/^/gm, "	")}
	return Map();
}
if(operation != "message_sent" && operation != "message_edited" && operation != "message_deleted")
{
	record = Map();
	record.put("kind","op-seen");
	record.put("src","participation");
	record.put("operation",operation);
	record.put("sentat",zoho.currenttime.toLong());
${postToRelay(settings, "return Map();").replace(/^/gm, "	")}
	return Map();
}
action = "sent";
if(operation == "message_edited")
{
	action = "edited";
}
if(operation == "message_deleted")
{
	action = "deleted";
}
message = data.get("message");
if(message == null)
{
	return Map();
}
text = "";
if(message.get("text") != null)
{
	text = message.get("text");
}
if(action != "deleted" && text == "")
{
	return Map();
}
cut = false;
if(text.length() > ${CLIQ_MAX_MESSAGE_CHARS})
{
	text = text.subString(0,${CLIQ_MAX_MESSAGE_CHARS});
	cut = true;
}
name = "";
if(user.get("first_name") != null)
{
	name = user.get("first_name");
}
if(user.get("last_name") != null)
{
	name = name + " " + user.get("last_name");
}
record = Map();
record.put("kind","room");
record.put("src","participation");
record.put("action",action);
record.put("chatid",chat.get("id"));
record.put("channelid",chat.get("channel_id"));
record.put("orgid",user.get("organization_id"));
record.put("userid",user.get("id"));
record.put("name",name);
record.put("body",text);
record.put("messageid",message.get("id"));
record.put("sentat",zoho.currenttime.toLong());
if(cut)
{
	record.put("truncated",true);
}
replied = message.get("replied_message");
if(replied != null)
{
	record.put("replytoid",replied.get("id"));
}
chattype = chat.get("chat_type");
if(chattype != null)
{
	record.put("chattype",chattype);
}
parent = chat.get("parent_resource");
if(parent != null)
{
	record.put("parentchatid",parent.get("id"));
	if(parent.get("message_id") != null)
	{
		record.put("parentmessageid",parent.get("message_id"));
	}
}
if(record.get("parentmessageid") == null && message.get("parent_message_id") != null)
{
	record.put("parentmessageid",message.get("parent_message_id"));
}
title = "";
if(chat.get("title") != null)
{
	title = chat.get("title");
}
if(title.length() > 200)
{
	title = title.subString(0,200);
}
record.put("title",title);
${postToRelay(settings, "return Map();")}
return Map();`;

  return { incoming, participation };
}

/** The Room mirror's two handlers as one private file, with the connection steps. */
export function cliqMirrorHandlerScripts(settings: RelaySettings, mirror: MirrorHandlerSettings): string {
  const { incoming, participation } = cliqMirrorHandlerBlocks(settings, mirror);
  return [
    "Squeak's Cliq Room mirror handlers. They hold the signing secret: keep this file to yourself.",
    "",
    `===== 0. Connection: Cliq → Integrations → Connections → Create, Default Services → Zoho Cliq, name ${mirror.connection} =====`,
    `Scopes: ${CLIQ_MIRROR_SCOPES.join(", ")}. Connect it with your own Zoho account.`,
    "",
    "===== 1. Bots → Squeak → Edit Handlers → Incoming Webhook handler (replace everything) =====",
    incoming,
    "",
    "===== 2. Bots → Squeak → Edit Handlers → Participation handler (replace everything) =====",
    participation,
    "",
  ].join("\n");
}

export interface WrittenRelay {
  relayId: string;
  secret: string;
  cliqKey: string;
  /** True when this run made the Cliq key (an own-Catalyst relay's CLIQ_KEY must then be set to it; a hosted Mac registers its own). */
  newCliqKey: boolean;
  catalyst: { relayUrl: string; cliqKey: string } | null;
  databaseUrl: string | null;
  handlerText: string;
  handlersPath: string;
}

/**
 * Make (or keep) the relay id, signing secret and Cliq key, save them to `.env` and write `cliq-handlers.txt`.
 * `rotateKey: false` with `rotate` keeps an existing Cliq key: it is write-only and the hosted relay holds one
 * for everyone, so the in-app regenerate never needs the relay changed.
 */
export function writeCliqRelay(
  envPath: string,
  env: Record<string, string>,
  cloud: CloudLocation | null,
  options: { rotate: boolean; rotateKey?: boolean; relayId?: string; cliqKey?: string },
): WrittenRelay {
  const projectId = env.SQUEAK_REMOTE_PROJECT?.trim() ?? "";
  if (cloud?.provider !== "catalyst" && !remoteDatabaseUrl(env.SQUEAK_REMOTE_DATABASE_URL)) {
    throw new Error("Set SQUEAK_REMOTE_DATABASE_URL first: the relay lives in that Realtime Database.");
  }
  const { rotate } = options;
  const rotateKey = options.rotateKey ?? rotate;
  const relayId =
    options.relayId ??
    (!rotate && env.SQUEAK_CLIQ_RELAY_ID ? env.SQUEAK_CLIQ_RELAY_ID : randomBytes(32).toString("base64url"));
  const secret =
    !rotate && env.SQUEAK_CLIQ_RELAY_SECRET ? env.SQUEAK_CLIQ_RELAY_SECRET : randomBytes(32).toString("hex");
  const keep = !options.cliqKey && !rotateKey && Boolean(env.SQUEAK_CLIQ_KEY);
  const cliqKey = options.cliqKey ?? (keep ? env.SQUEAK_CLIQ_KEY! : randomBytes(32).toString("base64url"));
  const catalyst = cloud?.provider === "catalyst" ? { relayUrl: cloud.relayUrl, cliqKey } : null;
  registerSecret(secret);
  registerSecret(cliqKey);
  setEnvValues(envPath, {
    SQUEAK_CLIQ_RELAY_ID: relayId,
    SQUEAK_CLIQ_RELAY_SECRET: secret,
    ...(catalyst ? { SQUEAK_CLIQ_KEY: cliqKey } : {}),
  });

  const handlersPath = path.join(path.dirname(envPath), "cliq-handlers.txt");
  const databaseUrl = remoteDatabaseUrl(env.SQUEAK_REMOTE_DATABASE_URL);
  const handlerText = cliqHandlerScripts({ projectId, relayId, secret, databaseUrl, catalyst });
  fs.writeFileSync(handlersPath, handlerText, { mode: 0o600 });
  fs.chmodSync(handlersPath, 0o600);
  return { relayId, secret, cliqKey, newCliqKey: !keep, catalyst, databaseUrl, handlerText, handlersPath };
}

/**
 * `squeak cliq-relay [--rotate]`: make (or keep) the relay id and signing
 * secret, save them to `.env`, and write the three handlers with them filled
 * in to a private file for pasting into Cliq. The secret is never printed.
 */
export function runCliqRelay(
  envPath: string,
  env: Record<string, string>,
  args: string[],
  cloud: CloudLocation | null = null,
): string[] {
  const rotate = args.includes("--rotate");
  const { cliqKey, catalyst, databaseUrl, handlerText, handlersPath } = writeCliqRelay(envPath, env, cloud, { rotate });

  return [
    ...(rotate ? [handlerText] : []),
    rotate ? "Made a new relay id and secret; paste the handlers into Cliq again." : "Relay saved to .env.",
    `The three Cliq handlers, filled in, are in ${handlersPath}`,
    ...(catalyst && cloud?.provider === "catalyst" && cloud.hosted
      ? [
          "Squeak's cloud takes this Mac's own Cliq key: open Squeak › Settings › Zoho Cliq, which registers it for you.",
        ]
      : catalyst
        ? [
            `Set the relay function's CLIQ_KEY environment variable to ${cliqKey} (Catalyst console, squeak_relay, Configuration), or redeploy with it in the deploy copy's catalyst-config.json. Until then the handlers get a 401.`,
          ]
        : []),
    catalyst
      ? "They post to the Squeak cloud relay (Catalyst) with a write-only Cliq key; paste all three into Cliq."
      : databaseUrl
        ? "They post to the Realtime Database."
        : "Set SQUEAK_REMOTE_DATABASE_URL (or move to Squeak's cloud) and run this again.",
    env.SQUEAK_CLIQ_OWNER_ID && env.SQUEAK_CLIQ_OWNER_EMAIL
      ? "Restart Squeak to turn on two-way Cliq."
      : "Set SQUEAK_CLIQ_OWNER_ID and SQUEAK_CLIQ_OWNER_EMAIL too (docs/cliq.md), then restart Squeak.",
  ];
}
