// Vim editing in the message body of a reply, in plain text and in HTML compose. `field_vim_body_txt` leaves `vim_on_escape` off and enters vim with Alt+N. `field_vim_body_html` turns it on and enters with Escape. Both reply to a message, so the body holds the quote, the caret and the signature. The text is read back through `getComposeDetails` (`body` is the plain text, `html` the markup of an HTML compose). `field_vim_body_txt/wrapped_rows` moves by screen row in a long line and turns `vim_wrapped_rows` off and on. `field_vim_body_txt/last_row` and `field_vim_body_html/last_row` change the last line of a body with VU and Vr-, then u and Ctrl+R, and the html one presses Ctrl+R after a refused edit. `field_vim_long_txt` and `field_vim_long_html` reply to a message of 5,000 lines and check that vim edits it and answers in time. `field_vim_rich_html` yanks, deletes and puts lines with links, images, formatting and list items, and its section `remote` does so in quotes with an image that the window blocks.

import http from "node:http";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { CTRL, sleep, compose_opens, compose_tab, mail_window_ready, selects_inbox_s2 } from "../predicates.mjs";
import { compare_draft, draft_view, html_shape } from "./_field_vim_draft.mjs";
import { HOSTILE_MESSAGE_ID } from "../reading_fixture.mjs";

export const areas = ["compose", "mode_label"];

const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const CTRL_R = ["-M", "ctrl", "r", "-m", "ctrl"];
const CTRL_Z = ["-M", "ctrl", "z", "-m", "ctrl"];
const ESCAPE = ["-k", "Escape"];
const LABEL_REGION = "980,696 90x22";
const BLANK_REGION = "600,696 90x22";
// The text area of the compose window below the header fields. A scrolled body draws other lines, so its pixels change; the caret blinks, so a view is the set of several samples.
const BODY_REGION = "40,250 980x430";
// A point of the body text in the compose window, over the attribution line, the first line of the body. HTML compose draws its formatting bar above it.
const BODY_CLICK = { plain: [300, 222], html: [400, 259] };

// The reply is ready once it has a subject, a format, the quote and the signature.
const reply_is_ready = (tab) => Boolean(tab.subject) && tab.is_plain !== null && (tab.body ?? "").includes("Body of inbox-s2.") && (tab.body ?? "").includes("E2E signature line");

