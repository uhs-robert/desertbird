// `mail draft` for an HTML identity with a signature: the saved draft is HTML, the body is escaped text, a bare https address is a link, and a reply keeps the quote and the signature.
// Kind "bridge_draft_html_top" replies above the quote with the signature above it, where the text must come first.

import { existsSync, writeFileSync } from "node:fs";
import { sleep, mail_window_ready } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, bridge_cli, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge", "compose"];

const BODY = "Hello <b>there</b> & welcome\nSee https://example.org/path?a=1&b=2. Not javascript:alert(1) or http://example.org\n";

/** The body path, the bridge host and the permission to draft. Answers the `desertfox` caller, or undefined when this machine or this run has no bridge. */
async function connect_bridge(instance, ctx) {
  const { check, note, wait_for_state } = ctx;
  const { app, kind } = instance;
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
  return { desertfox, show };
}

async function run_bridge_drafts_html(instance, ctx) {
  const { check, note, report } = ctx;
  const { app, kind } = instance;
  const bridge = await connect_bridge(instance, ctx);
  if (!bridge) return;
  const { desertfox, show } = bridge;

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

  // Markdown: the saved draft must still hold the add-on's inline styles after Thunderbird's save, since a recipient sees only that.
  const markdown_path = `${ctx.piece_dir}/body.md`;
  writeFileSync(markdown_path, "Quote and table:\n\n> a quoted line\n\n| Name | Qty |\n|:--|--:|\n| apple | 3 |\n");
  answer = desertfox("mail", "draft", "--to", "ann@example.org", "--subject", "E2E markdown draft", "--markdown", "--body-file", markdown_path);
  check(app, kind, "mail draft --markdown answers ok", answer.status === 0, show(answer));
  raw = (await instance.ask("newest_draft_raw", 30000)).raw ?? "";
  const style_of = (tag) => new RegExp(`<${tag}\\s[^>]*style="([^"]*)"`).exec(raw)?.[1] ?? "";
  check(app, kind, "the saved Markdown draft is HTML with a table and a quote", /<table\b/.test(raw) && /<blockquote\b/.test(raw), JSON.stringify(raw.slice(-900)));
  check(app, kind, "the saved table keeps its collapsed borders", /border-collapse:\s*collapse/.test(style_of("table")), JSON.stringify(style_of("table")));
  check(app, kind, "the saved cells keep border and padding, and the header is bold", /border:\s*1px solid/.test(style_of("td")) && /padding/.test(style_of("td")) && /font-weight:\s*bold/.test(style_of("th")), `td ${style_of("td")} th ${style_of("th")}`);
  check(app, kind, "the saved quote keeps its bar and is not a cite quote", /border-left/.test(style_of("blockquote")) && !/<blockquote[^>]*type=/.test(raw), JSON.stringify(style_of("blockquote")));
  check(app, kind, "the saved Markdown draft sets no text color or background", !/(?:^|[;"\s])(?:color|background(?:-color)?):/.test([style_of("table"), style_of("td"), style_of("th"), style_of("blockquote")].join(";")));
  await instance.ask("open_newest_draft", 20000);
  await sleep(2500);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_bridge_draft_markdown`), name: "bridge_draft_markdown", line: "the saved Markdown draft shown as a message, with a table and a quote" });
  await instance.ask("close_message_windows", 20000);

  check(app, kind, "the app survived the drafts", instance.exited() === null);
}

async function run_bridge_drafts_html_top(instance, ctx) {
  const { check } = ctx;
  const { app, kind } = instance;
  const bridge = await connect_bridge(instance, ctx);
  if (!bridge) return;
  const { desertfox, show } = bridge;

  const reply_id = (await instance.ask("message_api_id", 20000, { header_id: "inbox-s2@fixture.invalid" })).id;
  check(app, kind, "the message to reply to is found", typeof reply_id === "number", `id ${reply_id}`);
  if (typeof reply_id !== "number") return;
  const markdown_path = `${ctx.piece_dir}/reply.md`;
  writeFileSync(markdown_path, "Hello **there** and welcome\n");
  const answer = desertfox("mail", "draft", "--reply-to", String(reply_id), "--subject", "Re: E2E top reply", "--markdown", "--body-file", markdown_path);
  check(app, kind, "mail draft --reply-to --markdown answers ok", answer.status === 0, show(answer));
  const raw = (await instance.ask("newest_draft_raw", 30000)).raw ?? "";
  const tail = JSON.stringify(raw.slice(-900));
  check(app, kind, "the saved reply starts with the text, with no empty line above it", /<body[^>]*>\s*<p>Hello <(?:b|strong)>there/.test(raw), tail);
  check(app, kind, "one blank line, then the signature, then the quote", /welcome<\/p>\s*<p><br>\s*<\/p>\s*<pre class="moz-signature"[^>]*>E2E signature line<\/pre>\s*<div class="moz-cite-prefix">/.test(raw) && raw.indexOf("Body of inbox-s2.") > raw.indexOf("moz-cite-prefix"), tail);

  check(app, kind, "the app survived the draft", instance.exited() === null);
}

export const pieces = [
  { kind: "bridge_draft_html", run: run_bridge_drafts_html },
  { kind: "bridge_draft_html_top", run: run_bridge_drafts_html_top },
].map((entry) => ({
  ...entry,
  section: "main",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
}));
