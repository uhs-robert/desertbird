// Vim motions over plain text. A position is the index of the character under the caret. Lines end at "\n".
// The caret never rests on a "\n" except on an empty line, where that "\n" is the line itself.
// Motions along the screen line (j k 0 ^ $) are not here: where text wraps is the browser's to say.

type TextUnit = "char" | "word" | "word_end" | "start" | "end";
type ScreenUnit = "line" | "line_start" | "line_first" | "line_end";
export type MotionUnit = TextUnit | ScreenUnit;
export type Direction = "forward" | "back";
// Two engines: the text motions here, and the screen line motions of screen_line.ts, which only layout can answer. `big` means nothing to the screen line ones.
export type TextMotion = { unit: TextUnit; direction: Direction; big: boolean };
export type ScreenMotion = { unit: ScreenUnit; direction: Direction };

// The word classes of vim 9.2, from the `classes[]` table of `utf_class` in its mbyte.c, which `w`, `e`, `b` and the word objects use. Above Latin-1 every character is a word character unless a run here says otherwise. Emoji win over these runs.
// Each run is two base 36 numbers, the gap after the end of the run before (the first run counts from 0) and the run's length less one times 16 plus its class. The classes are 0 blank, 2 punctuation and 4 and up one script each. The readable list is in test/caret_motion.test.ts, which pins every edge.
const CLASS_RUNS: [number, number, number][] = [];
const run_numbers = "ou 2 9 2 cz 2a 16 2 1h 2 2 2 3 2 1c i o 2 f 2 4 2 23 1e 2v 2 18 5u gn i b 2 w4 2 2j 2 b i 4p 6a 14 1e 20 2 5h 2a 4s 2 h2 36 lh i 19 i 27 y 20 i 4e 3m 10 4i 1ky 182 1 6s 1 91 c naq 1 35i 1 1vm 1s 1e x i sj 1ki aq du w 16f 1 16g e9 9khl 2dd 3tx6 6l9 6bd fz i 6p qa 45 6q b 2q r 2a r 4i 157f 7aq c1 cmq 4qp vle 16p eneh x 1i49 cm9 6pl".split(" ").map((number) => parseInt(number, 36));
for (let at = 0, last = 0; at < run_numbers.length; at += 2) {
  const first = last + run_numbers[at]!;
  last = first + (run_numbers[at + 1]! >> 4);
  CLASS_RUNS.push([first, last, run_numbers[at + 1]! & 15]);
}

// Positions are UTF-16 indexes, but an emoji takes two of them. Every step goes by whole characters, so no edit leaves half of one.
export const char_width = (text: string, index: number) => (text.codePointAt(index)! > 0xffff ? 2 : 1);
// Where the character that holds `index` starts.
const char_start = (text: string, index: number) => (index > 0 && text.codePointAt(index - 1)! > 0xffff ? index - 1 : index);
const is_mark_at = (text: string, index: number) => text[index - 1] !== "\n" && /^\p{M}/u.test(text.slice(index, index + 2));
// A combining mark or variation selector belongs to the character before it on its line, as in vim. This is where that whole character starts, and where it ends.
// The last run of marks found is kept, so a loop that steps one mark at a time costs linear time instead of walking the run back on each step. It is trusted only for the same string and an index strictly inside the run.
let marks_of: { text: string; start: number; end: number } | undefined;
export const base_start = (text: string, index: number) => {
  if (marks_of?.text === text && index > marks_of.start && index < marks_of.end) return marks_of.start;
  let start = char_start(text, index);
  while (start > 0 && is_mark_at(text, start)) start = char_start(text, start - 1);
  if (start < index) marks_of = { text, start, end: after_base(text, start) };
  return start;
};
export const after_base = (text: string, index: number) => {
  let at = index + char_width(text, index);
  while (is_mark_at(text, at)) at += char_width(text, at);
  return at;
};

// Class of a character: -1 newline, 0 blank, 1 word, 2 punctuation, 3 emoji, 4 and up one script each. A big word has only classes -1, 0 and 1. `*` counts every class but 0 and 2 as a word.
export const char_class = (text: string, index: number, big: boolean): number => {
  const code = text.codePointAt(base_start(text, index));
  if (code === undefined) return 1; // past the end counts as a word, as it always has
  const char = String.fromCodePoint(code);
  if (char === "\n") return -1;
  if (/[\t-\r \xa0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000]/.test(char)) return 0;
  if (big) return 1;
  if (code < 0x100) return /[\w\xb5\xc0-\xff]/.test(char) ? 1 : 2;
  if (/\p{Emoji}/u.test(char)) return 3;
  return CLASS_RUNS.find(([first, last]) => code >= first && code <= last)?.[2] ?? 1;
};

export const line_start_of = (text: string, index: number) => (index <= 0 ? 0 : text.lastIndexOf("\n", index - 1) + 1);

// Last character of the line, or the empty line's "\n".
const line_end_of = (text: string, index: number) => {
  const newline = text.indexOf("\n", index);
  const end = newline < 0 ? text.length : newline;
  return Math.max(end - 1, line_start_of(text, index));
};