export async function open_reply(instance, ctx, { first = true } = {}) {
  const { wait_for_state, key_and_state, hud_pixels, wait_pixels, app, kind } = ctx;
  await wait_for_state(instance, mail_window_ready);
  if (first) await instance.press(["-k", "F6"]);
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

// A plain text compose wraps at 72 columns, so 25 words of 8 characters make rows that start 72 characters apart.
const LONG_LINE = "abcdefg ".repeat(25).trim();
const ROW_CHARS = 72;

async function run_field_vim_wrapped_rows(instance, ctx) {
  const { app, kind, check, open_command_line, report, close_compose } = ctx;
  await open_reply(instance, ctx);
  const { body_now, press_all } = helpers(instance, ctx);
  const caret = async () => (await instance.ask("compose_probe", 20000, { verb: "read", args: [] })).answer.body.caret;
  const caret_after = async (...keys) => {
    await press_all(keys);
    return await caret();
  };
  await instance.press(ESCAPE);
  await sleep(500);
  await instance.press(ALT_N);
  await sleep(500);
  await press_all(["g", "g", "O"]);
  await instance.press([LONG_LINE]);
  await instance.press(ESCAPE);
  await sleep(500);

  const top = await caret_after("g", "g");
  const rows = [await caret_after("j"), await caret_after("j"), await caret_after("k")];
  check(app, kind, "j and k move one wrapped row inside a long line", top === 0 && rows.join() === [ROW_CHARS, 2 * ROW_CHARS, ROW_CHARS].join(), `caret ${top}, then ${rows.join(", ")}`);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_wrapped_row`), name: "wrapped_row", line: "a reply with a long line wrapped to three rows, the vim cursor at the start of the second row" });
  await press_all(["k"]);
  await instance.press(["-k", "Down"]);
  await sleep(300);
  const down = await caret();
  await instance.press(["-k", "Up"]);
  await sleep(300);
  const up = await caret();
  check(app, kind, "the Down and Up arrows move by wrapped row too", down === ROW_CHARS && up === 0, `caret ${down}, then ${up}`);
  const by_g = [await caret_after("g", "j"), await caret_after("g", "$"), await caret_after("g", "0"), await caret_after("g", "k")];
  check(app, kind, "gj, g$, g0 and gk work on the wrapped row", by_g[0] === ROW_CHARS && by_g[1] === 2 * ROW_CHARS - 1 && by_g[2] === ROW_CHARS && by_g[3] === 0, `caret ${by_g.join(", ")}`);
  const counted = await caret_after("g", "g", "1", "j");
  check(app, kind, "a typed count goes by lines of the text", counted === LONG_LINE.length, `caret ${counted}`);
  const before_dj = await body_now();
  await press_all(["g", "g", "d", "j"]);
  const after_dj = await body_now();
  check(app, kind, "dj deletes exactly the first two lines of the text, the whole long line included", after_dj === before_dj.split("\n").slice(2).join("\n"), `before ${JSON.stringify(before_dj.slice(LONG_LINE.length - 16, LONG_LINE.length + 120))} after ${JSON.stringify(after_dj.slice(0, 120))}`);
  await press_all(["u"]);
  check(app, kind, "u brings both lines back", (await body_now()) === before_dj);

  // The setting changes on the command line of the main window, while the compose window stays open in vim mode.
  const { windows } = await instance.ask("state");
  const window_of = (type) => windows.find((window) => window.type === type).id;
  const run_in_main_window = async (line) => {
    await instance.ask("focus_window", 20000, { windowId: window_of("normal") });
    await sleep(800);
    await open_command_line(instance, [":"], { attempts: 2, timeout_ms: 4000 });
    await instance.press([line]);
    await sleep(500);
    await instance.press(["-k", "Return"]);
    await sleep(1500);
    await instance.ask("focus_window", 20000, { windowId: window_of("messageCompose") });
    await sleep(800);
  };
  await run_in_main_window("toggle vim_wrapped_rows");
  const off = await caret_after("g", "g", "j");
  check(app, kind, ":toggle vim_wrapped_rows reaches the open window: j goes by lines", off === LONG_LINE.length, `caret ${off}`);
  const off_gj = await caret_after("g", "g", "g", "j");
  check(app, kind, "with the setting off gj still moves by wrapped row", off_gj === ROW_CHARS, `caret ${off_gj}`);
  await run_in_main_window("set vim_wrapped_rows true");
  const on = await caret_after("g", "g", "j");
  check(app, kind, ":set vim_wrapped_rows true reaches the open window: j goes by row again", on === ROW_CHARS, `caret ${on}`);
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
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

  // A large edit after older typing. 200p puts 200 rows as one group, and VG~ over all of them then changes each row with a cut of its own, which is the many-cut edit whose undo steps the walk skips unread. The undos go back one group at a time: u gives the body after the put, then the body before it with the older typing, then the body before the older typing. The real editor makes at least one native undo step per changed row, so the first u must walk them all and stop at the group.
  await press_all(["G", "A"]);
  await instance.press([" older"]);
  await instance.press(ESCAPE);
  await sleep(400);
  const older = await body_becomes("with the older typing", (body) => body.includes("older"));
  await press_all(["g", "g", "y", "y", "2", "0", "0", "p"]);
  const rows_of = (body) => body.split("\n").length;
  const put = await body_becomes("with 200 more rows", (body) => rows_of(body) >= rows_of(older) + 200);
  check(app, kind, "200p after older typing puts 200 rows", rows_of(put) >= rows_of(older) + 200, `${rows_of(put)} rows, was ${rows_of(older)}`);
  await press_all(["g", "g", "V", "G", "~"]);
  const swapped = await body_becomes("with the case of every row changed", (body) => body !== put);
  check(app, kind, "VG~ over the 207 rows changes the text and keeps the row count", swapped !== put && rows_of(swapped) === rows_of(put), `${rows_of(swapped)} rows`);
  const undo_started = Date.now();
  await press_all(["u"]);
  const after_swap_undo = await body_becomes("back to the put", (body) => body === put);
  note(app, kind, "ms from u to the body restored after VG~ over 207 rows (the 300 ms of press_all included)", String(Date.now() - undo_started));
  check(app, kind, "one u after VG~ over 207 rows restores the body exactly as it was after the put", after_swap_undo === put, `${rows_of(after_swap_undo)} rows`);
  await press_all(["u"]);
  check(app, kind, "the next u undoes the 200-row put and keeps the older typing", (await body_becomes("with the put gone", (body) => body === older)) === older);
  await press_all(["u"]);
  check(app, kind, "the third u undoes the older typing", (await body_becomes("restored", (body) => body === before)) === before);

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

  // dd on the line right above the quote (the attribution) and right above the signature. The neighbours must stay in their blocks: the quoted text in its blockquote and the signature in its own block. The markup is noted for a reader, and the checks read it.
  // In plain text the blank line right above the `-- ` of the signature has a caret position, so the second case runs in both formats.
  for (const [name, keys] of [["above the quote", ["g", "g", "d", "d"]], ["above the signature", ["G", "k", "k", "d", "d"]]]) {
    for (const key of keys) {
      await instance.press([key]);
      await sleep(250);
    }
    await sleep(500);
    const html_after = await html_now();
    const body_after = await body_now();
    note(app, kind, `the markup after dd ${name}`, JSON.stringify(html_after));
    const quote_kept = is_html ? /<blockquote[^>]*>(?:(?!<\/blockquote>)[\s\S])*Body of inbox-s2\.(?:(?!<\/blockquote>)[\s\S])*Second line of inbox-s2\./.test(html_after) : /> Body of inbox-s2\.\n> Second line of inbox-s2\./.test(body_after);
    const signature_kept = is_html ? /moz-signature[^>]*>(?:(?!<\/pre>|<\/div>)[\s\S])*E2E signature line/.test(html_after) || /-- (?:<br>|\n)(?:(?!<\/div>)[\s\S])*E2E signature line/.test(html_after) : body_after.endsWith("-- \nE2E signature line");
    check(app, kind, `dd ${name}: the quote and the signature stay in their blocks`, quote_kept && signature_kept, `quote ${quote_kept}, signature ${signature_kept}, html ${JSON.stringify(html_after.slice(0, 400))}`);
    await press_all(["u"]);
    await body_becomes("restored", (body) => body === before);
  }

  // A real mouse click in the body, in vim normal mode and in VIM [I]: it puts the caret where it lands, and the next key works from there. A miss shows as a change at the end of the text.
  await instance.click(...BODY_CLICK[is_html ? "html" : "plain"]);
  await sleep(500);
  await press_all(["x"]);
  const clicked = await body_becomes("one character shorter after the click", (body) => body.length === before.length - 1);
  const at = [...before].findIndex((char, index) => char !== clicked[index]);
  check(app, kind, "a click in the body moves the vim caret: x then deletes the character under it, not one at the old caret or the end", clicked.length === before.length - 1 && at > 0 && at < before.length - 2, `removed at ${at} of ${before.length}`);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_body_click`), name: "body_click", line: "compose window after a click in the body and x in vim normal mode: one character of the clicked text is gone" });
  await press_all(["u"]);
  await body_becomes("restored", (body) => body === before);
  await press_all(["i"]);
  await instance.click(...BODY_CLICK[is_html ? "html" : "plain"]);
  await sleep(500);
  await instance.press(["Z"]);
  await sleep(300);
  const typed_at = await body_becomes("with the typed Z", (body) => body.length === before.length + 1);
  const typed_index = [...before].findIndex((char, index) => char !== typed_at[index]);
  check(app, kind, "a click in VIM [I] moves the caret, and the typed letter lands there", typed_at.length === before.length + 1 && typed_index > 0 && typed_index < before.length - 2, `typed at ${typed_index} of ${before.length}`);
  await instance.press(ESCAPE);
  await sleep(300);
  await press_all(["u"]);
  check(app, kind, "u undoes the typed letter after the click", (await body_becomes("restored", (body) => body === before)) === before);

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
  const { app, kind, check, note, report, close_compose, hud_pixels } = ctx;
  await open_reply(instance, ctx);
  const { body_now, body_becomes, press_all } = helpers(instance, ctx);
  const before = await body_now();
  check(app, kind, "the reply quotes the 5,000 lines", before.split("\n").length >= 5000, `${before.split("\n").length} lines`);
  await instance.press(ESCAPE);
  await sleep(500);
  await instance.press(ALT_N);
  await sleep(500);
  // The caret has to stay in view without an edit: gg and G move it a whole reply away, and the body has to follow. Each step must change the view the step before left, so a body that never scrolls fails whatever it showed first. A view is three samples of the text area, since the caret blinks.
  const view_of = async (name) => new Set([await hud_pixels(instance, `${app}_${kind}_${name}_1`, BODY_REGION), await sleep(250), await hud_pixels(instance, `${app}_${kind}_${name}_2`, BODY_REGION), await sleep(250), await hud_pixels(instance, `${app}_${kind}_${name}_3`, BODY_REGION)].filter(Boolean));
  const differs = (first, second) => [...first].every((hash) => !second.has(hash));
  await press_all(["g", "g"]);
  await sleep(500);
  const top_view = await view_of("view_top");
  await press_all(["G"]);
  await sleep(500);
  const bottom_view = await view_of("view_bottom");
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_after_G`), name: "after_G", line: "the long reply after G with no edit: the last lines and the caret are in view" });
  check(app, kind, "G scrolls the body down to the caret with no edit", differs(top_view, bottom_view));
  await press_all(["g", "g"]);
  await sleep(500);
  const top_again = await view_of("view_top_again");
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_after_gg`), name: "after_gg", line: "the long reply after gg with no edit: the first lines and the caret are in view" });
  check(app, kind, "gg scrolls the body up to the caret with no edit", differs(bottom_view, top_again));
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

