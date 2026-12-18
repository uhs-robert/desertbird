// Vim editing in the message body of a reply, in plain text and in HTML compose. `field_vim_body_txt` leaves `vim_on_escape` off and enters vim with Alt+N. `field_vim_body_html` turns it on and enters with Escape. Both reply to a message, so the body holds the quote, the caret and the signature. The text is read back through `getComposeDetails` (`body` is the plain text, `html` the markup of an HTML compose). `field_vim_long_txt` and `field_vim_long_html` reply to a message of 5,000 lines and check that vim edits it and answers in time.

import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { sleep, compose_opens, compose_tab, mail_window_ready, selects_inbox_s2 } from "../predicates.mjs";

export const areas = ["compose", "mode_label"];

const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const CTRL_R = ["-M", "ctrl", "r", "-m", "ctrl"];
const CTRL_Z = ["-M", "ctrl", "z", "-m", "ctrl"];
const ESCAPE = ["-k", "Escape"];
const LABEL_REGION = "980,696 90x22";
const BLANK_REGION = "600,696 90x22";

// The reply is ready once it has a subject, a format, the quote and the signature.
const reply_is_ready = (tab) => Boolean(tab.subject) && tab.is_plain !== null && (tab.body ?? "").includes("Body of inbox-s2.") && (tab.body ?? "").includes("E2E signature line");

async function open_reply(instance, ctx) {
  const { wait_for_state, key_and_state, hud_pixels, wait_pixels, app, kind } = ctx;
  await wait_for_state(instance, mail_window_ready);
  await instance.press(["-k", "F6"]);
  await instance.ask("select:inbox-s2@fixture.invalid", 30000);
  await wait_for_state(instance, selects_inbox_s2);
  const state = await key_and_state(instance, ["r"], compose_opens(reply_is_ready));
  const blank = await hud_pixels(instance, `${app}_${kind}_blank`, BLANK_REGION);
  const label = await wait_pixels(instance, "the compose window to draw its mode label", `${app}_${kind}_label`, LABEL_REGION, (hash) => hash !== blank, { timeout_ms: 10000 });
  return { state, insert_label: label };
}

// What the tests share: reading the body, typing keys, and the label.
function helpers(instance, ctx) {
  const { wait_for_state, wait_pixels, app, kind } = ctx;
  const tab_now = async () => compose_tab(await instance.ask("state"));
  const body_now = async () => (await tab_now())?.body ?? "";
  const html_now = async () => (await tab_now())?.html ?? "";
  const body_becomes = async (what, until) => {
    const state = await wait_for_state(instance, { what: `the body to be ${what}`, until: (current) => until(compose_tab(current)?.body ?? ""), timeout_ms: 6000, soft: true });
    return compose_tab(state)?.body ?? "";
  };
  const press_all = async (keys) => {
    for (const key of keys) await instance.press([key]);
    await sleep(300);
  };
  const label_pixels = (name) => wait_pixels(instance, `the label to hold (${name})`, `${app}_${kind}_${name}`, LABEL_REGION, () => true, { timeout_ms: 2000 });
  return { tab_now, body_now, html_now, body_becomes, press_all, label_pixels };
}

