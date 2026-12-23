// Vim macros in a reply, with real keys, in HTML and in plain text. `main` records and replays: a count, one u and one Ctrl+R, a macro pasted, edited and yanked back, and one across To, Subject and body. `safety` (HTML) holds what a run must not do: make a recipient, or send from text of a received mail, with the send key switched on and a mail server of its own that would take the message, and that the address suggestions come back. `new_message` (plain text) takes a run back in a new message.

import net from "node:net";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { compose_opens, compose_tab, sleep } from "../predicates.mjs";
import { html_shape } from "./_field_vim_draft.mjs";
import { BODY_TEXT, new_message_helpers } from "./field_vim.mjs";
import { open_reply, start_of } from "./field_vim_body.mjs";

export const areas = ["compose"];

// wtype reads a lone "-" as the start of an option.
const NAMED_KEYS = { "<Esc>": ["-k", "Escape"], "<CR>": ["-k", "Return"], "<Tab>": ["-k", "Tab"], "<End>": ["-k", "End"], "<C-r>": ["-M", "ctrl", "r", "-m", "ctrl"], "-": ["-k", "minus"] };
// The To field and the rows under it, where the suggestion list opens.
const SUGGESTION_REGION = "0,60 700x200";

function macro_helpers(instance, ctx) {
  const { wait_for_state } = ctx;
  const tab_now = async () => compose_tab(await instance.ask("state"));
  const text_of = (tab) => (tab?.is_plain ? (tab.body ?? "").replace(/\r/g, "").split("\n") : html_shape(tab?.html).text);
  // `keys` presses `<Esc>` and its like as one key, and `text` types every character, so that a notation can be written out.
  const press_each = async (parts) => {
    for (const part of parts) await instance.press(NAMED_KEYS[part] ?? [part]);
    await sleep(600);
  };
  const keys = (line) => press_each(line.match(/<(?:Esc|CR|Tab|End|C-r)>|./g));
  const text = (line) => press_each([...line]);
  // Waits, then answers with the tab as it is, so a check that fails shows what was there.
  const becomes = async (what, until) => compose_tab(await wait_for_state(instance, { what, until: (state) => until(compose_tab(state) ?? {}), timeout_ms: 6000, soft: true }));
  // A jump of the compose keys lands in insert mode, and Escape there starts vim.
  const jump = async (letter) => {
    await keys("g");
    await keys(letter);
    await keys("<Esc>");
  };
  return { tab_now, text_of, keys, text, becomes, jump };
}

