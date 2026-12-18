// Vim text objects that need more than one unit of a line: quotes (`i"`), brackets (`i(`), the big word (`iW`) and paragraphs (`ip`), over plain text. Pure.
// Quotes follow vim's current_quote and brackets follow current_block, so the odd cases (a quote found ahead on the line, a closing brace on its own line) come out the same.
// Positions are UTF-16 indexes. Every delimiter is ASCII, so no span starts or ends inside an emoji.

import { after_char, base_start, row_end, row_of, row_start, start_of_row } from "./lines.ts";

export type PairSpec = { kind: "quote"; open: string } | { kind: "block"; open: string; close: string };

const PARENS: PairSpec = { kind: "block", open: "(", close: ")" };
const BRACKETS: PairSpec = { kind: "block", open: "[", close: "]" };
const BRACES: PairSpec = { kind: "block", open: "{", close: "}" };
const ANGLES: PairSpec = { kind: "block", open: "<", close: ">" };

export const PAIR_OBJECTS: Readonly<Record<string, PairSpec>> = {
  '"': { kind: "quote", open: '"' },
  "'": { kind: "quote", open: "'" },
  "`": { kind: "quote", open: "`" },
  "(": PARENS,
  ")": PARENS,
  b: PARENS,
  "[": BRACKETS,
  "]": BRACKETS,
  "{": BRACES,
  "}": BRACES,
  B: BRACES,
  "<": ANGLES,
  ">": ANGLES,
};

// An operator takes the exclusive span [start, end). An inner object of an empty pair has start equal to end, so `ci(` inserts between the pair.
// A visual selection holds both ends. `through_break` marks a selection that also takes the line break after its last character.
export type PairPick = { kind: "span"; start: number; end: number } | { kind: "selection"; anchor: number; caret: number; through_break: boolean };

// The text with every non-blank unit made one letter, so the word object sees a big word as one run. The length stays, so indexes carry over.
export const big_word_text = (text: string): string => text.replace(/\S/g, "a");

const is_white = (unit: string | undefined): boolean => unit === " " || unit === "\t";

function next_quote(line: string, from: number, quote: string, escapes: boolean): number {
  for (let at = from; at < line.length; at++) {
    if (escapes && line[at] === "\\") {
      at++;
      if (at >= line.length) return -1;
    } else if (line[at] === quote) return at;
  }
  return -1;
}

// The nearest quote before `from`, or column 0 when there is none, as vim answers.
function prev_quote(line: string, from: number, quote: string, escapes: boolean): number {
  let at = from;
  while (at > 0) {
    at--;
    let slashes = 0;
    if (escapes) while (at - slashes > 0 && line[at - slashes - 1] === "\\") slashes++;
    if (slashes % 2 === 1) at -= slashes;
    else if (line[at] === quote) break;
  }
  return at;
}

// The quote pair that holds the caret, else the first pair ahead on the line. `anchor` is set in visual mode.
function quote_pick(text: string, caret: number, anchor: number | undefined, quote: string, include: boolean, count: number): PairPick | undefined {
  const base = row_start(text, caret);
  const line = text.slice(base, row_end(text, caret));
  const cursor = caret - base;
  const visual = anchor !== undefined;
  if (visual && row_start(text, anchor) !== base) return undefined;
  const anchor_col = visual ? anchor - base : cursor;
  const empty = anchor_col === cursor;
  const before = anchor_col < cursor;
  // An existing selection that holds just the text between a pair, or holds a quote, makes a repeated object take the quotes too.
  let inside = false;
  let selected = false;
  if (visual && !empty) {
    const low = Math.min(anchor_col, cursor);
    const high = Math.max(anchor_col, cursor);
    inside = low > 0 && line[low - 1] === quote && line[after_char(line, high)] === quote;
    selected = line.slice(low, high + 1).includes(quote);
  }
  let start = cursor;
  let end = -1;
  if (!empty && line[cursor] === quote) {
    // The selection ends on a quote: take the next pair.
    if (before) {
      start = next_quote(line, cursor + 1, quote, false);
      if (start < 0) return undefined;
      end = next_quote(line, start + 1, quote, true);
      if (end < 0) [start, end] = [cursor, start];
    } else {
      end = prev_quote(line, cursor, quote, false);
      if (line[end] !== quote) return undefined;
      start = prev_quote(line, end, quote, true);
      if (line[start] !== quote) [start, end] = [end, cursor];
    }
  } else if (line[cursor] === quote || !empty) {
    // On a quote the line decides whether it opens or closes: pairs run from the line's start.
    const first = empty ? cursor : before ? next_quote(line, cursor, quote, false) : prev_quote(line, cursor, quote, false);
    start = 0;
    for (;;) {
      start = next_quote(line, start, quote, false);
      if (start < 0 || start > first) return undefined;
      end = next_quote(line, start + 1, quote, true);
      if (end < 0) return undefined;
      if (first <= end) break;
      start = end + 1;
    }
  } else {
    start = prev_quote(line, cursor, quote, true);
    if (line[start] !== quote) {
      start = next_quote(line, start, quote, false);
      if (start < 0) return undefined;
    }
    end = next_quote(line, start + 1, quote, true);
    if (end < 0) return undefined;
  }
  if (include) {
    if (is_white(line[end + 1])) while (is_white(line[end + 1])) end++;
    else while (start > 0 && is_white(line[start - 1])) start--;
  }
  // A count of two or more takes the quotes, as `a` without the blanks.
  const from = !include && count < 2 && (empty || !inside) ? start + 1 : start;
  const stop = include || count > 1 || (!empty && inside) ? end + 1 : end;
  if (!visual) return { kind: "span", start: base + from, end: base + stop };
  let new_anchor: number;
  let new_caret: number;
  if (empty || before) {
    new_anchor = empty || (!selected && (inside || (line[anchor_col] !== quote && (anchor_col === 0 || line[anchor_col - 1] !== quote)))) ? from : anchor_col;
    new_caret = base_start(text, base + stop - 1) - base;
  } else {
    new_anchor = inside || (!selected && line[anchor_col] !== quote && line[after_char(line, anchor_col)] !== quote) ? base_start(text, base + stop - 1) - base : anchor_col;
    new_caret = from;
  }
  return { kind: "selection", anchor: base + new_anchor, caret: base + new_caret, through_break: false };
}

