// Where a motion takes the caret, over the field's logical lines (a line is the text between two line breaks, however the page wraps it).
// The motions over screen rows are in `screen_rows.ts`.
// Word, word end, character and find steps come from text_motion.ts. This file adds what a field needs on top: the count, the column that `j` and `k` keep, `$`, `gg` and `G`, and the way a motion behaves under an operator.

import { after_base, char_class, base_start, find_char_hit, move_once } from "../text_motion.ts";
import type { CharFind, TextMotion } from "../text_motion.ts";
import { advance_in_row, after_char, first_non_blank_in_row, row_count, row_end, row_last, row_of, row_start, start_of_row } from "./lines.ts";
import { slashes_before, starts_paragraph } from "./pair_object.ts";
import { screen_goal, screen_row_reach } from "./screen_rows.ts";
import type { BoxOf, RowKey } from "./screen_rows.ts";
import type { LastSearch, VimState, Operator } from "./types.ts";

export type MotionKind = "exclusive" | "inclusive" | "linewise";
export type MotionSpec = { key: string } | { find: CharFind; again: boolean };
export type MotionContext = { text: string; caret: number; count: number | undefined; operator: Operator | undefined; want: VimState["want"]; last_search?: LastSearch | undefined; row_boxes_?: (() => BoxOf | undefined) | undefined };
// `whole` marks a range that already follows an operator's special case, so the exclusive-to-linewise rule skips it. `search` is the search that the motion set.
export type Reach = { target: number; kind: MotionKind; want_col?: number; x?: number; row_col?: number | undefined; to_end?: boolean; whole?: boolean; search?: LastSearch; refused?: boolean };

export const MOTION_KEYS: ReadonlySet<string> = new Set(["h", "l", "j", "k", "w", "b", "e", "W", "B", "E", "0", "^", "$", "G", "ge", "gE", "gg", "%", "{", "}", "*", "#", "n", "N"]);

const WORDS: Record<string, { motion: TextMotion; kind: MotionKind }> = {
  w: { motion: { unit: "word", direction: "forward", big: false }, kind: "exclusive" },
  W: { motion: { unit: "word", direction: "forward", big: true }, kind: "exclusive" },
  b: { motion: { unit: "word", direction: "back", big: false }, kind: "exclusive" },
  B: { motion: { unit: "word", direction: "back", big: true }, kind: "exclusive" },
  e: { motion: { unit: "word_end", direction: "forward", big: false }, kind: "inclusive" },
  E: { motion: { unit: "word_end", direction: "forward", big: true }, kind: "inclusive" },
  ge: { motion: { unit: "word_end", direction: "back", big: false }, kind: "inclusive" },
  gE: { motion: { unit: "word_end", direction: "back", big: true }, kind: "inclusive" },
};

// Steps of one motion, never against its direction and stopping where it stops.
// `h` and `l` by whole characters, within the row. `move_once` steps by UTF-16 unit and would stop inside an emoji.
function walk_chars(text: string, from: number, count: number, forward: boolean): number {
  let at = from;
  for (let step = 0; step < count; step++) {
    const next = forward ? advance_in_row(text, at, 1) : at > row_start(text, at) ? base_start(text, at - 1) : at;
    if (next === at || (forward && next >= row_end(text, at))) break;
    at = next;
  }
  return at;
}

function walk(text: string, from: number, motion: TextMotion, count: number): number {
  let at = from;
  for (let step = 0; step < count; step++) {
    const next = move_once(text, at, motion);
    const moved = motion.direction === "forward" ? Math.max(next, at) : Math.min(next, at);
    if (moved === at) break;
    at = moved;
  }
  return at;
}

// Under an operator, a `ge` step that starts on the first character fails and refuses the whole command, with the caret on the partial target. A step that runs into the start while scanning succeeds and ends the walk. A break prepended to the text shows that: only then does the step stop on that empty row.
function walk_back_end(text: string, from: number, motion: TextMotion, count: number): Reach {
  const broken = "\n" + text;
  let at = from;
  for (let step = 0; step < count; step++) {
    if (at === 0) return { target: at, kind: "inclusive", refused: true };
    const hit_start = move_once(broken, at + 1, motion) === 0;
    at = move_once(text, at, motion);
    if (hit_start) break;
  }
  return { target: at, kind: "inclusive" };
}

