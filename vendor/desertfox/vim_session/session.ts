// Vim mode in one frame: the engine's state, the box it works on and the path from a key to a landed edit. The engine in `src/shared/vim_edit/` knows no DOM, and the direct adapter knows no keys. This file joins them.

import { apply_edit, vim_key, initial_state, selection_through_break, visual_span } from "../vim_edit/index.ts";
import type { BlockFill, BlockOps, BoxOf, Edit, Indent, VimResult, VimState, VimView, Register, RegisterWrite } from "../vim_edit/index.ts";
import { is_chord } from "../keys/token.ts";
import { storage_name } from "../register_names.ts";
import type { Outcome } from "../messages/content.ts";
import { caret_of, edit_between, land_edit, place_caret, read_box, real_exec, step_left, walk_history } from "./direct_adapter.ts";
import type { Exec, Landing, TextBox } from "./direct_adapter.ts";
import type { PayloadPort, PayloadRun } from "./payload.ts";
import { as_own_edit } from "./own_edit.ts";
import { add_place, history_at, look, place_of, set_form, shot_of, walk_place } from "./vim_history.ts";
import type { History, Shot, Way } from "./vim_history.ts";

// `tools/build.mjs` defines it: true for the background, false for the page scripts, whose sessions live in memory.
declare const __VIM_SESSION_SAVES__: boolean | undefined;
// The same file defines it: true for the command line, whose one box is a plain input. The parts for a box with formats or an editor of its own then stay out of the script.
declare const __VIM_PLAIN_BOXES__: boolean | undefined;

// `Field` is what the host calls its field: an element in a page, the box itself in a host that has only one.
export type SessionDeps<Field = Element> = {
  // The focused field, looked at again for every key because the page can move the focus or remove the box between two keys.
  focused_: () => Field | null;
  // The box the mode can work on, still in the page: a textarea or an input of a type with a caret API, or the box with a virtual caret of an input with none. The same box for each call on one field.
  as_box_: (field: Field | null) => TextBox | undefined;
  // `field` is the field of the box where it can have lost the focus. Without it the focused one is meant.
  is_secret_: (box: TextBox, field?: Field) => boolean;
  show_toast_: (message: string) => void;
  set_mode_: (mode: "insert" | "normal") => void;
  // The visual or replace part of the session, for the badge and the status bar.
  set_part_: (part: "vim_visual" | "vim_visual_line" | "vim_visual_block" | "vim_replace" | undefined) => void;
  // The block operations for the focused box, once the `vim_block` bundle is in. None until the bundle is loaded. The session calls `clear_` on almost every key (each state change outside block mode), so it must be cheap, safe to repeat and must not throw.
  block: () => BlockOps | undefined;
  // The columns and the blank kind of `<` and `>`, from the settings now in force.
  indent: () => Indent;
  // For a host whose boxes wrap their lines: the box of each character of a box, for the motions over screen rows, and whether `j` and `k` are two of them. Without them every motion goes by the lines of the text.
  row_boxes_?: (box: TextBox) => BoxOf | undefined;
  wrapped_rows_?: () => boolean;
  // Loads the `vim_block` bundle, which the first block key needs. Undefined once it is in.
  load_block_: () => Promise<Outcome> | undefined;
  // Keys typed while a register is read wait for the answer, so they cannot overtake the command.
  hold_keys_: (until: Promise<unknown>) => void;
  // Drops the keys held so far, for a load that failed: they were meant for a mode that did not start.
  drop_held_: () => void;
  read_register_: (name: string) => Promise<Register | undefined>;
  write_registers_: (wrote: readonly RegisterWrite[]) => void;
  exec?: Exec;
  // For a host whose editor can land an edit in its own way, such as a mail editor that splits a quote. Where its result differs in blanks and line breaks only, it stands: the session reads the text and the caret from the box and the command goes on as if the edit had landed as asked. Any other difference is undone and refused. Without the option each changed edit is a refusal and stays. An edit that changed nothing is a refusal either way.
  accept_changed_?: boolean;
  // For a host that keeps more than text in a register: `payload_port` of `payload.ts` over its two hooks. Without it a register holds text only.
  payloads_?: PayloadPort;
  // For a host that records macros (`vim_macro.ts`): each key the engine read, before its edit lands, with the state before and after it.
  key_read_?: (key: string, before: VimState, result: VimResult, secret: boolean) => void;
  // For the same host: a visual mode is about to work on a mouse selection. `mode` is the one the session was in.
  mouse_took_?: (mode: VimState["mode"]) => void;
};

