// The key grammar of vim mode and visual mode: counts on both sides of an operator, registers, `g` and find keys that wait for one more key, operators with a motion or a text object, and the single-key commands.
// A key goes in, the new state and at most one net edit come out. The engine holds every half-typed part in `state.parse`, so a caller stores nothing but the state.

import { repeated_find } from "../text_motion.ts";
import type { CharFind } from "../text_motion.ts";
import { select_object } from "../text_object.ts";
import { current_word } from "./word_object.ts";
import { join_rows, net_edit, open_row, replace_chars, toggle_case } from "./edits.ts";
import { after_char, base_start, clamp_caret, first_non_blank_in_row, row_end, row_start } from "./lines.ts";
import { MOTION_KEYS, reach } from "./motion.ts";
import type { MotionSpec, Reach } from "./motion.ts";
import { apply_operator, span_of_reach, whole_rows_for_delete } from "./operator.ts";
import type { OperatorContext, Span } from "./operator.ts";
import { big_word_text, PAIR_OBJECTS, pair_pick, paragraph_pick } from "./pair_object.ts";
import { SEPARATORS, separator_pick } from "./separator_object.ts";
import { put_register } from "./put.ts";
import { new_run, repeat_replace, replace_key } from "./replace.ts";
import { is_register_name, read_register, write_register } from "./registers.ts";
import { selection_through_break, shape_selection, visual_operate } from "./visual.ts";
import type { ReplayEnds, VisualContext } from "./visual.ts";
import type { Change, Done, VimResult, VimState, VimView, Operator, Parse } from "./types.ts";

const MAX_COUNT = 99999;
export const EMPTY_PARSE: Parse = { keys: [], typed: [] };
export const initial_state = (): VimState => ({ mode: "normal", registers: {}, parse: EMPTY_PARSE });

type Where = VimView & { secret: boolean };
// A command that still waits for keys, or the finished command with the parse that led to it.
type Step = { pending: Parse } | { done: Done; parse: Parse };

const OPERATORS: readonly string[] = ["d", "c", "y"];
// Single keys that are an operator and a motion: `x` is `dl`, `D` is `d$`. `S` and `Y` are the doubled `cc` and `yy`.
const OPERATOR_ALIASES: Record<string, { operator: Operator; motion: string }> = {
  x: { operator: "d", motion: "l" },
  X: { operator: "d", motion: "h" },
  D: { operator: "d", motion: "$" },
  C: { operator: "c", motion: "$" },
  s: { operator: "c", motion: "l" },
  S: { operator: "c", motion: "" },
  Y: { operator: "y", motion: "" },
};

export const total_count = (parse: Parse): number | undefined => (parse.operator_count === undefined && parse.count === undefined ? undefined : (parse.operator_count ?? 1) * (parse.count ?? 1));

// The character that `r`, `f` and the like take from a key: a printable key, or the named keys of a space and a line break.
function typed_char(key: string): string | undefined {
  if (key === "<Space>") return " ";
  if (key === "<Enter>") return "\n";
  return Array.from(key).length === 1 ? key : undefined;
}

const finish = (parse: Parse, done: Done): Step => ({ done, parse });
const refuse = (state: VimState, parse: Parse, where: Where): Step => finish(parse, { caret: where.caret, anchor: where.anchor, refused: true, want: state.want });
const cancel = (parse: Parse, where: Where): Step => finish(parse, { caret: where.caret, anchor: where.anchor });

function operator_context(state: VimState, parse: Parse, where: Where): OperatorContext {
  return { text: where.text, registers: state.registers, register: parse.register, secret: where.secret };
}

// The operator of the parse over a span.
const operate = (state: VimState, parse: Parse, where: Where, span: Span, home = span.start): Done => apply_operator(parse.operator!, span, home, operator_context(state, parse, where));

