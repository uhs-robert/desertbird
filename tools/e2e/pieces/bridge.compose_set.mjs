// `mail compose` and `mail compose-set` on an open HTML reply: the read returns the typed text with the quote apart, a stale revision is refused and changes nothing, and a fresh one replaces the own text in place, with markup read back escaped and the quote and signature kept. Skips with a note when the installed DesertFox CLI does not know both verbs. The `compose-set` flags (`--revision`, `--body-file`) are the contract the DesertFox half follows; its printed answer is not asserted beyond the exit code.

import { existsSync, writeFileSync } from "node:fs";
import { sleep, compose_opens, mail_window_ready, selects_inbox_s2 } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, bridge_cli, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge", "compose"];

// The CLI answers an unknown mail verb with "mail takes folders, list, ..." and its usage text, before it talks to the bridge.
const UNKNOWN_MAIL_VERB = /mail takes /;
const CHANGED = "the draft changed since it was read";
const NEW_TEXT = "Replaced <b>text</b> & more";

const compose_windows = (state) => state.windows.filter((window) => window.type === "messageCompose");
// The header block of `mail compose` comes first, so the first match is the real one. The own text below it is raw and can hold a look-alike.
const revision_of = (answer) => /^revision: ([0-9a-f]{32})$/m.exec(answer.out)?.[1];
// The CLI prints the own text after `own_text:` and straight before the untrusted envelope, with no blank line for an empty own text.
const own_text_of = (answer) => /^own_text:\n([\s\S]*?)\n?^<<<UNTRUSTED /m.exec(answer.out)?.[1];

async function run_bridge_compose_set(instance, ctx) {
  const { check, note, open_inbox, wait_for_state, piece_dir } = ctx;
  const app = instance.app;
  const kind = "bridge_compose_set";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) {
    note(app, kind, "bridge compose_set not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
    return;
  }
  const { desertfox, run, show } = bridge_cli(piece_dir);
  // Probe before anything starts: an unknown mail verb is refused by the CLI itself, so these two calls need no window.
  const unknown = ["compose", "compose-set"].filter((verb) => UNKNOWN_MAIL_VERB.test(desertfox("mail", verb).out));
  if (unknown.length > 0) {
    note(app, kind, "bridge compose_set not run", `the installed DesertFox CLI does not know mail ${unknown.join(" and mail ")}`);
    return;
  }
  await open_inbox(instance);
  await instance.ask("tell_desertbird", 20000, { message: { desertbird_settings: { ...BASE_SETTINGS, bridge_share_headers: true, bridge_share_bodies: true, bridge_allow_drafts: true } } });
  let connected = desertfox("state");
  for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
    await sleep(500);
    connected = desertfox("state");
  }
  check(app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected));
  if (connected.status !== 0) return;

  // An HTML reply with the quote and the signature, opened by the key.
  await wait_for_state(instance, mail_window_ready);
  await instance.press(["-k", "F6"]);
  await instance.ask("select:inbox-s2@fixture.invalid", 30000);
  await wait_for_state(instance, selects_inbox_s2);
  await instance.press(["r"]);
  const ready = (tab) => (tab.body ?? "").includes("Body of inbox-s2.");
  const opened = await wait_for_state(instance, { ...compose_opens(ready), what: "the reply compose window", until: (now) => compose_windows(now).some((window) => window.tabs.some(ready)) });
  await sleep(1000);
  const window = compose_windows(opened).find((entry) => entry.tabs.some(ready));
  check(app, kind, "the reply is an HTML window that knows the message it answers", window?.tabs[0]?.is_plain === false && typeof window.tabs[0].related_message_id === "number", JSON.stringify(window?.tabs[0]?.related_message_id));
  const window_id = window?.id;

  const mail_compose = () => desertfox("mail", "compose");
  let read = mail_compose();
  check(app, kind, "mail compose answers ok with a revision, an empty own text and the quote", read.status === 0 && revision_of(read) !== undefined && own_text_of(read) === "" && read.out.includes("Body of inbox-s2."), show(read));
  const first = revision_of(read);
  if (first === undefined) return;

  // The owner types one letter after the read: the old revision is refused and nothing changes.
  const focused = run("compose.focus", "body");
  check(app, kind, "run compose.focus body answers ok", focused.status === 0, show(focused));
  await instance.press(["y"]);
  const typed = await wait_for_state(instance, { what: "the typed y in the body", until: (now) => compose_windows(now).some((entry) => entry.id === window_id && (entry.tabs[0]?.body ?? "").length > (window.tabs[0].body ?? "").length), timeout_ms: 8000 });
  const body_path = `${piece_dir}/compose_set_body.txt`;
  writeFileSync(body_path, NEW_TEXT);
  const set = (revision) => desertfox("mail", "compose-set", "--revision", revision, "--body-file", body_path);
  let answer = set(first);
  check(app, kind, "mail compose-set with the old revision is refused", answer.status !== 0 && answer.out.includes(CHANGED), show(answer));
  const after_refusal = (await instance.ask("state")).windows.find((entry) => entry.id === window_id)?.tabs[0]?.body;
  check(app, kind, "the refused replace changed nothing", after_refusal === compose_windows(typed).find((entry) => entry.id === window_id)?.tabs[0]?.body, "the body differs");

  read = mail_compose();
  const second = revision_of(read);
  check(app, kind, "a read after typing gives another revision and the typed letter as the own text", second !== undefined && second !== first && own_text_of(read) === "y", `${first} -> ${second}, ${show(read)}`);
  answer = set(second ?? first);
  check(app, kind, "mail compose-set with the fresh revision answers ok", answer.status === 0, show(answer));
  const html = (await wait_for_state(instance, { what: "the replaced text in the body", until: (now) => (compose_windows(now).find((entry) => entry.id === window_id)?.tabs[0]?.html ?? "").includes("Replaced"), timeout_ms: 8000 })).windows.find((entry) => entry.id === window_id).tabs[0].html;
  check(app, kind, "the new text reads back escaped, not as markup", html.includes("Replaced &lt;b&gt;text&lt;/b&gt; &amp; more") && !html.includes("<b>text"), JSON.stringify(html.slice(-500)));
  check(app, kind, "the quote and the signature are still there and the text sits between them", html.indexOf("Body of inbox-s2.") < html.indexOf("Replaced") && html.indexOf("Replaced") < html.indexOf("E2E signature line") && !html.includes(">y<"), JSON.stringify(html.slice(-500)));
  read = mail_compose();
  check(app, kind, "mail compose reads the new own text back", read.status === 0 && own_text_of(read) === NEW_TEXT && revision_of(read) !== second, show(read));
  check(app, kind, "the app survived", instance.exited() === null);
  await instance.ask("close_compose");
}

export const piece = {
  kind: "bridge_compose_set",
  section: "main",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run: (instance, ctx) => run_bridge_compose_set(instance, ctx),
};
