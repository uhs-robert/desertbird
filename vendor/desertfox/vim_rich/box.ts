// The box of one editing host for vim mode's direct adapter: the flat text, the selection in flat indexes and the edit commands. Nothing here writes the DOM. Every edit is the page's own editing command, so a framework that owns the DOM (ProseMirror) sees ordinary editing events.

import { build_rich_text } from "./text.ts";
import type { RichText, RichWindow } from "./text.ts";

export type RichBox = {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectionDirection: string;
  readonly maxLength: number;
  readonly readOnly: boolean;
  readonly localName: string;
  setSelectionRange: (start: number, end: number, direction?: string) => void;
  // True when the last `setSelectionRange` found no DOM point, so the selection is not where the edit was meant to land.
  readonly stale_: boolean;
  readonly host_: HTMLElement;
  // The DOM point of a flat index, for drawing a part of the text. Undefined when it has none.
  edge_at_: (index: number) => { node: Node; offset: number } | undefined;
};

export type RichCommand = "insertText" | "delete" | "undo" | "redo";

export function create_rich_box(win: RichWindow, host: HTMLElement): RichBox {
  let model: RichText | undefined;
  // A mutation record read here, not in the observer's callback, so a text read right after an edit sees the edit.
  const observer = new win.MutationObserver(() => (model = undefined));
  observer.observe(host, { subtree: true, childList: true, characterData: true });
  let stale = false;
  const current = (): RichText => {
    if (observer.takeRecords().length > 0) model = undefined;
    return (model ??= build_rich_text(win, host));
  };
  // The page can move the selection by itself after an edit, so it is read at each access.
  const ends = () => {
    const selection = win.getSelection();
    const read = (node: Node | null, offset: number) => (node ? current().index_of_(node, offset) : undefined);
    const anchor = read(selection?.anchorNode ?? null, selection?.anchorOffset ?? 0);
    const focus = read(selection?.focusNode ?? null, selection?.focusOffset ?? 0);
    return { anchor: anchor ?? 0, focus: focus ?? anchor ?? 0 };
  };
  return {
    get value() {
      return current().text;
    },
    get selectionStart() {
      const { anchor, focus } = ends();
      return Math.min(anchor, focus);
    },
    get selectionEnd() {
      const { anchor, focus } = ends();
      return Math.max(anchor, focus);
    },
    get selectionDirection() {
      const { anchor, focus } = ends();
      return focus < anchor ? "backward" : "forward";
    },
    maxLength: -1,
    get readOnly() {
      return host.getAttribute("aria-readonly") === "true";
    },
    localName: "div",
    get stale_() {
      return stale;
    },
    host_: host,
    edge_at_: (index) => current().edge_at_(index),
    setSelectionRange: (start, end, direction) => {
      const first = current().edge_at_(start);
      const last = current().edge_at_(end);
      // A range that cannot be placed leaves the selection where it was, so the edit after it must not run.
      stale = !first || !last;
      if (!first || !last) return;
      const [from, to] = direction === "backward" ? [last, first] : [first, last];
      win.getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
    },
  };
}

// The shortcut a framework binds, as ProseMirror does: Mod-z and Mod-y, and Shift-Mod-z for redo on a Mac.
function history_key(win: RichWindow, command: "undo" | "redo"): KeyboardEventInit {
  const mac = /Mac/.test(win.navigator.platform);
  const redo_with_shift = mac && command === "redo";
  return { key: command === "undo" || redo_with_shift ? "z" : "y", code: command === "undo" || redo_with_shift ? "KeyZ" : "KeyY", shiftKey: redo_with_shift, metaKey: mac, ctrlKey: !mac };
}

// The roots of editors that keep their own history and bind it to a key. A short list, not every editor: an editor that takes its history from the browser's own undo (Slate) is left off, and so is one with no marker here. The browser's undo would run their DOM back, and they record that as one more edit.
const OWN_HISTORY = ".ProseMirror,[data-lexical-editor],.ql-editor,.DraftEditor-root";

const press = (win: RichWindow, host: HTMLElement, init: KeyboardEventInit): boolean => {
  const key = new win.KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true, composed: true });
  host.dispatchEvent(key);
  return key.defaultPrevented;
};

// The page's own undo or redo keeps a framework's history right, because the framework hears its key. So the key goes first. The browser's undo runs only on a bare host: an editor with its own history answers a key with nothing to undo by not taking it, and the browser's undo would then rewrite its DOM. An answer is true when the page took a step, also one that changed no text, such as a bold.
// On a Mac the redo key is Cmd+Shift+Z, which Quill binds too.
// Quill binds redo to Ctrl+Shift+Z and adds Ctrl+Y only on Windows, so a Ctrl+Y that changed nothing is followed by Ctrl+Shift+Z, also when a handler took it.
function walk_history(win: RichWindow, host: HTMLElement, box: RichBox, command: "undo" | "redo"): boolean {
  const before = box.value;
  const init = history_key(win, command);
  let taken = press(win, host, init);
  if (init.key === "y" && box.value === before) taken = press(win, host, { ...init, key: "z", code: "KeyZ", shiftKey: true }) || taken;
  return taken || (!host.closest(OWN_HISTORY) && win.document.execCommand(command));
}

// An edit that keeps the row count, such as a block edit, a visual `~`, `u` or `U`, or a one-row change, lands one row at a time. One `insertText` over the span would rewrite every row between the ends, and an inline mark or a chip in the unchanged text would not survive. Each row loses only what changed, last row first, so the indexes of the rows above stay valid. The page's undo takes one step per row, and the `vim` bundle walks them as one group.
function land_by_row(win: RichWindow, box: RichBox, text: string): boolean | undefined {
  let end = box.selectionEnd;
  const was_rows = box.value.slice(box.selectionStart, end).split("\n");
  const now_rows = text.split("\n");
  if (was_rows.length !== now_rows.length) return undefined;
  for (let row = was_rows.length - 1; row >= 0; row--) {
    const [was, now] = [was_rows[row]!, now_rows[row]!];
    const start = end - was.length;
    end = start - 1;
    let head = 0;
    while (head < was.length && was[head] === now[head]) head++;
    // A cut inside a surrogate pair would insert half a character.
    if (/[\ud800-\udbff]/.test(was[head - 1] ?? "")) head--;
    let tail = 0;
    while (tail < Math.min(was.length, now.length) - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
    if (/[\udc00-\udfff]/.test(was[was.length - tail] ?? "")) tail--;
    if (was === now) continue;
    box.setSelectionRange(start + head, start + was.length - tail);
    const insert = now.slice(head, now.length - tail);
    if (box.stale_ || !win.document.execCommand(insert ? "insertText" : "delete", false, insert)) return false;
  }
  return true;
}

// One engine edit is one `delete`, or an `insertText` for each line of the text with an `insertParagraph` between them. A "\n" inside `insertText` would make a `<br>` on a bare host and nothing on a framework's.
export function run_command(win: RichWindow, host: HTMLElement, box: RichBox, command: RichCommand, text = ""): boolean {
  if (command === "undo" || command === "redo") return walk_history(win, host, box, command);
  // The adapter reads the unchanged text as an edit the field did not take.
  if (box.stale_) return false;
  if (command === "delete") return win.document.execCommand("delete");
  const by_row = land_by_row(win, box, text);
  if (by_row !== undefined) return by_row;
  const lines = text.split("\n");
  for (let at = 0; at < lines.length; at++) {
    if (at > 0 && !win.document.execCommand("insertParagraph")) return false;
    if (lines[at] !== "" && !win.document.execCommand("insertText", false, lines[at])) return false;
  }
  return true;
}