// A forward word step that finds no further word in a text that ends with a line break goes on to the empty last row, as vim does. `text_motion` stops on the last character instead, because a caret field has no index at `text.length`.
function walk_to_last_row(text: string, from: number, motion: TextMotion, count: number): number {
  if (motion.direction !== "forward" || !text.endsWith("\n")) return walk(text, from, motion, count);
  let at = from;
  for (let step = 0; step < count && at < text.length; step++) {
    const next = move_once(text, at, motion);
    // A word end never rests on an empty row, so reaching the last break means no word was left.
    const ran_out = next === text.length - 1 && (motion.unit === "word_end" || (next > 0 && text[next - 1] !== "\n"));
    at = next <= at || ran_out ? text.length : next;
  }
  return at;
}

// `w` found no further word: the text ends first. `text_motion` then stops on the last character, which an operator must also take. Blanks alone on a later row are not part of the word, so the row limit decides there.
function ran_off_the_end(text: string, from: number, next: number, big: boolean): boolean {
  if (next === from) return true;
  if (after_char(text, next) !== text.length) return false;
  const own = char_class(text, next, big);
  if (own === 0 && row_of(text, next) > row_of(text, from)) return false;
  return own === 0 || (own > 0 && char_class(text, next - 1, big) === own);
}

// `dw` and `cw` on a blank. The text up to the next word, but never across a line break after the last word: a count of words ends at the end of that word's line.
function word_under_operator(c: MotionContext, motion: TextMotion): Reach {
  let from = c.caret;
  let at = c.caret;
  for (let step = 0; step < (c.count ?? 1); step++) {
    const next = move_once(c.text, at, motion);
    if (ran_off_the_end(c.text, at, next, motion.big)) return { target: c.text.length, kind: "exclusive", whole: !c.text.endsWith("\n") };
    from = at;
    at = next;
  }
  if (row_of(c.text, at) <= row_of(c.text, from)) return { target: at, kind: "exclusive", whole: true };
  // From an empty row the word is the row break itself, so the generic rule for a motion that ends in column 0 decides, and it deletes the row.
  if (row_end(c.text, from) === row_start(c.text, from)) return { target: row_start(c.text, at), kind: "exclusive" };
  return { target: row_end(c.text, from), kind: "exclusive", whole: true };
}

// `cw` on a word acts as `ce`: it stops at the end of the word and keeps the blanks after it. On the last character of a word the first step stays.
function change_word(c: MotionContext, big: boolean): Reach {
  const motion: TextMotion = { unit: "word_end", direction: "forward", big };
  const own = char_class(c.text, c.caret, big);
  const after = after_base(c.text, c.caret);
  const at_word_end = after >= c.text.length || char_class(c.text, after, big) !== own;
  const count = c.count ?? 1;
  const target = walk(c.text, c.caret, motion, at_word_end ? count - 1 : count);
  return { target, kind: "inclusive", whole: true };
}

function vertical(c: MotionContext, delta: number): Reach | undefined {
  const row = row_of(c.text, c.caret);
  const next_row = Math.max(0, Math.min(row_count(c.text) - 1, row + delta));
  if (next_row === row) return undefined;
  const want = c.want?.caret === c.caret ? c.want : undefined;
  const col = want ? (want.to_end ? Infinity : want.col) : c.caret - row_start(c.text, c.caret);
  const start = start_of_row(c.text, next_row);
  const length = row_end(c.text, start) - start;
  // A short line clamps the caret, so the goal of the row motions is kept too, for a `gj` or a `j` by rows after this move. On a line long enough, the caret's own place is the goal. An operator keeps none.
  const clamped = col >= length && !c.operator;
  const box_of = clamped && want?.x === undefined ? c.row_boxes_?.() : undefined;
  const goal = box_of ? screen_goal(c.text, c.caret, box_of) : clamped && want?.x !== undefined ? { x: want.x, row_col: want.row_col } : undefined;
  return { target: length === 0 ? start : start + Math.min(col, length - 1), kind: "linewise", want_col: col, ...goal };
}

