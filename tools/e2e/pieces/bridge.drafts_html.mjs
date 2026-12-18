// `mail draft` for an HTML identity with a signature: the saved draft is HTML, the body is escaped text, a bare https address is a link, and a reply keeps the quote and the signature.

import { existsSync, writeFileSync } from "node:fs";
import { sleep, mail_window_ready } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, bridge_cli, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge", "compose"];

const BODY = "Hello <b>there</b> & welcome\nSee https://example.org/path?a=1&b=2. Not javascript:alert(1) or http://example.org\n";

async function run_bridge_drafts_html(instance, ctx) {
  const { check, note, wait_for_state } = ctx;
  const app = instance.app;
  const kind = "bridge_draft_html";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) {
    note(app, kind, "bridge drafts not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
    return;
  }
  const { desertfox, show } = bridge_cli(ctx.piece_dir);
  await wait_for_state(instance, mail_window_ready);
  await instance.ask("tell_desertbird", 20000, { message: { desertbird_settings: { ...BASE_SETTINGS, bridge_allow_drafts: true } } });
  let connected = desertfox("state");
  for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
    await sleep(500);
    connected = desertfox("state");
  }
  check(app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected));
  if (connected.status !== 0) return;

  const body_path = `${ctx.piece_dir}/body.txt`;
  writeFileSync(body_path, BODY);
  const draft = (...words) => desertfox("mail", "draft", "--subject", "E2E html draft", ...words, "--body-file", body_path);

  let answer = draft("--to", "ann@example.org");
  check(app, kind, "mail draft for a new message answers ok", answer.status === 0, show(answer));
  let raw = (await instance.ask("newest_draft_raw", 30000)).raw ?? "";
  check(app, kind, "the new draft is an HTML message", /Content-Type: text\/html/i.test(raw), JSON.stringify(raw.slice(0, 300)));
  check(app, kind, "markup and the ampersand in the body read back escaped", /Hello &lt;b&gt;there&lt;\/b&gt; &amp; welcome/.test(raw) && !/<b>there/.test(raw), JSON.stringify(raw.slice(-600)));
  check(app, kind, "the bare https address is a link with the address as its text", /<a [^>]*href="https:\/\/example\.org\/path\?a=1&amp;b=2"[^>]*>https:\/\/example\.org\/path\?a=1&amp;b=2<\/a>/.test(raw), JSON.stringify(raw.slice(-600)));
  // Thunderbird itself wraps address-like text in a `moz-txt-link-*` link when it writes a message, so only a link without that class is the add-on's.
  const own_links = [...raw.matchAll(/<a (?![^>]*moz-txt-link)[^>]*href="([^"]*)"/g)].map((found) => found[1]);
  check(app, kind, "the add-on makes a link for the https address only", own_links.length === 1 && own_links[0].startsWith("https://example.org/") && raw.includes("javascript:alert(1)"), JSON.stringify(own_links));
  check(app, kind, "the body sits above the signature", raw.indexOf("welcome") >= 0 && raw.indexOf("welcome") < raw.indexOf("E2E signature line"), `body at ${raw.indexOf("welcome")}, signature at ${raw.indexOf("E2E signature line")}`);

  const reply_id = (await instance.ask("message_api_id", 20000, { header_id: "inbox-s2@fixture.invalid" })).id;
  check(app, kind, "the message to reply to is found", typeof reply_id === "number", `id ${reply_id}`);
  if (typeof reply_id !== "number") return;
  answer = draft("--reply-to", String(reply_id));
  check(app, kind, "mail draft --reply-to answers ok", answer.status === 0, show(answer));
  raw = (await instance.ask("newest_draft_raw", 30000)).raw ?? "";
  const at_body = raw.indexOf("welcome");
  const at_quote = raw.indexOf("Body of inbox-s2.");
  const at_signature = raw.indexOf("E2E signature line");
  check(app, kind, "the reply draft holds the body, the quote and the signature in that order", at_body >= 0 && at_quote > at_body && at_signature > at_quote, `body ${at_body}, quote ${at_quote}, signature ${at_signature}`);
  check(app, kind, "the reply draft goes to the Reply-To address", /^To:.*reply-to-s2@fixture\.invalid/im.test(raw), JSON.stringify(raw.slice(0, 400)));
  check(app, kind, "the app survived the drafts", instance.exited() === null);
}

export const piece = {
  kind: "bridge_draft_html",
  section: "main",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run: (instance, ctx) => run_bridge_drafts_html(instance, ctx),
};