export const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mP8z8Dwn4EIwDiqEAAbFwL+0PXeNQAAAABJRU5ErkJggg==";
export const IMAGE = `<img src="data:image/png;base64,${PNG}" alt="px" width="8" height="8">`;
// Three paragraphs put in front of an HTML reply: a link, plain text and an inline image.
const HTML_ROWS = `<p>alpha <a href="https://example.org/a">link</a> one</p><p>beta two</p><p>gamma ${IMAGE} three</p>`;
const MARKER = /[\ufffc\u2060]/;
const first_error = (...errors) => errors.find(Boolean) ?? null;

// [name, keys, check(lines_before, lines_after, counts)]: the lines are what a reader sees, an image reads as [IMG]. A check answers null or what went wrong.
const HTML_EDITS = [
  ["J joins two paragraphs and keeps the link", "ggJ", (_before, after, counts) => first_error(after[0] === "alpha link one beta two" ? null : `joined line ${JSON.stringify(after[0])}`, counts.a === 1 ? null : `${counts.a} links`, counts.img === 1 ? null : `${counts.img} images`)],
  ["dd then p moves a line", "ggddp", (_before, after) => (JSON.stringify(after.slice(0, 3)) === JSON.stringify(["beta two", "alpha link one", "gamma [IMG] three"]) ? null : `lines ${JSON.stringify(after.slice(0, 4))}`)],
  ["yy then p copies a line", "ggyyp", (_before, after) => (JSON.stringify(after.slice(0, 4)) === JSON.stringify(["alpha link one", "alpha link one", "beta two", "gamma [IMG] three"]) ? null : `lines ${JSON.stringify(after.slice(0, 5))}`)],
  ["yy then p on a line with an image copies the image", "ggjjyyp", (_before, after, counts) => first_error(after.filter((line) => line === "gamma [IMG] three").length === 2 ? null : `lines ${JSON.stringify(after.slice(0, 6))}`, counts.img === 2 ? null : `${counts.img} images`)],
  ["dd then p on a line with an image moves the image", "ggjjddp", (_before, after, counts) => first_error(after[3] === "gamma [IMG] three" ? null : `lines ${JSON.stringify(after.slice(0, 6))}`, counts.img === 1 ? null : `${counts.img} images`)],
];
const PLAIN_EDITS = [
  ["J joins the first two lines", "ggJ", (before, after) => (after.length === before.length - 1 && after[0].startsWith(before[0]) && after[0].includes(before[1]) ? null : `lines ${JSON.stringify(after.slice(0, 3))}`)],
  ["dd then p moves a line", "ggddp", (before, after) => (after[0] === before[1] && after[1] === before[0] && after.length === before.length ? null : `lines ${JSON.stringify(after.slice(0, 3))}`)],
  ["yy then p copies a line", "ggyyp", (before, after) => (after[0] === before[0] && after[1] === before[0] && after.length === before.length + 1 ? null : `lines ${JSON.stringify(after.slice(0, 3))}`)],
];