const on_line_end = (text: string, at: number): boolean => at >= text.length || text[at] === "\n";

// Vim's inc and dec: the new index, and 0 for a plain step, 1 for a step across a line break, 2 for a step onto the line's end, -1 for no step.
function inc(text: string, at: number): { at: number; step: number } {
  if (!on_line_end(text, at)) {
    const next = after_char(text, at);
    return { at: next, step: on_line_end(text, next) ? 2 : 0 };
  }
  return at < text.length ? { at: at + 1, step: 1 } : { at, step: -1 };
}

function dec(text: string, at: number): { at: number; step: number } {
  if (at > row_start(text, at)) return { at: base_start(text, at - 1), step: 0 };
  return at > 0 ? { at: at - 1, step: 1 } : { at, step: -1 };
}

// `incl` and `decl` skip the line's end cell, so a step off the last character lands on the next row's start, and a step back from a row's start lands on the last character above.
function incl(text: string, from: number): number {
  const first = inc(text, from);
  return first.step >= 1 && first.at !== row_start(text, first.at) ? inc(text, first.at).at : first.at;
}

function decl(text: string, from: number): { at: number; step: number } {
  const first = dec(text, from);
  return first.step === 1 && first.at !== row_start(text, first.at) ? dec(text, first.at) : first;
}

// Whether an index is on the blank run that starts its row. It remembers the last row, so a long indent is read once.
function indent_checker(text: string): (at: number) => boolean {
  let row = { start: 1, end: 0, indent: 0 };
  return (at) => {
    if (at < row.start || at > row.end) {
      const start = row_start(text, at);
      let indent = start;
      while (is_white(text[indent])) indent++;
      row = { start, end: row_end(text, at), indent };
    }
    return at < row.indent;
  };
}

export const slashes_before = (text: string, at: number): number => {
  let slashes = 0;
  while (at - slashes > 0 && text[at - slashes - 1] === "\\") slashes++;
  return slashes;
};

// The nearest `target` that no `other` has closed, from `from` (not counted) backward or forward, over every line. Quotes do not matter. A bracket after a backslash counts only when the start does too.
function find_unmatched(text: string, from: number, target: string, other: string, forward: boolean): number {
  const start_escaped = slashes_before(text, from) % 2;
  let depth = 0;
  for (let at = forward ? from + 1 : from - 1; at >= 0 && at < text.length; at += forward ? 1 : -1) {
    const unit = text[at];
    if ((unit !== target && unit !== other) || slashes_before(text, at) % 2 !== start_escaped) continue;
    if (unit === other) depth++;
    else if (depth === 0) return at;
    else depth--;
  }
  return -1;
}

const MAX_WIDENING = 64;

