// `mail send` through the real DesertFox host and command line: the draft leaves after a y in Thunderbird, from a window nobody sees, and the answer is true when the mail server refuses, vanishes or takes the message and the Sent copy fails. The mail server is the piece's own (`smtp_sink.mjs`), the only outgoing server of the profile, and delivers nothing.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "../predicates.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { MANY_RECIPIENTS } from "../send_fixture.mjs";
import { start_smtp_sink } from "../smtp_sink.mjs";
import { BASE_SETTINGS, SETTINGS_SCRIPT, install_bridge_host, start_draft_session } from "./_bridge_shared.mjs";

export const areas = ["bridge", "compose", "cmdline"];

const KIND = "bridge_send";
const SEND_SETTINGS = { bridge_allow_send: true, bridge_share_headers: true, bridge_share_bodies: true };
const MAYBE = "may have been sent: check Sent and Outbox";
// The bottom of the window: the status bar, or the last line of a prompt.
const PROMPT_REGION = "0,695 300x24";
// The 60 s of a send, the prompt before it and the answer after it.
const PAST_SEND_LIMIT_MS = 75000;

const CONTROL_SCRIPT = `${SETTINGS_SCRIPT}
messenger.runtime.onMessageExternal.addListener((message) => {
  if (message?.find_draft) return messenger.messages.query({ headerMessageId: message.find_draft }).then(({ messages }) => messages[0]?.id ?? null);
  if (message?.delete_message) return messenger.messages.delete([message.delete_message]).then(() => true);
  if (message?.reload) return Promise.resolve((setTimeout(() => messenger.runtime.reload(), 100), true));
  return false;
});
`;

let sink = null;

async function open_session(instance, ctx) {
  const session = await start_draft_session(instance, ctx, KIND, SEND_SETTINGS);
  if (!session) return null;
  const { check, show_folder, hud_pixels, wait_pixels, wait_for } = ctx;
  const { app } = instance;
  // Thunderbird reads the drafts of the profile when the folder first shows.
  await show_folder(instance, "/Drafts");
  const draft_id = (name) => session.tell({ find_draft: `${name}@drafts.invalid` });
  await wait_for(instance, "the drafts to be listed", () => draft_id("password"), (id) => id !== null);

  const show_draft = async (id) => {
    const run = await session.start_mail("draft-show", String(id)).ended;
    return { ...run, id, revision: /^revision: (\w{32})$/m.exec(run.answer)?.[1] };
  };
  const review = async (name) => show_draft(await draft_id(name));
  const in_folder = (folder, text) => readFileSync(join(instance.profile_dir, "Mail", "Local Folders", folder), "utf8").includes(text);

  // Starts a send and waits for its prompt. `finish` then waits for the answer and counts the windows that came up meanwhile.
  const start_send = async (draft) => {
    const windows_before = session.open_windows();
    const before = await hud_pixels(instance, `${app}_before_prompt`, PROMPT_REGION);
    const run = session.start_mail("send", String(draft.id), "--revision", draft.revision);
    const shown = await wait_pixels(instance, "the send prompt", `${app}_prompt_strip`, PROMPT_REGION, (hash) => hash !== before || run.status !== null, { timeout_ms: 5000 });
    // Past the time in which the prompt ignores keys.
    await sleep(600);
    return {
      run,
      prompted: shown !== before && run.status === null,
      windows_before,
      async finish(key, timeout_ms = 20000) {
        let most_windows = session.open_windows();
        if (key) await instance.press(key === "Escape" ? ["-k", "Escape"] : [key]);
        for (const end = Date.now() + timeout_ms; run.status === null && Date.now() < end; await sleep(25)) most_windows = Math.max(most_windows, session.open_windows());
        return { status: run.status, answer: run.answer.trim(), extra_windows: most_windows - windows_before, ms: run.ms };
      },
    };
  };
  const send = async (draft, key = "y", timeout_ms) => (await start_send(draft)).finish(key, timeout_ms);
  const check_answer = (name, sent, status, text) => check(app, KIND, `${name}: the answer is "${text}"`, sent.status === status && (status === 0 ? sent.answer === text : sent.answer.includes(text)), JSON.stringify(sent));
  const check_hidden = (name, sent) => check(app, KIND, `${name}: no window came up`, sent.extra_windows === 0, `${sent.extra_windows} more`);
  const check_nothing_left = async (name, windows_before) => {
    const left = await wait_for(instance, "the windows of the send to close", async () => ({ compose: (await session.compose_windows()).length, shown: session.open_windows() }), (seen) => seen.compose === 0 && seen.shown === windows_before, { soft: true });
    check(app, KIND, `${name}: no window is left`, left.compose === 0 && left.shown === windows_before, JSON.stringify({ ...left, windows_before }));
  };
  const focus_mail = async () => {
    const main = (await instance.ask("state")).windows.find((window) => window.type === "normal");
    await instance.ask("focus_window", 20000, { windowId: main.id });
    await sleep(500);
  };
  return { ...session, focus_mail, review, show_draft, in_folder, start_send, send, check_answer, check_hidden, check_nothing_left, draft_id, app };
}