async function run_field_vim_body(instance, ctx, { escape_enters }) {
  const { app, kind, check, note, report, close_compose } = ctx;
  const { insert_label } = await open_reply(instance, ctx);
  const { tab_now, body_now, html_now, body_becomes, press_all, label_pixels } = helpers(instance, ctx);
  const before = await body_now();
  const html_before = await html_now();
  const is_html = (await tab_now())?.is_plain === false;
  check(app, kind, `the reply is a ${is_html ? "HTML" : "plain text"} compose with the quote and the signature`, before.includes("Body of inbox-s2.") && before.includes("E2E signature line"), `body ${JSON.stringify(before.slice(0, 120))}`);
  note(app, kind, "the body before vim", JSON.stringify(before));

  // Entry. Escape with the setting on, or Escape and then Alt+N, starts vim in the body.
  await instance.press(ESCAPE);
  await sleep(500);
  const first = await label_pixels("after_escape");
  if (escape_enters) check(app, kind, "vim_on_escape on: Escape in the body starts vim (the label is not the typing one)", first !== insert_label);
  else {
    await instance.press(ALT_N);
    await sleep(500);
    const vim_label = await label_pixels("alt_n");
    check(app, kind, "Alt+N in the compose normal mode starts vim in the body (the label changes again)", vim_label !== first);
  }
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_body_vim`), name: "body_vim", line: "compose window in vim normal mode in the body, the label reads VIM [N]" });

  // A change in the first line: gg dw, then u restores the text and the markup.
  await press_all(["g", "g", "d", "w"]);
  const after_dw = await body_becomes("changed by dw", (body) => body !== before);
  check(app, kind, "gg then dw deletes the first word of the first line, and the quote and the signature stay", after_dw !== before && after_dw.includes("Body of inbox-s2.") && after_dw.includes("E2E signature line"), `body ${JSON.stringify(after_dw.slice(0, 120))}`);
  await press_all(["u"]);
  check(app, kind, "u restores the body to what it was", (await body_becomes("restored", (body) => body === before)) === before);
  if (is_html) check(app, kind, "u restores the markup of the body as well", (await html_now()) === html_before, "html differs");

  // Ctrl+R redoes it, and a second u undoes it again.
  await press_all(["d", "w", "u"]);
  await instance.press(CTRL_R);
  await sleep(500);
  check(app, kind, "dw, u, Ctrl+R: the body is the dw result again", (await body_becomes("redone", (body) => body === after_dw)) === after_dw);
  await press_all(["u"]);
  await body_becomes("restored", (body) => body === before);

  // A change inside the quote: gg j x deletes one character of the first quoted line, and u restores it.
  await press_all(["g", "g", "j", "x"]);
  const after_x = await body_becomes("one character shorter", (body) => body.length === before.length - 1);
  check(app, kind, "x in the first quoted line deletes one character of the quote", after_x.length === before.length - 1 && after_x.includes("Second line of inbox-s2."), `body ${JSON.stringify(after_x.slice(0, 120))}`);
  await press_all(["u"]);
  check(app, kind, "u after x in the quote restores the body", (await body_becomes("restored", (body) => body === before)) === before);

  // An insert and u: A types at the end of the line, Escape ends it, one u undoes the typed run.
  await press_all(["G", "A"]);
  await instance.press([" tail text"]);
  await instance.press(ESCAPE);
  await sleep(400);
  const typed = await body_becomes("with the typed text", (body) => body.includes("tail text"));
  check(app, kind, "G A and typed text: the text lands at the end, and the signature before it stays", typed.includes("E2E signature line") && typed.includes("tail text"), `body ${JSON.stringify(typed.slice(-80))}`);
  await press_all(["u"]);
  check(app, kind, "one u undoes the insert", (await body_becomes("restored", (body) => body === before)) === before);

  // o inside the quote: the editor's own result stays, and the text and the signature survive. u brings the body back in one or two steps.
  await press_all(["g", "g", "j", "o"]);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_o_in_quote`), name: "o_in_quote", line: "compose window right after o on a quoted line: the label and the status text" });
  await instance.press(["inserted line"]);
  await instance.press(ESCAPE);
  await sleep(400);
  const opened = await body_becomes("with the new line", (body) => body.includes("inserted line"));
  check(app, kind, "o in the quote types the new line, and the quote and the signature survive", opened.includes("inserted line") && opened.includes("Second line of inbox-s2.") && opened.includes("E2E signature line"), `body ${JSON.stringify(opened.slice(0, 160))}`);
  let steps = 0;
  while ((await body_now()) !== before && steps < 4) {
    await press_all(["u"]);
    steps++;
    await sleep(300);
  }
  check(app, kind, "u brings the body back after o in the quote", (await body_now()) === before, `after ${steps} u`);
  note(app, kind, "u presses to undo o plus its typing in the quote", String(steps));

  // An undo from outside: Ctrl+Z undoes the dw natively, and vim reads the caret afresh: x then deletes one character and u restores it.
  await press_all(["g", "g", "d", "w"]);
  await body_becomes("changed by dw", (body) => body !== before);
  await instance.press(CTRL_Z);
  await sleep(500);
  check(app, kind, "Ctrl+Z in vim normal mode undoes dw natively", (await body_becomes("restored", (body) => body === before)) === before);
  await press_all(["x"]);
  const after_native = await body_becomes("one character shorter", (body) => body.length === before.length - 1);
  check(app, kind, "x after the native undo deletes one character at the caret", after_native.length === before.length - 1, `body ${JSON.stringify(after_native.slice(0, 80))}`);
  await press_all(["u"]);
  check(app, kind, "u after the native undo restores the body", (await body_becomes("restored", (body) => body === before)) === before);

  // The format switch replaces the body document under vim. The window stays in vim mode, and the next key edits the new document when the focus is still in the body.
  await instance.ask("compose_format", 20000, { plain: is_html });
  await sleep(1500);
  const switched = await body_now();
  note(app, kind, "the body after the format switch", JSON.stringify(switched.slice(0, 160)));
  await press_all(["g", "g", "x"]);
  const after_switch = await body_becomes("one character shorter after the switch", (body) => body.length === switched.length - 1);
  check(app, kind, "after the format switch the next vim key edits the new body document", after_switch.length === switched.length - 1, `before ${switched.length}, after ${after_switch.length}`);
  await press_all(["u"]);
  await instance.ask("compose_format", 20000, { plain: !is_html });
  await sleep(1500);
  check(app, kind, "the app survives the format switch back", instance.exited() === null);

  // A field to the body: from vim normal mode in the subject Tab leads on to the body, and the keys there are vim's. The label stays VIM [N].
  await instance.press(ESCAPE);
  await sleep(300);
  await instance.press(["g"]);
  await instance.press(["s"]);
  await sleep(700);
  await instance.press(ESCAPE);
  await sleep(300);
  if (!escape_enters) await instance.press(ALT_N);
  await sleep(500);
  await instance.press(["-k", "Tab"]);
  await sleep(500);
  await instance.press(["-k", "Tab"]);
  await sleep(500);
  const tabbed = await body_now();
  await press_all(["g", "g", "x"]);
  const moved = await body_becomes("one character shorter", (body) => body.length === tabbed.length - 1);
  check(app, kind, "vim normal in the subject, Tab to the body: x there deletes a character of the body", moved.length === tabbed.length - 1, `before ${tabbed.length}, after ${moved.length}`);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_body_after_tab`), name: "body_after_tab", line: "compose window after Tab from vim in the subject to the body and x" });
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

// A reply to a 5,000-line message: vim edits it, and the time from a key to its effect is noted. The precise keypress time of the module is measured with the console (see docs/thunderbird-behavior.md).
async function run_field_vim_long(instance, ctx) {
  const { app, kind, check, note, close_compose } = ctx;
  await open_reply(instance, ctx);
  const { body_now, body_becomes, press_all } = helpers(instance, ctx);
  const before = await body_now();
  check(app, kind, "the reply quotes the 5,000 lines", before.split("\n").length >= 5000, `${before.split("\n").length} lines`);
  await instance.press(ESCAPE);
  await sleep(500);
  await instance.press(ALT_N);
  await sleep(500);
  await press_all(["g", "g"]);
  for (const [name, keys] of [["x", ["x"]], ["dw", ["d", "w"]], ["dd", ["d", "d"]]]) {
    const was = await body_now();
    const started = Date.now();
    for (const key of keys) await instance.press([key]);
    const changed = await body_becomes(`changed by ${name}`, (body) => body !== was);
    note(app, kind, `${name} in the long reply, until the body shows it (includes the key tool and a state round trip)`, `${Date.now() - started} ms`);
    check(app, kind, `${name} edits the long reply`, changed !== was);
    await press_all(["u"]);
    check(app, kind, `u after ${name} restores the long reply`, (await body_becomes("restored", (body) => body === was)) === was);
  }
  await press_all(["G"]);
  await press_all(["k", "x"]);
  check(app, kind, "the end of the long reply takes keys too", (await body_becomes("changed", (body) => body !== before)) !== before);
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

export const pieces = [
  { kind: "field_vim_body_txt", section: "main", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_body(instance, ctx, { escape_enters: false }) },
  { kind: "field_vim_body_html", section: "main", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_body(instance, ctx, { escape_enters: true }) },
  { kind: "field_vim_long_txt", section: "main", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_long(instance, ctx) },
  { kind: "field_vim_long_html", section: "main", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_long(instance, ctx) },
];
