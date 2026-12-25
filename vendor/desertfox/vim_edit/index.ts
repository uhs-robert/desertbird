// The editing engine of vim mode and visual mode, over a string. Pure: text, caret and key state in, one edit out. No DOM and no browser API.
// A caller makes a state with `initial_state()`, feeds it every key with `vim_key`, applies the result's edit as one change and keeps the result's state.

export { vim_key, initial_state, repeat_last } from "./grammar.ts";
export { apply_edit, clamp_caret } from "./lines.ts";
export { selection_through_break, visual_span } from "./visual.ts";
export type { BoxOf, CharBox } from "./screen_rows.ts";
export type { BlockOps, VisualContext, VisualEnds } from "./visual.ts";
export type { BlockFill, Change, Done, Edit, Indent, VimMode, VimResult, VimState, VimView, Put, Register, RegisterWrite, Registers, Taken } from "./types.ts";