async function run_sent(instance, ctx) {
  const session = await open_session(instance, ctx);
  if (!session) return;
  const { check, shot, wait_for } = ctx;
  const { app, review, start_send, send, check_answer, check_hidden, in_folder } = session;
  const windows_before = session.open_windows();

  // The whole way of an agent: a reply written, reviewed and sent from the command line.
  const body_path = join(ctx.piece_dir, "body.txt");
  writeFileSync(body_path, "Noon is **fine**.\n");
  const original = (await instance.ask("message_api_id", 60000, { header_id: "inbox-s2@fixture.invalid" })).id;
  const saved = await session.start_mail("draft", "--reply-to", String(original), "--subject", "Re: noon", "--markdown", "--body-file", body_path).ended;
  const [, id, revision] = /^id: (\d+)\nrevision: (\w{32})$/m.exec(saved.answer) ?? [];
  check(app, KIND, "mail draft names the saved version", saved.status === 0 && revision !== undefined, JSON.stringify(saved.answer));
  const reply = await session.show_draft(Number(id));
  check(app, KIND, "mail draft-show gives the same revision and calls it sendable", reply.revision === revision && reply.answer.includes("sendable: yes") && reply.answer.includes("Subject: Re: noon"), reply.answer);
  let sent = await send(reply);
  check_answer("a reply", sent, 0, "sent");
  check_hidden("a reply", sent);
  const wire = sink.messages[0] ?? "";
  check(app, KIND, "the reply keeps its thread and its formatting, and no line of the draft leaves", sink.messages.length === 1 && /^In-Reply-To: <inbox-s2@fixture\.invalid>$/m.test(wire) && /^References: /m.test(wire) && /<(b|strong)>fine</.test(wire) && !/^X-(Mozilla|Identity)/im.test(wire), wire.slice(0, 1500));
  await wait_for(instance, "the Sent copy", async () => in_folder("Sent", "Subject: Re: noon"), Boolean);
  check(app, KIND, "a copy is in Sent and the draft is gone", in_folder("Sent", "Subject: Re: noon") && (await session.copies_of("Re: noon")).length === 0);
  const replied = () => {
    const inbox = readFileSync(join(instance.profile_dir, "Mail", "Local Folders", "Inbox"), "utf8").split(/^From /m).find((text) => text.includes("Message-ID: <inbox-s2@fixture.invalid>"));
    return (parseInt(/^X-Mozilla-Status: (\w+)/m.exec(inbox)?.[1] ?? "0", 16) & 2) !== 0;
  };
  check(app, KIND, "the original is marked replied", await wait_for(instance, "the replied mark", async () => replied(), Boolean, { soft: true }));
  sent = await send(reply, null);
  check_answer("a repeat", sent, 1, "not sent: the draft was already sent");

  const typical = await review("typical");
  let started = await start_send(typical);
  await shot("send_prompt", "The prompt of a typical draft: sender, two To, Cc, Bcc, Reply-To, subject and two attachments, all readable");
  sent = await started.finish("y");
  check_answer("a draft with Bcc and attachments", sent, 0, "sent");
  check_hidden("a draft with Bcc and attachments", sent);
  const typical_wire = sink.messages[1] ?? "";
  check(app, KIND, "every recipient gets it, Bcc shows to nobody, and both attachments go along", JSON.stringify(sink.recipients[1]) === JSON.stringify(["dana@example.org", "lee@example.org", "sam@example.org", "audit@example.org"]) && !/audit@/.test(typical_wire) && typical_wire.includes("agenda.pdf") && typical_wire.includes("notes.txt"), JSON.stringify(sink.recipients[1]));

  started = await start_send(await review("many"));
  await shot("send_prompt_many", "The prompt of a draft with 20 recipients: every address on its own line, with the subject last");
  sent = await started.finish("y");
  check_answer("20 recipients", sent, 0, "sent");
  check(app, KIND, "20 recipients: each one gets it", JSON.stringify(sink.recipients[2]) === JSON.stringify(MANY_RECIPIENTS));

  started = await start_send(await review("options"));
  await shot("send_prompt_options", "The prompt names the business card, the return receipt and the delivery status notification");
  sent = await started.finish("y");
  check_answer("a draft with options", sent, 0, "sent");
  check(app, KIND, "the receipt request and the business card go out as shown", /^Disposition-Notification-To: /m.test(sink.messages[3] ?? "") && /text\/vcard/i.test(sink.messages[3] ?? ""));

  for (const name of ["second-identity", "no-key"]) {
    sent = await send(await review(name));
    check_answer(`${name}`, sent, 0, "sent");
    check(app, KIND, `${name}: it goes out from the second account's identity`, /^From: Second <second@fixture\.invalid>$/m.test(sink.messages.at(-1)), sink.messages.at(-1)?.slice(0, 400));
  }
  await session.check_nothing_left("after all", windows_before);
  check(app, KIND, "nothing more left than was approved", sink.messages.length === 6, `${sink.messages.length}`);
}