// The bracket pair around the caret, `count` pairs out. Inner objects leave out the brackets, and when the closing bracket stands on a line of its own they stop at the start of that line.
function block_pick(text: string, caret: number, anchor: number | undefined, open: string, close: string, include: boolean, count: number): PairPick | undefined {
  const visual = anchor !== undefined;
  const in_indent = indent_checker(text);
  let cursor = caret;
  let old_start = caret;
  let old_end = caret;
  if (!visual || anchor === caret) {
    // Braces ignore the indent before them, so the caret on a brace's own line counts as on the brace.
    if (open === "{") while (in_indent(cursor)) {
      const moved = inc(text, cursor);
      cursor = moved.at;
      if (moved.step !== 0) break;
    }
    if (text[cursor] === open) cursor++;
  } else if (anchor < caret) {
    old_start = anchor;
    cursor = anchor;
  } else old_end = anchor;
  // Outside any pair the search goes forward to the next opening bracket, as vim does.
  const forward = find_unmatched(text, cursor, open, close, false) < 0;
  let start_pos = -1;
  for (let level = 0; level < count; level++) {
    start_pos = find_unmatched(text, cursor, open, close, forward);
    if (start_pos < 0) return undefined;
    cursor = start_pos;
  }
  cursor = find_unmatched(text, start_pos, close, open, true);
  if (cursor < 0) return undefined;
  let after_own_line = false;
  for (let widening = 0; !include; widening++) {
    start_pos = incl(text, start_pos);
    after_own_line = cursor === row_start(text, cursor);
    cursor = decl(text, cursor).at;
    while (in_indent(cursor)) {
      after_own_line = true;
      const back = decl(text, cursor);
      cursor = back.at;
      if (back.step !== 0) break;
    }
    // A selection that the inner object would not widen moves out to the next pair.
    if (!(visual && start_pos >= old_start && cursor <= old_end && start_pos !== cursor)) break;
    if (widening >= MAX_WIDENING) return undefined;
    cursor = decl(text, old_start).at;
    start_pos = find_unmatched(text, cursor, open, close, false);
    if (start_pos < 0) return undefined;
    cursor = find_unmatched(text, start_pos, close, open, true);
    if (cursor < 0) return undefined;
  }
  if (!visual) return { kind: "span", start: start_pos, end: after_own_line ? incl(text, cursor) : start_pos <= cursor ? after_char(text, cursor) : start_pos };
  if (start_pos > cursor) return undefined;
  return { kind: "selection", anchor: start_pos, caret: cursor, through_break: after_own_line && !on_line_end(text, cursor) };
}

// The pair object `spec` around the caret. `anchor` is the visual anchor, undefined after an operator.
export function pair_pick(text: string, caret: number, anchor: number | undefined, spec: PairSpec, around: boolean, count: number): PairPick | undefined {
  return spec.kind === "quote" ? quote_pick(text, caret, anchor, spec.open, around, count) : block_pick(text, caret, anchor, spec.open, spec.close, around, count);
}

// A paragraph object takes whole rows, from the row of `anchor` to the row of `caret`, both at a row start. In visual mode `linewise` is the mode that results. `refused` marks a widening that ran out of text part way, which vim still moves for.
export type ParagraphPick = { anchor: number; caret: number; linewise: boolean; refused: boolean };

// Vim's startPS: a form feed or an nroff paragraph or section macro starts a paragraph even without a blank row before it.
export const starts_paragraph = (row: string): boolean => /^(\f|\.(SH|NH|HU|nh|sh|IP|LP|PP|QP|TP|HP|LI|Pp|Lp|It|pp|lp|ip|bp|[PH]( |$)))/.test(row);

// The paragraph object around the caret, ported from vim's current_par. A row of blanks counts as blank. `anchor` is the visual anchor and `line_mode` tells that the selection is linewise, both unused after an operator.
export function paragraph_pick(text: string, caret: number, anchor: number | undefined, line_mode: boolean, include: boolean, count: number): ParagraphPick | undefined {
  const rows = text.split("\n");
  const last_row = rows.length - 1;
  const white = (row: number): boolean => /^[ \t]*$/.test(rows[row]!);
  const anchor_row = anchor === undefined ? -1 : row_of(text, anchor);
  let start = row_of(text, caret);
  const pick = (from: number, to: number, linewise: boolean, refused = false): ParagraphPick => ({ anchor: from === anchor_row ? anchor! : start_of_row(text, from), caret: start_of_row(text, to), linewise, refused });
  // A selection of more than one row grows by whole paragraphs, backward when its caret is above the anchor.
  const widen = (): ParagraphPick => {
    const step = start < anchor_row ? -1 : 1;
    const edge = step < 0 ? 0 : last_row;
    let refused = false;
    for (let left = count; left > 0 && !refused; left--) {
      refused = start === edge;
      let before: boolean | undefined;
      for (let part = 0; part < 2 && !refused; part++) {
        start += step;
        const blank = white(start);
        if (before === blank) {
          start -= step;
          break;
        }
        while (start !== edge && blank === white(start + step) && (blank || !starts_paragraph(rows[start + (step > 0 ? 1 : 0)]!))) start += step;
        if (!include || start === edge) break;
        before = blank;
      }
    }
    return pick(anchor_row, start, line_mode, refused);
  };
  if (anchor_row >= 0 && start !== anchor_row) return widen();
  const white_in_front = white(start);
  while (start > 0 && (white_in_front ? white(start - 1) : !white(start - 1) && !starts_paragraph(rows[start]!))) start--;
  let end = start;
  while (end <= last_row && white(end)) end++;
  end--;
  let left = count - (!include && white_in_front ? 1 : 0);
  let blank_next = false;
  while (left-- > 0) {
    if (end === last_row) return undefined;
    if (!include) blank_next = white(end + 1);
    if (include || !blank_next) {
      end++;
      while (end < last_row && !white(end + 1) && !starts_paragraph(rows[end + 1]!)) end++;
    }
    if (left === 0 && white_in_front && include) break;
    if (include || blank_next) while (end < last_row && white(end + 1)) end++;
  }
  // A paragraph with no blank rows after it takes the blank rows before it instead.
  if (!white_in_front && !white(end) && include) while (start > 0 && white(start - 1)) start--;
  if (line_mode && start === row_of(text, caret)) return widen();
  return pick(start, end, true);
}
