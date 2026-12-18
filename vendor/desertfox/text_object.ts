// Vim text objects `aw`, `iw`, `as` and `is` over plain text, as a cursor. Pure.
// A line is cut into units that alternate between text and blanks. `inner` is one unit, `around` adds the blank unit beside a text unit, or the text unit after a blank one.
// Objects stay on the caret's line: a block edge is where a sentence on a page ends.

import { char_class } from "./text_motion.ts";

// The caret and the anchor of a visual selection as two character indexes. Visual mode selects both, and every character between.
export type Cursor = { anchor: number; caret: number };
export type TextObject = { object: "word" | "sentence"; scope: "around" | "inner" };

type Unit = { from: number; to: number; blank: boolean };

// Runs of one character class, as `w` sees them.
function word_units(line: string, offset: number): Unit[] {
  const units: Unit[] = [];
  for (let at = 0; at < line.length; ) {
    const kind = char_class(line, at, false);
    let end = at + 1;
    while (end < line.length && char_class(line, end, false) === kind) end++;
    units.push({ from: offset + at, to: offset + end, blank: kind === 0 });
    at = end;
  }
  return units;
}

// Each sentence the platform finds, split from the blanks around it.
function sentence_units(line: string, offset: number): Unit[] {
  const units: Unit[] = [];
  for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(line)) {
    const lead = segment.length - segment.trimStart().length;
    const body_end = segment.trimEnd().length;
    const parts = [
      { from: 0, to: lead, blank: true },
      { from: lead, to: body_end, blank: false },
      { from: Math.max(body_end, lead), to: segment.length, blank: true },
    ];
    for (const part of parts) if (part.to > part.from) units.push({ from: offset + index + part.from, to: offset + index + part.to, blank: part.blank });
  }
  return units;
}

// The last index an `around` object reaches when it starts in `units[at]`.
function around_end(units: Unit[], at: number): number {
  const next = units[at + 1];
  return (next && (units[at]!.blank || next.blank) ? next : units[at]!).to - 1;
}

function pick(units: Unit[], index: number, scope: TextObject["scope"]): Cursor {
  const at = units.findIndex((unit) => index >= unit.from && index < unit.to);
  const unit = units[at]!;
  if (scope === "inner") return { anchor: unit.from, caret: unit.to - 1 };
  return { anchor: unit.from, caret: around_end(units, at) };
}

// A selection of more than one character grows forward by one more object, from the character after its later end.
function grow(units: Unit[], cursor: Cursor, scope: TextObject["scope"]): Cursor | undefined {
  const first = Math.min(cursor.anchor, cursor.caret);
  const next = Math.max(cursor.anchor, cursor.caret) + 1;
  const at = units.findIndex((unit) => next >= unit.from && next < unit.to);
  if (at < 0) return undefined;
  return { anchor: first, caret: scope === "inner" ? units[at]!.to - 1 : around_end(units, at) };
}

// A fresh `around` object (not a growing selection, which vim leaves alone) that ends on text, with no blank after it, takes the blank before its start instead, as vim does at the end of a line. It is decided once, after the whole count, and never takes the indent of a word object. A sentence takes it, as vim's `das` on an indented line takes the whole line.
function with_leading_blank(units: Unit[], selected: Cursor, indent_start: number): Cursor {
  const first = Math.min(selected.anchor, selected.caret);
  const last = Math.max(selected.anchor, selected.caret);
  const end_unit = units.find((unit) => last >= unit.from && last < unit.to)!;
  const before = units[units.findIndex((unit) => first >= unit.from && first < unit.to) - 1];
  if (end_unit.blank || !before?.blank || before.from <= indent_start) return selected;
  return { anchor: before.from, caret: last };
}

// Undefined when the caret has no text object to take: an empty line, or a selection that already reaches the line's end.
// A count takes one object and grows by count - 1 more, as vim's does, so a one-character object grows too. Pressing the keys again picks again from a one-character selection, as in vim. A count past the line's end keeps what it took.
export function select_object(text: string, cursor: Cursor, { object, scope }: TextObject, count = 1): Cursor | undefined {
  const reach = Math.max(cursor.anchor, cursor.caret);
  if (text[cursor.caret] === "\n" || (cursor.anchor !== cursor.caret && text[reach + 1] === "\n")) return undefined;
  const start = text.lastIndexOf("\n", cursor.caret - 1) + 1;
  const newline = text.indexOf("\n", cursor.caret);
  const line = text.slice(start, newline < 0 ? text.length : newline);
  const units = (object === "word" ? word_units : sentence_units)(line, start);
  const fresh = cursor.anchor === cursor.caret;
  let selected = fresh ? pick(units, cursor.caret, scope) : grow(units, cursor, scope);
  for (let step = 1; step < count && selected; step++) {
    const grown = grow(units, selected, scope);
    if (!grown) break;
    selected = grown;
  }
  return selected && fresh && scope === "around" ? with_leading_blank(units, selected, object === "word" ? start : -1) : selected;
}
