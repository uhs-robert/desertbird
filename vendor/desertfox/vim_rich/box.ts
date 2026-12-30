// The box of one editing host for vim mode's direct adapter: the flat text, the selection in flat indexes and the edit commands. Nothing here writes the DOM. Every edit is the page's own editing command, so a framework that owns the DOM (ProseMirror) sees ordinary editing events.

import type { History } from "../vim_session/vim_history.ts";
import { keep_broken_step, own_edit, step_refusal } from "./edit_order.ts";
import { ATOMIC_PLACEHOLDER, build_rich_text, writable_text } from "./text.ts";
import type { DomPoint, RichText, RichWindow } from "./text.ts";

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
  // True when the DOM of the host changed since the text was last read or this was last asked.
  changed_: () => boolean;
  // The DOM point of a flat index, for drawing a part of the text. Undefined when it has none.
  edge_at_: (index: number) => DomPoint | undefined;
  // Scrolls the caret at a flat index into view (see `TextBox`).
  reveal_?: (index: number) => void;
  // `writable_text`, which keeps the placeholder of an image or a chip out of every text the session writes (see `TextBox`).
  writable_: (text: string, in_block?: boolean) => string;
  readonly rich_: true;
  // The markup of the host, and whether an editor keeps the history (see `TextBox`).
  readonly form_: string;
  own_history_: boolean;
  // Counts the edits in the other boxes of the page (see `TextBox`). `count_edit_` takes each input event in this one.
  readonly turn_: number;
  count_edit_: () => void;
  // Why the last command was refused before it changed anything, an undo or redo too, or "" (see `TextBox`).
  refusal_?: string | undefined;
  // The browser broke off its last undo (see `TextBox`).
  undo_broke_off_?: boolean;
  // How many steps of the browser's undo a command that stopped halfway takes at the least (see `TextBox`).
  sure_steps_?: number;
  // How many cuts the last command landed, each one undo step or more, and 0 where that is not certain (see `TextBox`).
  landed_cuts_?: number;
  // Goes to the next place in the history, by typing where the page's undo cannot (see `TextBox`). It is `retype` of `retype.ts`, and only a host that notes the edit order has it.
  retype_?: (history: History, is_undo: boolean, walk: () => boolean | string) => boolean | string;
};

export type RichCommand = "insertText" | "delete" | "undo" | "redo";

// How a join treats the row below, see `join_kind`.
const WHOLE = 2;
const PART = 1;

const TEXT_CHANGES = { subtree: true, childList: true, characterData: true };

type LexicalEditor = { update: (change: unknown, options: unknown) => void };
declare const exportFunction: (run: () => void, target: unknown) => unknown;
declare const cloneInto: (value: unknown, target: unknown) => unknown;

// Lexical takes an edit into its state at once and draws it in a microtask, after this code. An empty update marked `discrete` makes it draw now. True where the page then shows a change, and false in any other editor.
const draw_nothing = (_win: RichWindow): boolean => false;
let draw_if_lexical = draw_nothing;
const lexical_draw_in = (host: HTMLElement, box: RichBox) => (win: RichWindow): boolean => {
  const editor = (host as unknown as { wrappedJSObject?: { __lexicalEditor?: LexicalEditor } }).wrappedJSObject?.__lexicalEditor;
  try {
    editor?.update(exportFunction(() => {}, win), cloneInto({ discrete: true }, win));
  } catch {
    // A listener of the page threw. The edit is drawn all the same.
  }
  return !!editor && box.changed_();
};

// Lexical cancels the event of each edit it takes, and `delete` and `insertParagraph` then answer false. So does an edit that it refuses, which changes nothing.
const execute = (win: RichWindow, command: string, text?: string): boolean => {
  own_edit.is_on_ = true;
  try {
    const answer = win.document.execCommand(command, false, text);
    return draw_if_lexical(win) || answer;
  } finally {
    // In an XHTML page the command throws.
    own_edit.is_on_ = false;
  }
};