async function run_refused(instance, ctx) {
  const session = await open_session(instance, ctx);
  if (!session) return;
  const { check, shot, wait_for } = ctx;
  const { app, review, start_send, send, check_answer } = session;
  const windows_before = session.open_windows();

  const denied = await review("denied");
  check_answer("n", await send(denied, "n"), 1, "not sent: denied");
  check_answer("Escape", await send(denied, "Escape"), 1, "not sent: denied");
  check_answer("another revision", await send({ ...denied, revision: "0".repeat(32) }, null), 1, "not sent: the draft changed since it was reviewed");
  await session.tell({ desertbird_settings: { ...BASE_SETTINGS, ...SEND_SETTINGS, bridge_allow_send: false } });
  check_answer("the setting off", await send(denied, null), 1, "not sent: sending is off");
  await session.tell({ desertbird_settings: { ...BASE_SETTINGS, ...SEND_SETTINGS } });
  check_answer("a reminder about an attachment", await send(await review("reminder"), null), 1, "not sent: the draft has a reminder about a missing attachment");

  const probe = async (verb, ...args) => (await instance.ask("compose_probe", 20000, { verb, args })).answer;
  const open_by_hand = async (name) => {
    await probe("open_draft", `${name}@drafts.invalid`);
    await wait_for(instance, `the window of ${name}`, async () => (await session.compose_windows()).length, (count) => count === 1, { timeout_ms: 10000 });
    await sleep(1000);
  };
  for (const [name, wanted] of [["signs", { signs: true, encrypts: false }], ["encrypts", { signs: true, encrypts: true }]]) {
    await open_by_hand(name);
    const flags = await probe("security_flags");
    check(app, KIND, `${name}: Thunderbird's own window would do so`, JSON.stringify(flags) === JSON.stringify(wanted), JSON.stringify(flags));
    await ctx.close_compose(instance);
    check_answer(name, await send(await review(name), null), 1, "not sent: the sender's identity signs or encrypts its mail");
  }

  const elsewhere = await review("elsewhere");
  let started = await start_send(elsewhere);
  check(app, KIND, "opened during the prompt: the prompt shows", started.prompted);
  await probe("open_draft", "elsewhere@drafts.invalid");
  await sleep(2000);
  await session.focus_mail();
  check_answer("opened during the prompt", await started.finish("y"), 1, "not sent: the draft is open in a compose window");
  check(app, KIND, "opened during the prompt: the user's window stays", (await session.compose_windows()).length === 1 && session.open_windows() === windows_before + 1);
  check_answer("open in a window", await send(elsewhere, null), 1, "not sent: the draft is open in a compose window");
  await ctx.close_compose(instance);

  const deleted = await review("deleted");
  started = await start_send(deleted);
  await session.tell({ delete_message: deleted.id });
  check_answer("deleted during the prompt", await started.finish("y"), 1, "not sent: no such draft, or it could not be read");

  started = await start_send(await review("crowded"));
  await shot("send_prompt_crowded", "A prompt taller than the window starts at its top and says that the window is too small, where the keys stood");
  await instance.press(["y"]);
  await sleep(1500);
  check(app, KIND, "y does nothing while the prompt does not fit", started.run.status === null && sink.connections() === 0);
  check_answer("a prompt that does not fit", await started.finish("n"), 1, "not sent: denied");

  await session.check_nothing_left("after all", windows_before);
  check(app, KIND, "the mail server was never reached", sink.connections() === 0, `${sink.connections()}`);
}

