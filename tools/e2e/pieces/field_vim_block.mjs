// Visual block mode of vim editing in a compose window. `field_vim_block` replies in HTML compose: `ctrl_v` presses a real Ctrl+V in the subject, the To field and the body in each mode, `edits` runs the block keys over rows with a link, a quote, a list and an image, `states` checks what must survive a Ctrl+B, a refused put and a slow clipboard, and `looks` takes the shots of the drawing and checks the saved draft and the sent mail. `field_vim_block_txt` does the same for what differs in plain text.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { CTRL, compose_tab, sleep } from "../predicates.mjs";
import { draft_view, html_shape } from "./_field_vim_draft.mjs";
import { IMAGE, open_reply, rich_helpers, start_of } from "./field_vim_body.mjs";

export const areas = ["compose", "mode_label"];

const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const ESCAPE = ["-k", "Escape"];
const CTRL_V = CTRL("v");
const PASTED = "PASTED";
const LABEL_REGION = "980,696 90x22";
// The left of the status bar of the compose window, where its status text shows.
const STATUS_REGION = "214,696 360x22";
// What the drawing would leave behind if any of it were in the document.
const TRACE = /desertbird|highlight/i;
const LINKED = '<a href="https://example.org/a">link</a>';
// Five rows with the same eight characters in front, so a block over them is easy to read.
const MIXED = `<p>aaaabbbb ${LINKED}</p><blockquote type="cite"><p>ccccdddd <b>bold</b></p></blockquote><ul><li>eeeeffff ${IMAGE}</li><li>gggghhhh</li></ul><p>iiiijjjj</p>`;
const PLAIN_ROWS = "<p>abcdef</p><p>ghijkl</p><p>mnopqr</p>";

// `^` is Ctrl+V and `!` is Escape.
const press_keys = async (instance, keys) => {
  for (const key of keys) await instance.press(key === "^" ? CTRL_V : key === "!" ? ESCAPE : [key]);
};

async function start(instance, ctx, { first = true, alt_n = false } = {}) {
  const tab = compose_tab((await open_reply(instance, ctx, { first })).state);
  await instance.press(ESCAPE);
  await sleep(500);
  if (alt_n) {
    await instance.press(ALT_N);
    await sleep(500);
  }
  return tab;
}