const select = (win: RichWindow, from: DomPoint, to: DomPoint): void => win.getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);

// The input events in all contenteditable boxes of the page, with or without vim mode.
let edits = 0;

export function create_rich_box(win: RichWindow, host: HTMLElement): RichBox {
  let model: RichText | undefined;
  // A mutation record read here, not in the observer's callback, so a text read right after an edit sees the edit.
  const observer = new win.MutationObserver(() => (model = undefined));
  observer.observe(host, TEXT_CHANGES);
  let stale = false;
  let cuts_landed = 0;
  let own_edits = 0;
  const changed = (): boolean => !!observer.takeRecords()[0] && !(model = undefined);
  const current = (): RichText => {
    changed();
    return (model ??= build_rich_text(win, host));
  };
  // The page can move the selection by itself after an edit, so it is read at each access.
  const ends = () => {
    const selection = win.getSelection();
    const read = (node: Node | null | undefined, offset = 0) => current().index_of_(node, offset);
    const anchor = read(selection?.anchorNode, selection?.anchorOffset);
    const focus = read(selection?.focusNode, selection?.focusOffset);
    return [anchor ?? 0, focus ?? anchor ?? 0] as const;
  };
  return {
    get value() {
      return current().text;
    },
    get selectionStart() {
      return Math.min(...ends());
    },
    get selectionEnd() {
      return Math.max(...ends());
    },
    get selectionDirection() {
      const [anchor, focus] = ends();
      return focus < anchor ? "backward" : "forward";
    },
    maxLength: -1,
    // An editor with a history of its own takes its steps as it likes, so no count of cuts holds there. Read when a command is recorded, not at each edit.
    get landed_cuts_() {
      return this.own_history_ ? 0 : cuts_landed;
    },
    set landed_cuts_(count) {
      cuts_landed = count;
    },
    get readOnly() {
      return host.ariaReadOnly === "true";
    },
    localName: "div",
    get stale_() {
      return stale;
    },
    host_: host,
    changed_: changed,
    edge_at_: (index) => current().edge_at_(index),
    reveal_: (index) => reveal(win, host, current(), index),
    writable_: writable_text,
    rich_: true,
    // An editor that is not on the list shows it when it takes the first undo key.
    own_history_: has_own_history(host),
    count_edit_() {
      edits++;
      own_edits++;
      this.undo_broke_off_ = false;
    },
    get turn_() {
      return edits - own_edits;
    },
    get form_() {
      return host.innerHTML;
    },
    setSelectionRange: (start, end, direction) => {
      const first = current().edge_at_(start);
      const last = current().edge_at_(end);
      // A range that cannot be placed leaves the selection where it was, so the edit after it must not run.
      stale = !first || !last;
      if (stale) return;
      if (direction === "backward") select(win, last!, first!);
      else select(win, first!, last!);
    },
  };
}

// How far to scroll so that [start, end) shows between `low` and `high`: nothing when it does already, and never past its start.
const overshoot = (start: number, end: number, low: number, high: number): number => (start < low ? start - low : end > high ? Math.min(end - high, start - low) : 0);

// An empty line gives its range no rectangle, and its `<br>` has one. A box of only blanks or a comment has no element there, so the box itself stands in.
function element_at({ node, offset }: DomPoint): Element {
  const child = node.childNodes[offset];
  return (child?.nodeType === 1 ? child : node.nodeType === 1 ? node : node.parentElement) as Element;
}

const scrolls = (overflow: string): boolean => /auto|scroll/.test(overflow);
// Not smooth, or the boxes further out would measure a caret that still moves.
const scroll_by = (target: Element | RichWindow, left: number, top: number): void => target.scrollBy({ left, top, behavior: "instant" });

