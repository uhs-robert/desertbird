// The data the editing engine passes around. Positions are UTF-16 indexes into the field's text, as in text_motion.ts.

import type { CharFind } from "../text_motion.ts";
import type { BoxOf } from "./screen_rows.ts";
import type { BlockOps } from "./visual.ts";

// A register holds text, and whether it was taken by whole lines. Linewise text has no trailing line break. `block` marks a block (Ctrl-V) yank or delete: the text holds its rows, and the number is the block's width, which a put pads every row to.
// `payload` is the same content in a form only the host knows, such as the images and links that the text cannot hold. The engine passes it on and never reads it.
export type Register = { text: string; linewise: boolean; block?: number | undefined; payload?: unknown };
export type Registers = Readonly<Record<string, Register | undefined>>;
export type RegisterWrite = { name: string; register: Register };

// Where a yank or delete took its text: [start, end) of the text before the edit. Whole rows come without the break of the last one, which the delete takes too. `register` is the object that every register of the write shares, except after an append.
export type Taken = { start: number; end: number; linewise: boolean; register: Register };
// A put of `count_` copies of `register` in place of [start, end) of `edit_`, which is the same put as text. Copies of whole rows sit on rows of their own. `lead_` and `tail_` are the line breaks the put needs around the copies.
export type Put = { register: Register; count_: number; edit_: Edit; lead_: "" | "\n"; tail_: "" | "\n" };

export type VimMode = "normal" | "visual" | "visual_line" | "visual_block" | "replace";
export type Operator = "d" | "c" | "y";
// What the engine still waits for after a key: a register name, the key after `g`, the character of `r`, `f`, `t`, `F` or `T`, or the letter of a text object.
export type Wait = "register" | "g" | "r" | "f" | "t" | "F" | "T" | "inner" | "around";

// Replace [start, end) of the text the engine was given with `insert`. One edit is one undo step.
export type Edit = { start: number; end: number; insert: string };

// The half-typed command: counts before and after the operator, the register and the keys that `.` replays (counts and register left out).
export type Parse = { register?: string | undefined; count?: number | undefined; operator?: Operator | undefined; operator_count?: number | undefined; wait?: Wait | undefined; keys: string[]; typed: string[] };

// What a visual change covered, so `.` can select the same amount of text from the caret.
export type VisualShape = { linewise: boolean; lines: number; width: number; through_break: boolean; block?: true };

// What a block `I`, `A` or `c` copies into the rows below the first once the insert ends: the rows, the column (the left one, or the right one when it appends) and whether it appends. `to_end` is a block made with `$`, so every row appends at its own end. `home` is where the caret rests after a non-empty insert (`I` and `A`).
export type BlockFill = { first_row: number; last_row: number; col: number; append: boolean; to_end: boolean; home: number | undefined };

// The Replace session in progress. `cells` is the typed characters of the run since the last caret move, each with the text it replaced, so Backspace can put that back. `count` repeats the run at Escape. `at` and `text` are the caret and the text the engine left, so a field that changed under it starts a new run. A run after a caret move is typed again by `.` as an insert, as in vim.
export type Replace = { cells: [typed: string, original: string][]; count: number; at: number; text: string; insert: boolean };

// A finished change that `.` can run again. `count` is the whole count of the command, if one was typed.
// `typed` is the net text of a Replace, which `.` types again over the text from the caret.
export type Change = { register?: string | undefined; count?: number | undefined; keys: string[]; visual?: VisualShape | undefined; typed?: string | undefined; insert?: boolean | undefined };

// The last word search of the field: the text to find, whether it must be a whole word, and the direction `n` goes.
export type LastSearch = { needle: string; whole: boolean; forward: boolean };