// J, p after dd and p after yy, and the inline image, each in a fresh reply, with the saved draft set against the editor. Each edit is also taken back with one u for each change in it.
async function run_field_vim_edits(instance, ctx, { escape_enters }) {
  const { app, kind, check, note, close_compose } = ctx;
  let first = true;
  for (const [name, keys, expect] of (escape_enters ? HTML_EDITS : PLAIN_EDITS)) {
    try {
      let tab = compose_tab((await open_reply(instance, ctx, { first })).state);
      first = false;
      const is_plain = tab.is_plain === true;
      if (!is_plain) {
        await instance.ask("compose_set_html", 20000, { body: tab.html.replace(/(<body[^>]*>)/i, `$1${HTML_ROWS}`) });
        await sleep(1500);
        tab = compose_tab(await instance.ask("state"));
      }
      await instance.press(ESCAPE);
      await sleep(400);
      if (!escape_enters) await instance.press(ALT_N);
      await sleep(400);
      const lines_of = (current) => (is_plain ? current.body.replace(/\r/g, "").split("\n") : html_shape(current.html).text);
      const before = lines_of(tab);
      for (const key of keys) await instance.press([key]);
      await sleep(800);
      const editor = compose_tab(await instance.ask("state"));
      const after = lines_of(editor);
      const counts = is_plain ? {} : html_shape(editor.html).counts;
      const draft = await draft_view(instance, is_plain);
      const compared = compare_draft(is_plain, editor, draft);
      const problem = expect(before, after, counts);
      check(app, kind, `${name} (${keys}): the edit is what vim should do`, problem === null, `${problem} | after ${JSON.stringify(after.slice(0, 5))}`);
      check(app, kind, `${name} (${keys}): the saved draft equals what the editor showed`, compared.equal, compared.diff.slice(0, 4).join(" || "));
      check(app, kind, `${name} (${keys}): no placeholder or guard character is in the message`, !MARKER.test(`${editor.html ?? ""}${editor.body ?? ""}${draft.text}`));
      // One u takes back one change: a delete and a put are two.
      for (const _change of keys.match(/dd|p|J/g) ?? []) {
        await instance.press(["u"]);
        await sleep(500);
      }
      await sleep(300);
      const restored = lines_of(compose_tab(await instance.ask("state")));
      check(app, kind, `${name} (${keys}): one u for each change restores the text`, JSON.stringify(restored) === JSON.stringify(before), `after u ${JSON.stringify(restored.slice(0, 5))}`);
      note(app, kind, `${name} effect`, JSON.stringify(after.slice(0, 5)));
    } catch (error) {
      check(app, kind, `${name}: the scenario ran`, false, String(error?.stack ?? error).slice(0, 300));
    }
    await close_compose(instance).catch(() => {});
    await sleep(1000);
  }
  check(app, kind, "the app survived", instance.exited() === null);
}

