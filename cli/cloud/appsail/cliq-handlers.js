// The Deluge a Pond's Cliq bot runs, as plain generators, and the version each piece must report. Ported from the desktop
// mirror's handler-contract (src/cliq/handler-contract.ts) without sharing code with it: a piece's version is a short hash
// of its own text with every per-install value replaced by a placeholder, so a change here changes the version and a
// paste from before the change reads as stale. Nothing is a hand-typed number.
//
// Two pieces, no Cliq Connection and no Zoho OAuth (the owner's org refuses both):
//   incoming        Bots > Edit Handlers > Incoming Webhook handler. Squeak POSTs a signed command; it posts into the channel as
//                   the bot with a per-message name and picture (postToChannelAsBot: no echo), then reports back with a signed
//                   `ack` record (Cliq never returns a webhook handler's result to the caller).
//   participation   Bots > Edit Handlers > Participation handler. Hears every message in a channel the bot is in and sends it to
//                   Squeak as a signed `msg` record.
// Every record is {box, sig}: `box` is the record as JSON text, `sig` its HMAC-SHA256 (hex) under the Pond's own secret.
const crypto = require("node:crypto");

/** Longest message a handler forwards; a longer one is cut and marked. */
const MAX_TEXT = 4000;

const safe = (value, what) => {
  if (!/^[A-Za-z0-9._:/-]+$/.test(String(value))) throw new Error(`${what} has a character a handler cannot hold.`);
  return String(value);
};

/** The two lines that end every handler: sign the record and POST it to Squeak's ingest URL. */
const sendRecord = (s, indent = "") =>
  [
    `box = record.toString();`,
    `sig = zoho.encryption.hmacsha256("${s.secret}",box,"hex");`,
    `payload = {"box":box,"sig":sig};`,
    `invokeurl`,
    `[`,
    `\turl :"${s.ingest}"`,
    `\ttype :POST`,
    `\tparameters:payload.toString()`,
    `\theaders:{"Content-Type":"application/json"}`,
    `];`,
  ]
    .map((l) => indent + l)
    .join("\n");

function incomingCode(s, v) {
  const bot = safe(s.bot, "The bot name");
  return `box = body.get("box");
sig = body.get("sig");
expected = zoho.encryption.hmacsha256("${s.secret}",box,"hex");
if(expected != sig)
{
	return Map();
}
cmd = box.toMap();
age = zoho.currenttime.toLong() - cmd.get("at").toLong();
if(age > 600000 || age < -600000)
{
	return Map();
}
ok = true;
error = "";
if(cmd.get("op") == "post")
{
	message = Map();
	message.put("text",cmd.get("text"));
	sender = Map();
	sender.put("name",cmd.get("name"));
	if(cmd.get("image") != null)
	{
		sender.put("image",cmd.get("image"));
	}
	message.put("bot",sender);
	posted = zoho.cliq.postToChannelAsBot(cmd.get("channel"),"${bot}",message);
	if(posted.get("status") != "success")
	{
		ok = false;
		error = "Cliq refused the post";
	}
}
record = Map();
record.put("kind","ack");
record.put("v","${v}");
record.put("cmdid",cmd.get("id"));
record.put("ok",ok);
record.put("error",error);
record.put("sentat",zoho.currenttime.toLong());
${sendRecord(s)}
return Map();`;
}

function participationCode(s, v) {
  return `if(operation != "message_sent")
{
	return Map();
}
if(chat.get("chat_type") != "channel")
{
	return Map();
}
message = data.get("message");
if(message == null || message.get("text") == null)
{
	return Map();
}
text = message.get("text");
cut = false;
if(text.length() > ${MAX_TEXT})
{
	text = text.subString(0,${MAX_TEXT});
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
record.put("kind","msg");
record.put("v","${v}");
record.put("channel",chat.get("channel_unique_name"));
record.put("userid",user.get("id"));
record.put("email",user.get("email"));
record.put("name",name);
record.put("text",text);
record.put("msgid",message.get("id"));
record.put("cut",cut);
record.put("sentat",zoho.currenttime.toLong());
${sendRecord(s)}
return Map();`;
}

const PIECES = ["incoming", "participation"];

const CANON = { secret: "secret", ingest: "https://ingest.invalid/cliq/in/pond", bot: "bot" };
let derived = null;
const hash = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);

/** The version each piece must report: the same for every Pond, derived from the text. */
function expectedVersions() {
  if (!derived)
    derived = {
      incoming: hash(incomingCode(CANON, "@V")),
      participation: hash(participationCode(CANON, "@V")),
    };
  return derived;
}

/** What `settings` ({secret, ingest, bot}) is pasted as: each piece's code with its version inside. */
function handlerBlocks(settings) {
  const v = expectedVersions();
  const s = {
    secret: safe(settings.secret, "The signing key"),
    ingest: safe(settings.ingest, "The ingest URL"),
    bot: settings.bot,
  };
  return { incoming: incomingCode(s, v.incoming), participation: participationCode(s, v.participation) };
}

module.exports = { PIECES, MAX_TEXT, expectedVersions, handlerBlocks };