// A repeat at each moment, and the caller or the add-on going away.
async function run_once_only(instance, ctx) {
  const session = await open_session(instance, ctx);
  if (!session) return;
  const { check, wait_for } = ctx;
  const { app, review, start_send, send, check_answer } = session;
  const windows_before = session.open_windows();

  const killed = await review("killed");
  let started = await start_send(killed);
  started.run.kill();
  await started.run.ended;
  await sleep(500);
  check_answer("a repeat after the caller was killed, with the prompt still up", await send(killed, null), 1, "not sent: another draft is being sent");
  await instance.press(["y"]);
  await wait_for(instance, "the mail of the killed caller", async () => sink.messages.length, (count) => count === 1, { timeout_ms: 10000 });
  await session.check_nothing_left("the killed caller", windows_before);
  check_answer("a repeat after that send", await send(killed, null), 1, "not sent: the draft was already sent");

  sink.set_mode("hold");
  const restarted = await review("restarted");
  started = await start_send(restarted);
  await instance.press(["y"]);
  await wait_for(instance, "the message to reach the server", async () => sink.messages.length, (count) => count === 2, { timeout_ms: 10000 });
  check(app, KIND, "a send that waits for the server shows no window", session.open_windows() === windows_before);
  const other = await review("queued");
  started.run.kill();
  await sleep(500);
  check_answer("another draft while one is sent", await send(other, null), 1, "not sent: another draft is being sent");
  await session.tell({ reload: true });
  const shown = await wait_for(instance, "the window of the send to show", async () => session.open_windows() - windows_before, (count) => count > 0, { timeout_ms: 10000 });
  check(app, KIND, "an add-on reload during a send shows the window", shown > 0, `${shown}`);
  await session.focus_mail();
  await session.connect();
  check_answer("a repeat after the reload", await send({ ...restarted, id: await session.draft_id("restarted") }, null), 1, "not sent: the draft may already have been sent");
  sink.set_mode("take");
  sink.release();
  await session.check_nothing_left("once the server answered", windows_before);
  check_answer("the next draft", await send(await review("queued")), 0, "sent");
  check(app, KIND, "each draft left once", sink.messages.length === 3, `${sink.messages.length}`);
}

async function run_failed(instance, ctx) {
  const session = await open_session(instance, ctx);
  if (!session) return;
  const { check, shot } = ctx;
  const { app, review, send, check_answer, check_nothing_left, in_folder } = session;
  const windows_before = session.open_windows();
  const REFUSED = "not sent: the mail server refused the message or could not be reached";

  for (const [name, mode] of [["refused-person", "refuse_rcpt"], ["refused-message", "refuse_data"]]) {
    sink.set_mode(mode);
    const draft = await review(name);
    check_answer(name, await send(draft), 1, REFUSED);
    await check_nothing_left(name, windows_before);
    check(app, KIND, `${name}: the draft stays`, (await session.show_draft(draft.id)).revision === draft.revision);
    sink.set_mode("take");
    check_answer(`${name}, tried again`, await send(draft), 0, "sent");
  }

  sink.set_mode("reset");
  const reset = await review("reset");
  let sent = await send(reset, "y", PAST_SEND_LIMIT_MS);
  check_answer("the connection breaks after the message", sent, 4, MAYBE);
  check(app, KIND, "the connection breaks after the message: its window shows", session.open_windows() > windows_before && (await session.compose_windows()).length === 1);
  await shot("send_unclear", "The compose window of the draft shows, with Thunderbird's own report over it if it has one");
  for (let tries = 0; tries < 4 && session.open_windows() > windows_before + 1; tries++) {
    await instance.press(["-k", "Escape"]);
    await sleep(700);
  }
  await instance.ask("close_compose");
  sink.set_mode("take");
  await check_nothing_left("the unclear send closed by hand", windows_before);
  check_answer("a repeat after an unclear send", await send(reset, null), 1, "not sent: the draft may already have been sent");

  const sent_file = join(instance.profile_dir, "Mail", "Local Folders", "Sent");
  const no_copy = await review("no-copy");
  chmodSync(sent_file, 0o444);
  sent = await send(no_copy);
  check_answer("the Sent copy fails", sent, 0, "sent, but no copy in Sent was confirmed: look at the window Thunderbird shows, and do not send it again");
  await sleep(1000);
  check(app, KIND, "the Sent copy fails: the window and its question show", session.open_windows() >= windows_before + 2, `${session.open_windows() - windows_before}`);
  await shot("send_no_copy", "Thunderbird asks whether to save the message, since the Sent copy failed, and its question is in front");
  await sleep(35000);
  check(app, KIND, "the Sent copy fails: nothing closes the question", session.open_windows() >= windows_before + 2);
  chmodSync(sent_file, 0o600);
  check(app, KIND, "the mail itself left once", sink.messages.filter((text) => text.includes("Subject: Draft no-copy")).length === 1 && !in_folder("Drafts", "nothing"));
}