export type VimState = {
  mode: VimMode;
  registers: Registers;
  parse: Parse;
  last_find?: CharFind | undefined;
  last_change?: Change | undefined;
  last_search?: LastSearch | undefined;
  // The column that `j` and `k` aim for, valid only while the caret is still where they left it.
  // `exact` marks a block that `.` selected again: its column holds past the end of a short row.
  // `anchor` is the same for the other end of a block, which `O` leaves on a short row.
  // `col` counts from the start of a line. In a box that wraps, `x` (in the units of the host's boxes) and `row_col` (in characters) are the same goal within a screen row. `to_end` keeps the `$` of a move by rows on a row that is not its line's last.
  want?: { col: number; caret: number; x?: number; row_col?: number | undefined; to_end?: boolean; exact?: true; anchor?: { col: number; caret: number } } | undefined;
  replace?: Replace | undefined;
  // A change command was refused, so the letters the user types next are text with no place to go. The session drops them until Escape.
  blocked?: boolean | undefined;
};

// The indent unit of `<` and `>`: the columns of one shift, and whether the indent is spaces only (else tabs of 8 columns first).
export type Indent = { width: number; expand: boolean };

// What the adapter read from the field. `anchor` matters only in visual mode. A secret field (a password) never reads or writes a register.
// `writable_` gives the part of a text that the field can take as typed text. Set it where a character of the field's text stands for something else (an image), and every put and every restored character goes through it. A text for a block keeps its columns.
// `puts_payload_` makes a put over the same text a change for `.`, since a payload can change more than the text, such as a word that becomes a link.
export type VimView = { text: string; caret: number; anchor: number; secret?: boolean | undefined; block?: BlockOps | undefined; indent?: Indent | undefined; writable_?: ((text: string, in_block?: boolean) => string) | undefined; puts_payload_?: boolean | undefined;
  // `row_boxes_` measures a box that wraps its lines, for the motions over screen rows. `wrapped_rows_` makes `j` and `k` two of them.
  row_boxes_?: (() => BoxOf | undefined) | undefined; wrapped_rows_?: boolean | undefined };

export type VimResult = {
  state: VimState;
  // One net edit of the text in the view, or none.
  edit?: Edit | undefined;
  // Caret and anchor in the text after the edit. In normal mode they are equal.
  caret: number;
  anchor: number;
  // The command ends in insert mode. The typed text is repeated `count` times.
  insert?: { count: number; fill?: BlockFill | undefined } | undefined;
  request?: { kind: "undo" | "redo"; count: number } | undefined;
  // The key ended a run of Replace edits (Escape or a caret move), so the edits of the run are one undo step.
  chain_end?: boolean | undefined;
  // Escape with nothing pending: the vim mode ends.
  leave?: boolean | undefined;
  // The command could not run (a motion with nowhere to go).
  refused?: boolean | undefined;
  wrote: RegisterWrite[];
  took_?: Taken | undefined;
  put_?: Put | undefined;
  // The keys typed so far of a half-typed command, for a status line.
  status: string;
};

// What one command did, before the grammar adds the parse state and the status. `caret` is in the text after `edit`.
export type Done = {
  edit?: Edit | undefined;
  caret: number;
  anchor?: number | undefined;
  insert?: boolean | undefined;
  // The typed text of `i`, `a`, `I`, `A`, `o` and `O` repeats this many times.
  insert_count?: number | undefined;
  fill?: BlockFill | undefined;
  registers?: Registers | undefined;
  wrote?: RegisterWrite[] | undefined;
  took_?: Taken | undefined;
  put_?: Put | undefined;
  refused?: boolean | undefined;
  mode?: VimMode | undefined;
  want?: VimState["want"] | undefined;
  request?: VimResult["request"] | undefined;
  leave?: boolean | undefined;
  last_find?: CharFind | undefined;
  last_search?: LastSearch | undefined;
  // The command changes text or starts an insert, so `.` repeats it.
  repeatable?: boolean | undefined;
  // `.` repeats the command although it changed nothing, as `di(` on an empty pair.
  counts_without_edit?: boolean | undefined;
  visual?: VisualShape | undefined;
  replace?: Replace | undefined;
};
