// `aw`, `iw`, `aW` and `iW` under an operator and on a fresh one-character selection: a port of `current_word` from vim 9.2's textobject.c, with the helpers it calls, over the whole text.
// Positions are string indexes. The end of a row, vim's NUL, is the index of its "\n" or the text's length, so a count crosses rows and an empty row is a blank word, as in vim.

import { after_base, base_start, char_class } from "../text_motion.ts";

// `end` is where vim's cursor stops, also on a failed walk. A failure keeps the start that vim had set by then.
export type WordReach = { start: number; end: number; inclusive?: boolean; failed?: true };

// `visual`: a walk that ends before the start goes on backward, as vim's does in a selection.
export function current_word(text: string, caret: number, count: number, include: boolean, big: boolean, visual: boolean): WordReach {
  let p = caret;
  const last_break = text.lastIndexOf("\n");
  const at_nul = () => p >= text.length || text[p] === "\n";
  const at_col0 = () => p === 0 || text[p - 1] === "\n";
  const on_empty_row = () => at_col0() && at_nul();
  const cls = () => (at_nul() ? 0 : char_class(text, p, big));
  // vim's inc() and dec(): 0 moved within the row, 2 moved onto the row's end, 1 moved to another row, -1 at the end or start of the text.
  const inc = () => (at_nul() ? (p < text.length ? (p++, 1) : -1) : ((p = after_base(text, p)), at_nul() ? 2 : 0));
  const dec = () => (p ? (at_col0() ? (p--, 1) : ((p = base_start(text, p - 1)), 0)) : -1);
  // vim's incl() and decl(): a step that lands on a row's end takes one more.
  const step_past_end = (step: typeof inc) => {
    const moved = step();
    return moved > 0 && !at_col0() ? step() : moved;
  };
  const oneleft = () => !at_col0() && dec() === 0;
  const back_in_line = () => {
    const own = cls();
    while (!at_col0()) {
      dec();
      if (cls() !== own) return void inc();
    }
  };
  // vim's fwd_word(1, bigword, eol = TRUE) with `inc`, and bckend_word(1, bigword, eol = TRUE) with `dec`. Both stop on the first row change.
  const to_next_word = (step: typeof inc) => {
    const own = cls();
    const from_last_row = step === inc && p > last_break;
    const moved = step();
    if (moved) return moved > 0 && !from_last_row;
    if (own) while (cls() === own) if (step()) return true;
    while (!cls() && !on_empty_row()) if (step()) return true;
    return true;
  };
  // vim's end_word(1, bigword, stop = TRUE, empty = TRUE) with `inc`, and bck_word(1, bigword, stop = TRUE) with `dec`. Only end_word fails at the edge of the text.
  const to_word_edge = (step: typeof inc) => {
    const own = cls();
    const edge_ok = step === dec;
    if (step() < 0) return false;
    if (!own || cls() === own) {
      while (!cls()) {
        if (on_empty_row()) return true;
        if (step() < 0) return edge_ok;
      }
      for (const run = cls(); cls() === run; ) if (step() < 0) return edge_ok;
    }
    (edge_ok ? inc : dec)();
    return true;
  };
  let inclusive = true;
  let start = caret;
  const failed = (): WordReach => ({ start, end: p, failed: true });
  back_in_line();
  const word_start = p;
  const on_blank = !cls();
  if (on_blank === include) {
    if (!to_word_edge(inc)) return failed();
  } else {
    to_next_word(inc);
    if (at_col0()) step_past_end(dec);
    else oneleft();
  }
  start = word_start;
  while (--count > 0) {
    inclusive = true;
    if (visual && p < start) {
      if (step_past_end(dec) < 0) return failed();
      if (include === !cls()) {
        if (!to_word_edge(dec)) return failed();
      } else {
        if (!to_next_word(dec)) return failed();
        step_past_end(inc);
      }
    } else {
      if (step_past_end(inc) < 0) return failed();
      if (include !== !cls()) {
        if (!to_next_word(inc) && count > 1) return failed();
        if (!oneleft()) inclusive = false;
      } else if (!to_word_edge(inc)) return failed();
    }
  }
  // Without white space after the words, `aw` takes the white space before them, but never a row's indent.
  if (include && !on_blank && (cls() || (at_col0() && !inclusive))) {
    const end = p;
    p = start;
    if (oneleft()) {
      back_in_line();
      if (!cls() && !at_col0()) start = p;
    }
    p = end;
  }
  return { start, end: p, inclusive };
}
