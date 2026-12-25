// The motions over screen rows, the rows that a box wraps its lines into: `gj`, `gk`, `g0`, `g^` and `g$`, and `j` and `k` while they go by rows.
// Only the host knows where a line wraps, so it gives the box of each character. A wrapped row is read from those boxes and never from a collapsed range, which at a wrap reports the end of the row above.
// The `row_start` and `row_end` of `lines.ts` bound a line of the text, which can wrap to several screen rows.

import { after_char, base_start, row_end, row_start } from "./lines.ts";
import type { MotionContext, Reach } from "./motion.ts";

// Where one character is drawn. `left` counts from the box's own left edge, so a column outlives a scroll of the box.
export type CharBox = { left: number; top: number; bottom: number };
// The box of the character [from, to), or none for one that is not drawn, such as a collapsed blank.
export type BoxOf = (from: number, to: number) => CharBox | undefined;

export type RowKey = "gj" | "gk" | "g0" | "g^" | "g$";

// One screen row: its drawn characters in text order, none on an empty line. `before` and `after` are an index on the neighbouring row.
type ScreenRow = { first: number; last: number; chars: { at: number; left: number }[]; before: number | undefined; after: number | undefined };

const holds_middle = (box: CharBox, other: CharBox): boolean => (other.top + other.bottom) / 2 > box.top && (other.top + other.bottom) / 2 < box.bottom;
// Both ways round, so a tall image shares its row with the text beside it.
const same_row = (one: CharBox, other: CharBox): boolean => holds_middle(one, other) || holds_middle(other, one);

// The screen row of `index`, measured outward from it, so a long text costs no more than the rows it crosses. None when nothing on its line has a box.
function row_at(text: string, index: number, box_of: BoxOf): ScreenRow | undefined {
  const start = row_start(text, index);
  const end = row_end(text, index);
  const before_line = start > 0 ? start - 1 : undefined;
  const after_line = end < text.length ? end + 1 : undefined;
  if (start === end) return { first: start, last: start, chars: [], before: before_line, after: after_line };
  const measure = (at: number) => box_of(at, after_char(text, at));
  let anchor = index === end ? base_start(text, end - 1) : index;
  let own = measure(anchor);
  while (!own && anchor > start) own = measure((anchor = base_start(text, anchor - 1)));
  while (!own && after_char(text, anchor) < end) own = measure((anchor = after_char(text, anchor)));
  if (!own) return undefined;
  const chars = [{ at: anchor, left: own.left }];
  let before = before_line;
  for (let at = anchor, near = own; at > start; ) {
    at = base_start(text, at - 1);
    const box = measure(at);
    if (!box) continue;
    if (!same_row(near, box)) {
      before = at;
      break;
    }
    chars.unshift({ at, left: box.left });
    near = box;
  }
  let after = after_line;
  for (let at = after_char(text, anchor), near = own; at < end; at = after_char(text, at)) {
    const box = measure(at);
    if (!box) continue;
    if (!same_row(near, box)) {
      after = at;
      break;
    }
    chars.push({ at, left: box.left });
    near = box;
  }
  return { first: chars[0]!.at, last: chars.at(-1)!.at, chars, before, after };
}

// The column of a row that a caret on this index stands in: its own left edge, or that of the last drawn character before it, since a blank that hangs past a full row has no box.
const left_of = (row: ScreenRow, caret: number): number => row.chars.findLast((char) => char.at <= caret)?.left ?? 0;

// What a move over screen rows aims for, read off a caret that a move by lines is about to leave.
export function screen_goal(text: string, caret: number, box_of: BoxOf): { x: number; row_col: number } | undefined {
  const row = row_at(text, caret, box_of);
  return row && { x: left_of(row, caret), row_col: caret - row.first };
}

const nearest = (row: ScreenRow, x: number): number =>
  x === Infinity ? row.last : row.chars.reduce((best, char) => (Math.abs(char.left - x) < Math.abs(best.left - x) ? char : best), row.chars[0] ?? { at: row.first, left: 0 }).at;

function first_non_blank(text: string, row: ScreenRow): number {
  return (row.chars.find(({ at }) => text[at] !== " " && text[at] !== "\t") ?? row.chars.at(-1))?.at ?? row.first;
}

// "edge" when there is no row that way. Undefined when the rows cannot be read, so the motion goes by the lines of the text.
export function screen_row_reach(key: RowKey, c: MotionContext, box_of: BoxOf): Reach | "edge" | undefined {
  const { text, caret } = c;
  let row = row_at(text, caret, box_of);
  if (!row) return undefined;
  if (key === "g0") return { target: row.first, kind: "exclusive" };
  if (key === "g^") return { target: first_non_blank(text, row), kind: "exclusive" };

  // `g$` takes its count as rows below, one less.
  const steps = (c.count ?? 1) - (key === "g$" ? 1 : 0);
  const own_row = row;
  let moved = 0;
  for (; moved < steps; moved++) {
    const next: number | undefined = key === "gk" ? row.before : row.after;
    if (next === undefined) break;
    row = row_at(text, next, box_of);
    if (!row) return undefined;
  }
  if (!moved && key !== "g$") return "edge";

  // A plain `g$` moves on as from the last character of its row and keeps that column. With a count it aims for the end of each row, as `$` does.
  const plain_row_end = key === "g$" && !steps;
  const from = plain_row_end ? row.last : caret;
  const want = !plain_row_end && c.want?.caret === caret ? c.want : undefined;
  // After `$` the caret aims for the end of each row, and takes the line break where that end is the line's own.
  const to_end = (key === "g$" && !plain_row_end) || want?.col === Infinity || want?.to_end;
  const x = to_end ? Infinity : (want?.x ?? left_of(own_row, from));
  const row_col = want?.row_col ?? from - own_row.first;
  const target = nearest(row, x);
  const at_line_end = after_char(text, target) >= row_end(text, target);
  // `want_col` counts from the start of the line, as `j` over lines reads it.
  const col = to_end && at_line_end ? Infinity : row.first - row_start(text, row.first) + row_col;
  // Too few rows for the count cancel an operator, and the caret still moves, as in Vim.
  const refused = !!c.operator && moved < steps;
  return { target, kind: to_end || plain_row_end ? "inclusive" : "exclusive", want_col: col, x, row_col, refused, ...(to_end && { to_end }) };
}
