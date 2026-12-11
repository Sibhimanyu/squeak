import { render } from "preact";
import { App } from "./app.js";
import { loadConfig } from "./config.js";
import { takeHandoffToken, takeSigninNote } from "./session.js";

const config = loadConfig();
const storage = window.sessionStorage;
// Back from hosted login: keep the token (or the note) and clean the address before anything draws.
const { hash } = window.location;
if (takeHandoffToken(hash, storage) || takeSigninNote(hash, storage))
  window.history.replaceState(null, "", `${window.location.pathname}#/ponds`);

render(<App config={config} storage={storage} />, document.getElementById("app")!);