// A till find stops next to its match. A stop that lands inside an emoji, before a match or after a two-unit target, moves to the whole character, and a repeat compares those aligned stops. `text_motion.ts` compares the raw ones.
function till_by_character(line: string, from: number, find: CharFind, count: number, again: boolean): number | undefined {
  const forward = find.direction === "forward";
  let remaining = count;
  let match = forward ? line.indexOf(find.char, from + 1) : from > 0 ? line.lastIndexOf(find.char, from - 1) : -1;
  while (match >= 0) {
    const stop = forward ? base_start(line, match - 1) : after_char(line, match);
    if (!(again && stop === from) && --remaining === 0) return stop;
    match = forward ? line.indexOf(find.char, match + 1) : match > 0 ? line.lastIndexOf(find.char, match - 1) : -1;
  }
  return undefined;
}

const HALF_OF_A_PAIR = /[\ud800-\udfff]/;

function find_on_row(c: MotionContext, find: CharFind, again: boolean): Reach | undefined {
  const start = row_start(c.text, c.caret);
  const line = c.text.slice(start, row_end(c.text, c.caret));
  if (find.till && (find.char.length > 1 || HALF_OF_A_PAIR.test(line))) {
    const stop = till_by_character(line, c.caret - start, find, c.count ?? 1, again);
    return stop === undefined ? undefined : { target: start + stop, kind: find.direction === "forward" ? "inclusive" : "exclusive" };
  }
  const hit = find_char_hit(line, c.caret - start, find, c.count ?? 1, again);
  if (!hit) return undefined;
  return { target: start + hit.caret, kind: find.direction === "forward" ? "inclusive" : "exclusive" };
}

const BRACKETS = "()[]{}";

// Vim's findmatchlimit for the bracket at `from`: nesting, a bracket after an odd run of backslashes only matches another such bracket, brackets between quotes are skipped on a line with an even number of `"`, and so are `'x'` and `'\x'`.
function matching_bracket(text: string, from: number): number | undefined {
  const index = BRACKETS.indexOf(text[from]!);
  const forward = index % 2 === 0;
  const found = BRACKETS[index ^ 1];
  const escaped = slashes_before(text, from) % 2;
  let depth = 0;
  let in_quote = false;
  let quotes_count: boolean | undefined;
  let at = from;
  // The bounds of the row hold until the scan crosses a line break, so a long single row costs one pass.
  let start = row_start(text, at);
  let end = row_end(text, at);
  for (;;) {
    if (forward ? at >= end : at <= start) {
      if (forward ? end >= text.length : at === 0) return undefined;
      at += forward ? 1 : -1;
      quotes_count = undefined;
      start = row_start(text, at);
      end = row_end(text, at);
    } else at += forward ? 1 : -1;
    const unit = (i: number) => (i >= start && i < end ? text[i]! : "");
    if (quotes_count === undefined) {
      let quotes = 0;
      for (let i = start; i < end; i++) {
        if (text[i] === '"' && (i === start || text[i - 1] !== "'" || unit(i + 1) !== "'")) quotes++;
        if (text[i] === "\\" && i + 1 < end) i++;
      }
      quotes_count = quotes % 2 === 0;
    }
    const c = unit(at);
    if (c === "") {
      if (at === start || text[at - 1] !== "\\") in_quote = false;
    } else if (c === '"') {
      if (quotes_count && slashes_before(text, at) % 2 === 0) in_quote = !in_quote;
    } else if (c === "'") {
      const skip = forward ? (unit(at + 1) === "\\" && unit(at + 2) && unit(at + 3) === "'" ? 3 : unit(at + 1) && unit(at + 2) === "'" ? 2 : 0) : at - start > 1 ? (unit(at - 2) === "'" ? 2 : unit(at - 2) === "\\" && at - start > 2 && unit(at - 3) === "'" ? 3 : 0) : 0;
      if (skip) at += forward ? skip : -skip;
    } else if (!in_quote && (c === text[from] || c === found) && slashes_before(text, at) % 2 === escaped) {
      if (c === found && depth === 0) return at;
      depth += c === found ? -1 : 1;
    }
  }
}

