// `p` and `P` of a register, and the text a put makes. One put is one edit.

import { after_char, apply_edit, clamp_caret, first_non_blank_in_row, row_end, row_start } from "./lines.ts";
import type { Done, Register } from "./types.ts";

// The text of `count` copies. Copies of whole rows sit on rows of their own.
export const put_text = (register: Register, count: number): string => (register.linewise ? Array(count).fill(register.text).join("\n") : register.text.repeat(count));

// Characterwise text goes after the caret's character (before it for `P`). A single line leaves the caret on its last character, more lines on its first. Whole rows go below the caret's row (above for `P`), the caret on the first non-blank of the first new row.
export function put_register(text: string, caret: number, register: Register, count: number, before: boolean): Done {
  const body = put_text(register, count);
  if (register.linewise) {
    const at = before ? row_start(text, caret) : row_end(text, caret);
    const edit = { start: at, end: at, insert: before ? `${body}\n` : `\n${body}` };
    const after = apply_edit(text, edit);
    return { edit, caret: first_non_blank_in_row(after, before ? at : at + 1), repeatable: true };
  }
  if (body === "") return { caret, refused: true };
  const at = before || caret >= text.length || text[caret] === "\n" ? caret : after_char(text, caret);
  const edit = { start: at, end: at, insert: body };
  return { edit, caret: clamp_caret(apply_edit(text, edit), body.includes("\n") ? at : at + body.length - 1), repeatable: true };
}