// Firefox does not scroll to a selection that a script set, as it does in a textarea. So the boxes that scroll around the caret, and then the page, move here as far as the caret needs.
function reveal(win: RichWindow, host: HTMLElement, { text, edge_at_ }: RichText, index: number): void {
  const from = edge_at_(index);
  if (!from) return;
  const to = text[index] === "\n" ? undefined : edge_at_(index + 1);
  const range = win.document.createRange();
  range.setStart(from.node, from.offset);
  if (to) range.setEnd(to.node, to.offset);
  const pieces = Array.from(range.getClientRects());
  const rect = pieces.find((piece) => piece.width) ?? pieces[0] ?? element_at(from).getBoundingClientRect();
  let { left, right, top, bottom } = rect;
  const root = win.document.documentElement;
  // What scrolls the page. In a quirks-mode page it can be the body, whose rectangle is the whole page and whose `scrollBy` moves the window.
  const page = win.document.scrollingElement ?? root;
  // Past an absolutely positioned element, a scroller with no position of its own does not move it.
  let out_of_flow = false;
  for (let box: Element | undefined = host; box && box !== root && box !== page; box = box.parentElement ?? (box.getRootNode() as Partial<ShadowRoot>).host) {
    const { overflowX, overflowY, position } = win.getComputedStyle(box);
    if (out_of_flow && position === "static") continue;
    const edge = box.getBoundingClientRect();
    const [x, y] = [edge.left + box.clientLeft, edge.top + box.clientTop];
    const move_x = scrolls(overflowX) ? overshoot(left, right, x, x + box.clientWidth) : 0;
    const move_y = scrolls(overflowY) ? overshoot(top, bottom, y, y + box.clientHeight) : 0;
    if (move_x || move_y) {
      const { scrollLeft, scrollTop } = box;
      scroll_by(box, move_x, move_y);
      const [moved_x, moved_y] = [box.scrollLeft - scrollLeft, box.scrollTop - scrollTop];
      [left, right, top, bottom] = [left - moved_x, right - moved_x, top - moved_y, bottom - moved_y];
    }
    // Nothing further out moves a fixed element, the page included.
    if (position === "fixed") return;
    out_of_flow = position === "absolute";
  }
  const [page_x, page_y] = [overshoot(left, right, 0, page.clientWidth), overshoot(top, bottom, 0, page.clientHeight)];
  if (page_x || page_y) scroll_by(win, page_x, page_y);
}

// ProseMirror and Quill are known to draw before an undo or redo key returns.
const DRAWS_AT_ONCE = ".ProseMirror,.ql-editor";

// The roots of editors that keep their own history and bind it to a key. A short list, not every editor: an editor that takes its history from the browser's own undo is left off, and so is one with no marker here. The browser's undo would run their DOM back, and they record that as one more edit.
const has_own_history = (host: HTMLElement): boolean => !!host.closest(`${DRAWS_AT_ONCE},[data-lexical-editor],.DraftEditor-root`);