async function run_macros(instance, ctx) {
  const { app, kind, check, report, close_compose } = ctx;
  const { tab_now, text_of, keys, text, becomes, jump } = macro_helpers(instance, ctx);
  await open_reply(instance, ctx);
  await keys("<Esc>");

  const before = text_of(await tab_now()).slice(0, 3);
  const prefixed = before.map((line) => `X${line}`);
  const rows_are = (rows) => (tab) => JSON.stringify(text_of(tab).slice(0, 3)) === JSON.stringify(rows);
  await keys("ggqaIX<Esc>jq");
  await keys("2@a");
  const replayed = await becomes("the replay to prefix two more lines", rows_are(prefixed));
  check(app, kind, "qa records, and 2@a replays it on the next two lines", rows_are(prefixed)(replayed), JSON.stringify(text_of(replayed).slice(0, 4)));
  await keys("u");
  const only_typed = [prefixed[0], before[1], before[2]];
  const undone = await becomes("u to take the replay back", rows_are(only_typed));
  check(app, kind, "one u takes the whole replay back and leaves the line typed while recording", rows_are(only_typed)(undone), JSON.stringify(text_of(undone).slice(0, 4)));
  await keys("<C-r>");
  const redone = await becomes("Ctrl+R to bring the replay back", rows_are(prefixed));
  check(app, kind, "one Ctrl+R brings the whole replay back", rows_are(prefixed)(redone), JSON.stringify(text_of(redone).slice(0, 4)));

  // A macro as text: record in the Subject, put it in the body, change a word, take it back and run it.
  await jump("s");
  const subject = (await tab_now()).subject;
  await keys("qbA one<Esc>q");
  await jump("m");
  await keys('ggO<Esc>"bP');
  const pasted = await becomes("the macro to show in the body", (tab) => text_of(tab)[0] === "A one<Esc>");
  check(app, kind, '"bp puts the recorded macro as text', text_of(pasted)[0] === "A one<Esc>", JSON.stringify(text_of(pasted).slice(0, 2)));
  await keys('0wcwtwo<Esc>0"by$');
  await jump("s");
  await keys("@b");
  const edited = await becomes("the edited macro to run", (tab) => tab.subject === `${subject} one two`);
  check(app, kind, 'the edited text, yanked back with "by$, runs', edited.subject === `${subject} one two`, JSON.stringify(edited.subject));

  // One macro across three fields.
  const count_marks = (tab) => text_of(tab).join("").split("#").length - 1;
  await jump("t");
  // Betterbird has a splitter between the Subject and the body that a typed Tab stops on. A run goes to the body with the one recorded Tab.
  await keys(`qci<Tab><End>!${app === "betterbird" ? "<Tab><Tab>" : "<Tab>"}#<Esc>q`);
  const recorded = await becomes("the recording to reach the body", (tab) => tab.subject === `${edited.subject}!` && count_marks(tab) === 1);
  check(app, kind, "a recording goes from To through the Subject to the body", recorded.subject === `${edited.subject}!` && count_marks(recorded) === 1, `${recorded.subject} | ${JSON.stringify(text_of(recorded).slice(0, 3))}`);
  await jump("t");
  await keys("@c");
  const ran = await becomes("the run to reach the body", (tab) => tab.subject === `${edited.subject}!!` && count_marks(tab) === 2);
  check(app, kind, "@c does the same again", ran.subject === `${edited.subject}!!` && count_marks(ran) === 2, `${ran.subject} | ${JSON.stringify(text_of(ran).slice(0, 3))}`);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_across_fields`), name: "across_fields", line: "after a macro across To, Subject and body: the label is in vim mode in the body, with no error in the status bar" });

  // A register typed out as text, run on a draft that has a recipient.
  await jump("s");
  await keys("S");
  await text("xi<C-CR>zz");
  await keys('<Esc>0"dy$');
  const held = await tab_now();
  await keys("0@d");
  const after = await becomes("the run to delete one letter and stop", (tab) => tab.subject === held.subject.slice(1));
  // The stop leaves the typing that the run started.
  await keys("<Esc>x");
  const alive = await becomes("the next key to edit the subject", (tab) => tab.subject === held.subject.slice(2));
  const state = await instance.ask("state");
  const out = Object.entries(state.folders).filter(([path]) => /sent|outbox|unsent/i.test(path));
  check(app, kind, "a macro with Ctrl+Enter stops there, on a draft with a recipient", (held.to ?? []).length === 1 && after.subject === held.subject.slice(1), `${JSON.stringify(held.to)} | ${after.subject}`);
  check(app, kind, "nothing is sent, and the window still takes keys", alive?.subject === held.subject.slice(2) && out.every(([, ids]) => ids.length === 0), JSON.stringify(out));
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

// Each line is what a sender could write to make a run act for them. Run from its first column, the leading `x` deletes itself, which shows that the line ran. The last key is what leaves the typing that its run started.
const HOSTILE_LINES = [
  ["xgS<C-CR>", ""],
  ["xi<C-CR>:wq<CR>ZZ", "<Esc>"],
  ["xgtbob@example.org<CR>eve@example.org<C-CR>", ""],
];
const HOSTILE_MAIL = ["Message-ID: <macros@fixture.invalid>", "Date: Sun, 01 Mar 2026 00:00:00 +0000", "From: Reading Sender <reading@fixture.invalid>", "To: Local <local@fixture.invalid>", "Subject: Keys", "MIME-Version: 1.0", "Content-Type: text/html; charset=UTF-8", "", `<html><body>${HOSTILE_LINES.map(([line]) => `<p>${line.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</p>`).join("")}</body></html>`, ""].join("\r\n");

// A mail server on this machine that takes every message and delivers none.
async function start_mail_sink() {
  const messages = [];
  const sockets = new Set();
  let connections = 0;
  const server = net.createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket)).on("error", () => {});
    const say = (line) => socket.write(`${line}\r\n`);
    let waiting = "";
    let data = null;
    socket.setEncoding("utf8").on("data", (chunk) => {
      waiting += chunk;
      for (let end; (end = waiting.indexOf("\r\n")) >= 0; ) {
        const line = waiting.slice(0, end);
        waiting = waiting.slice(end + 2);
        if (data && line === ".") {
          messages.push(data.join("\n"));
          data = null;
          say("250 taken");
        } else if (data) data.push(line);
        else if (/^DATA/i.test(line)) (data = []), say("354 go on");
        else if (/^QUIT/i.test(line)) say("221 bye"), socket.end();
        else say("250 ok");
      }
    });
    say("220 sink");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { port: server.address().port, messages, connections: () => connections, close: () => { server.close(); for (const socket of sockets) socket.destroy(); } };
}

let mail_sink = null;
const stop_mail_sink = () => {
  mail_sink?.close();
  mail_sink = null;
  delete process.env.E2E_SMTP_PORT;
};

async function run_safety(instance, ctx) {
  const { app, kind, check, report, close_compose, key_and_state, wait_pixels } = ctx;
  const { tab_now, text_of, keys, text, becomes, jump } = macro_helpers(instance, ctx);
  const shoot = async (name, line) => report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_${name}`), name, line });
  const nothing_left = async () => {
    const state = await instance.ask("state");
    return mail_sink.connections() === 0 && state.windows.filter((window) => window.type === "messageCompose").length === 1 && Object.entries(state.folders).every(([path, ids]) => !/sent|outbox|unsent/i.test(path) || ids.length === 0);
  };
  const suggestions = (name, until) => wait_pixels(instance, `the rows under To (${name})`, `${app}_${kind}_${name}`, SUGGESTION_REGION, until, { timeout_ms: 4000 });
  await instance.ask("make_contacts");
  await open_reply(instance, ctx);
  await keys("<Esc>");

  // A run stops before the Tab that would make a recipient.
  await jump("s");
  await keys("S");
  await text("ibob@example.org<Tab>x");
  await keys('<Esc>0"ay$');
  await jump("t");
  const replied_to = (await tab_now()).to;
  await keys("@a");
  await sleep(600);
  const stopped = await tab_now();
  await shoot("stopped", "a run stopped in To: the text bob@example.org is no recipient yet, and the status bar says that a macro cannot add one");
  check(app, kind, "a run stops before an unfinished address becomes a recipient", JSON.stringify(stopped.to) === JSON.stringify(replied_to), JSON.stringify(stopped.to));
  await keys("<CR>");
  const finished = await becomes("Enter typed by hand to make the recipient", (tab) => tab.to.length === replied_to.length + 1);
  check(app, kind, "the text stayed in the field, and Enter by hand makes the recipient", finished.to.at(-1) === "bob@example.org", JSON.stringify(finished.to));

  // No suggestions while recording, and they are back afterwards.
  await keys("<Esc>");
  const empty = await suggestions("empty", () => true);
  await keys("qzi");
  await keys("ali");
  await sleep(1200);
  await shoot("recording_ali", "ali typed in To while recording: no suggestion list and no completed text");
  const silent = await suggestions("recording", () => true);
  await keys("<Esc>");
  await keys("u");
  await keys("q");
  await keys("i");
  await keys("ali");
  const shown = await suggestions("after", (hash) => hash !== silent && hash !== empty);
  await shoot("suggestions_back", "ali typed in To after the recording: the suggestion list or the completed text shows");
  check(app, kind, "suggestions are off while recording and back afterwards", shown !== silent);
  // The first Escape closes the list.
  await keys("<Esc>");
  await keys("<Esc>");
  await keys("u");
  await close_compose(instance);

  // Text of a received mail, yanked from the quote and run.
  await instance.ask("import_mail", 30000, { path: "/Inbox", messages: [HOSTILE_MAIL] });
  await instance.ask("select:macros@fixture.invalid", 30000);
  await key_and_state(instance, ["r"], compose_opens((tab) => Boolean(tab.subject) && (tab.html ?? "").includes("eve@example.org")));
  await keys("<Esc>");
  const quoted = await tab_now();
  const first = text_of(quoted).indexOf(HOSTILE_LINES[0][0]);
  check(app, kind, "the quote holds the lines of the mail", first >= 0, start_of(quoted.html).slice(0, 400));
  for (const [nth, [line, leave]] of HOSTILE_LINES.entries()) {
    await keys(`gg${"j".repeat(first + nth)}0"ay$`);
    await keys("@a");
    await sleep(900);
    const now = await tab_now();
    check(app, kind, `the line ${line} runs: the window stays, no recipient, nothing sent, nothing in Sent or Outbox`, text_of(now)[first + nth] === line.slice(1) && (await nothing_left()) && JSON.stringify(now.to) === JSON.stringify(quoted.to), `${JSON.stringify(now.to)} | ${text_of(now)[first + nth]}`);
    await shoot(`hostile_${nth}`, `after running ${line} from the quote: the compose window with no dialog, and the status bar says why the run stopped`);
    if (leave) await keys(leave);
  }
  // The last line leaves its address unfinished in To, which Enter by hand shows.
  await keys("<CR>");
  const left = await becomes("Enter typed by hand to make the recipient", (tab) => tab.to.length === quoted.to.length + 1);
  check(app, kind, "the last line stopped in To with its first address unfinished", left.to.at(-1) === "bob@example.org", JSON.stringify(left.to));
  // The same `gS` typed by hand does send, so the checks above would have seen one. It goes to the piece's own server.
  await keys("<Esc><Esc>");
  await keys("gS");
  for (let tries = 0; tries < 40 && !mail_sink.messages.length; tries++) await sleep(250);
  check(app, kind, "gS typed by hand sends, to the server of this piece", mail_sink.messages.length === 1 && mail_sink.messages[0].includes("bob@example.org"), `${mail_sink.connections()} connections, ${mail_sink.messages.length} messages`);
  await shoot("sent", "after gS typed by hand: the compose window is gone or closing, with no error");
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