// Nothing is ever reported here, so this one takes the 60 s of a send.
async function run_dropped(instance, ctx) {
  const session = await open_session(instance, ctx);
  if (!session) return;
  const { check, shot } = ctx;
  const { app, review, send, check_answer } = session;
  const windows_before = session.open_windows();
  sink.set_mode("drop");
  const dropped = await review("dropped");
  const sent = await send(dropped, "y", PAST_SEND_LIMIT_MS);
  check_answer("the server vanishes", sent, 4, MAYBE);
  check(app, KIND, "the server vanishes: the answer waits for the 60 s of a send", sent.ms > 58000 && sent.ms < 70000, `${sent.ms} ms`);
  await sleep(500);
  check(app, KIND, "the server vanishes: the window shows and stays", session.open_windows() > windows_before && (await session.compose_windows()).length === 1);
  await shot("send_dropped", "The compose window and the progress window show again after 60 s with no answer");
  check_answer("a repeat", await send(dropped, null), 1, "not sent: the draft may already have been sent");
  sink.close();
}

async function run_no_server(instance, ctx) {
  const session = await open_session(instance, ctx);
  if (!session) return;
  const windows_before = session.open_windows();
  sink.close();
  const draft = await session.review("no-server");
  const sent = await session.send(draft);
  session.check_answer("no server", sent, 1, "not sent: the mail server refused the message or could not be reached");
  await session.check_nothing_left("no server", windows_before);
}

async function run_question(instance, ctx, { name, wanted, line }) {
  const session = await open_session(instance, ctx);
  if (!session) return;
  const { check, shot } = ctx;
  const windows_before = session.open_windows();
  const started = await session.start_send(await session.review(name));
  await instance.press(["y"]);
  await ctx.wait_for(instance, `the question about the ${name}`, async () => session.open_windows() - windows_before, (count) => count > 0, { timeout_ms: 15000 });
  await sleep(1000);
  await shot(`send_${name}`, line);
  const sent = await started.finish(null, PAST_SEND_LIMIT_MS);
  session.check_answer(name, sent, ...wanted);
  check(session.app, KIND, `${name}: the question stays with the user`, session.open_windows() > windows_before);
  check(session.app, KIND, `${name}: no message left`, sink.messages.length === 0);
}

const send_piece = (section, run, { sink_options = () => ({}), env = {} } = {}) => ({
  kind: KIND,
  section,
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: CONTROL_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  before_start: async ({ piece_dir }) => {
    mkdirSync(piece_dir, { recursive: true });
    sink = await start_smtp_sink(sink_options(piece_dir));
    Object.assign(process.env, env, { E2E_SMTP_PORT: String(sink.port) });
    return null;
  },
  run: (instance, ctx) =>
    run(instance, ctx).finally(() => {
      sink.close();
      for (const name of ["E2E_SMTP_PORT", ...Object.keys(env)]) delete process.env[name];
    }),
  deadline_s: LONG_PIECE_DEADLINE_S,
});

export const pieces = [
  send_piece("sent", run_sent),
  send_piece("refused", run_refused),
  send_piece("once_only", run_once_only),
  send_piece("failed", run_failed),
  send_piece("dropped", run_dropped),
  send_piece("no_server", run_no_server),
  send_piece("certificate", (instance, ctx) => run_question(instance, ctx, { name: "certificate", wanted: [1, "not sent: the certificate of the mail server is not trusted"], line: "Thunderbird asks about the certificate of the mail server" }), { sink_options: (cert_dir) => ({ cert_dir }), env: { E2E_SMTP_TLS: "1" } }),
  send_piece("password", (instance, ctx) => (sink.set_mode("ask_password"), run_question(instance, ctx, { name: "password", wanted: [4, MAYBE], line: "Thunderbird asks for the password of the mail server" })), { env: { E2E_SMTP_AUTH: "e2e" } }),
];