// A motion on its own moves the caret. In visual mode the anchor stays.
function move_caret(state: VimState, found: Reach, where: Where, remembered?: CharFind): Done {
  const caret = clamp_caret(where.text, found.target);
  // A block keeps the column its other end rests on past a short row, while that end stays where it is.
  const anchor = state.want?.anchor?.caret === where.anchor ? state.want.anchor : undefined;
  const col = found.want_col ?? (anchor ? caret - row_start(where.text, caret) : undefined);
  const want = col === undefined ? undefined : { col, caret, ...(found.x !== undefined && { x: found.x, row_col: found.row_col }), ...(found.to_end && { to_end: true }), ...(anchor && { anchor }) };
  return { caret, anchor: state.mode === "normal" ? caret : where.anchor, want, last_find: remembered };
}

function motion_step(state: VimState, parse: Parse, spec: MotionSpec, where: Where, remembered?: CharFind): Step {
  const found = reach(spec, { text: where.text, caret: where.caret, count: total_count(parse), operator: parse.operator, want: state.want, last_search: state.last_search, row_boxes_: where.row_boxes_ });
  if (!found) return refuse(state, parse, where);
  if (found.refused) return finish(parse, { caret: clamp_caret(where.text, found.target), anchor: where.anchor, refused: true });
  // A password box keeps no search, as it keeps no register.
  const searched = where.secret ? undefined : found.search;
  if (!parse.operator) return finish(parse, { ...move_caret(state, found, where, remembered), last_search: searched });
  return finish(parse, { ...operate_to(state, parse, where, where.caret, found), last_find: remembered, last_search: searched, counts_without_edit: found.search !== undefined && parse.operator === "d" });
}

// The operator over the text from `from` to where a motion or a word object reached.
function operate_to(state: VimState, parse: Parse, where: Where, from: number, found: Reach): Done {
  const reached = span_of_reach(where.text, from, found);
  const span = parse.operator === "d" ? whole_rows_for_delete(where.text, reached) : reached;
  return operate(state, parse, where, span, Math.min(from, found.target));
}

// `dd`, `cc`, `yy` and the aliases `S` and `Y`: the caret's row and the rows below it.
function doubled_step(state: VimState, parse: Parse, where: Where): Step {
  const count = total_count(parse) ?? 1;
  const found = count > 1 ? reach({ key: "j" }, { text: where.text, caret: where.caret, count: count - 1, operator: parse.operator, want: undefined }) : { target: where.caret, kind: "linewise" as const };
  if (!found) return finish(parse, { caret: where.caret, anchor: where.anchor, refused: true });
  const span = span_of_reach(where.text, where.caret, found);
  return finish(parse, operate(state, parse, where, span, where.caret));
}

// A quote or bracket object. An operator takes the exclusive span, which stays empty for an empty pair, so `ci(` on `()` inserts between them.
function pair_step(state: VimState, parse: Parse, key: string, scope: "inner" | "around", where: Where): Step {
  const visual = state.mode !== "normal";
  const picked = pair_pick(where.text, where.caret, visual ? where.anchor : undefined, PAIR_OBJECTS[key]!, scope === "around", total_count(parse) ?? 1);
  if (!picked) return refuse(state, parse, where);
  if (picked.kind === "selection") return finish(parse, { mode: "visual", caret: picked.caret, anchor: picked.anchor, want: picked.through_break ? { col: Infinity, caret: picked.caret } : undefined });
  return operate_on_pair(state, parse, where, picked.start, picked.end);
}

// The operator over the exclusive span [start, end) of an object. An empty span stays empty, so `ci(` on `()` inserts between them.
function operate_on_pair(state: VimState, parse: Parse, where: Where, start: number, end: number): Step {
  const span = span_of_reach(where.text, start, { target: end, kind: "exclusive" });
  // An empty pair still counts for `.`, and a yank of it empties the register, as in vim.
  if (span.start === span.end) {
    const yanked = parse.operator === "y" && !where.secret ? write_register(state.registers, parse.register, { text: "", linewise: false }, "yank") : undefined;
    if (yanked) return finish(parse, { caret: clamp_caret(where.text, span.start), registers: yanked.registers, wrote: yanked.wrote });
    if (parse.operator === "d") return finish(parse, { caret: clamp_caret(where.text, span.start), repeatable: true, counts_without_edit: true });
  }
  return finish(parse, operate(state, parse, where, span));
}

