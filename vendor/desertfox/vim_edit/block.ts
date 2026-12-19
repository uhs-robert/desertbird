// Block visual mode over a string: the rows from the anchor's to the caret's and the columns between them. The `vim_block` bundle holds this file, and `vim.js` reaches it only through `VimView.block`.
// A column is a UTF-16 offset from the start of its row, so a tab or a wide character counts as one, as the engine's `j` and `k` do.

import { DEFAULT_EXPANDTAB, DEFAULT_SHIFTWIDTH } from "../default_settings.ts";
import { case_of, CASE_KEYS } from "./edits.ts";
import { after_char, apply_edit, base_start, clamp_caret, first_non_blank_in_row, row_count, row_end, row_last, row_of, start_of_row } from "./lines.ts";
import { read_register, write_register } from "./registers.ts";
import type { BlockFill, Done, Edit, Register, VimState, VisualShape } from "./types.ts";
import type { BlockOps, ReplayEnds, VisualContext, VisualEnds } from "./visual.ts";

// The ends of the block and the engine's `want`, which says where `j`, `k` and `$` aimed.
export type BlockEnds = VisualEnds & { want: VimState["want"] };

type Block = { first_row: number; last_row: number; left: number; right: number; to_end: boolean };

// The column of an end. After `j`, `k` or `$` onto a shorter row vim keeps the caret one past the row's last character, where the engine rests on the last character, so a `want` that reaches past the row says so.
function column(text: string, index: number, wants: VimState["want"]): number {
  const start = start_of_row(text, row_of(text, index));
  const length = row_end(text, index) - start;
  const want = [wants, wants?.anchor].find((one) => one?.caret === index);
  return want && want.col >= length ? (wants?.exact ? want.col : length) : index - start;
}

// `$` makes the block reach the end of every row, until a key moves the caret elsewhere (`o` ends it, as in vim).
const reaches_end = ({ caret, want }: BlockEnds): boolean => want?.col === Infinity && want.caret === caret;

function block_of(text: string, ends: BlockEnds): Block {
  const { anchor, caret, want } = ends;
  const to_end = reaches_end(ends);
  // An anchor on the caret's own character is the caret, so it shows no `want` of its own.
  const columns = [column(text, anchor, anchor === caret ? undefined : want), column(text, caret, want)];
  const rows = [row_of(text, anchor), row_of(text, caret)];
  return { first_row: Math.min(...rows), last_row: Math.max(...rows), left: Math.min(...columns), right: to_end ? Infinity : Math.max(...columns), to_end };
}

// A row of the block: its span in the text and the part of it the block covers, if the row reaches the block.
type Row = { start: number; end: number; part: [from: number, to: number] | undefined };

// The end of the columns up to and including `right` in a row, as an index. A row that ends sooner ends there.
const after_right = (text: string, start: number, end: number, right: number): number => (start + right < end ? after_char(text, base_start(text, start + right)) : end);

// A row that ends before the block starts has no part. A row that ends exactly there has an empty part.
function rows_of(text: string, b: Block): Row[] {
  const rows: Row[] = [];
  let start = start_of_row(text, b.first_row);
  for (let row = b.first_row; row <= b.last_row; row++) {
    const end = row_end(text, start);
    // A column inside an emoji starts at the emoji.
    const from = base_start(text, Math.min(start + b.left, end));
    rows.push({ start, end, part: start + b.left > end ? undefined : [from, Math.max(from, after_right(text, start, end, b.right))] });
    start = end + 1;
  }
  return rows;
}

const shape_of = (b: Block, rows: number): VisualShape => ({ linewise: false, lines: rows, width: b.to_end ? 1 : b.right - b.left + 1, through_break: b.to_end, block: true });

// One edit over all the rows, with every covered part replaced by what `change` makes of it.
function rewrite(text: string, rows: Row[], change: (part: string) => string): Edit {
  const insert = rows.map(({ start, end, part }) => (part ? text.slice(start, part[0]) + change(text.slice(...part)) + text.slice(part[1], end) : text.slice(start, end))).join("\n");
  return { start: rows[0]!.start, end: rows.at(-1)!.end, insert };
}

// Tab stops sit every 8 columns, as in vim's default `tabstop`. A character other than a tab is one column wide, as in the rest of the engine.
const TAB_STOP = 8;
const is_blank = (char: string | undefined): boolean => char === " " || char === "\t";

const width_to = (line: string, end: number): number => Array.from(line.slice(0, end)).reduce((width, char) => width + (char === "\t" ? TAB_STOP - (width % TAB_STOP) : 1), 0);

