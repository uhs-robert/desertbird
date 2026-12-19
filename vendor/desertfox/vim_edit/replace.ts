// Replace mode (`R`): each typed character overwrites the character at the caret, or is appended at the end of a row. The engine takes the keys itself, one edit per key, so the adapter lands them as the page's own edits.

import { advance_in_row, after_char, apply_edit, base_start, row_end, row_start } from "./lines.ts";
import { net_edit } from "./edits.ts";
import { reach } from "./motion.ts";
import type { Change, Edit, Replace, VimResult, VimState, VimView } from "./types.ts";

export const new_run = (text: string, at: number, count = 1, insert = false): Replace => ({ cells: [], count, at, text, insert });

// `typed` over the text from `caret`, `times` times, as one edit. A line break is inserted and replaces nothing, and so is every character of an insert. The caret rests on the last typed character, never before the start of its row.
export function type_over(text: string, caret: number, typed: string, times: number, insert: boolean): { edit: Edit; caret: number } {
  const limit = row_end(text, caret);
  let out = "";
  let end = caret;
  for (let round = 0; round < times; round++) {
    for (const char of typed) {
      out += char;
      if (char !== "\n" && !insert && end < limit) end = after_char(text, end);
    }
  }
  const edit = { start: caret, end, insert: out };
  const at = caret + out.length;
  const after = apply_edit(text, edit);
  return { edit, caret: at > row_start(after, at) ? base_start(after, at - 1) : at };
}

// `.` after a Replace: the net typed text goes over the text from the caret, as one edit.
export function repeat_replace(state: VimState, change: Change, view: VimView, caret: number, count: number | undefined): VimResult {
  const typed = type_over(view.text, caret, change.typed!, count ?? change.count ?? 1, change.insert === true);
  // A count on `.` is the count of the change from then on.
  return { state: count === undefined ? state : { ...state, last_change: { ...change, count } }, edit: net_edit(view.text, typed.edit), caret: typed.caret, anchor: typed.caret, wrote: [], status: "" };
}

const net_text = (run: Replace): string => run.cells.map((cell) => cell[0]).join("");

// One key in Replace mode. The text and caret the field shows are checked against what the last key left, and a field that changed (a paste, a click, a page script) starts a new run.
export function replace_key(state: VimState, key: string, view: VimView, char: string | undefined): VimResult {
  const { text } = view;
  const caret = base_start(text, Math.min(view.caret, text.length));
  const last = state.replace!;
  const stale = caret !== last.at || text !== last.text;
  const run = stale ? new_run(text, caret, 1, true) : last;
  const cell = run.cells.at(-1);
  let edit: Edit | undefined;
  let to = caret;
  let next: Replace | undefined = run;
  let want: VimState["want"];
  // Escape and a move of the caret end the run. What is typed after a move restores nothing before it, and is one undo step of its own.
  let ends = key === "<Escape>" || key === "<C-[>";
  if (ends) {
    ({ edit, caret: to } = type_over(text, caret, net_text(run), run.count - 1, false));
    next = undefined;
  } else if (key === "<Backspace>" || key === "<C-h>") {
    // A typed combining mark joins the character before it, and Backspace takes the whole character, as vim does.
    to = caret && base_start(text, caret - 1);
    if (cell && caret) edit = { start: to, end: caret, insert: view.writable_?.(cell[1]) ?? cell[1] };
    next = { ...run, cells: run.cells.slice(0, -1) };
  } else if (char !== undefined) {
    const end = char === "\n" ? caret : advance_in_row(text, caret, 1);
    edit = { start: caret, end, insert: char };
    to = caret + char.length;
    next = { ...run, cells: [...run.cells, [char, text.slice(caret, end)]] };
  } else {
    const vertical = key === "<ArrowUp>" ? "k" : key === "<ArrowDown>" ? "j" : "";
    const found = vertical && reach({ key: vertical }, { text, caret, count: 1, operator: undefined, want: state.want });
    // `j` and `k` stop on the last character of a row, and here the caret may rest at its end. A target inside an emoji moves to its start.
    const row_length = found ? row_end(text, found.target) - row_start(text, found.target) : 0;
    to = found ? base_start(text, found.want_col! >= row_length ? row_end(text, found.target) : found.target) : key === "<ArrowLeft>" ? (caret > row_start(text, caret) ? base_start(text, caret - 1) : caret) : key === "<ArrowRight>" ? advance_in_row(text, caret, 1) : caret;
    want = found ? { col: found.want_col!, caret: to } : undefined;
    ends = to !== caret;
    if (ends) next = new_run(text, to, 1, true);
  }
  if (next && !ends) next = { ...next, at: to, text: edit ? apply_edit(text, edit) : text };
  // The run is `.`'s text once a key ends it, or the field changed under it. A password keeps no text for a later box, so its record types nothing.
  const kept = (ends || stale) && (last.cells.length || !last.insert);
  const last_change: Change | undefined = kept ? { keys: ["R"], count: last.count, typed: view.secret ? "" : net_text(last), insert: last.insert } : state.last_change;
  return { state: { ...state, mode: next ? "replace" : "normal", replace: next, want, last_change }, edit: net_edit(text, edit), caret: to, anchor: to, wrote: [], status: "", chain_end: ends || undefined };
}
