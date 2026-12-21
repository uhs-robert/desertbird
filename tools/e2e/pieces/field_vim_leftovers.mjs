// Two body edits of the field vim whose saved draft once drifted from the editor: Replace mode at the edge of a bold or link run, and a delete from the last quote row into the blank row below it. The shared vim code is covered in DesertFox; these pieces cover what only the compose editor shows: its markup and the draft saved from it.
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { sleep, compose_tab } from "../predicates.mjs";
import { compare_draft, draft_view, html_shape } from "./_field_vim_draft.mjs";
import { open_reply, start_of } from "./field_vim_body.mjs";

export const areas = ["compose"];

const ESCAPE = ["-k", "Escape"];
const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const NAMED_KEYS = { "<Esc>": ESCAPE, "<BS>": ["-k", "BackSpace"], "<Space>": ["-k", "space"] };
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

export const pieces = [
  { kind: "field_vim_leftovers_html", section: "replace", profile_kind: "field_vim_body_html", seeds: { desertbird_settings: { vim_on_escape: true } }, deadline_s: LONG_PIECE_DEADLINE_S, run: run_replace_at_edge },
  { kind: "field_vim_leftovers_txt", section: "delete", profile_kind: "field_vim_body_txt", deadline_s: LONG_PIECE_DEADLINE_S, run: run_delete_from_last_quote_row },
];