// The page's own undo or redo keeps a framework's history right, because the framework hears its key. So the key goes first. The browser's undo runs only on a bare host: an editor with its own history answers a key with nothing to undo by not taking it, and the browser's undo would then rewrite its DOM. An answer is true when the page took a step, also one that only formats, such as a bold. Where an editor may draw after the key, a key it took counts as a step.
// On a Mac the redo key is Cmd+Shift+Z, which Quill binds too.
// With Shift the key is `Z`, as a keyboard sends it for Ctrl+Shift+Z. ProseMirror looks up a lowercase `z` without its Shift when there is nothing to redo, and undoes a step.
// Quill 1 reads a key by `keyCode` alone.
// A redo tries Ctrl+Y first, because a handler that does not look at Shift would undo on Ctrl+Shift+Z. That one follows only where Ctrl+Y changed nothing, or a redone bold would take the next step with it.
// Quill binds Ctrl+Shift+Z everywhere and Ctrl+Y only on Windows, so it gets that key alone. A page that changes itself on every key could otherwise pass for a redo by Ctrl+Y.
function walk_history(win: RichWindow, host: HTMLElement, box: RichBox, command: "undo" | "redo"): boolean {
  const metaKey = /Mac/.test(win.navigator.platform);
  // A taken key is no proof of a step, since Quill takes it at the end of its history too, and neither is the text, which a bold leaves alone. So the DOM has to say it, attributes included, which is where an editor can keep a format such as an alignment.
  const watcher = new win.MutationObserver(() => {});
  watcher.observe(host, { ...TEXT_CHANGES, attributes: true });
  // Undefined until a handler takes a key.
  let changed: boolean | undefined;
  // Mod-z, Shift-Mod-z or Mod-y, the shortcuts a framework binds, as ProseMirror does.
  const press = (key: "z" | "y", shiftKey: boolean): void => {
    const event = new win.KeyboardEvent("keydown", { key: shiftKey ? "Z" : key, code: `Key${key.toUpperCase()}`, keyCode: key === "z" ? 90 : 89, shiftKey, metaKey, ctrlKey: !metaKey, bubbles: true, cancelable: true, composed: true });
    host.dispatchEvent(event);
    draw_if_lexical(win);
    // Taken after each key, so what the page changes on a key that no handler took is not credited to the next one.
    const records = watcher.takeRecords();
    // The attributes of the host itself (a class for the focus, a state of the page) are no part of the text and its formats.
    if (event.defaultPrevented) changed ||= records.some(({ type, target }) => type !== "attributes" || target !== host);
  };
  const redo = command === "redo";
  const has_redo_key = redo && !metaKey && !host.closest(".ql-editor");
  // Only a redo needs the text. Reading a long one at each step of an undo takes seconds.
  const before = has_redo_key && box.value;
  if (has_redo_key) press("y", false);
  if (!has_redo_key || (!changed && box.value === before)) press("z", redo);
  watcher.disconnect();
  if (changed === undefined) {
    if (has_own_history(host)) return false;
    for (;;) {
      if ((box.refusal_ = step_refusal(box, command)) !== undefined) return false;
      const selection = win.getSelection()!;
      const { anchorNode, anchorOffset } = selection;
      // With the spell checker on, Firefox can break off its undo of a new row: the rows are one again, but the step stays in its history, no input event comes and no selection is left. Taken again, it would put the text in twice.
      if (!redo) box.undo_broke_off_ = true;
      watcher.observe(host, TEXT_CHANGES);
      const took = execute(win, command);
      const is_same = !watcher.takeRecords()[0];
      watcher.disconnect();
      if (!redo && (is_same || selection.rangeCount)) box.undo_broke_off_ = false;
      if (box.undo_broke_off_) keep_broken_step(box);
      // A step on nodes that the page took out changes nothing and leaves no selection, and without one the browser takes no step.
      if (!took || !is_same || !anchorNode || selection.rangeCount) return took && !box.undo_broke_off_;
      selection.collapse(anchorNode, anchorOffset);
    }
  }
  // An editor that takes the key walks a history of its own, where one step can be several edits.
  box.sure_steps_ = 0;
  box.own_history_ = true;
  // Any other editor, listed as having its own history or not, may draw later and show no change yet for a real step.
  return changed || !host.closest(DRAWS_AT_ONCE);
}

// A change of the text from `start` to `end`, small enough for one selection.
type Cut = { start_: number; end_: number; insert_: string };

// A cut with its DOM points, and how its rows join. `ends_block_` marks the whole text of the last row of a block, where a `<br>` parts it from the row above and none stands after it.
type PlacedCut = Cut & { from_: DomPoint | undefined; to_: DomPoint | undefined; kind_: typeof WHOLE | typeof PART | undefined; is_bare_?: boolean; ends_block_?: boolean };

// `J` removes each line break with the blanks after it, or puts one space there. Undefined when `now` is no such join of `was`.
function join_cuts(was: string, now: string, at: number): Cut[] | undefined {
  const cuts: Cut[] = [];
  let removed = 0;
  const joined = was.replace(/\n[ \t\n]*/g, (gap: string, index: number) => {
    const insert = now[index - removed] === " " ? " " : "";
    cuts.push({ start_: at + index, end_: at + index + gap.length, insert_: insert });
    removed += gap.length - insert.length;
    return insert;
  });
  return joined === now ? cuts : undefined;
}