// `%`: the first bracket at or after the caret on its line, and its match. A count is a percentage of the text, as in vim.
function pair_match(c: MotionContext): Reach | undefined {
  const { text, caret, count } = c;
  if (count !== undefined) {
    if (count > 100) return undefined;
    const row = Math.max(0, Math.floor((count * row_count(text) + 99) / 100) - 1);
    return { target: first_non_blank_in_row(text, start_of_row(text, row)), kind: "linewise" };
  }
  const end = row_end(text, caret);
  let from = caret;
  while (from < end && !BRACKETS.includes(text[from]!)) from++;
  const target = from < end ? matching_bracket(text, from) : undefined;
  return target === undefined ? undefined : { target, kind: "inclusive" };
}

// `}` and `{`, as vim's findpar: the next empty row (or form feed or nroff macro row) after a row that held text. Running out of rows fails, unless this is the last count. A `}` that ends the text rests on its last character and includes it.
function paragraph_edge(c: MotionContext, forward: boolean): Reach | undefined {
  const rows = c.text.split("\n");
  const step = forward ? 1 : -1;
  let row = row_of(c.text, c.caret);
  for (let left = c.count ?? 1; left > 0; left--) {
    let seen_text = false;
    for (let first = true; ; first = false) {
      seen_text ||= rows[row] !== "";
      if (!first && seen_text && (rows[row] === "" || starts_paragraph(rows[row]!))) break;
      if (rows[row + step] === undefined) {
        if (left > 1) return undefined;
        break;
      }
      row += step;
    }
  }
  const start = start_of_row(c.text, row);
  if (forward && row === rows.length - 1 && rows[row] !== "") return { target: base_start(c.text, row_end(c.text, start) - 1), kind: "inclusive" };
  return { target: start, kind: "exclusive" };
}

// The class of a character for `*` and `\<` `\>`: the shared word classes of `w`, with the ends of the text as blanks.
function search_class(text: string, at: number): number {
  return at < 0 || at >= text.length ? 0 : char_class(text, at, false);
}

// What `*` searches for, as vim's find_ident_under_cursor: the run of one class at or after the caret on its row that is a word, else the run of punctuation under or after it. Only a word is searched whole.
function word_under(text: string, caret: number): (LastSearch & { start: number }) | undefined {
  const first = row_start(text, caret);
  const end = row_end(text, caret);
  for (const whole of [true, false]) {
    let at = caret;
    while (at < end && (whole ? [-1, 0, 2].includes(search_class(text, at)) : search_class(text, at) === 0)) at = after_char(text, at);
    if (at >= end) continue;
    const own = search_class(text, at);
    let start = at;
    while (start > first && search_class(text, base_start(text, start - 1)) === own) start = base_start(text, start - 1);
    let stop = at;
    while (stop < end && (whole ? search_class(text, stop) === own : search_class(text, stop) !== 0)) stop = after_char(text, stop);
    return { start, needle: text.slice(start, stop), whole, forward: true };
  }
  return undefined;
}

// The starts of the matches in text order. A match never overlaps the one before it, as in vim with its default `cpo`.
function search_starts(text: string, { needle, whole }: LastSearch): number[] {
  const own = search_class(needle, 0);
  const starts: number[] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    if (whole && (search_class(text, at > 0 ? base_start(text, at - 1) : -1) === own || search_class(text, at + needle.length) === own)) continue;
    starts.push(at);
    at += needle.length - 1;
  }
  return starts;
}

// The `count`th match from `from` in the direction, around the end of the text as vim does with `wrapscan`. A match at `from` counts only after a full lap.
function search_reach(c: MotionContext, search: LastSearch, from: number, forward: boolean): Reach | undefined {
  const starts = search_starts(c.text, search);
  if (!starts.length) return undefined;
  const total = starts.length;
  // The index of the first match that satisfies `past`, or `total` when none does.
  const first_at = (past: (start: number) => boolean) => (starts.findIndex(past) + total + 1) % (total + 1);
  const index = forward ? first_at((start) => start > from) + (c.count ?? 1) - 1 : first_at((start) => start >= from) - (c.count ?? 1);
  return { target: starts[((index % total) + total) % total]!, kind: "exclusive", search };
}