// `i/`, `a.` and the other separator objects, on the caret's row. A typed count refuses, and a grown selection is replaced by the object around the caret.
function separator_step(state: VimState, parse: Parse, key: string, scope: "inner" | "around", where: Where): Step {
  const picked = total_count(parse) === undefined ? separator_pick(where.text, where.caret, key, scope === "around") : undefined;
  // An empty `i` between adjacent separators takes `d` and `c` only, as targets.vim does. A yank and a selection refuse.
  const refused = !picked || (picked.start === picked.end && (state.mode !== "normal" || parse.operator === "y"));
  if (refused) return refuse(state, parse, where);
  if (state.mode !== "normal") return finish(parse, { mode: "visual", caret: base_start(where.text, picked.end - 1), anchor: picked.start });
  return operate_on_pair(state, parse, where, picked.start, picked.end);
}

// `ip` and `ap` take whole rows. In visual mode they switch to linewise selection, as in vim.
function paragraph_step(state: VimState, parse: Parse, scope: "inner" | "around", where: Where): Step {
  const visual = state.mode !== "normal";
  const picked = paragraph_pick(where.text, where.caret, visual ? where.anchor : undefined, state.mode === "visual_line", scope === "around", total_count(parse) ?? 1);
  if (!picked) return finish(parse, { caret: where.caret, anchor: where.anchor, refused: true });
  if (visual) return finish(parse, { mode: picked.linewise ? "visual_line" : "visual", caret: picked.caret, anchor: picked.anchor, refused: picked.refused });
  const span = span_of_reach(where.text, picked.anchor, { target: picked.caret, kind: "linewise" });
  return finish(parse, operate(state, parse, where, span));
}

// `I` goes after the blanks of a row that holds only blanks, where `^` stops on the last one.
function insert_column(text: string, caret: number): number {
  const at = first_non_blank_in_row(text, caret);
  return text[at] === " " || text[at] === "\t" ? at + 1 : at;
}

function object_step(state: VimState, parse: Parse, key: string, scope: "inner" | "around", where: Where): Step {
  if (key in PAIR_OBJECTS) return pair_step(state, parse, key, scope, where);
  if (key === "p") return paragraph_step(state, parse, scope, where);
  if (key.length === 1 && SEPARATORS.includes(key)) return separator_step(state, parse, key, scope, where);
  if (key !== "w" && key !== "W" && key !== "s") return cancel(parse, where);
  const visual = state.mode !== "normal";
  const count = total_count(parse) ?? 1;
  // Words follow vim's walk under an operator and on a fresh selection. A grown selection still goes through `select_object` below.
  if (key !== "s" && (!visual || where.anchor === where.caret)) {
    const word = current_word(where.text, where.caret, count, scope === "around", key === "W", visual);
    if (visual) {
      // vim's cursor can stop on a row's end, past its last character. The selection keeps it as the last character plus the line break, as after `$`.
      const on_row_end = word.end > row_start(where.text, word.end) && (word.end >= where.text.length || where.text[word.end] === "\n");
      const caret = on_row_end ? base_start(where.text, word.end - 1) : word.end;
      // vim turns `V` into `v` only when the walk succeeds, and keeps the selection a failed walk made.
      return finish(parse, { mode: word.failed ? state.mode : "visual", caret, anchor: word.start, want: on_row_end ? { col: Infinity, caret } : undefined, refused: word.failed });
    }
    // A failed count changes nothing, but the caret goes where vim's walk stopped.
    if (word.failed) return finish(parse, { caret: clamp_caret(where.text, word.end), refused: true });
    return finish(parse, operate_to(state, parse, where, word.start, { target: word.end, kind: word.inclusive ? "inclusive" : "exclusive" }));
  }
  if (where.caret >= where.text.length) return refuse(state, parse, where);
  // The object code goes by UTF-16 units, so an emoji is named by its last unit going in and by its first coming out.
  const last_unit = (index: number) => after_char(where.text, index) - 1;
  const cursor = visual ? { anchor: last_unit(where.anchor), caret: last_unit(where.caret) } : { anchor: where.caret, caret: where.caret };
  const text = key === "W" ? big_word_text(where.text) : where.text;
  const picked = select_object(text, cursor, { object: key === "s" ? "sentence" : "word", scope: scope === "inner" ? "inner" : "around" }, count);
  if (!picked) return refuse(state, parse, where);
  if (visual) return finish(parse, { caret: base_start(where.text, picked.caret), anchor: base_start(where.text, picked.anchor) });
  const span: Span = { start: Math.min(picked.anchor, picked.caret), end: Math.max(picked.anchor, picked.caret) + 1, linewise: false };
  return finish(parse, operate(state, parse, where, span));
}

