// What `keys.js`, `pages.js` and `app.js` get in place of `pane_focus.ts`: the build swaps the import (tools/build.mjs), so the source and its tests keep the real file. The names reach the one shared module, `experiment/pane_focus.sys.mjs`.
import type * as PaneFocus from "./pane_focus.ts";
import { key_matcher_root } from "./shared_key_matcher.ts";
import type { LoadedExtension } from "./shared_key_matcher.ts";

declare const ChromeUtils: { importESModule(url: string): typeof PaneFocus };

let pane_focus: typeof PaneFocus;

/** Loads the shared module for this bundle, from the root of the shared key matcher. Call it before the first pane move, which throws without it. */
export function load_shared_pane_focus(context: { extension: unknown }): void {
    const root = key_matcher_root(context.extension as LoadedExtension);
    pane_focus ??= ChromeUtils.importESModule(`resource://${root}/experiment/pane_focus.sys.mjs`);
}

export const move_pane_focus: typeof PaneFocus.move_pane_focus = (about_3pane, pane) => pane_focus.move_pane_focus(about_3pane, pane);
export const run_pane_key: typeof PaneFocus.run_pane_key = (window, id, args) => pane_focus.run_pane_key(window, id, args);
export const key_position: typeof PaneFocus.key_position = (window, extension) => pane_focus.key_position(window, extension);