// A row motion in a box with no rows to read moves as its motion over the lines of the text.
const LINE_KEYS: Record<RowKey, string> = { gj: "j", gk: "k", g0: "0", "g^": "^", "g$": "$" };

function by_rows(key: RowKey, c: MotionContext): Reach | undefined {
  const box_of = c.row_boxes_?.();
  const found = box_of && screen_row_reach(key, c, box_of);
  if (found) return found === "edge" ? undefined : found;
  const line = reach({ key: LINE_KEYS[key] }, c);
  return line && line.kind === "linewise" ? { ...line, kind: "exclusive" } : line;
}

// Undefined when the motion has nowhere to go.
export function reach(spec: MotionSpec, c: MotionContext): Reach | undefined {
  if ("find" in spec) return find_on_row(c, spec.find, spec.again);
  const count = c.count ?? 1;
  const { text, caret } = c;
  switch (spec.key) {
    case "h": {
      const target = walk_chars(text, caret, count, false);
      // `yh` at the start of a row still yanks, an empty text, as vim does.
      return target === caret && c.operator !== "y" ? undefined : { target, kind: "exclusive" };
    }
    case "l": {
      // Under an operator `l` may take the last character of the line, which a plain `l` never rests on.
      if (c.operator) return { target: advance_in_row(text, caret, count), kind: "exclusive" };
      const target = walk_chars(text, caret, count, true);
      return target === caret ? undefined : { target, kind: "exclusive" };
    }
    case "gj":
    case "gk":
    case "g0":
    case "g^":
    case "g$":
      return by_rows(spec.key, c);
    case "j":
      return vertical(c, count);
    case "k":
      return vertical(c, -count);
    case "0":
      return { target: row_start(text, caret), kind: "exclusive" };
    case "^":
      return { target: first_non_blank_in_row(text, caret), kind: "exclusive" };
    case "$": {
      const row = Math.min(row_of(text, caret) + count - 1, row_count(text) - 1);
      return { target: row_last(text, start_of_row(text, row)), kind: "inclusive", want_col: Infinity };
    }
    case "%":
      return pair_match(c);
    case "{":
    case "}":
      return paragraph_edge(c, spec.key === "}");
    case "*":
    case "#": {
      const word = word_under(text, caret);
      if (!word) return undefined;
      const search = { needle: word.needle, whole: word.whole, forward: spec.key === "*" };
      return search_reach(c, search, word.start, search.forward);
    }
    case "n":
    case "N":
      return c.last_search && search_reach(c, c.last_search, caret, (spec.key === "n") === c.last_search.forward);
    case "gg":
    case "G": {
      const rows = row_count(text);
      const row = c.count === undefined ? (spec.key === "gg" ? 0 : rows - 1) : Math.min(c.count, rows) - 1;
      return { target: first_non_blank_in_row(text, start_of_row(text, row)), kind: "linewise" };
    }
  }
  const word = WORDS[spec.key];
  if (!word) return undefined;
  if (c.operator === "c" && (spec.key === "w" || spec.key === "W") && caret < text.length && char_class(text, caret, word.motion.big) > 0) return change_word(c, word.motion.big);
  if (c.operator && (spec.key === "w" || spec.key === "W")) return word_under_operator(c, word.motion);
  if (c.operator && word.motion.unit === "word_end" && word.motion.direction === "back" && count > 1) return walk_back_end(text, caret, word.motion, count);
  const target = (c.operator && word.motion.unit !== "word_end" ? walk : walk_to_last_row)(text, caret, word.motion, count);
  // An operator on the last character of the text still takes it: `de` there deletes the character.
  if (target === caret) return c.operator && word.motion.unit === "word_end" && word.motion.direction === "forward" ? { target, kind: word.kind } : undefined;
  return { target, kind: word.kind };
}
