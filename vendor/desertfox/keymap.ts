// Keymap data as the user writes it and as the default keymap ships.

import { MODES, type Mode } from "./command.ts";
import type { KeyBinding } from "./invocation.ts";

// `browser` holds the chords assigned to the Firefox shortcut slots. `window` holds the chords the browser module takes in the whole window (`window_table.ts`).
export type KeymapMode = Mode | "browser" | "window";
// Every mode plus `browser`. A keymap file may also bind `window`: KEYMAP_TABLES in `window_table.ts`.
export const KEYMAP_MODES = [...MODES, "browser"] as const;
// The modes the generated keymap docs and the help page leave out, with the commands that run only in them: the browser module does not run their keys yet, so a listed key would do nothing. The keymap still binds them, and a user section for them compiles.
export const UNLISTED_KEYMAP_MODES: readonly KeymapMode[] = [];

// For a sentence a user reads: the `vim` table is the feature called Vim editing, which "vim mode" would not say.
export const mode_in_sentence = (mode: KeymapMode): string => (mode === "vim" ? "Vim editing" : `${mode} mode`);

// Vim-style key sequence, for example `J`, `sa`, `<A-j>`, `<S-Escape>`.
// `null` removes a default binding when a user keymap overrides it.
export type ModeBindings = Record<string, KeyBinding | null>;

export type Keymap = Partial<Record<KeymapMode, ModeBindings>>;

// A modifier key derives a variant of every key in its group. Its fields are args added to each variant, except `label`, which names the group in which-key and the help page.
export type Modifier = { label?: string } & Record<string, unknown>;

// `keymap` section of the merged config: the modes plus the generators.
// A mode that takes the keys of another mode where it binds none of its own. `leave` sets the parent mode before each key it takes. `only` limits the keys it takes to these sequences, each with everything under it.
export type ModeParent = { parent: KeymapMode; leave?: true; only?: readonly string[] };

export type KeymapConfig = Keymap & {
  // Last key of the sequence to search engine name.
  search_keys?: Record<string, string>;
  // Last key of the sequence to container name.
  container_keys?: Record<string, string>;
  // Last key of the sequence to the engines that key searches with, one per site. On a page, `s/<key>` runs the first engine whose `hosts` list the page and whose slots the page fills.
  site_keys?: Record<string, string[]>;
  // Key sequence of a modifier to the args it adds. `";r" = { rapid = true }` makes `;rl` from `;l`, and so on for each key of the `;` group that accepts the args. Normal mode only.
  modifiers?: Record<string, Modifier>;
  // Key sequence of a group to its name in which-key, for example `g` to `Go`. Applies to every mode that has the group.
  group_names?: Record<string, string>;
  // The default keymap alone sets it. The config schema has no such section, so a user file cannot.
  mode_parents?: Partial<Record<KeymapMode, ModeParent>>;
};