// The key that follows `g`, `f`, `t`, `F`, `T`, `r`, `"` or `i` and `a` of a text object.
function wait_step(state: VimState, parse: Parse, key: string, where: Where): Step {
  const waiting = parse.wait!;
  const next: Parse = { ...parse, wait: undefined };
  if (waiting === "register") return is_register_name(key) ? { pending: { ...next, register: key } } : cancel(next, where);
  const keyed: Parse = { ...next, keys: [...next.keys, key] };
  if (waiting === "g") return ["g", "e", "E", "j", "k", "0", "^", "$"].includes(key) ? motion_step(state, keyed, { key: `g${key}` }, where) : cancel(keyed, where);
  if (waiting === "inner" || waiting === "around") return object_step(state, keyed, key, waiting, where);
  const char = typed_char(key);
  if (char === undefined) return cancel(keyed, where);
  if (waiting === "r") return state.mode === "normal" ? finish(keyed, replace_chars(where.text, where.caret, total_count(keyed) ?? 1, char)) : finish(keyed, visual_operate("r", { ...visual_context(state, parse, where), char }));
  const find: CharFind = { char, direction: waiting === "f" || waiting === "t" ? "forward" : "back", till: waiting === "t" || waiting === "T" };
  return motion_step(state, keyed, { find, again: false }, where, find);
}

function escape_step(state: VimState, parse: Parse, where: Where): Step {
  if (parse.typed.length > 1) return cancel(EMPTY_PARSE, where);
  if (state.mode !== "normal") return finish(parse, { mode: "normal", caret: where.caret, anchor: where.caret });
  return finish(parse, { caret: where.caret, leave: true });
}

function visual_context(state: VimState, parse: Parse, where: Where): VisualContext {
  const ends = { anchor: where.anchor, caret: where.caret };
  return { ...operator_context(state, parse, where), mode: state.mode, ends, want: state.want, block: where.block, indent: where.indent, writable_: where.writable_, puts_payload_: where.puts_payload_, count: total_count(parse) ?? 1, break_at: selection_through_break(state, ends) };
}

function visual_step(state: VimState, parse: Parse, key: string, where: Where): Step | undefined {
  const same = (mode: "visual" | "visual_line" | "visual_block"): Done => (state.mode === mode ? { mode: "normal", caret: where.caret, anchor: where.caret } : { mode, caret: where.caret, anchor: where.anchor });
  if (key === "v") return finish(parse, same("visual"));
  if (key === "V") return finish(parse, same("visual_line"));
  if (key === "<C-v>") return where.block ? finish(parse, same("visual_block")) : cancel(parse, where);
  if (key === "o") return finish(parse, { caret: where.anchor, anchor: where.caret, want: state.want });
  if (key === "r") return { pending: { ...parse, keys: [...parse.keys, key], wait: "r" } };
  const action = { d: "d", x: "d", c: "c", s: "c", y: "y", "~": "~", u: "u", U: "U", p: "p", P: "P", J: "J", ...(where.block && { "<": "<", ">": ">" }), ...(state.mode === "visual_block" && { I: "I", A: "A", O: "O" }) }[key];
  if (!action) return undefined;
  return finish({ ...parse, keys: [...parse.keys, key] }, visual_operate(action, visual_context(state, parse, where)));
}

