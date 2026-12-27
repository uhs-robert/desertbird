// Body edits of the field vim that once went wrong only in the compose editor. Two left a saved draft that drifted from the editor: Replace mode at the edge of a bold or link run, and a delete from the last quote row into the blank row below it. The third is the undo of a counted Replace with a line break (#357), where Gecko's editor takes several steps for one edit and, with the spell checker on, can break its undo off. The shared vim code is covered in DesertFox; these pieces cover what only the compose editor shows: its markup, its undo and the draft saved from it.
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { sleep, compose_tab } from "../predicates.mjs";
import { compare_draft, draft_view, html_shape } from "./_field_vim_draft.mjs";
import { open_reply, start_of } from "./field_vim_body.mjs";

export const areas = ["compose"];

const ESCAPE = ["-k", "Escape"];
const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const NAMED_KEYS = { "<Esc>": ESCAPE, "<BS>": ["-k", "BackSpace"], "<Space>": ["-k", "space"], "<CR>": ["-k", "Return"], "<C-r>": ["-M", "ctrl", "r", "-m", "ctrl"], "<C-v>": ["-M", "ctrl", "v", "-m", "ctrl"] };
const as_json = JSON.stringify;

async function type_keys(instance, keys) {
  for (let at = 0; at < keys.length; ) {
    const named = Object.keys(NAMED_KEYS).find((name) => keys.startsWith(name, at));
    if (named) {
      await instance.press(NAMED_KEYS[named]);
      at += named.length;
    } else {
      await instance.press([keys[at]]);
      at += 1;
    }
  }
  await sleep(600);
}

const tab_now = async (instance) => compose_tab(await instance.ask("state"));
// Blank rows count here: the squeezed lines of compare_draft would hide a blank row that went missing from the draft.
const rows_of = (text) => (text ?? "").replace(/\r/g, "").replace(/\s+$/, "").split("\n").map((row) => row.trim());

// [name, body, keys, the text of the paragraph after the keys]. Replace types over the first letter, Space replaces it with a blank and Backspace brings the letter back, so the text ends as it began.
const REPLACE_AT_EDGE = [
  ["a blank over the letter of a bold run, then Backspace", "<p><b>b</b> c</p>", "ggR<Space><BS><Esc>", "b c"],
  ["two blanks before a bold run, then two Backspaces", "<p>a b <b>c</b></p>", "3lR<Space><Space><BS><BS><Esc>", "a b c"],
  ["a blank over the letter of a link, then Backspace", '<p><a href="https://example.org/x">b</a> c</p>', "ggR<Space><BS><Esc>", "b c"],
  ["two blanks before a link, then two Backspaces", '<p>a b <a href="https://example.org/x">c</a></p>', "3lR<Space><Space><BS><BS><Esc>", "a b c"],
];

async function run_replace_at_edge(instance, ctx) {
  const { app, kind, check, close_compose } = ctx;
  let first = true;
  for (const [name, inner, keys, wanted] of REPLACE_AT_EDGE) {
    try {
      const { state } = await open_reply(instance, ctx, { first });
      first = false;
      await sleep(1000);
      await instance.ask("compose_set_html", 20000, { body: compose_tab(state).html.replace(/(<body[^>]*>)[\s\S]*(<\/body>)/i, `$1${inner}<p>tail</p>$2`) });
      await sleep(1500);
      await instance.press(ESCAPE);
      await sleep(500);
      // An ordinary edit first, so the undo stack holds a step older than the Replace run: one u must take back the run and nothing more.
      await type_keys(instance, "Gx");
      const edited = await tab_now(instance);
      const edited_rows = html_shape(edited.html).text;
      check(app, kind, `${name}: the edit before the run deleted the first letter of the last row`, as_json(edited_rows) === as_json([html_shape(inner).text[0], "ail"]), as_json(edited_rows));
      await type_keys(instance, `gg${keys.replace(/^gg/, "")}`);
      const editor = await tab_now(instance);
      const text = html_shape(editor.html).text;
      const draft = await draft_view(instance, false);
      const compared = compare_draft(false, editor, draft);
      check(app, kind, `${name} (${keys}): the text keeps the blank and the right letter`, as_json(text) === as_json([wanted, "ail"]), as_json(text));
      check(app, kind, `${name} (${keys}): the saved draft equals the editor`, compared.equal && as_json(html_shape(draft.text).text) === as_json([wanted, "ail"]), as_json(compared.diff));
      await type_keys(instance, "u");
      const undone = await tab_now(instance);
      check(app, kind, `${name} (${keys}): one u lands on the text and markup after the edit before the run`, as_json(html_shape(undone.html).text) === as_json(edited_rows) && start_of(undone.html) === start_of(edited.html), `${as_json(html_shape(undone.html).text)} | ${start_of(undone.html).slice(0, 200)} | ${start_of(edited.html).slice(0, 200)}`);
      await type_keys(instance, "u");
      const back = html_shape((await tab_now(instance)).html).text;
      check(app, kind, `${name} (${keys}): a second u takes back the edit before the run`, as_json(back) === as_json([html_shape(inner).text[0], "tail"]), as_json(back));
    } catch (error) {
      check(app, kind, `${name}: the scenario ran`, false, String(error?.stack ?? error).slice(0, 300));
    }
    await close_compose(instance).catch(() => {});
    await sleep(1000);
  }
  check(app, kind, "the app survived", instance.exited() === null);
}