const shooter = (instance, { app, kind, report }) => async (name, line) => void report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_${name}`), name, line });

// One place and one mode: does Ctrl+V paste? A paste shows in what `read` answers. `enter` goes from vim normal mode into the mode, and Escape comes back.
async function check_places(instance, ctx, places) {
  const { app, kind, check, hud_pixels } = ctx;
  await instance.clipboard.set("text/plain", PASTED);
  for (const { place, go, read, undo } of places) {
    await go();
    const labels = {};
    for (const [mode, enter, pastes] of [["vim normal", "", false], ["vim visual", "v", false], ["vim line visual", "V", false], ["VIM [I]", "i", true], ["Replace", "R", true]]) {
      await press_keys(instance, enter);
      const before = await read();
      await instance.press(CTRL_V);
      await sleep(600);
      const after = await read();
      labels[mode] = await hud_pixels(instance, `${app}_${kind}_label_${place}`, LABEL_REGION);
      check(app, kind, `Ctrl+V in ${place} in ${mode} ${pastes ? "pastes" : "does not paste"}`, pastes ? after !== before && after.includes(PASTED) : after === before, JSON.stringify(after).slice(0, 200));
      await press_keys(instance, "!");
      await sleep(200);
      if (pastes) await undo(before);
    }
    check(app, kind, `Ctrl+V in ${place} shows one label of its own from each mode of vim`, labels["vim normal"] === labels["vim visual"] && labels["vim normal"] === labels["vim line visual"] && labels["vim normal"] !== labels["VIM [I]"]);
  }
}

async function run_ctrl_v(instance, ctx) {
  const { app, kind, check, close_compose } = ctx;
  const shoot = shooter(instance, ctx);
  const { html_now, show_rows } = rich_helpers(instance, ctx);
  const { html: clean } = await start(instance, ctx);
  await show_rows(clean, PLAIN_ROWS);
  const state_of = async () => compose_tab(await instance.ask("state"));
  // From vim normal mode: the jump enters insert mode, and Escape starts vim there.
  const jump = async (letter) => {
    await press_keys(instance, `g${letter}`);
    await sleep(700);
    await press_keys(instance, "!");
    await sleep(400);
  };
  const back = (read) => async (before) => {
    for (let tries = 0; tries < 4 && (await read()) !== before; tries++) {
      await press_keys(instance, "u");
      await sleep(400);
    }
  };
  const subject = async () => (await state_of()).subject;
  await check_places(instance, ctx, [
    { place: "the body", go: () => press_keys(instance, "gg"), read: html_now, undo: back(html_now) },
    { place: "the subject", go: () => jump("s"), read: subject, undo: back(subject) },
  ]);
  await press_keys(instance, "gg^ll");
  await sleep(300);
  await shoot("subject", "a block of three characters in the subject, drawn as its selection, and the label VIM [VB]");
  await press_keys(instance, "d");
  await sleep(400);
  const cut_subject = await subject();
  check(app, kind, "a block d in the subject takes the three characters", cut_subject === " Single 2", JSON.stringify(cut_subject));
  await press_keys(instance, "u");

  // The text of an address field shows in the details only once it is a pill, so each mode makes one: Enter in insert mode.
  await instance.clipboard.set("text/plain", "PASTED");
  for (const [mode, enter, expected] of [["vim normal", "", "ab@e2e.invalid"], ["vim visual", "v", "ab@e2e.invalid"], ["VIM [I]", "i", "pastedab@e2e.invalid"]]) {
    await press_keys(instance, "!");
    await press_keys(instance, "gc");
    await sleep(700);
    await instance.press(["ab@e2e.invalid"]);
    await sleep(300);
    await press_keys(instance, `!0${enter}`);
    await instance.press(CTRL_V);
    await sleep(500);
    if (mode === "vim normal") await shoot("address", "the Cc field with a block on the first character, and the label VIM [VB]");
    // Out of block mode or typing, then out of vim, then typing.
    await press_keys(instance, "!!i");
    await instance.press(["-k", "Return"]);
    await sleep(700);
    const cc = JSON.stringify((await state_of()).cc ?? []).toLowerCase();
    check(app, kind, `Ctrl+V in the Cc field in ${mode}: the address is ${expected}`, cc.includes(`"${expected}"`) || cc.includes(`<${expected}>`), cc);
    await press_keys(instance, "!");
  }
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

const first_rows = (html, count) => html_shape(html).text.slice(0, count);
// [name, keys, the first five rows after them, presses of u]
const EDITS = [
  ["d", "gg0l^jjjjld", ["aabbbb link", "ccdddd bold", "eeffff [IMG]", "gghhhh", "iijjjj"]],
  ["c", "gg0l^jjjjlcXY!", ["aXYabbbb link", "cXYcdddd bold", "eXYeffff [IMG]", "gXYghhhh", "iXYijjjj"]],
  ["I", "gg0l^jjjjIXY!", ["aXYaaabbbb link", "cXYcccdddd bold", "eXYeeeffff [IMG]", "gXYggghhhh", "iXYiiijjjj"]],
  ["A", "gg0l^jjjjAXY!", ["aaXYaabbbb link", "ccXYccdddd bold", "eeXYeeffff [IMG]", "ggXYgghhhh", "iiXYiijjjj"]],
  ["A after the end of short rows", "gg0llllllllll^jjjjAXY!", null],
  ["r", "gg0l^jjjjlrx", ["axxabbbb link", "cxxcdddd bold", "exxeffff [IMG]", "gxxghhhh", "ixxijjjj"]],
  ["$ d", "gg0llll^jjjj$d", ["aaaa", "cccc", "eeee", "gggg", "iiii"]],
  ["o and d", "gg0ll^jjjjlohd", ["abbbb link", "cdddd bold", "effff [IMG]", "ghhhh", "ijjjj"]],
  ["y and P", "gg0^jjjjlygg0P", ["aaaaaabbbb link", "ccccccdddd bold", "eeeeeeffff [IMG]", "gggggghhhh", "iiiiiijjjj"]],
  ["y and p over a block", "gg0^jjjjlygg0llll^jjjjp", ["aaaaaabbb link", "ccccccddd bold", "eeeeeefff [IMG]", "gggggghhh", "iiiiiijjj"]],
  [">", "gg0ll^jjjj>", ["aa aabbbb link", "cc ccdddd bold", "ee eeffff [IMG]", "gg gghhhh", "ii iijjjj"]],
  ["> and < in a block", "gg0ll^jjjj>gg0ll^jjjj<", ["aaaabbbb link", "ccccdddd bold", "eeeeffff [IMG]", "gggghhhh", "iiiijjjj"], 2],
  ["> and < in line visual mode", "ggVjjjj>ggVjjjj<", ["aaaabbbb link", "ccccdddd bold", "eeeeffff [IMG]", "gggghhhh", "iiiijjjj"], 2],
  ["> and < in visual mode", "gg0vjjjj>gg0vjjjj<", ["aaaabbbb link", "ccccdddd bold", "eeeeffff [IMG]", "gggghhhh", "iiiijjjj"], 2],
];

async function run_edits(instance, ctx) {
  const { app, kind, check, note, close_compose } = ctx;
  const shoot = shooter(instance, ctx);
  const { html_now, html_becomes, show_rows } = rich_helpers(instance, ctx);
  const { html: clean } = await start(instance, ctx);
  for (const [name, keys, rows, undos = 1] of EDITS) {
    const before = await show_rows(clean, MIXED);
    const counts = JSON.stringify(html_shape(before).counts);
    await press_keys(instance, keys);
    const is_right = (html) => JSON.stringify(first_rows(html, 5)) === JSON.stringify(rows) && (name === "$ d" || JSON.stringify(html_shape(html).counts) === counts);
    const after = rows ? await html_becomes("take the block edit", is_right) : (await sleep(1000), await html_now());
    if (rows) check(app, kind, `${name} (${keys})`, is_right(after), start_of(after).slice(0, 500));
    else note(app, kind, `${name} (${keys})`, start_of(after).slice(0, 500));
    // `>` and then `<` leave the text as it was, and no blank of the shift behind.
    if (undos === 2) check(app, kind, `${name}: no blank stays`, after === before, start_of(after).slice(0, 500));
    await press_keys(instance, "u".repeat(undos));
    const restored = await html_becomes("come back", (html) => html === before);
    check(app, kind, `${name}: ${undos} u restores the body exactly`, restored === before, start_of(restored).slice(0, 500));
  }

  // A put with more rows than the body has below the cursor. The reply ends in its signature, so the last row is that.
  const refused_before = await show_rows(clean, PLAIN_ROWS);
  for (const put of ["Gp", "GP", "Gvp", "G^p"]) {
    const status_before = await ctx.hud_pixels(instance, `${app}_${kind}_status_before`, STATUS_REGION);
    await press_keys(instance, `gg0^jjly${put}`);
    const status = await ctx.wait_pixels(instance, "the status text to say why", `${app}_${kind}_status_refused`, STATUS_REGION, (hash) => hash !== status_before, { timeout_ms: 3000 });
    if (put === "Gp") await shoot("refused", "a block put at the last row of an HTML reply: the status bar says that there are not enough lines below the cursor");
    await sleep(500);
    check(app, kind, `a block put with no rows for it (${put}) says why and changes nothing`, (await html_now()) === refused_before && status !== status_before);
    // The status text clears after four seconds, and the next put has to bring it back.
    await ctx.wait_pixels(instance, "the status text to clear", `${app}_${kind}_status_clear`, STATUS_REGION, (hash) => hash === status_before, { timeout_ms: 8000 });
  }
  await press_keys(instance, "gg0P");
  const fits = (html) => JSON.stringify(first_rows(html, 3)) === JSON.stringify(["ababcdef", "ghghijkl", "mnmnopqr"]);
  check(app, kind, "the refused puts left the register, so the block goes in where its rows are", fits(await html_becomes("take the block", fits)));

  // Through the clipboard: a block of vim comes back as a block, and the text other programs see has one line for each row.
  await show_rows(clean, PLAIN_ROWS);
  await press_keys(instance, 'gg0^jjl"+y');
  await sleep(400);
  const copied = Buffer.from(instance.clipboard.read("text/plain").split("\n").at(-1), "base64").toString("utf8");
  check(app, kind, '"+y of a block copies its rows as lines', copied === "ab\ngh\nmn", JSON.stringify(copied));
  await press_keys(instance, 'gg$"+p');
  const at_end = (html) => JSON.stringify(first_rows(html, 3)) === JSON.stringify(["abcdefab", "ghijklgh", "mnopqrmn"]);
  const from_clipboard = await html_becomes("take the block of the clipboard", at_end);
  check(app, kind, '"+p of a block yanked in vim puts it back as a block', at_end(from_clipboard), start_of(from_clipboard).slice(0, 300));

  // Lines and text of several lines put over a block. They add rows, as in DesertFox.
  const lines_before = await show_rows(clean, `<p>aaaa</p><p>bbbb ${LINKED}</p><p>cccc <b>bold</b></p><p>dddd</p>`);
  await press_keys(instance, "ggyyj0^jlp");
  await sleep(800);
  note(app, kind, "a line put over a block of two rows with a link and bold text", start_of(await html_now()).slice(0, 700));
  await press_keys(instance, "u");
  check(app, kind, "u takes a line put over a block back", (await html_becomes("come back", (html) => html === lines_before)) === lines_before);

  // Many rows: the time of a block edit and its u, and every link back.
  const many = await show_rows(clean, Array.from({ length: 500 }, (_, row) => (row % 50 ? `<p>row ${row} ${LINKED}</p>` : `<ul><li>row ${row}</li></ul>`)).join(""));
  await press_keys(instance, "gg0^499jl");
  const began = Date.now();
  await press_keys(instance, "d");
  const cut = await html_becomes("lose the columns", (html) => html.includes("<p>w 499 "));
  note(app, kind, "block d over 500 rows, with the time of reading the state", `${Date.now() - began} ms`);
  const undo_began = Date.now();
  await press_keys(instance, "u");
  const whole = await html_becomes("come back", (html) => html === many);
  note(app, kind, "u of it", `${Date.now() - undo_began} ms`);
  check(app, kind, "one u brings 500 rows of a block edit back exactly", cut !== many && whole === many);
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

const WRAPPED = `<p>short row one</p><p>${"a long paragraph that wraps over several lines of the window ".repeat(5)}</p><p>short row two, with ${LINKED} in it</p>`;
const picture = `<img src="data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="teal"/></svg>').toString("base64")}" width="60" height="40">`;

// The text of the newest message that Send Later put in a folder of the profile.
function outbox_of(instance) {
  const file = readdirSync(instance.profile_dir, { recursive: true }).find((path) => /(^|\/)(Unsent Messages|Outbox)$/.test(path));
  return file ? readFileSync(join(instance.profile_dir, file), "utf8") : "";
}

async function run_looks(instance, ctx, { is_plain }) {
  const { app, kind, check, note, close_compose, hud_pixels } = ctx;
  const shoot = shooter(instance, ctx);
  const { show_rows } = rich_helpers(instance, ctx);
  const { html: clean } = await start(instance, ctx, { alt_n: is_plain });
  const fill = async (rows) => {
    if (!is_plain) return show_rows(clean, rows);
    await press_keys(instance, "ggdGi");
    for (const row of rows.replace(/<li>/g, "* ").replace(/<\/(p|li)>/g, "\n").replace(/<[^>]*>/g, "").split("\n").filter(Boolean)) {
      await instance.press([row]);
      await instance.press(["-k", "Return"]);
    }
    await press_keys(instance, "!");
  };
  await fill(MIXED);
  await press_keys(instance, "gg0ll^jjjjlll");
  await sleep(400);
  await shoot("block", "a block of four columns over five rows: the part of each row in the colors of a selection, and the label VIM [VB]");
  await press_keys(instance, "$");
  await sleep(300);
  await shoot("block_to_end", "the same block after $: each row to its end");
  await press_keys(instance, "!");
  await sleep(300);
  await shoot("block_ended", "after Escape: no drawing is left");

  await fill(WRAPPED);
  await press_keys(instance, "gg0lllll^jj$");
  await sleep(400);
  await shoot("wrapped", "a block to the end of each row over a wrapped paragraph: its part runs over the lines that the paragraph wraps to");
  await press_keys(instance, "!");

  await fill(Array.from({ length: 80 }, (_, row) => `<p>row ${String(row).padStart(2, "0")} of a long text</p>`).join(""));
  await press_keys(instance, "gg0^ll59j");
  await sleep(500);
  await shoot("scrolled", "a block of 60 rows after 59j: the view followed the caret, and every row in view has its part");
  await press_keys(instance, "!gg0^ll59jo");
  await sleep(500);
  await shoot("scrolled_back", "the same block after o: the view is back at the top, and the rows there are drawn");
  await press_keys(instance, "!");

  if (!is_plain) {
    await fill(`<p>before ${picture} after</p><p>row two of it</p><p>row three of it</p>`);
    await press_keys(instance, "gg0llll^jj6l");
    await sleep(400);
    await shoot("image", "a block with an inline picture in its columns");
    await press_keys(instance, "!");
  }
  await fill(MIXED);
  await press_keys(instance, "gg0ll^jjjjlll");
  const size = await hud_pixels(instance, `${app}_${kind}_zoom`, "40,250 900x400");
  for (let step = 0; step < 3; step++) await instance.press(["-M", "ctrl", "-k", "plus", "-m", "ctrl"]);
  await sleep(700);
  note(app, kind, "three Ctrl+plus changed the body", String((await hud_pixels(instance, `${app}_${kind}_zoomed`, "40,250 900x400")) !== size));
  await shoot("zoom", "the body zoomed in while the block is drawn: the parts still fit their characters");

  // The draft and the sent mail. They are made while the block is drawn, which is when a trace could go along.
  const draft = await draft_view(instance, is_plain);
  check(app, kind, "the draft saved while a block is drawn has no trace of the drawing", draft.text.length > 0 && !TRACE.test(draft.text), draft.text.slice(0, 300));
  await close_compose(instance);

  const reply = await start(instance, ctx, { first: false, alt_n: is_plain });
  if (!is_plain) await show_rows(reply.html, MIXED);
  await press_keys(instance, "gg0^jjll");
  await sleep(400);
  await instance.press(["-M", "ctrl", "-M", "shift", "-k", "Return", "-m", "shift", "-m", "ctrl"]);
  let sent = "";
  for (let waited = 0; waited < 15000 && !sent.includes("Single 2"); waited += 500) {
    await sleep(500);
    sent = outbox_of(instance);
  }
  if (!sent) await shoot("send_failed", "the window after Send Later put no mail in the outbox");
  // The generated headers name the program and the message id, so only the body counts.
  const body = sent.slice(Math.max(sent.search(/\r?\n\r?\n/), 0));
  check(app, kind, "a mail sent while a block is drawn has no trace of the drawing", body.includes("E2E signature line") && !TRACE.test(body), body.slice(0, 400));
  await close_compose(instance).catch(() => {});
  check(app, kind, "the app survived", instance.exited() === null);
}

// The top of the body, where the first rows of a block show and its last row does not.
const TOP_ROWS_REGION = "30,250 300x50";

// What the keys and the editor leave of a block that Ctrl+B changes, of the caret after a refused put, and of a Ctrl+V typed while a slow program holds the clipboard.
async function run_states(instance, ctx) {
  const { app, kind, check, close_compose, hud_pixels } = ctx;
  const shoot = shooter(instance, ctx);
  const { html_now, html_becomes, show_rows } = rich_helpers(instance, ctx);
  const { html: clean } = await start(instance, ctx);
  const top_rows = (name) => hud_pixels(instance, `${app}_${kind}_${name}`, TOP_ROWS_REGION);

  await show_rows(clean, Array.from({ length: 8 }, () => "<p>abcdef</p>").join(""));
  await press_keys(instance, "gg0^7jl");
  await sleep(400);
  const drawn = await top_rows("drawn");
  await instance.press(CTRL("b"));
  const marked = await html_becomes("take the bold", (html) => /<b>ab<\/b>/.test(html));
  await sleep(400);
  await shoot("bold", "a block of two columns over eight rows after Ctrl+B: the last row is bold, and every row is still drawn");
  check(app, kind, "Ctrl+B over a block makes the row of the caret bold", /<b>ab<\/b>/.test(marked), start_of(marked).slice(0, 300));
  const after_bold = await top_rows("after_bold");
  await press_keys(instance, "d");
  const cut = await html_becomes("lose the columns", (html) => first_rows(html, 8).every((row) => row === "cdef"));
  check(app, kind, "the block goes on after Ctrl+B, so d takes its columns from every row", first_rows(cut, 8).every((row) => row === "cdef"), start_of(cut).slice(0, 300));
  await show_rows(clean, Array.from({ length: 8 }, () => "<p>abcdef</p>").join(""));
  await press_keys(instance, "gg0^7jl!");
  await sleep(400);
  check(app, kind, "the other rows of a block are still drawn after Ctrl+B", after_bold === drawn && (await top_rows("undrawn")) !== drawn);

  // The last row of the body is the signature. The x shows where the caret is.
  const SIGNATURE = "E2E signature line";
  const last_row = (html) => html_shape(html).text.findLast((row) => row.trim());
  for (const [keys, column] of [["G0lllp", 3], ["G0lllP", 3], ["G0lllvhhp", 1], ["G0l^llp", 3]]) {
    const before = await show_rows(clean, PLAIN_ROWS);
    await press_keys(instance, `gg0^jjly${keys}`);
    await sleep(500);
    const kept = (await html_now()) === before;
    await press_keys(instance, "x");
    const wanted = SIGNATURE.slice(0, column) + SIGNATURE.slice(column + 1);
    const after = await html_becomes("lose one character", (html) => last_row(html) === wanted);
    check(app, kind, `a refused block put (${keys}) leaves the caret at column ${column}`, kept && last_row(after) === wanted, JSON.stringify(last_row(after)));
  }

  await show_rows(clean, PLAIN_ROWS);
  await press_keys(instance, "gg0");
  const text = "link";
  await instance.clipboard.offer({ "text/plain;charset=utf-8": text, UTF8_STRING: text, "text/plain": text }, { delay_ms: 700 });
  await instance.press(['"+Pi', ...CTRL_V, "x"]);
  await html_becomes("take the put and the x", (html) => first_rows(html, 1)[0].includes("x"));
  await sleep(500);
  const typed = first_rows(await html_now(), 3);
  check(app, kind, "Ctrl+V typed after an i while the clipboard is read types no letter, and the x after it goes in", JSON.stringify(typed) === JSON.stringify(["linxkabcdef", "ghijkl", "mnopqr"]), JSON.stringify(typed));
  await press_keys(instance, "!");
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

// The puts that differ in plain text: rows that a block put adds go in.
async function run_plain(instance, ctx) {
  const { app, kind, check, close_compose, wait_for_state } = ctx;
  await start(instance, ctx, { alt_n: true });
  const body_now = async () => (compose_tab(await instance.ask("state"))?.body ?? "").replace(/\r/g, "");
  await press_keys(instance, "ggdGi");
  for (const [nth, row] of ["abcdef", "ghijkl", "mnopqr"].entries()) {
    if (nth) await instance.press(["-k", "Return"]);
    await instance.press([row]);
  }
  await press_keys(instance, "!");
  await sleep(400);
  const before = await body_now();
  const rows_become = async (wanted) => {
    const state = await wait_for_state(instance, { what: `the rows to be ${wanted}`, until: (current) => (compose_tab(current)?.body ?? "").replace(/\r/g, "").split("\n").map((row) => row.trimEnd()).join("|").startsWith(wanted), timeout_ms: 5000, soft: true });
    return (compose_tab(state)?.body ?? "").replace(/\r/g, "").split("\n").map((row) => row.trimEnd()).join("|");
  };
  for (const [name, keys, wanted] of [["d", "gg0l^jjld", "adef|gjkl|mpqr"], ["I", "gg0l^jjIXY!", "aXYbcdef|gXYhijkl|mXYnopqr"], ["y and a put at the last row, which adds rows", "gg0^jlyG0P", "abcdef|ghijkl|abmnopqr|gh"], ["a put over the whole last line", "gg0^jlyG0v$p", "abcdef|ghijkl|ab|gh"], ["> and <", "ggVjj>ggVjj<", "abcdef|ghijkl|mnopqr"]]) {
    await press_keys(instance, keys);
    const after = await rows_become(wanted);
    check(app, kind, `${name} (${keys})`, after.startsWith(wanted), JSON.stringify(after));
    await press_keys(instance, name.includes("<") ? "uu" : "u");
    const restored = await wait_for_state(instance, { what: "the body to come back", until: (current) => (compose_tab(current)?.body ?? "").replace(/\r/g, "") === before, timeout_ms: 5000, soft: true });
    check(app, kind, `${name}: u restores the body`, (compose_tab(restored)?.body ?? "").replace(/\r/g, "") === before);
  }
  await check_places(instance, ctx, [{ place: "the body", go: () => press_keys(instance, "gg"), read: body_now, undo: async (was) => {
    for (let tries = 0; tries < 4 && (await body_now()) !== was; tries++) {
      await press_keys(instance, "u");
      await sleep(400);
    }
  } }]);
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

const HTML = { kind: "field_vim_block", profile_kind: "field_vim_body_html", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S };
const PLAIN = { kind: "field_vim_block_txt", profile_kind: "field_vim_body_txt", deadline_s: LONG_PIECE_DEADLINE_S };
export const pieces = [
  { ...HTML, section: "ctrl_v", run: run_ctrl_v },
  { ...HTML, section: "edits", run: run_edits },
  { ...HTML, section: "states", run: run_states },
  { ...HTML, section: "looks", run: (instance, ctx) => run_looks(instance, ctx, { is_plain: false }) },
  { ...PLAIN, section: "main", run: run_plain },
  { ...PLAIN, section: "looks", run: (instance, ctx) => run_looks(instance, ctx, { is_plain: true }) },
];