const LINKED = '<a href="https://example.org/a">link</a>';
const RICH_ROWS = {
  link: `<p>see ${LINKED} now</p><p>two</p>`,
  image: `<p>a ${IMAGE} b</p><p>two</p>`,
  bold: "<p>a <b>bold</b> b</p><p>two</p>",
  list: `<ul><li>one ${LINKED}</li><li>two</li></ul><p>tail</p>`,
  bullet: `<p>see ${LINKED} now</p><ul><li>one</li><li><br></li><li>three</li></ul>`,
  same: `<p>${LINKED}</p><p>link</p>`,
  quoted: `<p>new <b>bold</b> text</p><blockquote type="cite"><p>see ${LINKED}</p><p>${LINKED} starts</p></blockquote>`,
  nested: `<p>see ${LINKED} now</p><ul><li>one<ul><li>inner</li></ul></li><li>two</li></ul>`,
  empty_item: "<ul><li>one</li><li><br></li></ul><p>tail</p>",
  mixed: "<ul><li>one</li></ul><p>plain</p><ul><li>aa</li><li>bb</li></ul>",
  bold_end: "<p>a <b>bold</b></p><p>plain</p><p>tail</p>",
};
export const start_of = (html) => (html ?? "").replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/\s+/g, " ");
export const times = (text, pattern) => (text.match(pattern) ?? []).length;
const lines_start = (...wanted) => ({ text }) => (JSON.stringify(text.slice(0, wanted.length)) === JSON.stringify(wanted) ? null : `lines ${JSON.stringify(text.slice(0, wanted.length + 1))}`);
const all = (...checks) => (shape, html) => first_error(...checks.map((each) => each(shape, html)));
const holds = (name, count) => ({ counts }) => (counts[name] === count ? null : `${counts[name]} ${name}`);
const html_has = (pattern, count) => (_shape, html) => (times(html, pattern) === count ? null : `${times(html, pattern)} times ${pattern}`);
// [name, rows, keys, presses of u, check, images in the draft]
const RICH_PUTS = [
  ["dd p moves a link", "link", "ggddp", 2, all(lines_start("two", "see link now"), holds("a", 1)), 0],
  ["dd p moves an image", "image", "ggddp", 2, all(lines_start("two", "a [IMG] b"), holds("img", 1)), 1],
  ["yy p copies an image, and the draft holds it once", "image", "ggyyp", 1, all(lines_start("a [IMG] b", "a [IMG] b", "two"), holds("img", 2)), 1],
  ["yy 3p copies bold text three times", "bold", "ggyy3p", 1, all(lines_start("a bold b", "a bold b", "a bold b", "a bold b", "two"), html_has(/<b\b[^>]*>bold<\/b>/g, 4)), 0],
  ["a named register keeps the link", "link", 'gg"ayyj"ap', 1, all(lines_start("see link now", "two", "see link now"), holds("a", 2)), 0],
  ["the dot puts the link again", "link", "ggyyp.", 2, all(lines_start("see link now", "see link now", "see link now", "two"), holds("a", 3)), 0],
  ["yy P puts the link above", "link", "ggjyykyyP", 1, all(lines_start("see link now", "see link now", "two"), holds("a", 2)), 0],
  ["dd p moves a list item inside its list", "list", "ggddp", 2, all(lines_start("two", "one link", "tail"), holds("li", 2), holds("ul", 1), holds("a", 1)), 0],
  ["a list item put outside a list becomes a list of one", "list", "ggyyjjp", 1, all(lines_start("one link", "two", "tail", "one link"), holds("li", 3), holds("ul", 2), holds("a", 2)), 0],
  ["p on an empty bullet adds an item below it", "bullet", "ggyyjjp", 1, all(html_has(/<li><br><\/li>\s*<li>see <a/g, 1), holds("li", 4), holds("a", 2)), 0],
  ["a link over the same plain word", "same", "ggyiwjviwp", 1, all(lines_start("link", "link"), holds("a", 2)), 0],
  ["a put below a quoted row that ends in a link leaves the link as it is", "quoted", "ggyyjp", 1, all(lines_start("new bold text", "see link", "new bold text", "link starts"), html_has(/<a [^>]*>link<\/a>/g, 2), html_has(/<b\b[^>]*>bold<\/b>/g, 2)), 0],
  ["a put above a quoted row that starts with a link leaves the link as it is", "quoted", "ggyyjjP", 1, all(lines_start("new bold text", "see link", "new bold text", "link starts"), html_has(/<a [^>]*>link<\/a>/g, 2), html_has(/<b\b[^>]*>bold<\/b>/g, 2)), 0],
  ["p on an item with a list inside it keeps the link", "nested", "ggyyjp", 1, all(lines_start("see link now", "one", "see link now", "inner", "two"), holds("a", 2), holds("li", 4), holds("ul", 2)), 0],
  ["an empty list item put outside a list stays an item", "empty_item", "ggjyyjp", 1, all(holds("li", 3), holds("ul", 2)), 0],
  ["a list item and the paragraph after it, put in a list, end the list before the paragraph", "mixed", "ggyjjjp", 1, all(lines_start("one", "plain", "aa", "one", "plain", "bb"), holds("li", 4), holds("ul", 3)), 0],
  ["a plain row put after a bold one stays plain", "bold_end", "ggyjjjp", 1, all(html_has(/<b\b[^>]*>bold<\/b>/g, 2), html_has(/<b\b/g, 2)), 0],
  // The rows of the reply follow: its attribution and two quoted lines. The put is after the last of them.
  ["a put after the last quoted line stays in the quote", "link", "ggyyjjjjp", 1, all(holds("blockquote", 1), holds("a", 2), html_has(/<blockquote[^>]*>(?:(?!<\/blockquote>)[\s\S])*Second line of inbox-s2\.(?:(?!<\/blockquote>)[\s\S])*<a href="https:\/\/example\.org\/a">/g, 1)), 0],
];
const lines_of = (body) => (body ?? "").replace(/\r/g, "").split("\n").map((row) => row.trimEnd());
const SIGNATURE = "E2E signature line";
// The left of the status bar of the compose window, where its status text shows.
const STATUS_REGION = "214,696 360x22";