export const first_non_blank_of = (text: string, index: number) => {
  const end = line_end_of(text, index);
  let at = line_start_of(text, index);
  while (at < end && char_class(text, at, false) === 0) at++;
  return at;
};

const is_empty_line = (text: string, index: number) => text[index] === "\n" && (index === 0 || text[index - 1] === "\n");

// Blanks, and newlines that end a non-empty line, lie between words.
const is_gap = (text: string, index: number, big: boolean) => char_class(text, index, big) === 0 || (text[index] === "\n" && !is_empty_line(text, index));

function word_forward(text: string, from: number, big: boolean): number {
  let index = from;
  const own = char_class(text, index, big);
  if (own > 0) while (index < text.length && char_class(text, index, big) === own) index++;
  else if (own < 0) index++;
  while (index < text.length && is_gap(text, index, big)) index++;
  return base_start(text, Math.min(index, text.length - 1));
}

function word_back(text: string, from: number, big: boolean): number {
  let index = Math.max(from - 1, 0);
  while (index > 0 && is_gap(text, index, big)) index--;
  if (is_empty_line(text, index)) return index;
  const own = char_class(text, index, big);
  while (index > 0 && char_class(text, index - 1, big) === own) index--;
  return index;
}

function word_end_forward(text: string, from: number, big: boolean): number {
  let index = after_base(text, from);
  while (index < text.length && char_class(text, index, big) <= 0) index++;
  if (index >= text.length) return base_start(text, text.length - 1);
  const own = char_class(text, index, big);
  while (index + 1 < text.length && char_class(text, index + 1, big) === own) index++;
  return base_start(text, index);
}

// An empty line counts as a word, so `ge` from one goes on to the word end before it.
function word_end_back(text: string, from: number, big: boolean): number {
  let index = from;
  const own = char_class(text, index, big);
  if (own > 0) while (index > 0 && char_class(text, index, big) === own) index--;
  else if (index > 0) index--;
  while (index > 0 && char_class(text, index, big) <= 0 && !is_empty_line(text, index)) index--;
  return base_start(text, index);
}

const SCREEN_UNITS: readonly MotionUnit[] = ["line", "line_start", "line_first", "line_end"];
export const is_screen_unit = (unit: MotionUnit): unit is ScreenUnit => SCREEN_UNITS.includes(unit);

// One step of a motion over the text.
export function move_once(text: string, from: number, motion: TextMotion): number {
  if (text.length === 0) return 0;
  const forward = motion.direction === "forward";
  switch (motion.unit) {
    case "char": {
      const next = from + (forward ? 1 : -1);
      return next >= 0 && next < text.length && text[next] !== "\n" && text[from] !== "\n" ? next : from;
    }
    case "word":
      return forward ? word_forward(text, from, motion.big) : word_back(text, from, motion.big);
    case "word_end":
      return forward ? word_end_forward(text, from, motion.big) : word_end_back(text, from, motion.big);
    case "start":
      return first_non_blank_of(text, 0);
    case "end":
      return first_non_blank_of(text, text.length - 1);
  }
}

export type CharFind = { char: string; direction: "forward" | "back"; till: boolean };

// Every start of `char` in the text, ascending and exact case. A find reaches the whole page, and these are what it highlights.
export function find_char_matches(text: string, char: string): number[] {
  const matches: number[] = [];
  for (let at = text.indexOf(char); at >= 0; at = text.indexOf(char, at + 1)) matches.push(at);
  return matches;
}

// Where `t` leaves the caret for a match at `match`: next to it. A match that opens or closes a line would leave the caret on the line break, where no motion can move, so the caret takes the last character of the line instead.
function till_stop(text: string, match: number, step: number): number {
  const stop = match - step;
  if (text[stop] !== "\n") return stop;
  return step > 0 ? Math.max(stop - 1, 0) : match;
}

// `f`, `t`, `F` and `T`: the caret and the match of the count-th match anywhere in the text, or undefined when fewer remain.
// `again` is `;` and `,`: a till find then skips a match that would leave the caret where it is, as vim does, so repeating it advances.
export function find_char_hit(text: string, from: number, find: CharFind, count: number, again = false): { caret: number; match: number } | undefined {
  const step = find.direction === "forward" ? 1 : -1;
  let remaining = count;
  for (let at = from + step; at >= 0 && at < text.length; at += step) {
    if (!text.startsWith(find.char, at)) continue;
    const caret = find.till ? till_stop(text, at, step) : at;
    if (again && caret === from) continue;
    if (--remaining === 0) return { caret, match: at };
  }
  return undefined;
}

// `;` repeats the last find the way it went and `,` the other way.
export const repeated_find = (last: CharFind, back: boolean): CharFind => ({ ...last, direction: back === (last.direction === "back") ? "forward" : "back" });

export const find_char = (text: string, from: number, find: CharFind, count: number, again = false): number => find_char_hit(text, from, find, count, again)?.caret ?? from;