// The changes that make `was`, the text from index `at`, into `now`, in the order of the text. An inline mark, an image or a chip lives on only where its text is in no cut, so a cut holds no more than what changed.
// The text splits at the atomic inlines and then at the rows as long as both sides have the same number, so no cut spans one that stays.
export function cuts_of(was: string, now: string, at: number): Cut[] {
  if (was === now) return [];
  for (const mark of [ATOMIC_PLACEHOLDER, "\n"]) {
    const old_parts = was.split(mark);
    const new_parts = now.split(mark);
    if (old_parts.length > 1 && old_parts.length === new_parts.length)
      return old_parts.flatMap((part, nth) => {
        const cuts = cuts_of(part, new_parts[nth]!, at);
        at += part.length + 1;
        return cuts;
      });
  }
  // By whole characters: a cut inside a surrogate pair would insert half of one.
  const old_chars = [...was];
  const new_chars = [...now];
  let head = 0;
  while (head < old_chars.length && old_chars[head] === new_chars[head]) head++;
  let tail = 0;
  while (tail < Math.min(old_chars.length, new_chars.length) - head && old_chars.at(-1 - tail) === new_chars.at(-1 - tail)) tail++;
  const text_of = (chars: string[]): string => chars.slice(head, chars.length - tail).join("");
  const start = at + old_chars.slice(0, head).join("").length;
  return [{ start_: start, end_: start + text_of(old_chars).length, insert_: text_of(new_chars) }];
}

// `cuts_of`, with the line breaks that `J` removes as cuts of their own.
export const cuts_for = (was: string, now: string, at: number): Cut[] => (now && join_cuts(was, now, at)) || cuts_of(was, now, at);

// A text goes in as an `insertText` for each line with an `insertParagraph` between them. A "\n" inside `insertText` would make a `<br>` on a bare host and nothing on a framework's.
function write_over_selection(win: RichWindow, insert: string | undefined): boolean {
  if (!insert) return execute(win, "delete");
  return insert.split("\n").every((line, nth) => (!nth || execute(win, "insertParagraph")) && (!line || execute(win, "insertText", line)));
}

// How Firefox joins the row at `below` to the row at `above`. `WHOLE` moves all of the row, between two blocks of one kind with one parent or inside one block. `PART` moves only its first text and deletes the links and images after it, or moves the row and leaves the list item or the quote around it as an empty one, unless guards stand below the row. Undefined is a row that no join keeps whole: in another table cell, an item of another list, or a row that `PART` would join and that holds a part the page does not let the user edit, which Firefox drops even when it moves the rest.
function join_kind(above: DomPoint | undefined, below: DomPoint | undefined): typeof WHOLE | typeof PART | undefined {
  const first = above?.block;
  const second = below?.block;
  if (!first || !second) return WHOLE;
  const cell = second.closest("td,th");
  if (cell && cell !== first.closest("td,th")) return undefined;
  const kind = first.localName;
  const one_kind = kind === second.localName;
  if (one_kind && first.parentNode === second.parentNode) return WHOLE;
  return (one_kind && kind === "li" && !first.contains(second)) || second.querySelector("[contenteditable=false]:not(.ql-ui)") ? undefined : PART;
}

// True when both points are in text of one parent with nothing but text and line breaks between them, so typing that text again loses no link, image or style.
function is_bare_text(from: DomPoint | undefined, to: DomPoint | undefined): boolean {
  let node: Node | null | undefined = from?.node;
  if (node?.nodeType !== 3 || node.parentNode !== to?.node.parentNode) return false;
  while (node !== to!.node) {
    node = node!.nextSibling;
    if (node?.nodeType !== 3 && (node as Element | null)?.localName !== "br") return false;
  }
  return true;
}