// The blanks that fill columns [from, to): spaces, or without `expand` a tab for each tab stop passed, then spaces.
function blanks(from: number, to: number, expand: boolean): string {
  const tabs = expand ? 0 : Math.floor(to / TAB_STOP) - Math.floor(from / TAB_STOP);
  return "\t".repeat(tabs) + " ".repeat(tabs ? to % TAB_STOP : to - from);
}

// The index of the first character at or after `from` that is no blank.
function blank_end(line: string, from: number): number {
  let at = from;
  while (is_blank(line[at])) at++;
  return at;
}

// One row of `>` or `<`, shifting the blanks that start at the index `left`. `>` rebuilds the blanks just before `left` too, as vim does, so a tab there turns to spaces. A block `<` keeps the characters before its goal column and turns only a tab that passes it into spaces. On a whole row (`v` and `V`) `<` rebuilds the indent.
function shift_in_row(line: string, left: number, columns: number, right: boolean, expand: boolean, whole: boolean): string {
  const after = blank_end(line, left);
  const at = width_to(line, after);
  if (right) {
    let before = left;
    while (before > 0 && is_blank(line[before - 1])) before--;
    return line.slice(0, before) + blanks(width_to(line, before), at + columns, expand) + line.slice(after);
  }
  const goal = at - Math.min(at - width_to(line, left), columns);
  if (whole) return blanks(0, goal, expand) + line.slice(after);
  let kept = left;
  let reached = width_to(line, left);
  while (kept < after) {
    const next = reached + (line[kept] === "\t" ? TAB_STOP - (reached % TAB_STOP) : 1);
    if (next > goal) break;
    [kept, reached] = [kept + 1, next];
  }
  return line.slice(0, kept) + " ".repeat(goal - reached) + line.slice(after);
}

// `<` and `>` over the rows of the block, or over whole rows (`left` undefined) in `v` and `V`. An empty row stays, and a block leaves a row that ends before its left column.
function shift_rows(text: string, b: Block, left: number | undefined, right: boolean, columns: number, expand: boolean): Edit {
  const first = start_of_row(text, b.first_row);
  let start = first;
  const lines: string[] = [];
  for (let row = b.first_row; row <= b.last_row; row++) {
    const end = row_end(text, start);
    const line = text.slice(start, end);
    const skip = !line || (left ?? 0) > line.length;
    lines.push(skip ? line : shift_in_row(line, left === undefined ? 0 : base_start(text, start + left) - start, columns, right, expand, left === undefined));
    start = end + 1;
  }
  return { start: first, end: start - 1, insert: lines.join("\n") };
}

// A block register goes in as a block, as vim puts one: at the column after the caret's character (at it for `P`), in the rows from the caret's row down. A row shorter than that column is padded with spaces to it, a row past the end of the text is added, and every copy of a row is padded to the register's width, except the last one of a row that ends there. `removed` is a change made first (the selection that `p` replaces), and the caret index is then in the text after it. One edit covers the rows from the first to the last that the put touches.
function put_block(text: string, caret: number, register: Register, count: number, before: boolean, removed?: Edit): Done {
  const base = removed ? apply_edit(text, removed) : text;
  const first = start_of_row(base, row_of(base, caret));
  const col = (before || caret >= row_end(base, first) ? caret : after_char(base, caret)) - first;
  const lines = base.split("\n");
  const top = row_of(base, first);
  const rows = register.text.split("\n");
  // What follows the last row the put or the removal touches stays as it is.
  const end = Math.max(removed?.end ?? 0, text.length - base.length + row_end(base, start_of_row(base, Math.min(top + rows.length, lines.length) - 1)));
  rows.forEach((row, at) => {
    const line = lines[top + at] ?? "";
    const pad = " ".repeat(Math.max(0, register.block! - row.length));
    // A column on combining marks goes after them, as vim counts them as no width. One inside an emoji goes before it.
    const marks = line.slice(col).search(/\P{M}|$/u);
    const cut = marks ? col + marks : base_start(line, col);
    lines[top + at] = line.slice(0, cut).padEnd(col) + Array.from({ length: count }, (_, copy) => row + (copy < count - 1 || line.length > cut ? pad : "")).join("") + line.slice(cut);
  });
  const after = lines.join("\n");
  return { edit: { start: first, end, insert: after.slice(first, after.length - text.length + end) }, caret: clamp_caret(after, first + col), repeatable: true };
}