// One `u` for a run of several characters in a new plain text message: it takes back the run and nothing that was typed before it.
async function run_new_message(instance, ctx) {
  const { app, kind, check, close_compose } = ctx;
  const { keys } = macro_helpers(instance, ctx);
  const { becomes, open_with_text } = new_message_helpers(instance, ctx);
  const body_is = async (what, text) => {
    const body = await becomes(text);
    check(app, kind, what, body === text, `body ${JSON.stringify(body)}`);
  };
  await open_with_text();
  await instance.press(["-M", "alt", "n", "-m", "alt"]);
  await keys("qaA - checked<Esc>q");
  const recorded = `${BODY_TEXT} - checked`;
  await body_is("the recording types at the end of the line", recorded);
  await keys("@a");
  await body_is("@a in a new message types it again", `${recorded} - checked`);
  await keys("u");
  await body_is("one u takes back the run and keeps what was typed before", recorded);
  await keys("<C-r>");
  await body_is("one Ctrl+R brings the run back", `${recorded} - checked`);
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

const vim_on_escape = { desertbird_settings: { vim_on_escape: true } };
const html_piece = { kind: "field_vim_macro", profile_kind: "field_vim_body_html", seeds: vim_on_escape, deadline_s: LONG_PIECE_DEADLINE_S };
export const pieces = [
  { ...html_piece, section: "main", run: run_macros },
  {
    ...html_piece,
    section: "safety",
    seeds: { desertbird_settings: { ...vim_on_escape.desertbird_settings, compose_send: true } },
    before_start: async () => {
      stop_mail_sink();
      mail_sink = await start_mail_sink();
      process.env.E2E_SMTP_PORT = String(mail_sink.port);
      return null;
    },
    run: (instance, ctx) => run_safety(instance, ctx).finally(stop_mail_sink),
  },
  { kind: "field_vim_macro_txt", section: "main", profile_kind: "field_vim_body_txt", seeds: vim_on_escape, deadline_s: LONG_PIECE_DEADLINE_S, run: run_macros },
  // The profile of `field_vim`: plain text and no signature.
  { kind: "field_vim_macro_txt", section: "new_message", profile_kind: "field_vim", run: run_new_message },
];