// Joins of neighboring rows that hold only bare text become one, which types the rows between them again. The page then makes one edit and one undo step for thousands of rows.
// A row is typed as the DOM has it, so a no-break space stays one. A row whose blanks the page collapses, or that holds a placeholder character of its own, keeps its own joins.
function merge_bare_joins(win: RichWindow, value: string, cuts: PlacedCut[]): PlacedCut[] {
  const merged: PlacedCut[] = [];
  const between = win.document.createRange();
  for (const cut of cuts) {
    const above = merged.at(-1);
    cut.is_bare_ = is_bare_text(cut.from_, cut.to_);
    // Not into a join that takes the line feed that ends the text: Firefox then also drops the one before the typed text.
    if (above?.is_bare_ && cut.end_ < value.length && is_bare_text(above.to_, cut.to_)) {
      between.setStart(above.to_!.node, above.to_!.offset);
      between.setEnd(cut.from_!.node, cut.from_!.offset);
      const row = between.toString();
      if (writable_text(row).replaceAll("\u00a0", " ") === value.slice(above.end_, cut.start_)) {
        above.insert_ += row + cut.insert_;
        above.end_ = cut.end_;
        above.to_ = cut.to_;
        continue;
      }
    }
    merged.push(cut);
  }
  return merged;
}

// Stands in a row for the time of an edit. It is no blank, so it never collapses, each step shows in the text for the undo walk, and the session sees one that stayed.
const GUARD = "\u2060";

// One engine edit is one `delete`, or the cuts between the old text and the new. The page's undo takes a step or more per cut, and the session walks them as one command. A placeholder that no cut could go around is left out of the typed text.
export function run_command(win: RichWindow, host: HTMLElement, box: RichBox, command: RichCommand, text = ""): boolean {
  draw_if_lexical = lexical_draw_in(host, box);
  try {
    return run_in_host(win, host, box, command, text);
  } finally {
    // It holds the host, which the page can remove.
    draw_if_lexical = draw_nothing;
  }
}

