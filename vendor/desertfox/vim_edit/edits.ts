// The commands that are no operator: `r`, `~`, `J`, `o` and `O`. Each answers with one net edit.

import { advance_in_row, apply_edit, clamp_caret, row_count, row_end, row_of, row_start } from "./lines.ts";
import type { Done, Edit } from "./types.ts";

// The edit as the adapter applies it: none when it changes nothing.
export const net_edit = (text: string, edit: Edit | undefined): Edit | undefined => (edit && text.slice(edit.start, edit.end) !== edit.insert ? edit : undefined);

// `toggle` swaps each letter's case, `upper` and `lower` set it. A change that needs more than one code point (ŉ would become two) leaves the character alone, as vim does. ß has no one-point uppercase in JS, so it is mapped by hand for `U` and `~`.
export type CaseKind = "upper" | "lower" | "toggle";

export const case_of = (text: string, kind: CaseKind): string =>
  Array.from(text, (char) => {
    const lower = char.toLowerCase();
    const upper = char === "ß" ? "ẞ" : char.toUpperCase();
    const changed = kind === "upper" ? upper : kind === "lower" || char !== lower ? lower : upper;
    return Array.from(changed).length === 1 ? changed : char;
  }).join("");

// The visual keys that change case: `~` swaps it, `u` lowers it and `U` raises it.
export const CASE_KEYS: Readonly<Record<string, CaseKind>> = { "~": "toggle", u: "lower", U: "upper" };

// `~`: the count characters from the caret, to the end of the line. The caret moves past them.
export function toggle_case(text: string, caret: number, count: number): Done {
  const end = advance_in_row(text, caret, count);
  if (end <= caret) return { caret, refused: true };
  const insert = case_of(text.slice(caret, end), "toggle");
  const edit = { start: caret, end, insert };
  return { edit, caret: clamp_caret(apply_edit(text, edit), caret + insert.length), repeatable: true };
}

// `r`: the count characters from the caret become `char`. `\n` makes one line break for all of them. The line must hold that many.
export function replace_chars(text: string, caret: number, count: number, char: string): Done {
  const end = advance_in_row(text, caret, count);
  if (Array.from(text.slice(caret, end)).length < count) return { caret, refused: true };
  const insert = char === "\n" ? char : char.repeat(count);
  const edit = { start: caret, end, insert };
  return { edit, caret: char === "\n" ? caret + 1 : caret + insert.length - char.length, repeatable: true };
}

const is_blank = (char: string | undefined) => char === " " || char === "\t";

// `J`: join `count` lines, at least two. Each join drops the line break and the leading blanks of the next line, and puts one space between, unless the text before ends in a blank, the next text starts with `)` or either side is empty. The caret rests on the last join.
export function join_rows(text: string, caret: number, count: number | undefined): Done {
  const first_row = row_of(text, caret);
  const rows = row_count(text);
  let joined = Math.max(count ?? 2, 2);
  if (first_row + joined > rows) {
    if ((count ?? 2) <= 2) return { caret, refused: true };
    joined = rows - first_row;
  }
  const start = row_end(text, caret);
  const own_start = row_start(text, caret);
  let previous = start > own_start ? text[start - 1] : undefined;
  let line_break = start;
  let insert = "";
  let join_at = start;
  for (let step = 1; step < joined; step++) {
    const next_start = line_break + 1;
    const next_end = row_end(text, next_start);
    let content_start = next_start;
    while (content_start < next_end && is_blank(text[content_start])) content_start++;
    const content = text.slice(content_start, next_end);
    const space = previous !== undefined && !is_blank(previous) && content !== "" && content[0] !== ")" ? " " : "";
    join_at = start + insert.length;
    insert += space + content;
    if (content !== "") previous = content[content.length - 1];
    line_break = next_end;
  }
  const edit = { start, end: line_break, insert };
  return { edit, caret: clamp_caret(apply_edit(text, edit), join_at), repeatable: true };
}

// `o` and `O`: a new row after or before the caret's row. The caret rests on it, in insert mode.
export function open_row(text: string, caret: number, above: boolean): Done {
  const at = above ? row_start(text, caret) : row_end(text, caret);
  return { edit: { start: at, end: at, insert: "\n" }, caret: above ? at : at + 1, insert: true, repeatable: true };
}
