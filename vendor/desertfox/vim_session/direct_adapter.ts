// The direct adapter: it reads a textarea or an input for the engine and lands the engine's edit with the page's own editing command. The measured behavior is in `docs/firefox-behavior.md`, "Edits and undo in text fields".

import { clamp_caret } from "../vim_edit/index.ts";
import type { Edit, VimView } from "../vim_edit/index.ts";
import { as_own_edit } from "./own_edit.ts";
import type { History } from "./vim_history.ts";

// What the adapter needs of a box. A textarea and an input of a type with a caret API have all of it.
export type TextBox = {
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  selectionDirection?: string | null;
  maxLength: number;
  readOnly: boolean;
  localName: string;
  setSelectionRange: (start: number, end: number, direction?: "forward" | "backward") => void;
  // The part of a text that can go into the box as typed text, for a box whose text has characters that stand for something else (an image in a rich box), and for a box that shares registers with one. In a block the rest keeps its columns. A box without it takes every text.
  writable_?: (text: string, in_block?: boolean) => string;
  // Set on a box whose text has formats, which text typed over them would lose. An undo with no way back does not type the wanted text into it, only what is missing of the text from before the key.
  rich_?: boolean;
  // The markup of a box with formats, which an undo step can change and leave the text as it is.
  readonly form_?: string | undefined;
  // Set where the page's editor keeps a history of its own, whose steps can hold any number of edits.
  own_history_?: boolean;
  // Grows with each edit in another box that shares the browser's undo history with this one. Firefox keeps one for all contenteditable boxes of a page.
  readonly turn_?: number;
  // Scrolls the caret at an index into view, on a box where the browser does not.
  reveal_?: (index: number) => void;
  // Set while the caret stands on a row that takes no typing, such as an image: the message for a key that begins an insert there.
  readonly typing_refusal_?: string | false | undefined;
  // The reason for an edit, an undo or a redo that the box did not take, for the toast. Set by the box's own command.
  refusal_?: string | undefined;
  // Set by the last undo when the browser broke it off, so its history leads nowhere from here.
  undo_broke_off_?: boolean;
  // How many undo steps the edits of a refused command take at the least, so the walk back need not read the text before each of them. Set with `refusal_`, and 0 where that is not certain. The box sets it to 0 too when an undo step was not the browser's own.
  sure_steps_?: number;
  // How many cuts the last command landed in the page, each one undo step or more. 0 where that is not certain: a page with a history of its own, or an edit that was not landed cut by cut.
  landed_cuts_?: number;
  // Goes to the next place with `walk`, the page's own undo or redo, or types the text of that place in where the page's history does not lead there any more. It answers as `walk` does. A box without it only walks.
  retype_?: (history: History, is_undo: boolean, walk: () => boolean | string) => boolean | string;
};

// The page's editing command, `document.execCommand`. A fake stands in for it in tests.
export type Exec = (command: "insertText" | "delete" | "undo" | "redo", text?: string) => boolean;

// `read_only` and `full` leave the box as it was and the mode where it is. `refused` means that the page cancelled the edit or changed its result, so the mode ends.
// `changed_` marks a landing of `accept_changed`: the text is the page's own result, and differs from the asked one in blanks and line breaks only.
export type Landing = { ok: true; changed_?: true } | { ok: false; why: "read_only" | "full" | "refused"; message: string };

export const real_exec: Exec = (command, text) => document.execCommand(command, false, text);

const LANDED: Landing = { ok: true };

// Where the caret stands, or a selection starts.
export const caret_of = (box: TextBox): number => box.selectionStart ?? 0;

// The caret for the engine. A selection the user made counts from its start. The anchor is not used before visual mode.
export const read_box = (box: TextBox, secret: boolean): VimView => {
  const caret = caret_of(box);
  return { text: box.value, caret, anchor: caret, secret };
};

// A single-line input drops a line break from typed text, so the edit is made without them and the check below compares against that text.
const typed_text = (box: TextBox, insert: string): string => (box.localName === "input" ? insert.replace(/[\r\n]/g, "") : insert);

// A run of blanks and line breaks counts as one blank, so a word that was torn in two or two rows that were glued together still differ.
export const with_one_blank = (text: string): string => text.replace(/\s+/g, " ").trim();

