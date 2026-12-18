// The operators `d`, `c` and `y` over a span of the text, as one edit.

import type { Reach } from "./motion.ts";
import { after_char, apply_edit, clamp_caret, first_non_blank_in_row, row_count, row_end, row_of, row_start, start_of_row } from "./lines.ts";
import { write_register } from "./registers.ts";
import type { Done, Operator, Registers } from "./types.ts";

// A charwise span is [start, end). A linewise span runs from the start of its first row to the end of its last row, without that row's break.
export type Span = { start: number; end: number; linewise: boolean };
export type OperatorContext = { text: string; registers: Registers; register: string | undefined; secret: boolean };

export function rows_span(text: string, first_row: number, last_row: number): Span {
  const start = start_of_row(text, first_row);
  return { start, end: row_end(text, start_of_row(text, last_row)), linewise: true };
}

// The text an operator takes for a motion from `caret`. An exclusive motion that ends in column 0 stops at the end of the line before, and turns linewise when it starts at or before the first non-blank of its line (vim's o_v rule).
export function span_of_reach(text: string, caret: number, motion: Reach): Span {
  if (motion.kind === "linewise") {
    const rows = [row_of(text, caret), row_of(text, motion.target)];
    return rows_span(text, Math.min(...rows), Math.max(...rows));
  }
  const start = Math.min(caret, motion.target);
  const last = Math.max(caret, motion.target);
  if (motion.kind === "inclusive") return { start, end: text[last] === "\n" || last >= text.length ? last : after_char(text, last), linewise: false };
  let end = last;
  if (!motion.whole && end > start && text[end - 1] === "\n") {
    end--;
    if (start <= first_non_blank_in_row(text, start)) return rows_span(text, row_of(text, start), row_of(text, end));
  }
  return { start, end, linewise: false };
}

// Vim's op_delete rule for `d`: a charwise span over several rows that starts in the indent and leaves only blanks after its end takes whole rows.
export function whole_rows_for_delete(text: string, span: Span): Span {
  if (span.linewise || !text.slice(span.start, span.end).includes("\n")) return span;
  const indent = /^[ \t]*$/.test(text.slice(row_start(text, span.start), span.start));
  return indent && /^[ \t]*$/.test(text.slice(span.end, row_end(text, span.end))) ? rows_span(text, row_of(text, span.start), row_of(text, span.end)) : span;
}

// The edit that removes whole rows with their break: the one after, or at the end of the text the one before.
function remove_rows(text: string, { start, end }: Span): { start: number; end: number; insert: "" } {
  if (end < text.length) return { start, end: end + 1, insert: "" };
  if (start > 0) return { start: start - 1, end, insert: "" };
  return { start, end, insert: "" };
}

// `home` is where a yank of whole rows leaves the caret.
export function apply_operator(op: Operator, span: Span, home: number, c: OperatorContext): Done {
  const taken = c.text.slice(span.start, span.end);
  const nothing = span.end === span.start && !span.linewise;
  const written = (nothing && op !== "y") || c.secret ? { registers: c.registers, wrote: [] } : write_register(c.registers, c.register, { text: taken, linewise: span.linewise }, op === "y" ? "yank" : "delete");
  const base = { registers: written.registers, wrote: written.wrote, repeatable: op !== "y" };
  if (op === "y") return { ...base, caret: clamp_caret(c.text, span.linewise ? home : span.start) };
  if (op === "c") {
    const edit = nothing ? undefined : { start: span.start, end: span.end, insert: "" };
    return { ...base, edit, caret: span.start, insert: true };
  }
  if (nothing) return { ...base, caret: clamp_caret(c.text, span.start) };
  if (!span.linewise) {
    const edit = { start: span.start, end: span.end, insert: "" };
    return { ...base, edit, caret: clamp_caret(apply_edit(c.text, edit), span.start) };
  }
  const edit = remove_rows(c.text, span);
  const after = apply_edit(c.text, edit);
  const row = Math.min(row_of(c.text, span.start), row_count(after) - 1);
  return { ...base, edit, caret: first_non_blank_in_row(after, start_of_row(after, row)) };
}