// The reply is plain text: the quote's two rows, a blank row, another blank row and the signature. The caret starts on the last quote row.
const DELETE_FROM_LAST_QUOTE_ROW = [
  ["vjd", "vjd"],
  ["Vjd", "Vjd"],
  ["dj", "dj"],
];

async function run_delete_from_last_quote_row(instance, ctx) {
  const { app, kind, check, close_compose } = ctx;
  let first = true;
  for (const [name, keys] of DELETE_FROM_LAST_QUOTE_ROW) {
    try {
      const { state } = await open_reply(instance, ctx, { first });
      first = false;
      await sleep(1000);
      const before = compose_tab(state);
      const quote_row = before.body.split("\n").findIndex((row) => row.includes("Second line of inbox-s2."));
      await instance.press(ESCAPE);
      await sleep(500);
      await instance.press(ALT_N);
      await sleep(500);
      await type_keys(instance, `gg${quote_row}j`);
      await type_keys(instance, keys);
      await sleep(600);
      const editor = await tab_now(instance);
      const draft = await draft_view(instance, true);
      check(app, kind, `${name} from the last quote row: the quote row is gone and the rows above and the signature stay`, !editor.body.includes("Second line of inbox-s2.") && editor.body.includes("Body of inbox-s2.") && editor.body.includes("E2E signature line"), as_json(editor.body));
      check(app, kind, `${name} from the last quote row: the saved draft equals the editor, blank rows too`, as_json(rows_of(editor.body)) === as_json(rows_of(draft.text)), `${as_json(rows_of(editor.body))} | ${as_json(rows_of(draft.text))}`);
    } catch (error) {
      check(app, kind, `${name}: the scenario ran`, false, String(error?.stack ?? error).slice(0, 300));
    }
    await close_compose(instance).catch(() => {});
    await sleep(1000);
  }
  check(app, kind, "the app survived", instance.exited() === null);
}

// The run types over six characters, so it uses up a row of six or fewer. The editor's undo breaks off on some of those rows.
const COUNTED_RUN = "gg03Ra<CR>b<Esc>";
const KEPT_ROW = "<p>keep <u>me</u></p>";
// [name, first row of an HTML body, keys before the run, [keys, the markup they must leave]]. "set" is the body as given, "start" is it after the keys before the run.
const COUNTED_HTML = [
  // The second u and Ctrl+R have nothing left to take: the text was put back after the editor broke its undo off, which it does with the spell checker on only.
  ["a bold row that the run uses up", "<p><b>xyzw</b></p>", "", [["u", "start"], ["u", "start"], ["<C-r>", "start"]]],
  ["a row whose letters the run types again", "<p>ab</p>", "", [["u", "start"], ["u", "start"]]],
  ["2u on a used-up row", "<p>xyzw</p>", "", [["2u", "start"]]],
  ["5u on a used-up row", "<p>xyzw</p>", "", [["5u", "start"]]],
  ["a formatted row with an edit below the run", "<p><b>one</b> two <i>three</i></p>", "Gx", [["u", "start"], ["<C-r>", "run"], ["u", "start"], ["u", "set"]]],
];
// [name, first row, the rest of the body, keys after the run]: a first row with no paragraph around it, as with paragraph mode off and in some replies. Where the editor breaks its undo off there, the text comes back but not the markup: every key leaves the row in a paragraph of its own (https://github.com/uhs-robert/desertfox/issues/1682).
const COUNTED_BARE = [
  ["a bare bold row that the run uses up", "<b>xyzw</b>", "<br>keep <u>me</u>", ["u", "u", "<C-r>"]],
  ["2u on a bare used-up row before a paragraph", "xyzw", KEPT_ROW, ["2u", "u"]],
  ["a bare row whose letters the run types again", "ab", "<br>keep <u>me</u>", ["u", "u"]],
];
// The same steps for a plain text body, on a row typed above the quote.
const COUNTED_PLAIN = [["a typed row", "one<Space>two"], ["a typed row that the run uses up", "xy"]];
const PLAIN_STEPS = [["u", "start"], ["<C-r>", "run"], ["u", "start"], ["u", "set"]];