// Changing the whole last row of a body with VU and Vr-: the text, then u, then Ctrl+R. The editor takes the break above such a row along when its text is typed over, so the row joined the one above or lost a blank row.
async function run_field_vim_last_row(instance, ctx, { escape_enters }) {
  const { app, kind, check, close_compose } = ctx;
  const { state } = await open_reply(instance, ctx);
  const clean = compose_tab(state).html;
  const { html_now, html_becomes, show_rows } = rich_helpers(instance, ctx);
  const { body_now, press_all } = helpers(instance, ctx);
  const is_plain = compose_tab(state).is_plain !== false;
  await instance.press(ESCAPE);
  await sleep(500);
  if (!escape_enters) {
    await instance.press(ALT_N);
    await sleep(500);
  }
  const rows_become = async (what, rows) => {
    for (let waited = 0; waited < 5000; waited += 250) {
      if (JSON.stringify(lines_of(await body_now()).slice(-rows.length)) === JSON.stringify(rows)) return true;
      await sleep(250);
    }
    return false;
  };
  const cases = [["a signature's last line", undefined, ["--", SIGNATURE], ["--", SIGNATURE.toUpperCase()], ["--", "-".repeat(SIGNATURE.length)]], ["a last line with no break after it", ["one", "two"], ["one", "two"], ["one", "TWO"], ["one", "---"]], ["a last line with a blank line above it", ["one", "", "two"], ["one", "", "two"], ["one", "", "TWO"], ["one", "", "---"]]];
  for (const [name, fill, original, upper, dashes] of cases) {
    if (fill) {
      if (is_plain) {
        await press_all(["g", "g", "d", "G", "i"]);
        for (const [nth, row] of fill.entries()) {
          if (nth) await instance.press(["-k", "Return"]);
          if (row) await instance.press([row]);
        }
        await instance.press(ESCAPE);
        await sleep(400);
      } else await show_rows(clean.replace(/(<body[^>]*>)[\s\S]*(<\/body>)/i, "$1$2"), fill.join("<br>"));
    }
    for (const [keys, wanted] of [[["V", "U"], upper], [["V", "r", "-"], dashes]]) {
      for (const key of ["G", ...keys]) await instance.press(key === "-" ? ["-k", "minus"] : [key]);
      await sleep(300);
      check(app, kind, `${name}: ${keys.join("")} changes it and nothing else`, await rows_become("changed", wanted), JSON.stringify(lines_of(await body_now()).slice(-wanted.length - 1)));
      await press_all(["u"]);
      check(app, kind, `${name}: u after ${keys.join("")} brings the text back`, await rows_become("restored", original), JSON.stringify(lines_of(await body_now()).slice(-original.length - 1)));
      await instance.press(CTRL("r"));
      check(app, kind, `${name}: Ctrl+R after that u brings the change back`, await rows_become("redone", wanted), JSON.stringify(lines_of(await body_now()).slice(-wanted.length - 1)));
      await press_all(["u"]);
      await rows_become("restored", original);
    }
  }
  if (escape_enters) {
    // A join of 1,000 rows that each hold a link is given up as too large and taken back. The editor still holds that join as a step to redo, and Ctrl+R must not land it, also after the focus went to another field and came back.
    const empty = clean.replace(/(<body[^>]*>)[\s\S]*(<\/body>)/i, "$1$2");
    await show_rows(empty, Array.from({ length: 1000 }, (_, row) => `row ${row} ${LINKED}`).join("<br>"));
    await press_all(["g", "g", "x"]);
    const typed = await html_becomes("lose the first letter", (html) => !html.includes("row 0 ") && html.includes("ow 0 "));
    const status_before = await ctx.hud_pixels(instance, `${app}_${kind}_status_before`, STATUS_REGION);
    await press_all(["V", "G", "J"]);
    const status = await ctx.wait_pixels(instance, "the status text to say that the join is too large", `${app}_${kind}_status_refused`, STATUS_REGION, (hash) => hash !== status_before, { timeout_ms: 15000 });
    check(app, kind, "the refused join shows its reason in the status text", status !== status_before);
    check(app, kind, "J over 1,000 rows with a link each is refused and leaves the body as it was", (await html_now()) === typed);
    for (const key of ["s", "m"]) {
      await instance.press(["g"]);
      await instance.press([key]);
      await sleep(700);
      await instance.press(ESCAPE);
      await sleep(400);
    }
    await instance.press(CTRL("r"));
    await sleep(1500);
    check(app, kind, "Ctrl+R after that refusal, the subject and back lands nothing", (await html_now()) === typed);
    // Keys that never reached vim in the body would pass both checks above, so the u must take the x back.
    await press_all(["u"]);
    check(app, kind, "u after that refusal takes the x back, so the keys reached vim in the body", (await html_becomes("get the first letter back", (html) => html.includes("row 0 "))).includes("row 0 "));
  }
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}
// A web server on this machine that counts what is asked of it and answers each request with a small image.
export async function count_requests() {
  let requests = 0;
  const server = http.createServer((_request, response) => {
    requests++;
    response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(Buffer.from(PNG, "base64"));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}`, requests: () => requests, close: () => { server.close(); server.closeAllConnections(); } };
}
// What a program outside the app put on the clipboard: a text, an image, the copied files of a file manager and a format no mail app knows.
const CLIPBOARDS = [["text/plain", "the user's text"], ["image/png", Buffer.from(PNG, "base64")], ["text/uri-list", "file:///tmp/a.txt\r\n"], ["x-special/gnome-copied-files", "copy\nfile:///tmp/a.txt"], ["application/x-fixture-unknown", "unknown"]];

export function rich_helpers(instance, ctx) {
  const { wait_for_state } = ctx;
  const type_all = async (keys) => {
    for (const key of keys) await instance.press([key]);
  };
  const html_now = async () => compose_tab(await instance.ask("state"))?.html ?? "";
  const html_becomes = async (what, until) => compose_tab(await wait_for_state(instance, { what: `the body to ${what}`, until: (state) => until(compose_tab(state)?.html ?? ""), timeout_ms: 6000, soft: true }))?.html ?? "";
  const show_rows = async (clean, rows) => {
    await instance.ask("compose_set_html", 20000, { body: clean.replace(/(<body[^>]*>)/i, `$1${rows}`) });
    const first = start_of(rows).slice(0, 12);
    return html_becomes("show the rows", (html) => start_of(html).startsWith(first));
  };
  return { type_all, html_now, html_becomes, show_rows };
}

// Yank, delete and put of links, images, formatting and list items in an HTML reply: the result, the saved draft, u, the clipboard of the session, and a second window after the first closed.
async function run_field_vim_rich(instance, ctx) {
  const { app, kind, check, note, report, close_compose } = ctx;
  const { type_all, html_now, html_becomes, show_rows } = rich_helpers(instance, ctx);

  const clean = compose_tab((await open_reply(instance, ctx)).state).html;
  await show_rows(clean, RICH_ROWS.link);
  await instance.press(ESCAPE);
  await sleep(500);
  for (const [name, rows, keys, undos, expect, images] of RICH_PUTS) {
    const before = await show_rows(clean, RICH_ROWS[rows]);
    await type_all(keys);
    const after = await html_becomes("take the put", (html) => html !== before && expect(html_shape(html), html) === null);
    const problem = expect(html_shape(after), after);
    check(app, kind, `${name} (${keys})`, problem === null, `${problem} | ${start_of(after).slice(0, 400)}`);
    if (name.startsWith("yy p copies an image")) report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_image`), name: "image", line: "the reply after yy p of the image line: two lines with the small image, then two" });
    const draft = await draft_view(instance, false);
    const compared = compare_draft(false, compose_tab(await instance.ask("state")), draft);
    check(app, kind, `${name}: the saved draft equals the editor and holds ${images} image parts`, compared.equal && draft.images === images, `${draft.images} image parts, ${compared.diff.slice(0, 3).join(" || ")}`);
    check(app, kind, `${name}: no placeholder or guard character is in the message`, !MARKER.test(after + draft.text));
    await type_all("u".repeat(undos));
    const restored = await html_becomes("come back", (html) => html === before);
    check(app, kind, `${name}: u restores the body exactly`, restored === before, start_of(restored).slice(0, 300));
  }

  for (const [type, content] of CLIPBOARDS) {
    const before = await show_rows(clean, RICH_ROWS.image);
    await instance.clipboard.set(type, content);
    const held = instance.clipboard.read(type);
    const same = [];
    for (const keys of ["ggyy", "p", "dd", "P", "jyyp"]) {
      const was = await html_now();
      await type_all(keys);
      if (keys !== "ggyy") await html_becomes("change", (html) => html !== was);
      same.push(instance.clipboard.read(type) === held);
    }
    check(app, kind, `the clipboard with ${type} on it is the same after each yank, delete and put`, same.every(Boolean) && (await html_now()) !== before, JSON.stringify(same));
  }

  // A delete of many rows with a link each. With a live range kept for each row it takes seconds.
  const many = await show_rows(clean, Array.from({ length: 2000 }, (_, row) => `row ${row} ${LINKED}<br>`).join(""));
  await type_all("ggd");
  const delete_began = Date.now();
  await type_all("G");
  const emptied = await html_becomes("lose its rows", (html) => html.length < 1000);
  note(app, kind, "dG over 2,000 rows with a link each, with the time of reading the state", `${Date.now() - delete_began} ms`);
  check(app, kind, "dG deletes 2,000 rows with a link each", many.length > 100000 && emptied.length < 1000);

  // The register outlives the window it was filled in.
  await show_rows(clean, RICH_ROWS.image.replace("a <img", `a ${LINKED} <img`));
  await type_all("ggyy");
  await sleep(300);
  await close_compose(instance);
  const second = compose_tab((await open_reply(instance, ctx, { first: false })).state).html;
  const second_before = await show_rows(second, "<p>other</p>");
  await instance.press(ESCAPE);
  await sleep(500);
  await type_all("ggp");
  const carried = await html_becomes("take the put", (html) => html !== second_before);
  const carried_shape = html_shape(carried);
  check(app, kind, "a put in a second window, after the first closed, brings the link and the image", carried_shape.text[1] === "a link [IMG] b" && carried_shape.counts.a === 1 && carried_shape.counts.img === 1, start_of(carried).slice(0, 300));
  check(app, kind, "the draft of the second window holds the image once", (await draft_view(instance, false)).images === 1);
  await close_compose(instance);

  check(app, kind, "the app survived", instance.exited() === null);
}