function normal_step(state: VimState, parse: Parse, key: string, where: Where): Step {
  const { text, caret } = where;
  const keyed: Parse = { ...parse, keys: [...parse.keys, key] };
  const count = total_count(keyed) ?? 1;
  const alias = OPERATOR_ALIASES[key];
  if (alias) {
    const aliased: Parse = { ...keyed, operator: alias.operator, operator_count: keyed.count, count: undefined };
    return alias.motion === "" ? doubled_step(state, aliased, where) : motion_step(state, aliased, { key: alias.motion }, where);
  }
  const register = () => (where.secret ? undefined : read_register(state.registers, parse.register, where.writable_));
  switch (key) {
    case "r":
      return { pending: { ...keyed, wait: "r" } };
    case "R":
      return finish(keyed, { caret, mode: "replace", replace: new_run(text, caret, count) });
    case "J":
      return finish(keyed, join_rows(text, caret, total_count(keyed)));
    case "~":
      return finish(keyed, toggle_case(text, caret, count));
    case "p":
    case "P": {
      const reg = register();
      return finish(keyed, !reg ? { caret, refused: true } : reg.block !== undefined && where.block ? where.block.put_(text, caret, reg, count, key === "P") : put_register(text, caret, reg, count, key === "P"));
    }
    case "o":
    case "O":
      return finish(keyed, { ...open_row(text, caret, key === "O"), insert_count: count });
    case "i":
      return finish(keyed, { caret, insert: true, insert_count: count, repeatable: true });
    case "a":
      return finish(keyed, { caret: caret < text.length && text[caret] !== "\n" ? after_char(text, caret) : caret, insert: true, insert_count: count, repeatable: true });
    case "I":
      return finish(keyed, { caret: insert_column(text, caret), insert: true, insert_count: count, repeatable: true });
    case "A":
      return finish(keyed, { caret: row_end(text, caret), insert: true, insert_count: count, repeatable: true });
    case "u":
      return finish(parse, { caret, request: { kind: "undo", count } });
    case "<C-r>":
      return finish(parse, { caret, request: { kind: "redo", count } });
    case "v":
      return finish(parse, { mode: "visual", caret, anchor: caret });
    case "V":
      return finish(parse, { mode: "visual_line", caret, anchor: caret });
    case "<C-v>":
      return where.block ? finish(parse, { mode: "visual_block", caret, anchor: caret }) : cancel(parse, where);
    default:
      return cancel(EMPTY_PARSE, where);
  }
}

// `j` and `k` go by screen rows where the host asks for it. A typed count and an operator mean lines of the text, and so do the selections of `V` and Ctrl-V, which are made of them.
const goes_by_rows = (state: VimState, parse: Parse, key: string, where: Where): boolean =>
  !!where.wrapped_rows_ && (key === "j" || key === "k") && !parse.operator && total_count(parse) === undefined && (state.mode === "normal" || state.mode === "visual");

function dispatch(state: VimState, key: string, where: Where): Step {
  const parse = state.parse;
  const visual = state.mode !== "normal";
  if (key === "<Escape>" || key === "<C-[>") return escape_step(state, parse, where);
  if (parse.wait) return wait_step(state, parse, key, where);
  if (/^[1-9]$/.test(key) || (key === "0" && parse.count !== undefined)) return { pending: { ...parse, count: Math.min((parse.count ?? 0) * 10 + Number(key), MAX_COUNT) } };
  if (key === '"') return { pending: { ...parse, wait: "register" } };
  const keyed: Parse = { ...parse, keys: [...parse.keys, key] };
  if (!parse.operator && visual) {
    const step = visual_step(state, parse, key, where);
    if (step) return step;
  }
  if (!visual && OPERATORS.includes(key)) {
    if (!parse.operator) return { pending: { ...keyed, operator: key as Operator, operator_count: parse.count, count: undefined } };
    return key === parse.operator ? doubled_step(state, keyed, where) : cancel(EMPTY_PARSE, where);
  }
  if (key === "g") return { pending: { ...keyed, wait: "g" } };
  if (key === "f" || key === "t" || key === "F" || key === "T") return { pending: { ...keyed, wait: key } };
  if (key === ";" || key === ",") {
    if (!state.last_find) return cancel(EMPTY_PARSE, where);
    return motion_step(state, keyed, { find: repeated_find(state.last_find, key === ","), again: true }, where);
  }
  if ((key === "i" || key === "a") && (parse.operator || visual)) return { pending: { ...keyed, wait: key === "i" ? "inner" : "around" } };
  // After `$` the caret stands on the line break, which the selection shows one cell past the last character. The first `h` steps onto the character.
  if (visual && key === "h" && selection_through_break(state, { anchor: where.anchor, caret: where.caret }) === where.caret) {
    const left = (total_count(keyed) ?? 1) - 1;
    return left === 0 ? finish(keyed, { caret: where.caret, anchor: where.anchor }) : motion_step(state, { ...keyed, count: left }, { key }, where);
  }
  if (MOTION_KEYS.has(key)) return motion_step(state, keyed, { key: goes_by_rows(state, keyed, key, where) ? `g${key}` : key }, where);
  if (parse.operator || visual) return cancel(EMPTY_PARSE, where);
  return normal_step(state, parse, key, where);
}

