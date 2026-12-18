// The separator objects (`i/`, `a.`, `i_`): the text between two of the same separator on the caret's row, over plain text. Pure.
// The pair is chosen as the targets.vim plugin does: one that starts on the caret, one that ends on it, one around it, the pair ahead, then the pair behind.
// Separators are ASCII, so the UTF-16 indexes never fall inside an emoji.

import { after_char, row_end, row_start } from "./lines.ts";

export const SEPARATORS = "/.-_,&";

// The span `i` takes drops both separators. `a` keeps the leading one. An empty `i` (adjacent separators) is an empty span. A combining mark stays with the separator before it.
export function separator_pick(text: string, caret: number, separator: string, around: boolean): { start: number; end: number } | undefined {
  const from = row_start(text, caret);
  const row = text.slice(from, row_end(text, caret));
  const marks: number[] = [];
  for (let at = row.indexOf(separator); at >= 0; at = row.indexOf(separator, at + 1)) marks.push(at);
  if (marks.length < 2) return undefined;
  // The pair that starts on the caret, or the last one that starts before it, and else the first two.
  const first = Math.min(Math.max(marks.filter((mark) => mark <= caret - from).length - 1, 0), marks.length - 2);
  const start = around ? marks[first]! : after_char(row, marks[first]!);
  const end = marks[first + 1]!;
  return { start: from + start, end: from + end };
}