// Replies to mail of strangers: the image of a quote that the window blocks, which vim must never ask for, and a quote with a script, event handlers and a script link.
async function run_field_vim_rich_remote(instance, ctx) {
  const { app, kind, check, note, close_compose, key_and_state } = ctx;
  const { type_all, html_now, html_becomes, show_rows } = rich_helpers(instance, ctx);
  await open_reply(instance, ctx);
  await close_compose(instance);

  const server = await count_requests();
  try {
    const image = `${server.url}/track.png`;
    const mail = ["Message-ID: <tracked@fixture.invalid>", "Date: Sun, 01 Mar 2026 00:00:00 +0000", "From: Reading Sender <reading@fixture.invalid>", "To: Local <local@fixture.invalid>", "Subject: Tracked", "MIME-Version: 1.0", "Content-Type: text/html; charset=UTF-8", "", `<html><body><p>pic <img src="${image}"> <b>end</b></p><p>two <b>words</b></p><p>three <a href="https://example.org/a">link</a></p></body></html>`, ""].join("\r\n");
    await instance.ask("import_mail", 30000, { path: "/Inbox", messages: [mail] });
    await instance.ask("select:tracked@fixture.invalid", 30000);
    await key_and_state(instance, ["r"], compose_opens((tab) => Boolean(tab.subject) && (tab.html ?? "").includes("track.png")));
    await instance.press(ESCAPE);
    await sleep(700);
    const quoted = await html_now();
    const picture_row = html_shape(quoted).text.findIndex((line) => line.startsWith("pic"));
    const to_picture = `gg${"j".repeat(picture_row)}`;
    const images = (html) => times(html, /track\.png/g);
    check(app, kind, "the quote holds the image and the window blocks it", picture_row >= 0 && images(quoted) === 1 && server.requests() === 0, `${server.requests()} requests | ${start_of(quoted).slice(0, 400)}`);
    const restores = async (undos) => {
      await type_all("u".repeat(undos));
      return (await html_becomes("come back", (html) => html === quoted)) === quoted;
    };
    // After a paste in the window, such as the put of a bold row, the window blocks no new image.
    for (const when of ["before", "after"]) {
      if (when === "after") {
        await type_all(`${to_picture}jyyp`);
        await html_becomes("take the bold row", (html) => times(html, /<b\b/g) === 3);
        check(app, kind, "u takes the bold row out again", await restores(1));
      }
      // [keys, images in the body after them, rows with the text of the image row alone, links, presses of u]
      for (const [keys, left, copies, links, undos] of [["yy", 1, 0, 1, 0], ["yyp", 1, 1, 1, 1], ["yyP", 1, 1, 1, 1], ["3yyp", 1, 1, 2, 1], ["3yyjjp", 1, 1, 2, 1], ["yyjVp", 1, 1, 1, 1], ["dd", 0, 0, 1, 1], ["ddp", 0, 1, 1, 2], ["ddP", 0, 1, 1, 2]]) {
        await type_all(`${to_picture}${keys}`);
        const is_right = (html) => images(html) === left && html_shape(html).counts.blockquote === 1 && html_shape(html).counts.a === links && html_shape(html).text.filter((line) => /^pic\s+end$/.test(line)).length === copies;
        const after = await html_becomes("take the keys", is_right);
        await sleep(400);
        if (keys === "yy") ctx.report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_yank_${when}`), name: `yank_${when}`, line: "yy of a quoted row with a blocked image: the status bar says that an embedded item was left out" });
        if (keys === "yyp") ctx.report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_blocked_${when}`), name: `blocked_${when}`, line: "yy p of a quoted row with a blocked image: the text of the row below it, inside the quote that stays whole" });
        const restored = await restores(undos);
        await sleep(400);
        check(app, kind, `${keys} and its u on a quoted row with a blocked image, ${when} a paste, keep the quote whole and the links, and ask for nothing`, is_right(after) && restored && server.requests() === 0, `${server.requests()} requests, ${images(after)} images, restored ${restored} | ${start_of(after).slice(0, 600)}`);
      }
    }
    await type_all(`${to_picture}"ayy`);
    await sleep(300);
    await close_compose(instance);

    const clean = compose_tab((await open_reply(instance, ctx, { first: false })).state).html;
    const second = await show_rows(clean, "<p>other <b>row</b></p>");
    await instance.press(ESCAPE);
    await sleep(500);
    await type_all("ggyyp");
    await html_becomes("take the bold row", (html) => times(html, /<b\b/g) === 2);
    await type_all("u");
    await html_becomes("come back", (html) => html === second);
    await type_all('gg"ap');
    const carried = await html_becomes("take the row of the first window", (html) => html !== second);
    await sleep(400);
    check(app, kind, "a put of that row in a second window, after a paste there, asks for nothing and brings the text", server.requests() === 0 && images(carried) === 0 && /^pic\s+end$/.test(html_shape(carried).text[1]), `${server.requests()} requests | ${start_of(carried).slice(0, 300)}`);

    const loaded = await show_rows(clean, `<p>own <img src="${image}"> row</p><p>two</p>`);
    for (let waited = 0; server.requests() === 0 && waited < 5000; waited += 100) await sleep(100);
    const was_loaded = server.requests() > 0;
    await type_all("ggyyp");
    const copied = await html_becomes("take the copy", (html) => html !== loaded && images(html) === 2);
    check(app, kind, "yyp on a row with a remote image that the window loaded copies the image", was_loaded && images(copied) === 2, `loaded: ${was_loaded} | ${start_of(copied).slice(0, 300)}`);
    await close_compose(instance);
  } finally {
    server.close();
  }

  // The reply to a stranger's mail, with the caret on the two rows of its quote.
  await instance.ask(`select:${HOSTILE_MESSAGE_ID}`, 30000);
  await key_and_state(instance, ["r"], compose_opens((tab) => Boolean(tab.subject) && (tab.html ?? "").includes("track.png")));
  await instance.press(ESCAPE);
  await sleep(700);
  const quoted = await html_now();
  const unsafe = /\son\w+=|<script|javascript:/gi;
  const rows_above = html_shape(quoted).text.findIndex((line) => line.startsWith("remote"));
  note(app, kind, "the quote of the hostile mail", start_of(quoted).slice(0, 700));
  await type_all(`gg${"j".repeat(rows_above)}yyp`);
  const copied = await html_becomes("take the copy of the remote image row", (html) => html !== quoted);
  check(app, kind, "a copied row of a hostile quote keeps its text, leaves the blocked image out, and brings no script and no event handler", times(copied, /track\.png/g) === times(quoted, /track\.png/g) && html_shape(copied).counts.blockquote === 1 && html_shape(copied).text.some((line) => /^remote\s+bold end$/.test(line)) && times(copied, unsafe) === times(quoted, unsafe), `unsafe ${times(quoted, unsafe)} to ${times(copied, unsafe)} | ${start_of(copied).slice(0, 900)}`);
  await type_all("u");
  check(app, kind, "u takes the copied row of the hostile quote out again", (await html_becomes("come back", (html) => html === quoted)) === quoted);
  await type_all("jyyp");
  const script_row = await html_becomes("take the copy of the script link row", (html) => html !== quoted);
  check(app, kind, "a copied row with a script link keeps its text only", times(script_row, unsafe) === times(quoted, unsafe) && html_shape(script_row).text.filter((line) => line === "script link end").length === 2, start_of(script_row).slice(0, 900));
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

