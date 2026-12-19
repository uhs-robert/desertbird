// `p` and `P` of a register, and the text a put makes. One put is one edit.

import { after_char, apply_edit, clamp_caret, first_non_blank_in_row, row_end, row_start } from "./lines.ts";
import type { Done, Edit, Put, Register } from "./types.ts";

// The text of `count` copies. Copies of whole rows sit on rows of their own.
export const put_text = (register: Register, count: number): string => (register.linewise ? Array(count).fill(register.text).join("\n") : register.text.repeat(count));

// The copies in place of [start, end), as the edit and as the report of the put.
export function put_over(start: number, end: number, register: Register, count_: number, lead_: Put["lead_"] = "", tail_: Put["tail_"] = ""): { edit: Edit; put_: Put } {
  const edit = { start, end, insert: lead_ + put_text(register, count_) + tail_ };
  return { edit, put_: { register, count_, edit_: edit, lead_, tail_ } };
}

// Characterwise text goes after the caret's character (before it for `P`). A single line leaves the caret on its last character, more lines on its first. Whole rows go below the caret's row (above for `P`), the caret on the first non-blank of the first new row.
export function put_register(text: string, caret: number, register: Register, count: number, before: boolean): Done {
  if (register.linewise) {
    const at = before ? row_start(text, caret) : row_end(text, caret);
    const put = before ? put_over(at, at, register, count, "", "\n") : put_over(at, at, register, count, "\n");
    const after = apply_edit(text, put.edit);
    return { ...put, caret: first_non_blank_in_row(after, before ? at : at + 1), repeatable: true };
  }
  if (register.text === "") return { caret, refused: true };
  const at = before || caret >= text.length || text[caret] === "\n" ? caret : after_char(text, caret);
  const put = put_over(at, at, register, count);
  const { insert } = put.edit;
  return { ...put, caret: clamp_caret(apply_edit(text, put.edit), insert.includes("\n") ? at : at + insert.length - 1), repeatable: true };
}
