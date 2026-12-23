// Runs the insert keys of a macro (`vim_insert_record.ts`) in the box of the open insert. A page event has no effect of its own, so each key becomes an edit or a move of the caret.

import { after_char, base_start, first_non_blank_in_row, row_end, row_start } from "../vim_edit/lines.ts";
import { caret_of } from "./direct_adapter.ts";
import type { TextBox } from "./direct_adapter.ts";
import { move_once } from "../text_motion.ts";

export type InsertPressDeps = {
  exec_: (command: "insertText" | "delete", text?: string) => unknown;
  // Sends the page an Enter and breaks the line where the page left it alone. True when the page took it. Ctrl-Enter breaks no line of its own, as in Firefox, and is true even so.
  enter_: (shift: boolean, ctrl: boolean) => boolean;
  // A code editor. Its Home goes to the first character of the line that is not blank, and to the line start from there.
  is_editor_: () => boolean;
};

// Answers a function that presses one key. It answers false for a key that had no effect, where the macro has to stop.
export function create_insert_press(deps: InsertPressDeps) {
  // `goal_` is the column that Up and Down keep over a shorter line.
  return (insert: { box: TextBox; moved?: boolean; inputs: number; goal_?: number | undefined }, token: string): boolean => {
    const { box, inputs, goal_ } = insert;
    insert.goal_ = undefined;
    const text = box.value;
    const start = caret_of(box);
    const end = box.selectionEnd!;
    const [caret, anchor] = box.selectionDirection === "backward" ? [start, end] : [end, start];
    const select = (from: number, to: number): void => box.setSelectionRange(Math.min(from, to), Math.max(from, to), to < from ? "backward" : "forward");
    const [, ctrl, shift, key = ""] = /^<(?:(C?)(S?)-)?(\w+)>$/.exec(token) ?? [];
    const edit = (typed?: string): boolean => {
      deps.exec_(typed ? "insertText" : "delete", typed);
      // An `input` with the old text in the box is a page that put it back, as it did while recording.
      return insert.inputs > inputs || box.value !== text;
    };
    if (!key || key === "Space") return edit(key ? " " : token);
    if (key === "Enter") return deps.enter_(!!shift, !!ctrl) || box.value !== text;
    const back = /Left|Ba/.test(key);
    const word = (unit: "word" | "word_end", direction: "back" | "forward", from: number): number => move_once(text, from, { unit, direction, big: false });
    // Firefox on Linux goes forward to the end of a word and back to the start of one.
    const step =
      start < end && !shift ? (back ? start : end)
      : !ctrl ? (back ? base_start(text, Math.max(0, caret - 1)) : after_char(text, caret))
      : back ? word("word", "back", caret)
      : caret < text.length ? after_char(text, word("word_end", "forward", caret - 1)) : caret;
    if (/^(Ba|De)/.test(key)) {
      if (start === end) {
        if (step === caret) return true;
        select(caret, step);
      }
      return edit();
    }
    const row = row_start(text, caret);
    const last = row_end(text, caret);
    const column = goal_ ?? caret - row;
    if (/[pn]$/.test(key)) insert.goal_ = column;
    const first_character = first_non_blank_in_row(text, caret);
    const to = {
      ArrowLeft: step,
      ArrowRight: step,
      ArrowUp: row && base_start(text, Math.min(row_start(text, row - 1) + column, row - 1)),
      ArrowDown: base_start(text, Math.min(last + 1 + column, row_end(text, last + 1))),
      Home: ctrl ? 0 : deps.is_editor_() && caret !== first_character ? first_character : row,
      End: ctrl ? text.length : last,
      a: text.length,
    }[key];
    if (to === undefined) return false;
    // As for a caret key the user presses: it splits the insert into several undo steps.
    insert.moved = true;
    select(key === "a" ? 0 : shift ? anchor : to, to);
    return true;
  };
}
