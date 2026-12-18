// The direct adapter: it reads a textarea or an input for the engine and lands the engine's edit with the page's own editing command. The measured behavior is in `docs/firefox-behavior.md`, "Edits and undo in text fields".

import { clamp_caret } from "../vim_edit/index.ts";
import type { Edit, VimView } from "../vim_edit/index.ts";
import { as_own_edit } from "./own_edit.ts";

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
};

// The page's editing command, `document.execCommand`. A fake stands in for it in tests.
export type Exec = (command: "insertText" | "delete" | "undo" | "redo", text?: string) => boolean;

// `read_only` and `full` leave the box as it was and the mode where it is. `refused` means that the page cancelled the edit or changed its result, so the mode ends.
export type Landing = { ok: true } | { ok: false; why: "read_only" | "full" | "refused"; message: string };

export const real_exec: Exec = (command, text) => document.execCommand(command, false, text);

const LANDED: Landing = { ok: true };

// The caret for the engine. A selection the user made counts from its start. The anchor is not used before visual mode.
export const read_box = (box: TextBox, secret: boolean): VimView => {
  const caret = box.selectionStart ?? 0;
  return { text: box.value, caret, anchor: caret, secret };
};

// A single-line input drops a line break from typed text, so the edit is made without them and the check below compares against that text.
const typed_text = (box: TextBox, insert: string): string => (box.localName === "input" ? insert.replace(/[\r\n]/g, "") : insert);

// One engine edit is one `insertText` over the span or one range `delete`, so it is one undo step in the page. Never `setRangeText` and never `.value =`: both clear the undo stack.
// `insertText` answers true even when the page cancels `beforeinput`, so the value after the call is the proof of the edit.
export function land_edit(box: TextBox, edit: Edit, exec: Exec = real_exec): Landing {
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
  // `insertText` answers true when the page cancels, so only the value says what happened.
  return { ok: false, why: "refused", message: after === before ? "The field did not take the edit" : "The field changed the edit" };
}

// The page's own undo or redo, `goal` times, or until the text is `goal`, and how many steps the page took. The walk to a text stops after a step that changes no text and after `cap` steps, so an editor that never shows that text is not walked to the start of its history. A step that changed no text (a bold) still counts, so a walk back takes it back too. A walk back passes `idle_ends` false, so it goes on over such a step and stops only at its text or its cap. The caller places the caret, since the focus can leave the box during the walk.
export function walk_history(box: TextBox, kind: "undo" | "redo", goal: number, exec?: Exec): number;
export function walk_history(box: TextBox, kind: "undo" | "redo", goal: string, exec: Exec, cap: number, idle_ends?: boolean): number;
export function walk_history(box: TextBox, kind: "undo" | "redo", goal: number | string, exec: Exec = real_exec, cap = goal as number, idle_ends = typeof goal === "string"): number {
  let steps = 0;
  while (steps < cap && box.value !== goal) {
    const was = box.value;
    if (!as_own_edit(() => exec(kind))) break;
    steps++;
    if (idle_ends && box.value === was) break;
  }
  return steps;
}

// The caret one character left of where an insert ended, but not past the start of its row: where Vim leaves it on Escape.
export function step_left(box: TextBox): void {
  const at = box.selectionStart ?? 0;
  if (at > 0 && box.value[at - 1] !== "\n") place_caret(box, at - (/[\udc00-\udfff]/.test(box.value[at - 1]!) && /[\ud800-\udbff]/.test(box.value[at - 2] ?? "") ? 2 : 1));
}

// A caret in normal mode stands on a character, so one past the end of a line or the text is clamped back.
export function place_caret(box: TextBox, caret: number, mode: "normal" | "insert" = "normal"): void {
  const at = mode === "normal" ? clamp_caret(box.value, caret) : Math.min(caret, box.value.length);
  box.setSelectionRange(at, at);
}