export function vim_key(state: VimState, key: string, view: VimView): VimResult {
  if (state.mode === "replace") return replace_key(state, key, view, typed_char(key));
  if (key === "." && state.mode === "normal" && !state.parse.wait && !state.parse.operator) return repeat_last(state, view, state.parse.count);
  const caret = clamp_caret(view.text, view.caret);
  const where: Where = { ...view, caret, anchor: state.mode === "normal" ? caret : clamp_caret(view.text, view.anchor), secret: view.secret === true };
  const typed_state: VimState = { ...state, parse: { ...state.parse, typed: [...state.parse.typed, key] } };
  const step = dispatch(typed_state, key, where);
  if ("pending" in step) return { state: { ...state, parse: step.pending }, caret: where.caret, anchor: where.anchor, wrote: [], status: step.pending.typed.join("") };
  const { done, parse } = step;
  const edit = net_edit(view.text, done.edit);
  const mode = done.mode ?? state.mode;
  const change: Change | undefined = done.repeatable && (edit || done.insert || done.counts_without_edit) ? { register: parse.register, count: total_count(parse), keys: parse.keys, visual: done.visual } : undefined;
  const next: VimState = {
    mode,
    registers: done.registers ?? state.registers,
    parse: EMPTY_PARSE,
    last_find: done.last_find ?? state.last_find,
    last_search: done.last_search ?? state.last_search,
    last_change: change ?? state.last_change,
    want: done.want,
    replace: done.replace,
  };
  return {
    state: next,
    edit,
    caret: done.caret,
    anchor: mode === "normal" || done.insert ? done.caret : (done.anchor ?? done.caret),
    insert: done.insert ? { count: done.insert_count ?? 1, fill: done.fill } : undefined,
    request: done.request,
    leave: done.leave,
    refused: done.refused,
    wrote: done.wrote ?? [],
    took_: done.took_,
    put_: done.put_,
    status: "",
  };
}

// `.`: run the last change again from the caret, with its own count unless `count` is given. A visual change first selects the same amount of text.
export function repeat_last(state: VimState, view: VimView, count?: number): VimResult {
  const change = state.last_change;
  const idle: VimState = { ...state, mode: "normal", parse: EMPTY_PARSE };
  const caret = clamp_caret(view.text, view.caret);
  if (!change) return { state: idle, caret, anchor: caret, refused: true, wrote: [], status: "" };
  if (change.typed !== undefined) return repeat_replace(idle, change, view, caret, count);
  if (change.visual?.block && !view.block) return { state: idle, caret, anchor: caret, refused: true, wrote: [], status: "" };
  const ends: ReplayEnds = change.visual ? (change.visual.block ? view.block!.shape_ : shape_selection)(view.text, caret, change.visual) : { anchor: caret, caret };
  const replayed = count ?? change.count;
  const keys = [...(change.register ? ['"', change.register] : []), ...(replayed === undefined ? [] : String(replayed).split("")), ...change.keys];
  let current: VimState = change.visual ? { ...idle, mode: change.visual.block ? "visual_block" : change.visual.linewise ? "visual_line" : "visual" } : idle;
  current = { ...current, want: ends.want ?? (change.visual?.through_break ? { col: Infinity, caret: ends.caret } : undefined) };
  let result: VimResult | undefined;
  for (const key of keys) {
    result = vim_key(current, key, { ...view, caret: ends.caret, anchor: ends.anchor });
    current = result.state;
  }
  return result!;
}
