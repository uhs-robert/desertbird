// Vim mode in one frame: the engine's state, the box it works on and the path from a key to a landed edit. The engine in `src/shared/vim_edit/` knows no DOM, and the direct adapter knows no keys. This file joins them.

import { apply_edit, vim_key, initial_state, selection_through_break, visual_span } from "../vim_edit/index.ts";
import type { BlockFill, BlockOps, BoxOf, Edit, Indent, VimResult, VimState, VimView, Register, RegisterWrite } from "../vim_edit/index.ts";
import { is_chord } from "../keys/token.ts";
import { storage_name } from "../register_names.ts";
import type { Outcome } from "../messages/content.ts";
import { caret_of, edit_between, flipped, land_edit, place_caret, read_box, real_exec, step_left, walk_history } from "./direct_adapter.ts";
import type { Exec, Landing, TextBox } from "./direct_adapter.ts";
import type { PayloadPort, PayloadRun } from "./payload.ts";

// `tools/build.mjs` defines it: true for the background, false for the page scripts, whose sessions live in memory.
declare const __VIM_SESSION_SAVES__: boolean | undefined;

// `Field` is what the host calls its field: an element in a page, the box itself in a host that has only one.
export type SessionDeps<Field = Element> = {
  // The focused field, looked at again for every key because the page can move the focus or remove the box between two keys.
  focused_: () => Field | null;
  // The box the mode can work on, still in the page: a textarea or an input of a type with a caret API, or the box with a virtual caret of an input with none. The same box for each call on one field.
  as_box_: (field: Field | null) => TextBox | undefined;
  is_secret_: (box: TextBox) => boolean;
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
  // For the same host: the groups that a replay left for the focused box, while it shows `text` (`vim_replay_undo.ts`). Asked when the session has none that fit.
  kept_groups_?: (text: string | undefined) => KeptGroups | undefined;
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

// The insert a command began: where it started and how long the text was, so the text typed in it is what grew between them. `before` is the text at the command's key, the start of its undo group, and a password keeps none.
// `moved` is set by a caret key, a selection shortcut or a click during the insert, which split its typing into several steps of the page's undo, as in Vim. `inputs` counts the page's input events in it: ProseMirror starts an undo entry after each pause of over 500 ms, so each can be one. `goal_` belongs to the replay of a macro (`vim_insert_replay.ts`).
type Insert = { box: TextBox; start: number; length: number; count: number; line: boolean; secret: boolean; fill: BlockFill | undefined; before: string | undefined; moved?: boolean; inputs: number; goal_?: number | undefined };
// How many of the cuts an edit landed may have made no undo step of their own, which the bound of the steps a walk skips leaves out.
const SURE_MARGIN = 9;
// One undo group: a count of the page's undo steps (any edit in a password), or the text before and after the group's edits, which `u` and `<C-r>` walk to however many steps the page took for them.
// `cap` bounds the steps of a walk: it is sized from the edits the group landed, not from the box, so a long text costs no long walk.
// `sure` is the steps of the walk after the first that surely belong to the group, so a walk reads no text for them.
// `idle` marks the put of a payload, where a step in the middle can leave the text as it is, so the walk goes on over such a step. One that put the same text back, such as a link over its plain word, is a count of one step.
type TextGroup = { before: string; after: string; cap: number; sure?: number; idle?: boolean; walk_?: undefined; run?: undefined };
// A Replace run. `run` is the steps its keys took, as far as the box can tell, and the exact number once an undo has walked it. The run can pass its own first text again (Backspace), so the text alone does not say where it began: `starts` counts the keys pressed at that text. `native` says that the box counts the steps of its edits, as a contenteditable box with the browser's own history does. A textarea or an input counts none, and neither does an editor with its own history. The stored sidebar session checks `cap` on every group.
type ReplaceRun = Omit<TextGroup, "run" | "idle"> & { run: number; starts: number; native: boolean; idle?: undefined };
type StepGroup = number | TextGroup | ReplaceRun;
// The group of a macro replay walks by itself, with the answer of `walk_group`. A password has no `before` and `after`. `from` is the list it is the last of. Only a page has one, so no stored session holds it.
export type WalkGroup = { before: string | undefined; after: string | undefined; walk_: (target: TextBox, kind: "undo" | "redo", exec: Exec, land: (target: TextBox, edit: Edit) => Landing, from: Group[]) => Group | string | undefined };
export type Group = StepGroup | WalkGroup;
export type KeptGroups = { undo_: Group[]; redo_: Group[] };
// The text typed in the last insert of the session, which `.` types again. It belongs to a password only while the session lasts.
type Typed = { text: string; secret: boolean };
type Failed = Extract<Landing, { ok: false }>;

// What `save` gives a host that keeps nothing in memory between keys, for the next `create_session`. It leaves out the box, which the insert and the counted text refer to by identity, and the registers, which the store holds. Every part is plain data.
export type SavedSession = { state: VimState; ends: typeof ENDS; insert: (Omit<Insert, "box"> & { box?: undefined }) | undefined; typed: Typed | undefined; groups: StepGroup[]; redo_groups: StepGroup[]; run_open: boolean; counted: string | undefined; mouse_selected: boolean; drawn: string | undefined };

const ENDS = { anchor: 0, caret: 0 };

const has_selection = (box: TextBox): boolean => box.selectionEnd !== box.selectionStart;

const repeated = (text: string, line: boolean, times: number): string => ((line ? "\n" : "") + text).repeat(times);

let last_failure = "";

export function create_session<Field = Element>(deps: SessionDeps<Field>, saved?: SavedSession) {
  // False leaves `save` and `saved` out of the script. With no define (the unit tests, another host's build) both are there.
  // It stays the first statement, because esbuild folds a constant into its uses only there.
  const can_save = typeof __VIM_SESSION_SAVES__ === "undefined" || __VIM_SESSION_SAVES__;
  const page_exec = deps.exec ?? real_exec;
  const focused_box = (): TextBox | undefined => deps.as_box_(deps.focused_());
  // The page's undo entries the edits of the current command can make, counted high: a rich box lands a text one command per row, or a line, a line break and a guard for each line.
  let landed = 0;
  // The undo steps of the last edit that the page surely took, so far as its cuts show: a walk skips them without reading the text. The margin covers an editor that merges the first step into typing before it (ProseMirror does within 500 ms) and a cut that took no step.
  let sure = 0;
  // The box an undo or redo walks. A step that moved the focus to another editor ends the walk, so no step lands there.
  let walking: TextBox | undefined;
  let strayed = false;
  const exec: Exec = (command, text) => {
    if (command !== "undo" && command !== "redo") landed += 3 * (text ?? "").split("\n").length;
    else if (walking && focused_box() !== walking) return !(strayed = true);
    return page_exec(command, text);
  };
  // An answer that comes late finds the session ended, or another box focused, and then edits nothing.
  const moved = (asked: number, target: TextBox | undefined): boolean => asked !== epoch || focused_box() !== target;
  // The text each box showed when an edit was taken back. That edit stands on the redo side of the page, next after this text, and `<C-r>` must not land it. Kept by box, since the groups go when the focus moves to another box and at the page's own undo.
  const refused_at = new WeakMap<TextBox, string>();
  const bar_redo = (target: TextBox): void => {
    redo_groups = [];
    refused_at.set(target, target.value);
  };
  const land = (target: TextBox, edit: Edit): Landing => {
    const before = target.value;
    const landing = land_edit(target, edit, exec, deps.accept_changed_);
    if (target.value !== before) refused_at.delete(target);
    // A refused edit leaves nothing behind where the editor can change what was asked or land it in steps. A rich box has `writable_`.
    const after = target.value;
    if (!landing.ok && (deps.accept_changed_ || target.writable_)) {
      // An edit that moved the focus must not send the walk into the field it moved to.
      walking = target;
      const steps = walk_history(target, "undo", before, exec, landed + 9, false, true);
      // An editor that merged the edit into the typing before it never shows the old text again, and that typing must not go.
      if (target.value !== before) walk_history(target, "redo", after, exec, steps, false);
      else if (steps) bar_redo(target);
      walking = undefined;
    }
    return landing;
  };
  // The texts each box showed after an undo or a redo typed them in, because the page's history had no way to them. The step below such a text is that edit, and undoing it would lose the text again. So `u` stops there when no group is left.
  const typed_in_at = new WeakMap<TextBox, Set<string>>();
  const type_in = (target: TextBox, edit: Edit): Landing => {
    const before = target.value;
    const landing = land(target, edit);
    // Without a change no edit lies below the text, so `u` may go on from it.
    if (target.value !== before) typed_in_at.set(target, new Set(typed_in_at.get(target)).add(target.value));
    place_caret(target, edit.start);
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
  let insert_field: Field | null;
  let typed: Typed | undefined;
  // The mouse just made a selection in the box. Only such a selection starts visual mode: a page undo, a refused edit, a focus by Tab or a page's `select()` leave one too, and none of those is the user's choice.
  let mouse_selected = false;
  // The range the session last drew in a visual mode, so a mouse press that leaves it alone is no new selection.
  let drawn: string | undefined;
  // Counts every start and exit, so an answer from the store that comes late finds the session it was asked for gone.
  let epoch = 0;
  // The recent groups of edits, newest last. A command is one group with all it lands, the text typed in its insert and the block copy included, and a Replace run of many edits is one group, so `u` walks it whole. The redo side holds the groups that `u` took off.
  let groups: Group[] = [];
  let redo_groups: Group[] = [];
  // The last group is a Replace run that still takes edits.
  let run_open = false;
  // The box and its text after the last edit or undo the session counted. A text that differs was changed by something else (a paste, the page's own undo, a script), and the groups no longer fit it. A password box keeps no text here, so it keeps no groups.
  let counted_box: TextBox | undefined;
  let counted_value: string | undefined;
  if (can_save && saved) {
    let rest: Omit<Insert, "box"> | undefined;
    ({ state, ends, insert: rest, typed, groups, redo_groups, run_open, counted: counted_value, mouse_selected, drawn } = saved);
    // The saved state is the host's one box, so the next key finds it again and keeps what it holds.
    box = counted_box = focused_box();
    insert = rest && box && { ...rest, box };
  }

  // A new command starts clean. The registers, the last find, the last search and the last change stay for the next one.
  const fresh = (): VimState => ({ ...initial_state(), registers: state.registers, last_find: state.last_find, last_search: state.last_search, last_change: state.last_change });

  const put = (next: VimState): void => {
    state = next;
    // A key that ends block mode clears the drawing here, before its edit lands. A put of a payload register lands earlier, but no block key starts one. An edit made without a vim key (a native undo, a paste, a script) or a focus move clears nothing: the host handles those.
    if (next.mode !== "visual_block") deps.block()?.clear_();
    deps.set_part_(next.mode === "normal" ? undefined : `vim_${next.mode}`);
  };

  // The groups only describe the edits this session made. Text typed or changed some other way leaves them out of step.
  const lose_history = (): void => {
    groups = [];
    redo_groups = [];
    run_open = false;
    counted_value = undefined;
  };

  const counted = (target: TextBox, secret: boolean): void => {
    counted_box = target;
    counted_value = secret ? undefined : target.value;
  };

  // Drops the groups when `text`, the box's text before the step at hand, is not the one the session left there.
  const check_history = (target: TextBox, text: string | undefined): void => {
    if (target === counted_box && text === counted_value) return;
    lose_history();
    const kept = deps.kept_groups_?.(text);
    if (!kept) return;
    ({ undo_: groups, redo_: redo_groups } = kept);
    // They are handed out once, and the undo of a macro asks here again before its first step.
    counted_box = target;
    counted_value = text;
  };

  // Nothing typed in a password outlives the session, and no insert is left half-counted.
  const drop_typed = (): void => {
    insert = undefined;
    if (typed?.secret) typed = undefined;
  };

  const forget = (): void => {
    lose_history();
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

  // The undo or redo of a Replace run: true when it came to `goal`, 0 for a first step that changed no text, or undefined when the page took no step. An editor can make one step of several keys (two Enters in a contenteditable box, a whole run in ProseMirror), so the count can lead past the run, and the walk then goes back to the last place that showed the text.
  // Without the goal it is back at the text it began with, unless the page left no way there.
  function walk_run(target: TextBox, kind: "undo" | "redo", run: ReplaceRun, goal: string): boolean | 0 | undefined {
    let now = target.value;
    let steps = 0;
    let steps_to_goal = 0;
    let starts_left = kind === "undo" ? run.starts : 0;
    while (steps < run.run && walk_history(target, kind, 1, exec)) {
      const was = now;
      now = target.value;
      // In a contenteditable box a step in the middle of a run can change no text (a blank typed again). Anywhere else such a step is no part of the run: it is another entry, such as a bold, or an editor's key at the end of its history.
      if (!run.native && now === was) {
        if (!steps) return 0;
        // So it is taken back. At the end of an editor's history the key took no entry (Quill), and then this moves into the run and one more step moves out again.
        walk_history(target, flipped(kind), 1, exec);
        if (target.value !== now) walk_history(target, kind, 1, exec);
        break;
      }
      steps++;
      if (now !== goal) continue;
      steps_to_goal = steps;
      // No step past the run where none is needed: it could undo a bold, which the text does not show.
      if (!run.native && !--starts_left) break;
    }
    if (!steps) return undefined;
    // The way back takes these steps and no more. An editor can take a redo key with nothing to redo for an undo.
    run.run = steps_to_goal || steps;
    walk_history(target, flipped(kind), steps - steps_to_goal, exec);
    return !!steps_to_goal && target.value === goal;
  }

  // The page's undo or redo up to the group's text at the other end. An editor can merge the group's first edit into the typing before it (ProseMirror does within 500 ms), and then no step lands on that text. The walk then goes back as many steps as it took and takes one step of the page's history instead, so it never leaves older text undone past that step.
  // Answers the group the walk took, 1 for a text it typed in, the text it could not get back to, 0 for a step that changed no text, or undefined when the page took no step.
  function walk_group(target: TextBox, kind: "undo" | "redo", group: Group, from: Group[]): Group | string | undefined {
    if (typeof group === "number") return walk_history(target, kind, group, exec) || undefined;
    if (group.walk_) return group.walk_(target, kind, exec, type_in, from);
    const [near, far] = kind === "undo" ? (["after", "before"] as const) : (["before", "after"] as const);
    const goal = group[far];
    // Not the other end of the group: the undo of a counted run can end inside it.
    const start = target.value;
    if (group.run) {
      const came = walk_run(target, kind, group, goal);
      if (came !== false) return came && group;
      // The browser took more steps than the run counted (a count over new rows). The walk ends inside the run, and the way back is there.
      if (group.native && target.value === start) return walk_history(target, kind, group.run, exec) ? group : undefined;
    } else {
      // A missing or bad count from a stored record is 0. The box takes the count back when the page's own history takes a step.
      target.sure_steps_ = Number.isSafeInteger(group.sure) ? Math.max(0, Math.min(group.sure!, group.cap)) : 0;
      let steps: number;
      try {
        steps = walk_history(target, kind, goal, exec, group.idle ? 1 : group.cap, undefined, true);
      } finally {
        target.sure_steps_ = 0;
      }
      // A first step that changed no text is no part of the put, whose last edit changes the text.
      if (group.idle && target.value !== start) steps += walk_history(target, kind, goal, exec, group.cap, false);
      if (target.value === goal) return steps ? group : undefined;
      // A first step that changed no text undid an entry with no text in it, such as a bold. That is the whole `u`, and the next one walks on.
      if (target.value === start) return steps ? 0 : undefined;
      // An editor that takes the key at the end of its history (Quill) counts a step there, so the walk back stops at its text, not after all the steps.
      walk_history(target, flipped(kind), start, exec, steps, false);
    }
    const is_back = target.value === start;
    // A page that writes the value during the walk clears its history, so the text the walk was after is typed in. The last step can move the focus or make a password of the field, and no step after it sees that.
    if (!is_back && target.value !== goal && (strayed || focused_box() !== target || deps.is_secret_(target) || target.rich_ || !type_in(target, edit_between(target.value, goal)).ok)) return start;
    if (!is_back || !walk_history(target, kind, 1, exec)) return (lose_history(), is_back ? undefined : 1);
    // The step can take older groups with it, so only those that lead to the text it came to stay, below the one that `walk` drops. What it steps over is one group on the way back.
    // A count has no text, and reads as undefined here.
    from.splice(from.findLastIndex((older) => (older as TextGroup)[near] === target.value) + 1, from.length, 1);
    return { [near]: start, [far]: target.value, cap: 9 } as unknown as TextGroup;
  }

  // Only the part that differs is typed, so the formats around it stay. It goes in through `type_in`, so the next `u` stops at this text and does not take it out again.
  // An image or a chip cannot be typed. Its placeholder stays in the edit for each one the page still shows there, so the box edits around it, and the ones past that number are left out.
  function put_back(target: TextBox, text: string): void {
    const edit = edit_between(target.value, text);
    let items_shown = target.value.slice(edit.start, edit.end).split("\ufffc").length - 1;
    type_in(target, { ...edit, insert: edit.insert.replace(/\ufffc/g, (item) => (items_shown-- > 0 ? item : writable(target)(item))) });
    // Typing it left the page nothing to redo, and an editor that takes such a redo for an undo would take the text out again.
    if (target.value === text) bar_redo(target);
  }

  function walk(target: TextBox, result: VimResult, secret: boolean): Outcome {
    const { kind, count } = result.request!;
    check_history(target, target.value);
    const text_before_key = target.value;
    const [from, to] = kind === "undo" ? [groups, redo_groups] : [redo_groups, groups];
    let walked = false;
    let took: Group | string | undefined;
    strayed = false;
    for (let left = count; left > 0; left--) {
      const was = target.value;
      if (!from.length && (kind === "undo" ? typed_in_at.get(target)?.has(was) : refused_at.get(target) === was)) break;
      const wanted = from.at(-1) ?? 1;
      walking = target;
      took = walk_group(target, kind, wanted, from);
      walking = undefined;
      if (strayed || typeof took === "string") {
        lose_history();
        // A macro's group can stop at a focus that its last step moved.
        strayed ||= focused_box() !== target;
        if (strayed) return { ok: false, message: `The focus left the field during the ${kind}` };
        let is_changed = false;
        if (!deps.is_secret_(target)) {
          // The steps of a count that went well cannot be redone now, so the text from before the key goes back, not the one the failed step began at.
          put_back(target, text_before_key);
          is_changed = target.value !== text_before_key;
        }
        return { ok: false, message: `The ${kind} went past the change and could not return${is_changed ? ", and the text changed" : ""}` };
      }
      // With no group, a step that changed no text is the key an editor takes at the end of its history (Quill): nothing was walked, and the count ends.
      if (!from.length && target.value === was) break;
      if (took) (from.pop(), to.push(took));
      walked ||= took !== undefined;
      if (took !== wanted) break;
    }
    // Firefox selects the text it restores, so the caret goes to the start of the change.
    if (walked) place_caret(target, caret_of(target));
    counted(target, secret);
    return walked ? DONE : { ok: false, message: `Nothing to ${kind}` };
  }

  // The end of an insert closes its command's group, with an undo entry allowed for each input event of the insert.
  function close_insert(began: Insert): void {
    landed += began.inputs;
    if (began.moved) {
      lose_history();
      drop_redo();
    } else record(began.box, began.before, began.secret);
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

  // A new edit empties the redo side of the page. The mark of a refusal goes where an edit lands or text is typed, not here: the page's own undo changes the text too and leaves its redo side alone.
  const drop_redo = (): void => {
    redo_groups = [];
  };

  // The edits of one Replace run, up to the key that ends it, are one group. `cuts` is how many steps the key surely took, 0 where the box cannot tell, and then it counts as one. A password keeps the count alone.
  function count_run_key(before: string | undefined, after: string, cuts: number): void {
    drop_redo();
    // A password's count has none of these parts, and its next key starts another group.
    const { before: first = before, run = 0, starts = 0, native = true } = ((run_open && groups.pop()) || {}) as Partial<ReplaceRun>;
    const steps = run + Math.max(1, cuts);
    groups = [...groups.slice(-19), first === undefined || before === undefined ? steps : { before: first, after, cap: steps, run: steps, starts: starts + Number(before === first), native: native && cuts > 0 }];
    run_open = true;
  }

  // A command that changed the text is one group from the text at its key. Its walk may take the entries of its edits, one or more for the typed text, and a few more. A text there that the session did not leave was changed some other way, and the older groups no longer fit. A password keeps no text, so its group is a count.
  // `secret` is the box's state when the command began: a focus that already left a password must not let its text in.
  function record(target: TextBox, before: string | undefined, secret: boolean, idle = false): void {
    const after = target.value;
    if (after === before && !idle) return;
    check_history(target, before);
    drop_redo();
    run_open = false;
    groups = [...groups.slice(-19), before === undefined || secret || after === before ? 1 : { before, after, cap: landed + 9, sure: idle ? 0 : sure, idle }];
    counted(target, secret);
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

  function apply(target: TextBox, result: VimResult, view: VimView, replay: boolean, before_key: VimState, secret: boolean, payload: PayloadRun | undefined): Outcome {
    if (result.status !== "") return DONE;
    // Not from the box, where the put of a payload has landed by now.
    const before = view.text;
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
      if (payload?.landing_ && target.value !== before) refused_at.delete(target);
      if (!landing.ok) return refuse(landing, target, result, before_key, replay);
      // A landing the page changed does not show that each cut made a step.
      if (!payload?.landing_ && !landing.changed_) sure = Math.max(0, (target.landed_cuts_ ?? 0) - SURE_MARGIN);
      changed = !!landing.changed_;
      // A changed edit moves what follows it, so the engine's caret holds only up to where the texts agree. Typing goes on where the editor put its caret.
      if (changed && (result.insert || state.replace || !target.value.startsWith(apply_edit(before, edit).slice(0, caret)))) caret = caret_of(target);
      if (in_run && target.value !== before) {
        check_history(target, before);
        // A rich box can take a step more than the key, where it types again a blank that the page dropped.
        count_run_key(secret ? undefined : before, target.value, target.landed_cuts_ ?? 0);
        counted(target, secret);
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
    // The run goes on over the text the editor left, or the next key would take it for a paste and start another run.
    // One cell for each break the editor added before its caret to an Enter, so Backspace takes them back one by one.
    if (changed && state.replace) Object.assign(state.replace, { at: caret_of(target), text: target.value, cells: state.replace.cells.concat(Array.from(target.value.slice(result.caret, caret_of(target)), () => ["", ""])) });
    const refused = result.insert && replay ? type_again(target, result.insert.count, result.insert.fill, secret) : undefined;
    if (result.insert && !replay && focused_box() === target) {
      // The page can blur the box while the edit runs, and insert mode with no field would end only on Escape.
      // An insert that ends some other way than Escape must not leave the text of the one before it for `.`.
      // The group stays open until the insert ends, so the typed text and the block copy join it.
      typed = undefined;
      insert = { box: target, start: caret_of(target), length: target.value.length, count: result.insert.count, line: opens_line(), secret, fill: result.insert.fill, before: secret ? undefined : before, inputs: 0 };
      // Compared by the field, because asking for a box ends the undo entry of the typing in one with a virtual caret.
      insert_field = deps.focused_();
      deps.set_mode_("insert");
    } else if (!in_run) record(target, before, secret, !!payload?.landing_);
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
    // Read once: a page that moves the focus mid-edit must not let the checks of one key disagree.
    const secret = deps.is_secret_(target);
    const view = { ...read_box(target, secret), block: deps.block(), indent: deps.indent(), writable_: writable(target), row_boxes_: deps.row_boxes_ && (() => deps.row_boxes_!(target)), wrapped_rows_: deps.wrapped_rows_?.(), ...(state.mode === "normal" || state.mode === "replace" ? {} : ends) };
    const replay = token === "." && state.mode === "normal" && !state.parse.wait && !state.parse.operator;
    // The engine starts a new run when the box is not as it left it, and the new run is a group of its own.
    if (state.replace && (view.caret !== state.replace.at || view.text !== state.replace.text)) run_open = false;
    const before_key = state;
    const payload = deps.payloads_?.(deps, target, state, token, view);
    if (payload?.steps_ && !payload.landing_?.ok) bar_redo(target);
    const result = payload?.result_ ?? vim_key(state, token, view);
    put(result.state);
    ends = { anchor: result.anchor, caret: result.caret };
    deps.key_read_?.(token, before_key, result, secret);
    const outcome = result.request ? walk(target, result, secret) : apply(target, result, view, replay, before_key, secret, payload);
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
    // For the undo of a macro replay: the groups that fit the text the box shows, and the end of the replay. The groups the replay made are dropped, and an insert it left open goes on as the user's own.
    groups_at_: (target: TextBox, text: string | undefined): Group[] => (check_history(target, text), groups),
    end_replay_: (): void => {
      lose_history();
      if (insert) Object.assign(insert, { before: insert.secret ? undefined : insert.box.value, moved: false, inputs: 0 });
    },
    // The insert of the session, while its box holds the focus.
    open_insert_: () => (insert_field === deps.focused_() ? insert : undefined),
    // The mode began or the box changed. The engine starts clean. `back` is the return from an insert: the caret steps left of where the insert ended, but not past the start of its row.
    start: (back?: boolean): void =>
      guard_key(undefined, () => {
        epoch++;
        box = focused_box();
        put(fresh());
        const began = insert;
        insert = undefined;
        if (!back || !box) return drop_typed();
        let copied: boolean | Failed | undefined;
        // The text typed since the insert began, if the caret is still where that text ends. A count repeats it, on new lines after `o` and `O`.
        // A caret that moved in the insert split it into several undo steps, as in Vim, so the command is no group then.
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
      if (to !== "insert") drop_typed();
    },
    // The focus left the box. An insert of the session ends there as Escape ends it, so its command stays one group. The text typed in a password goes with it, even from an insert that never came back to the mode.
    focus_left_: (): void => {
      if (insert) close_insert(insert);
      drop_typed();
    },
    // A caret key or a selection shortcut (Ctrl+A, Cmd+A) in an insert of the session.
    caret_key_: (event: KeyboardEvent): void => {
      if (insert && (/^(?:Arrow|Home|End|Page)/.test(event.key) || ((event.ctrlKey || event.metaKey) && event.key === "a"))) insert.moved = true;
    },
    // An input event in the page, during an insert of the session: typing, Enter, a paste.
    count_input_: (event?: Event): void => {
      if (!insert) return;
      insert.inputs++;
      if (!(event as InputEvent | undefined)?.inputType?.startsWith("history")) refused_at.delete(insert.box);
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
  return (can_save ? { ...session, save: (): SavedSession => ({ state: { ...state, registers: {} }, ends, insert: insert && { ...insert, box: undefined }, typed, groups: groups as StepGroup[], redo_groups: redo_groups as StepGroup[], run_open, counted: counted_value, mouse_selected, drawn }) } : session) as typeof session & { save: () => SavedSession };
}