function run_in_host(win: RichWindow, host: HTMLElement, box: RichBox, command: RichCommand, text: string): boolean {
  // The first statement, where the build folds it in.
  const MAX_JOIN_MS = 1500;
  // Cleared first, so a reason from an earlier command never reaches the adapter's check of this one.
  box.refusal_ = "";
  // The page can put an editor on the host after the box was made.
  box.own_history_ ||= has_own_history(host);
  if (/do$/.test(command)) return walk_history(win, host, box, command as "undo" | "redo");
  box.sure_steps_ = 0;
  box.landed_cuts_ = 0;
  // The adapter reads the unchanged text as an edit the field did not take.
  if (box.stale_) return false;
  const { value, selectionStart, selectionEnd } = box;
  const was = value.slice(selectionStart, selectionEnd);
  const joins = join_cuts(was, text, selectionStart);
  const replace = (start: number, end: number, insert?: string): boolean => {
    box.setSelectionRange(start, end);
    return !box.stale_ && write_over_selection(win, insert);
  };
  const begins_row = (index: number, of = value): boolean => !index || of[index - 1] === "\n";
  const is_whole_row = (start: number, end: number, of = value): boolean => begins_row(start, of) && (of[end] ?? "\n") === "\n";
  // Deletes from `start` to the end of a row, over the border above that row. `empties_below` says that the row below has just lost its text.
  const cut_rows = (start: number, end: number, empties_below = false): boolean => {
    const row = value.indexOf("\n", start) + 1;
    const [above, first, last, below] = [start, row, end, end + 1].map(box.edge_at_);
    const block = last?.block;
    // The rows beside the block above go first, each with its own break, and then the rows of that block, so neither loses the break that ends it.
    let border = row;
    while (border < end && box.edge_at_(border)?.block !== block) border = value.indexOf("\n", border) + 1;
    if (border > row && above?.block === first?.block) return cut_rows(border - 1, end, empties_below) && cut_rows(start, border - 1);
    // The `<br>` of the last row stands after its text, or is its point where it has none.
    const own_break = last && ((last.node.childNodes[last.offset] ?? last.node.nextSibling) as Element | null);
    // Rows that stand beside the block above them go with their own `<br>`, not with the break before them. That one is the last of the block above, and Firefox would draw one in its place that a mail editor leaves out of the saved text.
    // Not where the row of `start` goes whole too or the rows end their block, since an empty block would stay. Not below a table cell, where Firefox deletes no lone `<br>`, and not above a table or an empty row of another block, which it would change too: it moves the `<br>` of such a row out of its block.
    const ends_in_own_break = own_break?.localName === "br" && !(last!.node as Text).data?.[last!.offset];
    const stands_beside_block_above = first?.block === block && above?.block !== block && !above?.block?.closest("td,th");
    const leaves_no_empty_block = (row === start + 1 || !begins_row(start)) && block?.contains(below?.block as Node);
    const keeps_row_below = !empties_below && (below?.block === block || !(is_whole_row(end + 1, end + 1) || below?.block?.closest("td,th")));
    if (ends_in_own_break && stands_beside_block_above && leaves_no_empty_block && keeps_row_below) {
      select(win, first!, first!);
      win.getSelection()!.getRangeAt(0).setEndAfter(own_break);
      // Two deletes at the most, and each changes the text, so the undo walk passes both.
      return execute(win, "delete") && (row === start + 1 || replace(start, row - 1));
    }
    // Firefox changes the block of an empty last row with no change of the text, where the undo walk would stop, so a guard fills the row first.
    return is_whole_row(end, end) ? replace(end, end, GUARD) && replace(start, end + 1) : replace(start, end);
  };
  // Whether the row that ends at `end` has a `<br>` of its own, which the text model leaves out where it ends a block. `below` is the start of the next row. The selection is free here, since every edit sets its own.
  const has_break_between = (end: DomPoint, below: DomPoint = { node: host, offset: host.childNodes.length }): boolean => {
    select(win, end, below);
    return Array.from(host.querySelectorAll("br")).some((br) => win.getSelection()!.containsNode(br));
  };
  // Every point comes from the one model of the text before the edit. A new model for each cut would read the whole host again, which takes minutes over thousands of rows.
  const placed = (joins ?? cuts_of(was, text, selectionStart)).map((cut): PlacedCut => {
    const [above, from_, to_, below] = [cut.start_ - 1, cut.start_, cut.end_, cut.end_ + 1].map(box.edge_at_);
    const block = from_?.block;
    const ends_block_ = cut.end_ > cut.start_ && is_whole_row(cut.start_, cut.end_) && block === above?.block && block === to_?.block && block !== below?.block && !has_break_between(to_!, below);
    return { ...cut, from_, to_, kind_: join_kind(from_, to_), ends_block_ };
  });
  const has_split_border = placed.some(({ kind_ }) => !kind_);
  const is_join = !!(text && joins);
  const cuts = is_join ? merge_bare_joins(win, value, placed) : placed;
  if (is_join && has_split_border) box.refusal_ = "Cannot join these rows";
  const expected = value.slice(0, selectionStart) + text + value.slice(selectionEnd);
  const began = Date.now();
  // The last cut lands first, so the indexes and the points of the cuts above stay valid.
  const landed = cuts.reverse().every(({ start_: start, end_: end, insert_, from_: from, to_: to, kind_, ends_block_ }, done) => {
    // A join costs a multiple in a mail editor of what it costs in a page, and Firefox cannot be stopped in one. So the joins made so far tell how long all will take. Where that is too long the session takes them back, which is why the limit is below two seconds. One slow first join is no sample, so nothing is judged before 500 ms. A join gets slower with the rows below it, so the estimate only grows.
    const spent = Date.now() - began;
    if (is_join && done && spent > 500 && spent * cuts.length > MAX_JOIN_MS * done) {
      box.refusal_ = "The selection is too large";
      // Each join is one step of the page's undo or more. Only the text shows that all of them landed, since `insertText` answers true also when the page cancels it.
      const now = box.value;
      const landed_from = cuts[done - 1]!.start_;
      if (now === value.slice(0, landed_from) + expected.slice(landed_from - now.length)) box.sure_steps_ = done;
    }
    if (box.refusal_) return false;
    const is_item_row = from?.block?.closest("li,dt,dd");
    // Whole rows go with the break before them, and what the cut takes of the row below them goes by itself, so that row stays in its block. In a list item Firefox would leave a line break beside the marker of Quill.
    if (!text && (kind_ !== WHOLE || (is_item_row && begins_row(end))) && start && begins_row(start)) {
      const last_row = value.lastIndexOf("\n", end - 1) + 1;
      return (last_row === end || replace(last_row, end)) && cut_rows(start - 1, last_row - 1, last_row < end && is_whole_row(last_row, end));
    }
    const kept = writable_text(insert_);
    if (kind_ === PART) {
      if (!kept && is_whole_row(end, end)) return cut_rows(start, end);
      // Firefox moves the whole first line of a block that has more than one, and keeps no empty block around one that stays. So a guard stands on the next line, and one more in a block of its own.
      // Only such a join reads the text again, so an edit over many rows stays fast.
      const row_end = `${box.value}\n`.indexOf("\n", end);
      const guards_stand = ["insertParagraph", "insertLineBreak"].every((line_break) => replace(row_end, row_end, GUARD) && (box.setSelectionRange(row_end, row_end), execute(win, line_break)));
      // Firefox cannot undo a text typed over the border of two blocks, so the border goes first.
      if (!guards_stand || !replace(start, end) || (kept && !write_over_selection(win, kept))) return false;
      const guard = box.value.indexOf(GUARD, start);
      // A guard that is not there has no caret point, so `replace` refuses.
      return replace(guard - 1, box.value.indexOf(GUARD, guard + 1) + 1);
    }
    // Enter in an empty list item leaves the list and adds no row, so a guard stands in the item until the rows are in.
    const typed = is_item_row ? kept.replace(is_whole_row(start, end) ? /^(?=\n)/gm : /(?<=\n)(?=\n)/g, GUARD) : kept;
    // An edit leaves the points above it where they were, as long as their nodes stay. A framework that draws its DOM again has new nodes.
    if ([from, to].every((point) => point && host.contains(point.node))) select(win, from!, to!);
    else box.setSelectionRange(start, end);
    // `insertText` over the last row of a block takes the `<br>` above it too, unless the row has one of its own, so the row is emptied first. Any other row is typed over in one edit: emptied first, it would lose a link around its text.
    if (box.stale_ || (typed && ends_block_ && !execute(win, "delete")) || !write_over_selection(win, typed)) return false;
    for (let at = typed.length; typed !== kept && at--; ) if (typed[at] === GUARD && !replace(start + at, start + at + 1)) return false;
    return true;
  });
  // Firefox leaves an empty row where the last item of a list went. Backspace there takes it. At the start of the text, and where whole rows of two lists or table cells went, it would only change the block.
  for (let left = !landed || (has_split_border && begins_row(selectionStart)) || text.includes("\n") ? 0 : cuts.length; left-- && box.value.length > expected.length; ) {
    const now = box.value;
    const at = cuts_of(now, expected, 0)[0]!.start_;
    const row = begins_row(at, now) ? at : at + 1;
    if (!row || !is_whole_row(row, row, now)) break;
    replace(row, row);
  }
  // Firefox drops a blank beside one typed at the edge of a link or a style, which joins two words, so it is typed again.
  const lost = landed && text === " " && box.value.length < expected.length && cuts_of(box.value, expected, 0)[0];
  const retyped = lost && lost.insert_ === " " && lost.start_ === lost.end_ && replace(lost.start_, lost.start_, " ");
  if (landed) box.landed_cuts_ = cuts.length + +!!retyped;
  return landed;
}