async function check_counted(instance, ctx, { name, before_keys, steps, view, bare_row }) {
  const { app, kind, check } = ctx;
  const seen = { set: await view() };
  await type_keys(instance, before_keys);
  seen.start = await view();
  if (bare_row) seen.wrapped = seen.start.replace(`${bare_row}<br>`, bare_row).replace(bare_row, `<p>${bare_row}</p>`);
  await type_keys(instance, COUNTED_RUN);
  seen.run = await view();
  check(app, kind, `${name}: the run changed the body`, seen.run !== seen.start, seen.run);
  for (const [keys, wanted] of steps) {
    await type_keys(instance, keys);
    const got = await view();
    check(app, kind, `${name}: ${keys} gives the body "${wanted}"`, got === seen[wanted], `${got} | wanted ${seen[wanted]}`);
  }
}

const NATIVE_PASTES = "native pastes";

// What Ctrl+V pastes while typing is no command of vim, and a counted u must not take more of it back than asked.
async function check_pasted(instance, ctx) {
  const { app, kind, check } = ctx;
  await instance.clipboard.set("text/plain", "one\ntwo");
  // Vim starts in the body with the Escape that ends typing, so the first Escape here leaves vim for the pastes.
  await type_keys(instance, "gg0<Esc>i<C-v><C-v><C-v><Esc>");
  const rows = async () => as_json(html_shape((await tab_now(instance)).html).text);
  for (const [keys, wanted] of [["2u", ["one", "twoxyzw", "keep me"]], ["<C-r>", ["one", "twoone", "twoxyzw", "keep me"]]]) {
    await type_keys(instance, keys);
    const got = await rows();
    check(app, kind, `native pastes: ${keys} leaves the pastes it did not ask for`, got === as_json(wanted), got);
  }
}

async function run_counted(instance, ctx, { is_html }) {
  const { app, kind, check, close_compose } = ctx;
  const bare = COUNTED_BARE.map(([name, first_row, rest, keys]) => [name, first_row + rest, "", keys.map((key) => [key, "wrapped"]), first_row]);
  const in_paragraphs = COUNTED_HTML.map(([name, row, before_keys, steps]) => [name, row + KEPT_ROW, before_keys, steps]);
  const cases = is_html ? [...in_paragraphs, ...bare, [NATIVE_PASTES, `<p>xyzw</p>${KEPT_ROW}`]] : COUNTED_PLAIN;
  let first = true;
  for (const [name, row, before_keys, steps, bare_row] of cases) {
    try {
      const { state } = await open_reply(instance, ctx, { first });
      first = false;
      await sleep(1000);
      if (is_html) await instance.ask("compose_set_html", 20000, { body: compose_tab(state).html.replace(/(<body[^>]*>)[\s\S]*(<\/body>)/i, `$1${row}$2`) });
      await sleep(1500);
      await instance.press(ESCAPE);
      await sleep(500);
      // The plain kind leaves `vim_on_escape` off.
      if (!is_html) await instance.press(ALT_N);
      await sleep(500);
      if (name === NATIVE_PASTES) await check_pasted(instance, ctx);
      else if (is_html) await check_counted(instance, ctx, { name, before_keys, steps, bare_row, view: async () => start_of((await tab_now(instance)).html) });
      else await check_counted(instance, ctx, { name, before_keys: `ggO${row}<Esc>0`, steps: PLAIN_STEPS, view: async () => as_json(rows_of((await tab_now(instance)).body)) });
    } catch (error) {
      check(app, kind, `${name}: the scenario ran`, false, String(error?.stack ?? error).slice(0, 300));
    }
    await close_compose(instance).catch(() => {});
    await sleep(1000);
  }
  check(app, kind, "the app survived", instance.exited() === null);
}

export const pieces = [
  { kind: "field_vim_leftovers_html", section: "replace", profile_kind: "field_vim_body_html", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: run_replace_at_edge },
  { kind: "field_vim_leftovers_html", section: "counted", profile_kind: "field_vim_body_html", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_counted(instance, ctx, { is_html: true }) },
  { kind: "field_vim_leftovers_txt", section: "counted", profile_kind: "field_vim_body_txt", deadline_s: LONG_PIECE_DEADLINE_S, run: (instance, ctx) => run_counted(instance, ctx, { is_html: false }) },
  { kind: "field_vim_leftovers_txt", section: "delete", profile_kind: "field_vim_body_txt", deadline_s: LONG_PIECE_DEADLINE_S, run: run_delete_from_last_quote_row },
];