// `p` and `P` over a block, which `p` stores as a block register of its width. Lines go below the block (above it for `P`). One line of characters goes into every row, and more lines of characters go in once at the top left. A block register goes in as a block.
function replace_block(key: "p" | "P", c: VisualContext, b: Block, rows: Row[], done: Omit<Done, "caret">): Done {
  const register = c.secret ? undefined : read_register(c.registers, c.register, c.writable_);
  const removed = rewrite(c.text, rows, () => "");
  const first = start_of_row(c.text, b.first_row);
  const base = apply_edit(c.text, removed);
  const home = Math.min(first + b.left, row_end(base, first));
  // With no text to put, vim still takes the block out.
  if (!register || (!register.linewise && !register.text)) return { ...done, edit: removed, caret: clamp_caret(base, home) };
  if (register.block !== undefined || (!register.linewise && !register.text.includes("\n"))) {
    const block = register.block === undefined ? { text: Array(rows.length).fill(register.text).join("\n"), linewise: false, block: register.text.length } : register;
    const put = put_block(c.text, home, block, c.count, true, removed);
    // Characters put in each row leave the caret on the last one in the first row, as a put of characters does.
    return { ...done, ...put, caret: register.block === undefined ? put.caret + register.text.length * c.count - 1 : put.caret };
  }
  const body = Array(c.count).fill(register.text).join(register.linewise ? "\n" : "");
  // Lines of `p` go below the block and lines of `P` above it. When a first row keeps characters left of the block and nothing at it, vim puts them below that row instead.
  const length = row_end(base, first) - first;
  const after_first = register.linewise && key === "P" && length > 0 && length <= b.left;
  const below = key === "p" || after_first;
  const at = !register.linewise ? home : key === "p" ? removed.start + removed.insert.length : after_first ? row_end(base, first) : removed.start;
  const insert = !register.linewise ? body : below ? `\n${body}` : `${body}\n`;
  const edit = { ...removed, insert: apply_edit(removed.insert, { start: at - removed.start, end: at - removed.start, insert }) };
  const after = apply_edit(c.text, edit);
  return { ...done, edit, caret: clamp_caret(after, register.linewise ? first_non_blank_in_row(after, below ? at + 1 : at) : at) };
}

// One block key: `d x c s y r ~ u U I A` act on the covered part of every row, and `O` moves to the other corner of the same rows. Any other key refuses.
function operate(key: string, c: VisualContext): Done {
  const b = block_of(c.text, { ...c.ends, want: c.want });
  if (key === "O") {
    // A column past the end of a short row stops on that row's last character, so the block keeps its rows. The two `want`s keep the columns the ends aimed for, so the block keeps its width as in vim.
    const same_row_at = (index: number, col: number): number => {
      const start = start_of_row(c.text, row_of(c.text, index));
      return Math.min(start + col, row_last(c.text, start));
    };
    const [caret_col, anchor_col] = [column(c.text, c.ends.caret, c.want), column(c.text, c.ends.anchor, c.want)];
    const caret = same_row_at(c.ends.caret, anchor_col);
    const anchor = same_row_at(c.ends.anchor, caret_col);
    return { caret, anchor, mode: "visual_block", want: { col: anchor_col, caret, anchor: { col: caret_col, caret: anchor } } };
  }
  if (!/^[dcsyrI~uUA<>pP]$/.test(key)) return { caret: c.ends.caret, anchor: c.ends.anchor, refused: true, want: c.want };
  const rows = rows_of(c.text, b);
  const home = start_of_row(c.text, b.first_row) + b.left;
  const done = { mode: "normal" as const, visual: shape_of(b, b.last_row - b.first_row + 1), repeatable: true };
  if (key === "<" || key === ">") {
    const { width, expand } = c.indent ?? { width: DEFAULT_SHIFTWIDTH, expand: DEFAULT_EXPANDTAB };
    const block = c.mode === "visual_block";
    const edit = shift_rows(c.text, b, block ? b.left : undefined, key === ">", width * c.count, expand);
    const after = apply_edit(c.text, edit);
    const row = start_of_row(c.text, b.first_row);
    // A shift that shortens the first row (tabs for spaces) can leave the left column past its end, and vim then rests on the row start.
    return { ...done, counts_without_edit: true, edit, caret: block ? clamp_caret(after, home > row_end(after, row) ? row : home) : first_non_blank_in_row(after, row) };
  }
  if (key === "I" || key === "A") {
    const row_start = start_of_row(c.text, b.first_row);
    const row_finish = row_end(c.text, row_start);
    const fill: BlockFill = { first_row: b.first_row, last_row: b.last_row, col: key === "I" ? b.left : b.right, append: key === "A", to_end: b.to_end, home };
    // `A` pads a first row that ends before the block and then types after it. `$A` types at the end of every row.
    const at = key === "I" ? Math.min(base_start(c.text, home), row_finish) : b.to_end ? row_finish : after_right(c.text, row_start, row_finish, b.right);
    const pad = key === "A" && !b.to_end ? " ".repeat(Math.max(0, row_start + b.right + 1 - row_finish)) : "";
    const edit = pad ? { start: row_finish, end: row_finish, insert: pad } : undefined;
    return { ...done, edit, caret: pad ? row_finish + pad.length : at, insert: true, insert_count: c.count, fill, visual: done.visual };
  }
  if (key === "r" || key in CASE_KEYS) {
    const edit = rewrite(c.text, rows, key in CASE_KEYS ? (part) => case_of(part, CASE_KEYS[key]!) : (part) => part.replace(/[^]\p{M}*/gu, () => c.char!));
    return { ...done, counts_without_edit: key in CASE_KEYS, edit, caret: clamp_caret(apply_edit(c.text, edit), home) };
  }
  // A `$` block is as wide as its longest row.
  const width = b.to_end ? rows.reduce((longest, { part }) => Math.max(longest, part ? part[1] - part[0] : 0), 1) : b.right - b.left + 1;
  // A row that ends before the block holds spaces, one more than the width after `$`, as vim stores it.
  const taken = rows.map(({ part }) => (part ? c.text.slice(...part) : " ".repeat(width + +b.to_end))).join("\n");
  const wrote = c.secret || key === "P" || (key !== "y" && !rows.some(({ part }) => part && part[1] > part[0])) ? { registers: c.registers, wrote: [] } : write_register(c.registers, key === "p" ? undefined : c.register, { text: taken, linewise: false, block: width }, key === "y" ? "yank" : "delete");
  if (key === "p" || key === "P") return replace_block(key, c, b, rows, { ...done, ...(key === "p" && wrote) });
  if (key === "y") return { ...done, ...wrote, repeatable: false, caret: clamp_caret(c.text, home) };
  const edit = rewrite(c.text, rows, () => "");
  if (key === "d") return { ...done, ...wrote, edit, caret: clamp_caret(apply_edit(c.text, edit), home) };
  const fill: BlockFill = { first_row: b.first_row, last_row: b.last_row, col: b.left, append: false, to_end: false, home: undefined };
  return { ...done, ...wrote, edit, caret: Math.min(home, row_end(apply_edit(c.text, edit), start_of_row(c.text, b.first_row))), insert: true, fill };
}

