/** What `fieldvim.sys.mjs` gets in place of the vendored `vim_rich/edit_order.ts`. That module refuses an undo while the newest edit lies in another box of a shared undo history. Each field of a compose window has its own history and nothing notes an edit, so its order is always empty: these are its answers then. */
import type * as vendored from "../../vendor/desertfox/vim_rich/edit_order.ts";

export const own_edit: typeof vendored.own_edit = { is_on_: false };
export const keep_broken_step: typeof vendored.keep_broken_step = () => {};
export const step_refusal: typeof vendored.step_refusal = () => undefined;