// One engine edit is one `insertText` over the span or one range `delete`, so it is one undo step in the page. Never `setRangeText` and never `.value =`: both clear the undo stack.
// `insertText` answers true even when the page cancels `beforeinput`, so the value after the call is the proof of the edit.
export function land_edit(box: TextBox, edit: Edit, exec: Exec = real_exec, accept_changed?: boolean): Landing {
  const before = box.value;
  const insert = typed_text(box, edit.insert);
  const expected = before.slice(0, edit.start) + insert + before.slice(edit.end);
  if (expected === before) return LANDED;
  if (box.readOnly) return { ok: false, why: "read_only", message: "This field is read-only" };
  // Firefox cuts an insert to `maxlength`, which would land part of the edit. So an edit that grows past the limit lands nothing.
  if (box.maxLength >= 0 && expected.length > box.maxLength && expected.length > before.length) return { ok: false, why: "full", message: "The field is full" };
  box.setSelectionRange(edit.start, edit.end);
  as_own_edit(() => (insert === "" ? exec("delete") : exec("insertText", insert)));
  const after = box.value;
  if (after === expected) return LANDED;
  if (accept_changed && !box.refusal_ && after !== before && with_one_blank(after) === with_one_blank(expected)) return { ok: true, changed_: true };
  // `insertText` answers true when the page cancels, so only the value says what happened.
  return { ok: false, why: "refused", message: box.refusal_ || (after === before ? "The field did not take the edit" : "The field changed the edit") };
}

export type Direction = "undo" | "redo";
export const flipped = (way: Direction): Direction => (way === "undo" ? "redo" : "undo");

// The page's own undo or redo, `goal` times, or until the text is `goal`, and how many steps the page took. The walk to a text stops after a step that changes no text and after `cap` steps, so an editor that never shows that text is not walked to the start of its history. A step that changed no text (a bold) still counts, so a walk back takes it back too. A walk back passes `idle_ends` false, so it goes on over such a step and stops only at its text or its cap. With `skips_sure` the steps after the first, as many as `sure_steps_` of the box says, read no text, which takes most of the time in a long one. The first step is always read, so a step that changed no text (a bold) ends the walk as it does without it. The count is read at each step, since the box takes it back when the page has an undo of its own. The caller places the caret, since the focus can leave the box during the walk.
export function walk_history(box: TextBox, kind: "undo" | "redo", goal: number, exec?: Exec): number;
export function walk_history(box: TextBox, kind: "undo" | "redo", goal: string, exec: Exec, cap: number, idle_ends?: boolean, skips_sure?: boolean): number;
export function walk_history(box: TextBox, kind: "undo" | "redo", goal: number | string, exec: Exec = real_exec, cap = goal as number, idle_ends = typeof goal === "string", skips_sure = false): number {
  let steps = 0;
  while (steps < cap) {
    const skipping = skips_sure && steps > 0 && steps < (box.sure_steps_ ?? 0);
    if (!skipping && box.value === goal) break;
    const was = idle_ends && !skipping && box.value;
    if (!as_own_edit(() => exec(kind))) break;
    steps++;
    if (idle_ends && !skipping && box.value === was) break;
  }
  return steps;
}

// The one edit that makes `text` of `now`. It covers only what differs, and never half an emoji.
export function edit_between(now: string, text: string): Edit {
  let start = 0;
  let end = now.length;
  let last = text.length;
  while (start < end && now[start] === text[start]) start++;
  while (end > start && last > start && now[end - 1] === text[last - 1]) (end--, last--);
  // The first half of an emoji is 0xd800 to 0xdbff and the second 0xdc00 to 0xdfff.
  if (text.charCodeAt(start - 1) >> 10 === 54) start--;
  if (text.charCodeAt(last) >> 10 === 55) (end++, last++);
  return { start, end, insert: text.slice(start, last) };
}

// The caret one character left of where an insert ended, but not past the start of its row: where Vim leaves it on Escape. A caret that stays is set again too, since Firefox scrolls a textarea to its caret only when the selection is set.
export function step_left(box: TextBox): void {
  const at = caret_of(box);
  const stays = !at || box.value[at - 1] === "\n";
  place_caret(box, stays ? at : at - (/[\udc00-\udfff]/.test(box.value[at - 1]!) && /[\ud800-\udbff]/.test(box.value[at - 2] ?? "") ? 2 : 1));
}

// A caret in normal mode stands on a character, so one past the end of a line or the text is clamped back.
export function place_caret(box: TextBox, caret: number, mode: "normal" | "insert" = "normal"): void {
  const at = mode === "normal" ? clamp_caret(box.value, caret) : Math.min(caret, box.value.length);
  box.setSelectionRange(at, at);
}