const DONE: Outcome = { ok: true };
// Not an error: the command found nothing to act on, so the keys after it may go on.
const NO_BOX: Outcome = { ok: true, cancelled: true };
// The names the engine takes after `"` and the store knows: a letter, the unnamed register, the black hole and the clipboard.
const ENGINE_REGISTER = /^[a-zA-Z"_+*]$/;
// Focus moves and function keys are no part of a half-typed command. They go on to the page.
const PAGE_KEYS = /^<(?:S-)?(?:Tab|F\d+)>$/;
// The chords that are keys of the engine, not of the page.
const ENGINE_CHORDS = /^<C-[rv[]>$/;

// The insert a command began: where it started and how long the text was, so the text typed in it is what grew between them. `before` is the text at the command's key, where its undo leads, and a password keeps none.
// `moved` is set by a caret key, a selection shortcut or a click during the insert, which split its typing into several steps of the page's undo, as in Vim. `inputs` counts the page's input events in it: ProseMirror starts an undo entry after each pause of over 500 ms, so each can be one. `goal_` belongs to the replay of a macro (`vim_insert_replay.ts`).
type Insert = { box: TextBox; start: number; length: number; count: number; line: boolean; secret: boolean; fill: BlockFill | undefined; before: Shot | undefined; moved?: boolean; cut?: boolean; inputs: number; goal_?: number | undefined };
// How many of the cuts an edit landed may have made no undo step of their own, which the bound of the steps a walk skips leaves out.
const SURE_MARGIN = 9;
// The text typed in the last insert of the session, which `.` types again. It belongs to a password only while the session lasts.
type Typed = { text: string; secret: boolean };
type Failed = Extract<Landing, { ok: false }>;

// The most that `save` writes for a count of a way. A walk takes the counts as steps, so the host refuses a record with more, and a Replace run adds to its own with each key.
export const MAX_WAY_COUNT = 100_000;

// What `save` gives a host that keeps nothing in memory between keys, for the next `create_session`. It leaves out the box, which the insert and the counted text refer to by identity, and the registers, which the store holds. Every part is plain data.
// The box that saves has no formats and no macros. A way is its `cap_`, `starts_`, `least_`, `exact_`, `sure_` and `loose_`, 0 where it has none.
export type SavedHistory = { at: number; floor: string | undefined; barred: string | undefined; places: [text: string, way: number[]][] };
export type SavedSession = { state: VimState; ends: typeof ENDS; insert: (Omit<Insert, "box" | "before"> & { box?: undefined; before: string | undefined }) | undefined; typed: Typed | undefined; history: SavedHistory | undefined; run_open: boolean; mouse_selected: boolean; drawn: string | undefined };

const ENDS = { anchor: 0, caret: 0 };

const has_selection = (box: TextBox): boolean => box.selectionEnd !== box.selectionStart;

const repeated = (text: string, line: boolean, times: number): string => ((line ? "\n" : "") + text).repeat(times);

const saved_history = (history: History | undefined): SavedHistory | undefined => history && { at: history.at_, floor: history.floor_, barred: history.barred_, places: history.places_.map(({ text_, way_ }) => [text_, [way_.cap_, way_.starts_ ?? 0, way_.least_ ?? 0, way_.exact_ ?? 0, way_.sure_ ?? 0, Number(!!way_.loose_)].map((count) => Math.min(count, MAX_WAY_COUNT))]) };

let last_failure = "";

export function create_session<Field = Element>(deps: SessionDeps<Field>, saved?: SavedSession) {
  // These two stay the first statements, because esbuild folds a constant into its uses only there. With no define (the unit tests, another host's build) every part is there.
  const has_plain_boxes = typeof __VIM_PLAIN_BOXES__ !== "undefined" && __VIM_PLAIN_BOXES__;
  // False leaves `save` and `saved` out of the script.
  const can_save = typeof __VIM_SESSION_SAVES__ === "undefined" || __VIM_SESSION_SAVES__;
  const page_exec = deps.exec ?? real_exec;
  const focused_box = (): TextBox | undefined => deps.as_box_(deps.focused_());
  // The page's undo entries the edits of the current command can make, counted high: a rich box lands a text one command per row, or a line, a line break and a guard for each line.
  let landed = 0;
  // The undo steps of the last edit that the page surely took, so far as its cuts show: a walk skips them without reading the text. The margin covers an editor that merges the first step into typing before it (ProseMirror does within 500 ms) and a cut that took no step.
  let sure = 0;
  // The box an undo or redo walks. A step that moved the focus to another editor ends the walk, so no step lands there.
  let walking: TextBox | undefined;
  // The `turn_` of that box when the walk began.
  let walk_turn: number | undefined;
  let strayed = false;
  const exec: Exec = (command, text) => {
    if (command !== "undo" && command !== "redo") landed += 3 * (text ?? "").split("\n").length;
    else if (walking) {
      if (focused_box() !== walking) return !(strayed = true);
      // A step that went into another box ends the walk too. It stays undone, because with the focus here Firefox's redo of it can lose text.
      return walk_turn === walking.turn_ && page_exec(command) && walk_turn === walking.turn_;
    }
    return page_exec(command, text);
  };
  // An answer that comes late finds the session ended, or another box focused, and then edits nothing.
  const moved = (asked: number, target: TextBox | undefined): boolean => asked !== epoch || focused_box() !== target;
  // By field and not by box, because an email or number input gets a new box each time it takes the focus.
  const histories = new WeakMap<object, History>();
  const history_key = (): object => (deps.focused_() as object | null) ?? histories;
  // The history of the focused field, brought to the text it shows. A secret field keeps none.
  // An edit can move the focus, and a field that loses it has none any more, so what ends a command passes the field the command began in.
  const history_of = (target: TextBox, shot: Shot = shot_of(target), key = history_key()): History => {
    let history = histories.get(key);
    if (history && !history.hidden_) look(history, shot);
    else histories.set(key, (history = history_at(target, shot)));
    return history;
  };
  // The texts of a field that became a password since go with the first look at it. Asked with the check of the caller, which must hold for the whole key.
  const drop_if_secret = (secret: boolean): void => {
    if (secret && !histories.get(history_key())?.hidden_) histories.delete(history_key());
  };
  const bar_redo = (target: TextBox, key = history_key()): void => {
    if (deps.is_secret_(target)) return;
    const history = history_of(target, undefined, key);
    history.places_.length = history.at_ + 1;
    history.barred_ = target.value;
  };
  const unbar = (key = history_key()): void => {
    const history = histories.get(key);
    if (history) history.barred_ = undefined;
  };
  const land = (target: TextBox, edit: Edit): Landing => {
    const before = target.value;
    const key = history_key();
    const landing = land_edit(target, edit, exec, deps.accept_changed_);
    if (target.value !== before) unbar(key);
    // A refused edit leaves nothing behind where the editor can change what was asked or land it in steps. A rich box has `writable_`.
    const after = target.value;
    if (!has_plain_boxes && !landing.ok && (deps.accept_changed_ || target.writable_)) {
      // An edit that moved the focus must not send the walk into the field it moved to.
      walking = target;
      walk_turn = target.turn_;
      const steps = walk_history(target, "undo", before, exec, landed + 9, false, true);
      // An editor that merged the edit into the typing before it never shows the old text again, and that typing must not go.
      if (target.value !== before) walk_history(target, "redo", after, exec, steps, false);
      else if (steps) bar_redo(target, key);
      walking = undefined;
    }
    return landing;
  };
  // `text` as the box can take it. The user hears when a part of it stays out.
  const writable = (target: TextBox) => (text: string, in_block?: boolean): string => {
    const kept = target.writable_?.(text, in_block) ?? text;
    if (kept !== text) deps.show_toast_("An embedded item was left out");
    return kept;
  };
  let state: VimState = initial_state();
  let box: TextBox | undefined;
  // The selection of visual mode: the engine keeps the ends, the box only draws them.
  let ends = ENDS;
  let insert: Insert | undefined;
  // The focus is in the box when an insert opens, so an open insert always has one.
  let insert_field: Field & object;
  let typed: Typed | undefined;
  // The mouse just made a selection in the box. Only such a selection starts visual mode: a page undo, a refused edit, a focus by Tab or a page's `select()` leave one too, and none of those is the user's choice.
  let mouse_selected = false;
  // The range the session last drew in a visual mode, so a mouse press that leaves it alone is no new selection.
  let drawn: string | undefined;
  // Counts every start and exit, so an answer from the store that comes late finds the session it was asked for gone.
  let epoch = 0;
  // The last command is a Replace run that still takes edits.
  let run_open = false;
  if (can_save && saved) {
    let rest: SavedSession["insert"];
    ({ state, ends, insert: rest, typed, run_open, mouse_selected, drawn } = saved);
    // The saved state is the host's one box, so the next key finds it again and keeps what it holds.
    insert_field = deps.focused_() as Field & object;
    box = focused_box();
    if (saved.history) {
      const { at, floor, barred, places } = saved.history;
      histories.set(history_key(), { at_: at, floor_: floor, barred_: barred, places_: places.map(([text_, [cap = 0, starts, least, exact, sure, loose]]) => place_of({ text_, form_: undefined }, { cap_: cap, starts_: starts || 1, least_: least || 1, exact_: exact || 0, sure_: sure || 0, loose_: !!loose })) });
    }
    insert = rest && box && { ...rest, box, before: rest.before === undefined ? undefined : { text_: rest.before, form_: undefined } };
  }

  // A new command starts clean. The registers, the last find, the last search and the last change stay for the next one.
  const fresh = (): VimState => ({ ...initial_state(), registers: state.registers, last_find: state.last_find, last_search: state.last_search, last_change: state.last_change });

  const put = (next: VimState): void => {
    state = next;
    // A key that ends block mode clears the drawing here, before its edit lands. A put of a payload register lands earlier, but no block key starts one. An edit made without a vim key (a native undo, a paste, a script) or a focus move clears nothing: the host handles those.
    if (next.mode !== "visual_block") deps.block()?.clear_();
    deps.set_part_(next.mode === "normal" ? undefined : `vim_${next.mode}`);
  };

  // Nothing typed in a password outlives the session, and no insert is left half-counted.
  const drop_typed = (): void => {
    insert = undefined;
    if (typed?.secret) typed = undefined;
  };

  const forget = (): void => {
    run_open = false;
    drop_typed();
  };

  const leave = (mode: "insert" | "normal"): void => {
    forget();
    put(fresh());
    deps.set_mode_(mode);
  };

  // The box of this key. A key that finds none ends the mode. Another box than the last key's starts over, so a half-typed command of one box never acts on the next.
  function current_box(): TextBox | undefined {
    const found = focused_box();
    if (!found) {
      leave("normal");
      return undefined;
    }
    if (found !== box) {
      forget();
      box = found;
      put(fresh());
    }
    return found;
  }

  function refuse(landing: Failed, target: TextBox, result: VimResult, before_key: VimState, replay: boolean): Outcome {
    // A page that cancels or rewrites the edit owns the box, and nothing is tried again. The session stays in vim mode with no half-typed command, so the keys that follow do not type into that page, and the toast says what happened.
    // A full or read-only box takes nothing of the key, so a Replace run goes on as it was before it. Escape still ends Replace: its count expansion is dropped, and `.` repeats the run once.
    const goes_on = landing.why !== "refused" && before_key.mode === "replace" && result.state.mode === "replace";
    // After a refused change the user types the new text at once, and none of it may run as a command. In a read-only box no command can do harm.
    const blocked = !!result.insert && !replay && landing.why !== "read_only";
    if (landing.why === "refused" || blocked) put({ ...fresh(), blocked });
    else if (goes_on) put(before_key);
    else if (before_key.mode === "replace") {
      const change = result.state.last_change;
      put({ ...result.state, last_change: change && change !== before_key.last_change ? { ...change, count: 1 } : change });
      step_left(target);
    }
    if (!goes_on) {
      run_open = false;
      // The range of the refused edit, or of the visual mode that ended, must not stay drawn.
      place_caret(target, caret_of(target));
    }
    return { ok: false, message: landing.message };
  }

  // Types in the text the page left no way to, as one edit over what differs, so the formats around it stay. The step below it is that edit, so `u` stops there.
  // `key` is the field of the box, which the page can take the focus from while the text goes in.
  // An image or a chip cannot be typed. Its placeholder stays in the edit for each one the page still shows there, so the box edits around it, and the ones past that number are left out.
  function type_in(target: TextBox, text: string, key: object): boolean {
    const edit = edit_between(target.value, text);
    let items_shown = target.value.slice(edit.start, edit.end).split("\ufffc").length - 1;
    const before = target.value;
    const landing = land(target, { ...edit, insert: edit.insert.replace(/\ufffc/g, (item) => (items_shown-- > 0 ? item : writable(target)(item))) });
    place_caret(target, edit.start);
    const history = history_at(target);
    history.floor_ = target.value === before ? histories.get(key)?.floor_ : target.value;
    histories.set(key, history);
    return landing.ok;
  }

  function walk(target: TextBox, result: VimResult, secret: boolean): Outcome {
    const { kind, count } = result.request!;
    const is_undo = kind === "undo";
    const text_before_key = target.value;
    // In a code editor an entry can leave the text as it is, such as a word replaced with itself, and that reads as the end of the history. So the entry after it goes too. At the real end a try does nothing.
    const step: Exec = (command) => {
      for (let tries = target.own_history_ && !target.rich_ ? 9 : 1; tries--; ) if (as_own_edit(() => exec(command))) return true;
      return false;
    };
    const key = history_key();
    run_open = false;
    let walked = false;
    strayed = false;
    walking = target;
    walk_turn = target.turn_;
    // The place a macro leads back from is still true when its text had to be typed.
    const lost = (goal: string): Outcome | undefined => {
      walking = undefined;
      strayed ||= focused_box() !== target;
      // Read before any typing, which clears the mark.
      const broke_off = target.undo_broke_off_;
      if (!strayed && !deps.is_secret_(target)) {
        // A secret field can have none, and gets here only when the focus left it.
        const history = histories.get(key)!;
        const { places_: places, at_: at } = history;
        const far = places[is_undo ? at : at + 1];
        const form = is_undo ? places[at - 1]?.left_ : far?.came_;
        if (target.value === goal) return (histories.set(key, { ...history_at(target), floor_: target.undo_broke_off_ ? goal : undefined }), DONE);
        // A box with formats takes the text only after an undo that the browser broke off, and only where that gives the wanted markup.
        if ((has_plain_boxes || !target.rich_ || (target.undo_broke_off_ && form)) && type_in(target, goal, key) && target.form_ === form) {
          if (far?.way_.replay_ && !form) {
            // The text on the other side is one page undo away.
            const near = histories.get(key)!.places_[0]!;
            const way_: Way = { cap_: 9, exact_: 1, back_: is_undo, replay_: true };
            histories.set(key, is_undo ? { places_: [near, { ...far, way_ }], at_: 0, floor_: goal } : { places_: [places[at]!, { ...near, way_ }], at_: 1, floor_: history.floor_ });
          }
          return DONE;
        }
      }
      // The page can move the focus while it refuses the text, and a second try would type into the other field.
      strayed ||= focused_box() !== target;
      // After a broken-off undo the text can be back with other markup. The floor then stays, or a later `u` would take the broken step again. A box that lost the focus keeps no history.
      if (strayed || !broke_off || target.value !== goal) histories.delete(key);
      if (strayed) return { ok: false, message: `The focus left the field during the ${kind}` };
      let is_changed = false;
      if (!deps.is_secret_(target) && !(broke_off && target.value === goal)) {
        // The steps of a count that went well cannot be redone now, so the text from before the key goes back, not the one the failed step began at.
        type_in(target, text_before_key, key);
        // Typing it left the page nothing to redo, and an editor that takes such a redo for an undo would take the text out again.
        if (target.value === text_before_key) bar_redo(target, key);
        is_changed = target.value !== text_before_key;
      }
      return { ok: false, message: `The ${kind} went past the change and could not return${is_changed ? ", and the text changed" : ""}` };
    };
    let took: boolean | string = false;
    // An edit can have left its own reason here.
    target.refusal_ = "";
    for (let left = count; left > 0; left--) {
      const kept = histories.get(key);
      // A secret field has no texts to walk to, only the steps of its last macro.
      if (secret) {
        const hidden = !kept?.undone_ === is_undo && kept?.hidden_;
        const steps = hidden || (is_undo ? 1 : -1);
        let done = 0;
        while (done !== steps && step(steps > 0 ? "undo" : "redo")) done += Math.sign(steps);
        took = !!done;
        // The way back is what the page took, which can be less than all of them.
        if (took) hidden ? histories.set(key, { ...kept!, hidden_: -done, undone_: is_undo }) : histories.delete(key);
      } else {
        const history = history_of(target, undefined, key);
        const below = history.places_[history.at_ + (is_undo ? -1 : 1)];
        const way = (is_undo ? history.places_[history.at_] : below)?.way_;
        // Only an undo of this walk may say so, or a real end of the history would pass for broken off.
        target.undo_broke_off_ = false;
        const walk_page = () => walk_place(history, target, kind, step, () => !target.rich_ && !deps.is_secret_(target));
        took = has_plain_boxes || !target.retype_ ? walk_page() : as_own_edit(() => target.retype_!(history, is_undo, walk_page));
        // Broken off at its first step, a walk answers as at the end of the history, though the page changed. What shows is kept where there is no place to reach, or a loose way to it: that one can be many steps of the page long, and its text would take back edits that no `u` asked for.
        if (!has_plain_boxes && !took && target.undo_broke_off_) took = (way?.loose_ ? undefined : below?.text_) ?? target.value;
      }
      if (strayed || typeof took === "string") {
        const outcome = lost(took as string);
        if (outcome !== DONE) return outcome!;
        walked = true;
        break;
      }
      if (!took) break;
      walked = true;
    }
    walking = undefined;
    // Firefox selects the text it restores, so the caret goes to the start of the change. A step that went into another box left the selection there, and typing would follow it.
    if (walked || walk_turn !== target.turn_) place_caret(target, caret_of(target));
    // A count that another box stopped halfway says so too.
    return walked && (took || !target.refusal_) ? DONE : { ok: false, message: target.refusal_ || `Nothing to ${kind}` };
  }

  // The end of an insert ends its command, with an undo entry allowed for each input event of the insert.
  function close_insert(began: Insert): void {
    landed += began.inputs;
    record(began.box, began.before, began.secret, insert_field, false, began.moved, began.inputs > 0 && began.cut);
  }

  // The page can make a password of the field while the user types in it.
  function check_open_insert(): void {
    if (insert) insert.secret ||= deps.is_secret_(insert.box, insert_field);
  }

  const opens_line = (): boolean => /^[oO]$/.test(state.last_change?.keys.at(-1) ?? "");

  // `.` after a change that ended in an insert types the last typed text again, then leaves the caret on its last character, as Vim does. A text from a password goes only into a password.
  function type_again(target: TextBox, count: number, fill: BlockFill | undefined, secret: boolean): Failed | undefined {
    const at = caret_of(target);
    const text = typed?.secret === secret ? writable(target)(typed.text) : "";
    if (text) {
      const first = land(target, { start: at, end: at, insert: text + repeated(text, opens_line(), count - 1) });
      if (!first.ok) return first;
      const copied = copy_to_rows(target, fill, text.repeat(count));
      if (copied === true) return;
      if (copied) return (step_left(target), copied);
    }
    step_left(target);
  }

  // A block `I`, `A` or `c` copies the typed text into the other rows of the block. Text with a line break or a Backspace past the start copies nothing, as in vim. After a block `I` or `A` the caret rests at the block's left column of the first row, not at the typed text. True when it went there. A copy the page refuses comes back as the landing, with the caret where the typing ended.
  function copy_to_rows(target: TextBox, fill: BlockFill | undefined, text: string): boolean | Failed {
    if (!fill || !text || text.includes("\n")) return false;
    const at = caret_of(target);
    const edit = deps.block()?.fill_(target.value, fill, text);
    const landing = edit && land(target, edit);
    if (landing) target.setSelectionRange(at, at);
    if (landing && !landing.ok) return landing;
    if (fill.home === undefined) return false;
    place_caret(target, fill.home);
    return true;
  }

  // The edits of one Replace run, up to the key that ends it, are one way. `cuts` is how many steps the key surely took, 0 where the box cannot tell.
  function count_run_key(target: TextBox, before: Shot, cuts: number, secret: boolean, key: object): void {
    if (secret) return void histories.delete(key);
    const history = history_of(target, before, key);
    const last = history.places_[history.at_]!;
    const steps = Math.max(1, cuts);
    if (run_open && history.at_) {
      last.way_.cap_ += steps;
      last.way_.starts_! += Number(before.text_ === history.places_[history.at_ - 1]!.text_);
      Object.assign(last, place_of(shot_of(target), last.way_));
    } else {
      set_form(last, true, before.form_);
      add_place(history, shot_of(target), { cap_: steps + 9, starts_: 1 });
    }
    run_open = true;
  }

  // A command that changed the box is one way from the place at its key.
  // `secret` is the box's state when the command began: a focus that already left a password must not let its text in.
  function record(target: TextBox, before: Shot | undefined, secret: boolean, key: object = history_key(), idle = false, loose = false, cuts_and_types = false): void {
    if (!before || secret) return void histories.delete(key);
    const after = shot_of(target);
    if (after.text_ === before.text_ && after.form_ === before.form_ && !idle && !cuts_and_types) return;
    const history = history_of(target, before, key);
    run_open = false;
    set_form(history.places_[history.at_]!, true, before.form_);
    const way: Way = loose ? { cap_: 1, loose_: loose } : { cap_: landed + 9, sure_: idle ? 0 : sure, least_: cuts_and_types && !target.own_history_ ? 2 : 1 };
    add_place(history, after, way);
  }

  const range_of = (target: TextBox): string => `${target.selectionStart} ${target.selectionEnd} ${target.selectionDirection}`;

  // A one-character range has equal ends, so the direction of a mouse selection comes in as `backward`.
  function draw_visual(target: TextBox, backward = ends.caret < ends.anchor): void {
    if (state.mode === "visual_block") deps.block()!.draw_(target, { ...ends, want: state.want });
    else {
      const span = visual_span(target.value, state.mode as "visual" | "visual_line", ends, selection_through_break(state, ends));
      target.setSelectionRange(span.start, span.end, backward ? "backward" : "forward");
    }
    drawn = range_of(target);
  }

  function apply(target: TextBox, result: VimResult, view: VimView, replay: boolean, before_key: VimState, secret: boolean, payload: PayloadRun | undefined, before_payload: Shot | undefined, key: object): Outcome {
    if (result.status !== "") return DONE;
    // Not from the box, where the put of a payload has landed by now.
    const before = view.text;
    const shot = secret ? undefined : payload?.steps_ ? before_payload : (result.edit || result.insert) && { text_: before, form_: target.form_ };
    const in_run = state.mode === "replace" || result.chain_end;
    const { edit } = result;
    // A rich box can take eight entries to join two rows, and lands the parts of a row around an inline item one by one.
    landed = edit ? 8 * (before.slice(edit.start, edit.end).split(/[\n\ufffc]/).length - 1) : 0;
    landed += payload?.steps_ ?? 0;
    sure = 0;
    let { caret } = result;
    let changed = false;
    if (edit) {
      // An edit that changes nothing runs no command of the box, so the count of the edit before it must not stay.
      target.landed_cuts_ = 0;
      const landing = payload?.landing_ ?? land(target, edit);
      if (payload?.landing_ && target.value !== before) unbar(key);
      if (!landing.ok) return refuse(landing, target, result, before_key, replay);
      // A landing the page changed does not show that each cut made a step.
      if (!payload?.landing_ && !landing.changed_) sure = Math.max(0, (target.landed_cuts_ ?? 0) - SURE_MARGIN);
      changed = !!landing.changed_;
      // A changed edit moves what follows it, so the engine's caret holds only up to where the texts agree. Typing goes on where the editor put its caret.
      if (changed && (result.insert || state.replace || !target.value.startsWith(apply_edit(before, edit).slice(0, caret)))) caret = caret_of(target);
      if (in_run && target.value !== before) {
        count_run_key(target, shot!, target.landed_cuts_ ?? 0, secret, key);
      }
    }
    if (result.chain_end) run_open = false;
    payload?.keep_(result);
    deps.write_registers_(result.wrote);
    try {
      // A single-line box drops the line breaks of an edit, so the caret the engine computed moves left by the breaks before it.
      if (edit && !changed && target.localName === "input") caret -= edit.insert.slice(0, Math.max(0, caret - edit.start)).match(/[\r\n]/g)?.length ?? 0;
      if (state.mode.startsWith("visual")) {
        draw_visual(target);
      } else if (edit || caret !== view.caret || has_selection(target)) place_caret(target, caret, result.insert || state.mode === "replace" ? "insert" : "normal");
    } catch {
      // The page changed the type of the box to one with no caret API.
      leave("insert");
      return { ok: false, message: "The field has no cursor to place" };
    }
    const typing_refusal = !has_plain_boxes && result.insert && target.typing_refusal_;
    if (typing_refusal) return refuse({ ok: false, why: "refused", message: typing_refusal }, target, result, before_key, replay);
    // The run goes on over the text the editor left, or the next key would take it for a paste and start another run.
    // One cell for each break the editor added before its caret to an Enter, so Backspace takes them back one by one.
    if (changed && state.replace) Object.assign(state.replace, { at: caret_of(target), text: target.value, cells: state.replace.cells.concat(Array.from(target.value.slice(result.caret, caret_of(target)), () => ["", ""])) });
    const refused = result.insert && replay ? type_again(target, result.insert.count, result.insert.fill, secret) : undefined;
    if (result.insert && !replay && focused_box() === target) {
      // The page can blur the box while the edit runs, and insert mode with no field would end only on Escape.
      // An insert that ends some other way than Escape must not leave the text of the one before it for `.`.
      // The command goes on until the insert ends, with the typed text and the block copy.
      typed = undefined;
      insert = { box: target, start: caret_of(target), length: target.value.length, count: result.insert.count, line: opens_line(), secret, fill: result.insert.fill, before: shot || undefined, cut: target.value !== before, inputs: 0 };
      // Compared by the field, because asking for a box ends the undo entry of the typing in one with a virtual caret.
      insert_field = deps.focused_() as Field & object;
      deps.set_mode_("insert");
    } else if (!in_run && (secret || shot)) record(target, shot || undefined, secret, key, !!payload?.landing_);
    return refused ? refuse(refused, target, result, before_key, replay) : DONE;
  }

  // A page read or write that throws (a lost editor, a page error) stops the whole key, before any later write, and ends the mode as a key with no box does. The message logs when it differs from the last one logged, so a failure that repeats on each key logs once.
  const guard_key = <Result>(fallback: Result, run: () => Result): Result => {
    try {
      return run();
    } catch (error) {
      const message = String(error);
      if (message !== last_failure) console.warn("desertfox: vim", error);
      last_failure = message;
      leave("normal");
      return fallback;
    }
  };

  const feed = (token: string): Outcome => guard_key(NO_BOX, () => feed_token(token));

  function feed_token(token: string): Outcome {
    const target = current_box();
    if (!target) return NO_BOX;
    // Read once: a page that moves the focus mid-edit must not let the checks of one key disagree.
    const secret = deps.is_secret_(target);
    drop_if_secret(secret);
    // A selection made with the mouse is a visual selection, as in Vim, and it replaces the range of a visual mode already on.
    const from_normal = state.mode === "normal";
    const mouse_took = mouse_selected && (from_normal || state.mode.startsWith("visual")) && has_selection(target);
    const backward = target.selectionDirection === "backward";
    if (mouse_took) {
      deps.mouse_took_?.(state.mode);
      const [first, last] = [target.selectionStart!, target.selectionEnd! - 1];
      ends = backward ? { anchor: last, caret: first } : { anchor: first, caret: last };
      // The motion goal belongs to the text the mouse just left.
      put({ ...state, mode: from_normal ? "visual" : state.mode, want: undefined });
    }
    mouse_selected = false;
    // Vim's `v` would end the visual mode the mouse just started. The key that asks for visual mode keeps the selection instead.
    if (mouse_took && from_normal && token === "v") {
      draw_visual(target, backward);
      return DONE;
    }
    const view = { ...read_box(target, secret), block: deps.block(), indent: deps.indent(), writable_: writable(target), row_boxes_: deps.row_boxes_ && (() => deps.row_boxes_!(target)), wrapped_rows_: deps.wrapped_rows_?.(), ...(state.mode === "normal" || state.mode === "replace" ? {} : ends) };
    const replay = token === "." && state.mode === "normal" && !state.parse.wait && !state.parse.operator;
    // The engine starts a new run when the box is not as it left it, and the new run is a command of its own.
    if (state.replace && (view.caret !== state.replace.at || view.text !== state.replace.text)) run_open = false;
    const before_key = state;
    const key = history_key();
    const before_payload = deps.payloads_ && !secret ? shot_of(target) : undefined;
    const payload = deps.payloads_?.(deps, target, state, token, view);
    if (payload?.steps_ && !payload.landing_?.ok) bar_redo(target, key);
    const result = payload?.result_ ?? vim_key(state, token, view);
    put(result.state);
    ends = { anchor: result.anchor, caret: result.caret };
    deps.key_read_?.(token, before_key, result, secret);
    const outcome = result.request ? walk(target, result, secret) : apply(target, result, view, replay, before_key, secret, payload, before_payload, key);
    // The focus is asked last, because asking for a box with a virtual caret ends the undo entry of its typing.
    if (target.reveal_ && !result.status && !result.leave && focused_box() === target) target.reveal_(state.mode.startsWith("visual") ? ends.caret : caret_of(target));
    return outcome;
  }

  function feed_all(tokens: readonly string[]): Outcome {
    for (const token of tokens) {
      const outcome = feed(token);
      if (!outcome.ok || outcome.cancelled) return outcome;
    }
    return DONE;
  }

  // The engine reads a register it has been given. The store holds the truth, so the register a command reads comes from there first.
  const set_register = (name: string, register: Register | undefined): void => {
    state = { ...state, registers: { ...state.registers, [name]: register } };
  };

  // Goes on once the `vim_block` bundle is in. A failed load, or a session or a focus that moved on, drops the keys held for it.
  function after_load(loading: Promise<Outcome>, go_on: () => Outcome | Promise<Outcome>): Promise<Outcome> {
    const asked = epoch;
    const target = focused_box();
    return loading.then((outcome) => {
      const stopped = !outcome.ok ? outcome : moved(asked, target) && NO_BOX;
      if (stopped) deps.drop_held_();
      return stopped || go_on();
    });
  }

  // Feeds the keys, after the register they read is fetched from the store. A block register needs the `vim_block` bundle to go in as a block, so it loads first, with the keys held as for `<C-v>`.
  function read_then(tokens: readonly string[], reads: string | undefined, puts: boolean): Outcome | Promise<Outcome> {
    const target = focused_box();
    if (!target || reads === undefined || reads === "_" || deps.is_secret_(target)) return feed_all(tokens);
    const asked = epoch;
    const answered = deps.read_register_(reads).then((stored) => {
      if (moved(asked, target)) return NO_BOX;
      set_register(reads, stored);
      const loading = stored?.block === undefined || !puts ? undefined : deps.load_block_();
      return loading ? after_load(loading, () => feed_all(tokens)) : feed_all(tokens);
    });
    deps.hold_keys_(answered);
    return answered;
  }

  // The first block key loads its bundle, and the keys after it wait for it. `<` and `>` in a visual mode need it too, for the rows they shift. A failed load leaves the mode as it was.
  function load_then(tokens: readonly string[], reads: string | undefined, puts: boolean): Outcome | Promise<Outcome> {
    const shifts = state.mode.startsWith("visual") && !state.parse.wait && tokens.some((token) => token === "<" || token === ">");
    const loading = tokens.includes("<C-v>") || shifts ? deps.load_block_() : undefined;
    if (!loading) return read_then(tokens, reads, puts);
    const loaded = after_load(loading, () => read_then(tokens, reads, puts));
    deps.hold_keys_(loaded);
    return loaded;
  }

  const session = {
    // For a macro replay: the state between two keys, and one key fed with the register it reads.
    peek_: () => state,
    feed_key_: (key: string, reads: string | undefined, puts: boolean) => load_then([key], reads, puts),
    // For the undo of a macro replay: the history of the focused field as an edit of the replay finds it, and the replay as one way from there. An insert it left open goes on as the user's own.
    // A field that became a password since its last vim key loses its texts here, because a replay with no step leaves the history as it is.
    history_: (target: TextBox): History | undefined => {
      const secret = deps.is_secret_(target);
      drop_if_secret(secret);
      return secret ? undefined : history_of(target);
    },
    history_key_: history_key,
    // With no `history` the one of the field stands.
    end_replay_: (field: object, history: History | undefined): void => {
      run_open = false;
      if (history) {
        // The page can still redo an edit refused in the replay. A secret field keeps no text.
        history.barred_ = history.hidden_ === undefined ? histories.get(field)?.barred_ : undefined;
        histories.set(field, history);
      }
      if (insert) Object.assign(insert, { before: insert.secret ? undefined : shot_of(insert.box), moved: false, cut: false, inputs: 0 });
    },
    // An edit in a secret field that no command made: the steps kept for it no longer fit.
    drop_hidden_: (): void => {
      if (histories.get(history_key())?.hidden_) histories.delete(history_key());
    },
    // The insert of the session, while its box holds the focus.
    open_insert_: () => (insert_field === deps.focused_() ? insert : undefined),
    // The mode began or the box changed. The engine starts clean. `back` is the return from an insert: the caret steps left of where the insert ended, but not past the start of its row.
    start: (back?: boolean): void =>
      guard_key(undefined, () => {
        epoch++;
        box = focused_box();
        put(fresh());
        check_open_insert();
        const began = insert;
        insert = undefined;
        if (box) drop_if_secret(deps.is_secret_(box));
        if (!back || !box) return drop_typed();
        let copied: boolean | Failed | undefined;
        // The text typed since the insert began, if the caret is still where that text ends. A count repeats it, on new lines after `o` and `O`.
        // A caret that moved in the insert split it into several undo steps, as in Vim, so the command is no single `u` then.
        if (began?.box === box) {
          const end = box.value.length - (began.length - began.start);
          typed = { text: end >= began.start && box.selectionStart === end ? box.value.slice(began.start, end) : "", secret: began.secret };
          const text = began.count > 1 || began.fill ? writable(box)(typed.text) : "";
          const grown = text && began.count > 1 ? land(box, { start: end, end, insert: repeated(text, began.line, began.count - 1) }) : undefined;
          copied = grown && !grown.ok ? grown : copy_to_rows(box, began.fill, text.repeat(began.count));
          close_insert(began);
          if (typeof copied === "object") deps.show_toast_(copied.message);
        }
        // A copy to the rows of a block has set the caret already.
        if (copied !== true) step_left(box);
        box.reveal_?.(caret_of(box));
      }),
    // Every way out of the mode ends here, so no half-typed command outlives it. The insert of a session leaves the mode for a moment and comes back.
    exit: (to?: string): void => {
      epoch++;
      put(fresh());
      box = undefined;
      // A Replace run that the focus left ends here, or the next run would join it, in whatever field that is.
      run_open = false;
      if (to !== "insert") drop_typed();
    },
    // The focus left the box. An insert of the session ends there as Escape ends it, so its command stays one `u`. The text typed in a password goes with it, even from an insert that never came back to the mode.
    focus_left_: (): void => {
      check_open_insert();
      if (insert) close_insert(insert);
      drop_typed();
    },
    // A caret key or a selection shortcut (Ctrl+A, Cmd+A) in an insert of the session.
    caret_key_: (event: KeyboardEvent): void => {
      if (insert && (/^(?:Arrow|Home|End|Page)/.test(event.key) || ((event.ctrlKey || event.metaKey) && event.key === "a"))) insert.moved = true;
    },
    // An input event in the page, during an insert of the session: typing, Enter, a paste.
    count_input_: (event?: Event): void => {
      const is_walk = (event as InputEvent | undefined)?.inputType?.startsWith("history");
      if (insert) {
        insert.inputs++;
        // The page's own undo in the insert can take the typing, and then the deletion of a change stands alone.
        if (is_walk) insert.cut = false;
      }
      // Any edit empties the page's redo, also a paste or a bold by the page. An event that a page script sends is no edit.
      if (!is_walk && (insert || event?.isTrusted)) unbar();
    },
    // A mouse button went up. A selection in the box is the user's, and the next key reads it as visual. In an insert, the click moved the caret.
    mouse_up_: (): void =>
      guard_key(undefined, () => {
        if (insert) insert.moved = true;
        const target = focused_box();
        mouse_selected = !!target && has_selection(target) && !(state.mode.startsWith("visual") && range_of(target) === drawn);
      }),
    // One command of the keymap: a register, a count and the keys of the command, in the order the engine reads them.
    // A put, or any command with a named register, reads the store first and so answers a promise. The keys after it wait.
    run(keys: readonly string[], register: string | undefined, count: number | undefined): Outcome | Promise<Outcome> {
      if (register !== undefined && !ENGINE_REGISTER.test(register)) return { ok: false, message: `Register ${register} is not available in a text box` };
      const tokens = [...(register === undefined ? [] : ['"', register]), ...(count ? [...String(count)] : []), ...keys];
      // `.` after a put puts its register again, so it reads the store as the put did. A host that stores the session keeps no register to replay.
      // A put is the whole command: the `p` of `rp` or `dfp` is an argument.
      const change = keys[0] === "." ? state.last_change : undefined;
      const command = change?.keys ?? keys;
      const puts = command.length === 1 && /^[pP]$/.test(command[0]!);
      return load_then(tokens, register === undefined ? (puts ? storage_name(change?.register ?? '"') : undefined) : storage_name(register), puts);
    },
    // The sink of the mode: a key after an operator, a text object or a find goes to the engine. With nothing half-typed the keymap reads it.
    on_token: (token: string): "handled" | "pass" => {
      // A box that is gone ended the mode, and the key goes with it: the keymap would read it in the mode it left for.
      if (!current_box()) return "handled";
      if (PAGE_KEYS.test(token)) return "pass";
      const chord = is_chord(token);
      if (state.blocked && !chord) {
        if (token === "<Escape>") put(fresh());
        else deps.show_toast_("Press Escape first");
        return "handled";
      }
      if ((state.parse.typed.length === 0 && state.mode === "normal") || (chord && !ENGINE_CHORDS.test(token) && !(token === "<C-h>" && state.mode === "replace"))) return "pass";
      // Visual mode reads every key itself. A put there reads its register first.
      const reads = state.mode.startsWith("visual") && !state.parse.wait && /^[pP]$/.test(token) ? storage_name(state.parse.register ?? '"') : undefined;
      void Promise.resolve(load_then([token], reads, reads !== undefined)).then((outcome) => outcome.ok || deps.show_toast_(outcome.message));
      return "handled";
    },
  };
  // Typed as always there, because only a build whose hosts never call it leaves it out.
  return (can_save ? { ...session, save: (): SavedSession => ({ state: { ...state, registers: {} }, ends, insert: insert && { ...insert, box: undefined, before: insert.before?.text_ }, typed, history: saved_history(histories.get(history_key())), run_open, mouse_selected, drawn }) } : session) as typeof session & { save: () => SavedSession };
}
