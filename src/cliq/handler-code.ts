// The Deluge that Squeak's Cliq handlers run, as plain generators. A piece's version is derived from this text
// (handler-contract.ts), so nothing here carries a hand-typed number. Per-install values arrive as arguments.

/** Longest message a handler forwards; the relay's rules cap a record at 12000 characters. */
export const CLIQ_MAX_MESSAGE_CHARS = 4000;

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
export function cliqHandlerBlocks(
  settings: RelaySettings,
  v: Record<"message" | "squeakbutton" | "squeakreply", string>,
): {
  message: string;
  squeakbutton: string;
  squeakreply: string;
} {
  const messageHandler = `record = Map();
record.put("kind","message");
record.put("src","message");
record.put("v","${v.message}");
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
record.put("v","${v.squeakbutton}");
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
record.put("v","${v.squeakreply}");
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
export const CLIQ_MIRROR_CONNECTION = "squeakmirror";
export const CLIQ_MIRROR_SCOPES = [
  "Channels.CREATE",
  "Channels.READ",
  "Channels.UPDATE",
  "Chats.READ",
  "Messages.READ",
  "Messages.UPDATE",
  // Deletes a Squeak-origin post's copy in Cliq (the `delete` op).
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
  v: Record<"incoming" | "participation", string>,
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
record.put("v","${v.incoming}");
record.put("cmdid",cmd.get("id"));
record.put("body",result.toString());
record.put("sentat",zoho.currenttime.toLong());
${postToRelay(settings, `return {"ok":false,"error":"relay"};`)}
`;
  /** How an op that cannot go on reports it: the Deluge expression `error` is the reason. A single command posts its result record and returns; a batch's sub-op records its own refusal and halts the rest. */
  type Fail = (error: string, indent: string) => string;
  const indentLines = (code: string, indent: string): string =>
    code
      .split("\n")
      .map((line) => (line ? indent + line : line))
      .join("\n");
  const refuseNow: Fail = (error, indent) =>
    indentLines(`result.put("ok",false);\nresult.put("error",${error});\n${resultRecord}return result;`, indent);
  const failInBatch: Fail = (error, indent) =>
    indentLines(`sres.put("ok",false);\nsres.put("error",${error});\nhalted = true;`, indent);
  // One post. The three ops below take the name of the command map, of the map their answer goes into, how a refusal
  // is reported, and the variable holding the op name: the same code runs for a single command and inside a batch.
  const sendOp = (c: string, r: string, fail: Fail, opv: string): string => `if(${opv} == "send")
{
	${r}.put("rest",true);
	sendbody = Map();
	sendbody.put("text",${c}.get("text"));
	if(${c}.get("buttons") != null)
	{
		sendbody.put("buttons",${c}.get("buttons").toJSONList());
	}
	sendbody.put("sync_message",true);
	if(${c}.get("replyTo") != null)
	{
		sendbody.put("reply_to",${c}.get("replyTo"));
	}
	if(${c}.get("name") != null && ${c}.get("asUser") == null)
	{
		sendbot = Map();
		sendbot.put("name",${c}.get("name"));
		if(${c}.get("image") != null)
		{
			sendbot.put("image",${c}.get("image"));
		}
		sendbody.put("bot",sendbot);
	}
	sendurl = "${base}/channelsbyname/" + ${c}.get("channel") + "/message?bot_unique_name=${bot}";
	if(${c}.get("threadChat") != null)
	{
		sendurl = "${base}/chats/" + ${c}.get("threadChat") + "/message?bot_unique_name=${bot}";
	}
	if(${c}.get("asUser") != null)
	{
		sendurl = "${base}/channelsbyname/" + ${c}.get("channel") + "/message";
		if(${c}.get("threadChat") != null)
		{
			sendurl = "${base}/chats/" + ${c}.get("threadChat") + "/message";
		}
	}
	else if(${c}.get("thread") != null)
	{
		sendbody.put("thread_message_id",${c}.get("thread"));
	}
	if(${c}.get("asUser") != null && ${c}.get("thread") != null && ${c}.get("threadChat") == null)
	{
		sendbody.put("thread_message_id",${c}.get("thread"));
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
		${r}.put("message_id",sent.get("message_id"));
	}
	else if(${c}.get("replyTo") != null)
	{
${fail('"Cliq refused the quoted post"', "\t\t")}
	}
	else if(${c}.get("asUser") != null && (${c}.get("thread") != null || ${c}.get("threadChat") != null))
	{
		retrybody = Map();
		retrybody.put("text",${c}.get("text"));
		retrybody.put("sync_message",true);
		retryname = ${c}.get("name");
		if(retryname == null)
		{
			retryname = "${bot}";
		}
		retrybot = Map();
		retrybot.put("name",retryname);
		if(${c}.get("image") != null)
		{
			retrybot.put("image",${c}.get("image"));
		}
		retrybody.put("bot",retrybot);
		retryurl = "${base}/channelsbyname/" + ${c}.get("channel") + "/message?bot_unique_name=${bot}";
		if(${c}.get("threadChat") != null)
		{
			retryurl = "${base}/chats/" + ${c}.get("threadChat") + "/message?bot_unique_name=${bot}";
		}
		else
		{
			retrybody.put("thread_message_id",${c}.get("thread"));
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
			${r}.put("message_id",retried.get("message_id"));
			${r}.put("fallback",true);
		}
		else
		{
${fail('"Cliq refused the thread post"', "\t\t\t")}
		}
	}
	else if(${c}.get("asUser") != null)
	{
${fail('"Cliq refused the post as you"', "\t\t")}
	}
	else if(${c}.get("thread") != null || ${c}.get("threadChat") != null)
	{
${fail('"Cliq refused the thread post"', "\t\t")}
	}
	else
	{
${fail('"Cliq refused the post"', "\t\t")}
	}
}`;
  const editOp = (c: string, fail: Fail, opv: string): string => `if(${opv} == "edit")
{
	editid = encodeUrl(${c}.get("messageId"));
	editurl = "${base}/chats/" + ${c}.get("chat") + "/messages/" + editid;
	editbody = Map();
	editbody.put("text",${c}.get("text"));
	if(${c}.get("buttons") != null)
	{
		editbody.put("buttons",${c}.get("buttons").toJSONList());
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
${fail('"Cliq refused the edit: " + editresp.get("code")', "\t\t")}
	}
}`;
  const deleteOp = (c: string, fail: Fail, opv: string): string => `if(${opv} == "delete")
{
	deleteid = encodeUrl(${c}.get("messageId"));
	deleteurl = "${base}/chats/" + ${c}.get("chat") + "/messages/" + deleteid;
	deleteresp = invokeurl
	[
		url :deleteurl
		type :DELETE
		connection:"${connection}"
	];
	if(deleteresp != null && deleteresp.toString().contains("code"))
	{
${fail('"Cliq refused the delete: " + deleteresp.get("code")', "\t\t")}
	}
}`;
  // Several posts, edits and deletes in one run, in order: `ops` is a JSON list of commands as strings (the same
  // fields a single command has), the answer a `results` list. The first op Cliq refuses ends the run: its own result
  // says why and no later op is tried, so the Mac sends those again in the next batch.
  const batchOp = `if(op == "batch")
{
	subs = cmd.get("ops").toJSONList();
	results = List();
	halted = false;
	for each sub in subs
	{
		if(halted == false)
		{
			sres = Map();
			sres.put("ok",true);
			subop = sub.get("op");
${indentLines(sendOp("sub", "sres", failInBatch, "subop"), "\t\t\t")}
${indentLines(editOp("sub", failInBatch, "subop"), "\t\t\t")}
${indentLines(deleteOp("sub", failInBatch, "subop"), "\t\t\t")}
			results.add(sres);
		}
	}
	result.put("results",results);
}`;
  /** An early exit after the signature check still tells the Mac why: post the result record, then return it. */
  const refuse = (error: string, indent: string): string => refuseNow(`"${error}"`, indent);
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
result.put("v","${v.incoming}");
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
${sendOp("cmd", "result", refuseNow, "op")}
${editOp("cmd", refuseNow, "op")}
${deleteOp("cmd", refuseNow, "op")}
${batchOp}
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
				if(hitem.get("content").get("buttons") != null)
				{
					hrow.put("has_buttons",true);
				}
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
${resultRecord}return result;`;

  const participation = `if(operation == "added")
{
	record = Map();
	record.put("kind","joined");
	record.put("src","participation");
	record.put("v","${v.participation}");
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
	record.put("v","${v.participation}");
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
record.put("v","${v.participation}");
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

