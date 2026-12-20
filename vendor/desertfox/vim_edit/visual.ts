// Visual mode over a string: `v` selects characters from the anchor to the caret, both ends included, `V` whole rows. The functions here work out the selected span and run the visual operators over it.
// The arithmetic matches caret/selection_state.ts in src/content. A shared file may not import that one, so it is written again.

import { advance_in_row, after_char, apply_edit, clamp_caret, first_non_blank_in_row, row_end, row_last, row_of, row_start, start_of_row } from "./lines.ts";
import { apply_operator, rows_span } from "./operator.ts";
import type { OperatorContext, Span } from "./operator.ts";
import { put_over } from "./put.ts";
import { read_register, write_register } from "./registers.ts";
import { case_of, CASE_KEYS, join_rows } from "./edits.ts";
import type { BlockFill, Done, Edit, Indent, Register, VimMode, VimState, VimView, VisualShape } from "./types.ts";

export type VisualEnds = { anchor: number; caret: number };
// The ends `.` selects again. A block carries the column it aimed for, so a last row shorter than the block keeps its width.
export type ReplayEnds = VisualEnds & { want?: VimState["want"] };

// The text the selection covers. A selection that ends on an empty row takes that row's break. `break_at` is the end that carries the line break after `$` (see `selection_through_break`): at the later end the span takes the break, at the earlier end it starts on the break.
export function visual_span(text: string, mode: VimMode, { anchor, caret }: VisualEnds, break_at?: number): Span {
  const first = Math.min(anchor, caret);
  const last = Math.max(anchor, caret);
  if (mode === "visual_line") return rows_span(text, row_of(text, first), row_of(text, last));
  if (break_at !== undefined && break_at === first && first !== last) return { start: row_end(text, first), end: after_char(text, last), linewise: false };
  const end = break_at === last ? row_end(text, last) + 1 : after_char(text, last);
  return { start: first, end: Math.min(end, text.length), linewise: false };
}

// After `$` the selection reaches the end of the line, line break included, until another key moves the caret. `want.caret` names the end that `$` or `o` left it on. Undefined when neither end carries it.
export function selection_through_break(state: VimState, { anchor, caret }: VisualEnds): number | undefined {
  const at = state.want?.col === Infinity ? state.want.caret : undefined;
  return at === anchor || at === caret ? at : undefined;
}

export function visual_shape(text: string, mode: VimMode, ends: VisualEnds, through_break: boolean): VisualShape {
  const first = Math.min(ends.anchor, ends.caret);
  const last = Math.max(ends.anchor, ends.caret);
  const lines = row_of(text, last) - row_of(text, first) + 1;
  if (mode === "visual_line") return { linewise: true, lines, width: 0, through_break: false };
  return { linewise: false, lines, width: Array.from(text.slice(lines === 1 ? first : row_start(text, last), after_char(text, last))).length, through_break };
}

// The same amount of text again, from the caret: what `.` selects before it repeats a visual change.
export function shape_selection(text: string, caret: number, shape: VisualShape): VisualEnds {
  const last_row = Math.min(row_of(text, caret) + shape.lines - 1, row_of(text, text.length));
  if (shape.linewise) return { anchor: caret, caret: start_of_row(text, last_row) };
  if (shape.through_break) return { anchor: caret, caret: row_last(text, start_of_row(text, last_row)) };
  const start = shape.lines === 1 ? caret : start_of_row(text, last_row);
  return { anchor: caret, caret: Math.min(advance_in_row(text, start, shape.width - 1), row_last(text, start)) };
}

// Where the caret lands after a visual yank or case change: the start of the selection. Linewise, vim keeps the caret end only when it is on a higher row than the anchor.
const selection_home = (text: string, mode: VimMode, { anchor, caret }: VisualEnds, span: Span) => (mode === "visual_line" && row_of(text, caret) < row_of(text, anchor) ? caret : span.start);

// `char` is the character that `r` puts in place of every character of the selection.
export type VisualContext = OperatorContext & { mode: VimMode; ends: VisualEnds; count: number; break_at: number | undefined; char?: string | undefined; want: VimState["want"]; block?: BlockOps | undefined; indent?: Indent | undefined; writable_?: VimView["writable_"]; puts_payload_?: VimView["puts_payload_"] };