// `.` selects the recorded block again from the caret: the same rows and width, `$` kept.
function shape_(text: string, caret: number, shape: VisualShape): ReplayEnds {
  const last = start_of_row(text, Math.min(row_of(text, caret) + shape.lines - 1, row_count(text) - 1));
  const across = shape.through_break ? Infinity : caret - start_of_row(text, row_of(text, caret)) + shape.width - 1;
  const target = Math.min(last + across, row_last(text, last));
  return { anchor: caret, caret: target, want: { col: across, caret: target, exact: true } };
}

// The edit that copies the text typed in the first row into the other rows: `I` and `c` type at the left column, and `A` after the right column, or at the end of every row after `$`. A row too short for `I` and `c` has nothing. `A` pads it with spaces.
function fill_(text: string, fill: BlockFill, typed: string): Edit | undefined {
  const last = Math.min(fill.last_row, row_count(text) - 1);
  if (fill.first_row >= last) return undefined;
  const first = start_of_row(text, fill.first_row + 1);
  let insert = "";
  let at = first;
  let end = first;
  for (let row = fill.first_row + 1; row <= last; row++) {
    const finish = row_end(text, at);
    const target = !fill.append ? (at + fill.col > finish ? undefined : base_start(text, at + fill.col)) : fill.to_end ? finish : after_right(text, at, finish, fill.col);
    const padding = fill.append && !fill.to_end ? " ".repeat(Math.max(0, at + fill.col + 1 - finish)) : "";
    insert += target === undefined ? text.slice(at, finish) : text.slice(at, target) + padding + typed + text.slice(target, finish);
    if (row < last) insert += "\n";
    end = finish;
    at = finish + 1;
  }
  return text.slice(first, end) === insert ? undefined : { start: first, end, insert };
}

export const BLOCK_OPS: Pick<BlockOps, "operate_" | "shape_" | "fill_" | "put_"> = { operate_: operate, shape_, fill_, put_: put_block };

// The part of each row of the block, from the first row down, for drawing. A row the block does not reach has none.
export function block_parts(text: string, ends: BlockEnds): { first_row: number; parts: ([from: number, to: number] | undefined)[] } {
  const b = block_of(text, ends);
  return { first_row: b.first_row, parts: rows_of(text, b).map(({ part }) => part) };
}