export const pieces = [
  { kind: "field_vim_body_txt", section: "last_row", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_last_row(instance, ctx, { escape_enters: false }) },
  { kind: "field_vim_body_html", section: "last_row", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_last_row(instance, ctx, { escape_enters: true }) },
  { kind: "field_vim_body_txt", section: "wrapped_rows", deadline_s: LONG_PIECE_DEADLINE_S, run: run_field_vim_wrapped_rows },
  { kind: "field_vim_body_txt", section: "main", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_body(instance, ctx, { escape_enters: false }) },
  { kind: "field_vim_body_html", section: "main", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_body(instance, ctx, { escape_enters: true }) },
  { kind: "field_vim_long_txt", section: "main", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_long(instance, ctx) },
  { kind: "field_vim_long_html", section: "main", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_long(instance, ctx) },
  { kind: "field_vim_edits_txt", section: "main", profile_kind: "field_vim_body_txt", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_edits(instance, ctx, { escape_enters: false }) },
  { kind: "field_vim_edits_html", section: "main", profile_kind: "field_vim_body_html", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_field_vim_edits(instance, ctx, { escape_enters: true }) },
  { kind: "field_vim_rich_html", section: "main", profile_kind: "field_vim_body_html", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: run_field_vim_rich },
  { kind: "field_vim_rich_html", section: "remote", profile_kind: "field_vim_body_html", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: run_field_vim_rich_remote },
];
