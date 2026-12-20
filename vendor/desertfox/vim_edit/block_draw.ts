// The part of drawing a block that every host shares: the caret's row as the box's native selection, and the rest of the rows handed to the host's own painter. The painter draws and clears; this file touches no DOM.

import type { VisualEnds } from "./visual.ts";
import type { VimState } from "./types.ts";
import { block_parts } from "./block.ts";
import { row_of } from "./lines.ts";

// The block, row by row, as the painter gets it. `parts[row - first_row]` is the part of that row, or none when the row ends before the block. The caret's row is already the native selection, so a painter skips it.
export type BlockRows = { first_row: number; caret_row: number; parts: ([from: number, to: number] | undefined)[] };

type DrawBox = { value: string; setSelectionRange: (start: number, end: number) => void };

// The painter runs once per draw and decides which rows to look at: a host that draws only the rows on screen loops over those and builds nothing for the rest, however many rows the block covers.
export function draw_block(box: DrawBox, ends: VisualEnds & { want: VimState["want"] }, paint: (rows: BlockRows) => void): void {
  const { first_row, parts } = block_parts(box.value, ends);
  const caret_row = row_of(box.value, ends.caret);
  const caret_part = parts[caret_row - first_row];
  box.setSelectionRange(caret_part?.[0] ?? ends.caret, caret_part?.[1] ?? ends.caret);
  paint({ first_row, caret_row, parts });
}
