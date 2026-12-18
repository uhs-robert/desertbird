// Lines of a field's text, and where the caret may rest in normal mode.

import { after_base, base_start, line_start_of } from "../text_motion.ts";

export const row_start = line_start_of;

// The index of the line break that ends the line, or the text's length on the last line.
export function row_end(text: string, index: number): number {
  const newline = text.indexOf("\n", index);
  return newline < 0 ? text.length : newline;
}

export function row_of(text: string, index: number): number {
  let row = 0;
  for (let at = text.indexOf("\n"); at >= 0 && at < index; at = text.indexOf("\n", at + 1)) row++;
  return row;
}

export function row_count(text: string): number {
  let rows = 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) rows++;
  return rows;
}

// Start of row `row`, or of the last row when there are fewer.
export function start_of_row(text: string, row: number): number {
  let start = 0;
  for (let step = 0; step < row; step++) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) return start;
    start = newline + 1;
  }
  return start;
}

export const apply_edit = (text: string, { start, end, insert }: { start: number; end: number; insert: string }): string => text.slice(0, start) + insert + text.slice(end);

// Every step and every end of a range goes by whole characters, so no edit leaves half of one or its combining marks behind.
export { base_start };
export const after_char = (text: string, index: number): number => index < text.length ? after_base(text, index) : index;

// `count` characters forward from `from`, stopping at the end of the row.
export function advance_in_row(text: string, from: number, count: number): number {
  const end = row_end(text, from);
  let at = from;
  for (let step = 0; step < count && at < end; step++) at = after_char(text, at);
  return at;
}

// Normal mode rests on a character, never past the last one of a line. An empty line holds the caret on its own break, or at the end of the text.
export function clamp_caret(text: string, index: number): number {
  const clamped = Math.max(0, Math.min(index, text.length));
  const at = base_start(text, clamped);
  if ((at === text.length || text[at] === "\n") && at > 0 && text[at - 1] !== "\n") return base_start(text, at - 1);
  return at;
}

// The first character of the row that holds `index` that is no space or tab, as vim reads a blank. A form feed is no blank, so `^` and the caret after `dd` land on it. An empty row answers with its own start.
export function first_non_blank_in_row(text: string, index: number): number {
  let at = row_start(text, index);
  while (text[at] === " " || text[at] === "\t") at++;
  return text[at] === "\n" || at >= text.length ? row_last(text, at) : at;
}

// The last character of the row that holds `index`, or the row's own break when it is empty.
export function row_last(text: string, index: number): number {
  const start = row_start(text, index);
  const end = row_end(text, index);
  return end > start ? base_start(text, end - 1) : start;
}