// The block operations of the `vim_block` bundle, which the engine reaches only through the view. `operate_` runs a key in block mode, `shape_` selects a recorded block again from the caret for `.`, `fill_` is the edit that copies the typed text into the other rows, and `put_` puts a block register. `draw_` and `clear_` show the block in the box. The session calls `clear_` on almost every key, so it must be cheap, safe to repeat and must not throw.
export type BlockOps = {
  operate_: (key: string, c: VisualContext) => Done;
  shape_: (text: string, caret: number, shape: VisualShape) => ReplayEnds;
  fill_: (text: string, fill: BlockFill, typed: string) => Edit | undefined;
  put_: (text: string, caret: number, register: Register, count: number, before: boolean, removed?: Edit) => Done;
  draw_: (box: { value: string; setSelectionRange: (start: number, end: number) => void }, ends: VisualEnds & { want: VimState["want"] }) => void;
  clear_: () => void;
};

function replace_selection(key: "p" | "P", span: Span, c: VisualContext): Done {
  const stored = c.secret ? undefined : read_register(c.registers, c.register, c.writable_);
  if (!stored) return { caret: c.ends.caret, refused: true };
  const taken = { text: c.text.slice(span.start, span.end), linewise: span.linewise };
  const written = key === "p" ? { ...write_register(c.registers, undefined, taken, "delete"), took_: { ...span, register: taken } } : { registers: c.registers, wrote: [] };
  // A block register goes in as a block over characters, and as its rows over whole lines.
  if (stored.block !== undefined && !span.linewise && c.block) return { ...c.block.put_(c.text, span.start, stored, c.count, true, { start: span.start, end: span.end, insert: "" }), ...written };
  const register = stored.block !== undefined && span.linewise ? { text: stored.text, linewise: true } : stored;
  // Whole rows into a characterwise selection split the line around it.
  const around = register.linewise && !span.linewise ? "\n" : "";
  const put = put_over(span.start, span.end, register, c.count, around, around);
  const { edit } = put;
  const after = apply_edit(c.text, edit);
  const whole_rows = register.linewise || span.linewise;
  const caret = whole_rows ? first_non_blank_in_row(after, span.start + around.length) : edit.insert.includes("\n") ? span.start : span.start + edit.insert.length - 1;
  return { ...put, caret: clamp_caret(after, caret), ...written, repeatable: true, counts_without_edit: c.puts_payload_ };
}

// The caret is clamped against the text after the edit, which can be shorter or longer than before.
function edited(text: string, edit: { start: number; end: number; insert: string }, home: number): Done {
  return { edit, caret: clamp_caret(apply_edit(text, edit), home), repeatable: true };
}

// A visual operator or `~` or a put: the selection becomes one edit, and the mode returns to normal.
export function visual_operate(key: string, c: VisualContext): Done {
  if (c.mode === "visual_block") return c.block!.operate_(key, c);
  const span = visual_span(c.text, c.mode, c.ends, c.break_at);
  const home = selection_home(c.text, c.mode, c.ends, span);
  const shape = visual_shape(c.text, c.mode, c.ends, c.break_at !== undefined && c.break_at === Math.max(c.ends.anchor, c.ends.caret));
  const done = ((): Done => {
    if (key === "d" || key === "c" || key === "y") return apply_operator(key, span, home, c);
    if (key === "J") return join_rows(c.text, span.start, shape.lines > 1 ? shape.lines : undefined);
    if (key === "r") {
      const insert = Array.from(c.text.slice(span.start, span.end), (char) => (char === "\n" ? char : c.char!)).join("");
      return edited(c.text, { start: span.start, end: span.end, insert }, span.start);
    }
    if (key === "<" || key === ">") return c.block!.operate_(key, c);
    if (key in CASE_KEYS) {
      const insert = case_of(c.text.slice(span.start, span.end), CASE_KEYS[key]!);
      return { ...edited(c.text, { start: span.start, end: span.end, insert }, home), counts_without_edit: true };
    }
    return replace_selection(key as "p" | "P", span, c);
  })();
  return { ...done, mode: "normal", anchor: done.caret, visual: shape };
}
