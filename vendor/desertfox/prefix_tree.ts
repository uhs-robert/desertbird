// Compiled keymap: the background writes it to `storage.local` under
// COMPILED_KEYMAP_STORAGE_KEY. A page gets it from the background as a PageKeymap, trimmed for its site, before the first key.

import type { BundleName } from "./bundles.ts";
import type { CountBehavior, RunsIn } from "./command.ts";
import type { BoundInvocation } from "./invocation.ts";
import type { ModeIndicator, WhichKeyBorder } from "./config.ts";
import type { KeymapMode } from "./keymap.ts";
import type { PerSiteName, Settings } from "./settings_table.ts";

export const COMPILED_KEYMAP_STORAGE_KEY = "desertfox_compiled_keymap";

export const COMPILED_KEYMAP_VERSION = 20;

// One step of a binding. The side that runs it and the count rule are resolved at compile time.
export type LeafStep = {
  invocation: BoundInvocation;
  runs_in: RunsIn;
  // How a numeric prefix applies, copied from the registry because the content script has none.
  count_rule: CountBehavior;
  // The lazy bundle that holds the command, copied from the registry.
  bundle?: BundleName;
  // The name of the `key` param this step waits on: the key press after the leaf fills it. The matcher fills it from the key that reaches the leaf, which sits under `ANY_KEY`.
  capture?: string;
  // The command has a `register` param, so the matcher fills it from a `"<reg>` typed before the leaf.
  register?: true;
  // The command moves the view and the router records the place it left, so the leaf goes there for a first press and the keys after it wait. A held key's repeats run in the page and record nothing.
  jump?: true;
  // The step a child mode puts before each key it takes from its parent (`mode_parents.ts`). Key listings skip it, so the key lists under the parent's command. The matcher and the runner ignore it.
  leave?: true;
};

export type TreeLeaf = {
  kind: "leaf";
  // The which-key label of the key. The content script cannot load commands.json.
  label?: string;
  // The which-key hover text the binding wrote. Without one the row shows the command intent.
  intent?: string;
  // A site row bind's guards (`when_focus` and `when_present` in `invocation.ts`), and the leaf that runs when a guard fails: the next choice of a choice list, else the leaf the bind replaced. Without `otherwise` a key whose guard fails goes to the page.
  when_focus?: string;
  when_present?: string;
  otherwise?: TreeLeaf;
  // The bind wrote `otherwise = "page"`: the graft keeps the replaced leaf off the chain, so a failed guard leaves the key to the page.
  otherwise_page?: true;
  // A `browser` chord whose commands run in every mode, so the content script takes it in every mode and ahead of a mode's own key handling: the one-shot normal prefix.
  any_mode?: true;
  steps: LeafStep[];
};

// The child key of a branch whose leaf waits for one key press. The press is the leaf's `key` param, so the branch binds no token of its own.
export const ANY_KEY = "";

// The second child of a character find's branch: the key flow takes it instead of waiting for a target while the sink reports a live find, so the find key repeats it. No key press names it, because a token is one character or `<name>`.
export const LIVE_KEY = "live";

// A leaf whose step waits for a key press goes under a branch of its own, so the matcher reaches it through one more key. `extra_children` are the branch's other children (the live find repeat).
export function capture_branch(leaf: TreeLeaf, extra_children: Record<string, TreeLeaf> = {}): TreeBranch {
  return { kind: "branch", ...(leaf.label === undefined ? {} : { label: leaf.label }), children: { [ANY_KEY]: leaf, ...extra_children } };
}

// How a key listing writes a token: the capture child reads `<key>`, so `m` then any key lists as `m<key>`.
export const token_label = (token: string): string => (token === ANY_KEY ? "<key>" : token);

export type TreeBranch = {
  kind: "branch";
  // The group name which-key shows. Without one it shows the prefix key.
  label?: string;
  // Keyed by one normalized key token, for example `g` or `<A-j>`.
  children: Record<string, TreeNode>;
};

export type TreeNode = TreeLeaf | TreeBranch;

// One `site_rules` row with its columns (see `SiteColumns` in `match_pattern.ts`). `keys` holds parsed key sequences, one token array each. The background prunes the normal tree with them for each page, so the stored keymap does not grow a tree per rule.
// `off` is set from `off` or a row with nothing but `site`. The background also treats a page as all off when its key rule leaves no normal binding.
// `modes` holds each site mode with its own binds, compiled as `bind` is. A page grafts them on its own, never on the stored tree.
// `keymap` holds the binds of the keymap modes other than normal (visual, visual_line, caret, item, media), compiled as `bind` is. The normal-mode binds of a row, from `bind` and `keymap.normal`, are all in `bind`.
// `bind` maps a normalized key sequence to its tokens and compiled leaf. The background grafts the merged binds onto the normal tree before it prunes.
export type SiteBind = { tokens: string[]; leaf: TreeLeaf };
// `site` is the pattern as written, `origin` says whether the user or DesertFox wrote the row, and `name` is the shipped row's name (set only for `default`). The site rules view reads them, so it lists exactly the rows the keys use.
export type SiteRuleSource = { origin: "user" } | { origin: "default"; name: string };
export type SiteRule = SiteRuleSource & { site: string; regex: string; off?: boolean; keys?: { pass: string[][] } | { only: string[][] }; bind?: Record<string, SiteBind>; keymap?: Record<string, Record<string, SiteBind>>; modes?: Record<string, { label: string; bind: Record<string, SiteBind> }>; values?: Readonly<Record<string, unknown>> };

export type ItemSelectKeys = Record<"down" | "up" | "left" | "right", LeafStep>;

// A mode's parent as the compile stores it. `leave` is the checked step that sets the parent mode. `runs` holds the ids of the keymap's commands that run in the mode a taken key runs in (the parent after a leave step, else the child), so a reader needs no registry. `only` holds the key paths the child may take, each with everything under it. Absent means any. `blocked` holds the keys the child's section unbinds, each as tokens: an inherited key or group there is dropped.
export type CompiledModeParent = { parent: KeymapMode; leave?: LeafStep; runs: string[]; only?: string[][]; blocked?: string[][] };

export type CompiledKeymap = {
  format_version: typeof COMPILED_KEYMAP_VERSION;
  // Root branch per mode. A mode without bindings is absent. A child mode holds only its own keys: every reader resolves its parent's keys in (`resolve_mode_parents`).
  modes: Partial<Record<KeymapMode, TreeBranch>>;
  // Absent when no mode has a parent. Pages never see this field: the background resolves their trees.
  mode_parents?: Partial<Record<KeymapMode, CompiledModeParent>>;
  // Settings the content script needs before it can handle a key.
  // In list order. Each column takes the first rule that fits the page and sets it. Absent when no rule exists.
  site_rules?: SiteRule[];
  mode_indicator: ModeIndicator;
  // Set in a page's reply only, while the browser module's status bar is up (the stored map never has it). The reply then reads `mode_indicator` as `off`, and the page reports its pending keys and mode details for the bar.
  bar?: true;
  // Set when the `bridge` setting is on. The background reads it to open the bridge port. Pages ignore it.
  bridge?: true;
  // Set when `bridge_share_tabs` is on as well. The bridge then answers the tab verbs. Pages ignore it.
  bridge_share_tabs?: true;
  // The global values of the frame site settings, each only when it differs from its default. The background resolves them with the page's site rows into `site_values`, so pages never see this field.
  frame_site_globals?: FrameSiteValues;
  // The global `item_navigator` value when it is not false: `shipped` starts item mode on the sites of the shipped rows, true on every list page. Absent means off.
  item_navigator?: true | "shipped";
  // The page.send_key steps of the four arrow keys, set only when some setting asks for `item_select = "arrows"`. The background rewrites a page's item tree with them. Pages never see this field.
  item_select_keys?: ItemSelectKeys;
  // Set only on the keymap published while DesertFox is switched off. The page then lets a lone keyup through.
  off?: true;
  which_key_delay_ms: number;
  // How long the ui bundle keeps a toast: `toast_error_ms` for an error, `toast_ms` for every other kind.
  toast_ms: number;
  toast_error_ms: number;
  // Where each grab starts its step, in pixels. Absent only in a hand-built tree, which means the default.
  grab_step_px?: number;
  // Typed-key strings (tokens joined) of the prefixes that open no panel by themselves. Absent when none.
  which_key_skip?: string[];
  // A tree stored before this setting has none, and the panel keeps square corners.
  which_key_border?: WhichKeyBorder;
  // Set to false only when `layout_fallback` is off. Absent means on.
  layout_fallback?: false;
  // How long a held insert sequence waits before its keys type. Absent when the `timeout` setting is off.
  timeoutlen?: number;
};

// What the background sends a page: the keymap without `site_rules`, its normal tree already trimmed when the page's rule lists keys.
// `all_off` keeps the whole tree so `<S-Escape>` can enter ignore mode (the ignore tree leaves it). `frees` is set only for a listed-keys rule.
export type PageFrees = { tokens: string[]; invert: boolean };
export const is_freed = ({ tokens, invert }: PageFrees, token: string): boolean => tokens.includes(token) !== invert;
// `insert` is set while a manual insert mode (`i`) holds the tab, so a frame that loads late joins it. `recording` is the register a macro is being recorded into. The tree then holds `macro.stop` where the record key was, and the badge says so.
// The per-site settings that act inside one frame, so each frame resolves them against its own address.
// The page keymap reply carries only the ones content.js needs. The hints bundle asks for the hint selectors itself (`read_hint_selectors`), so content.js does not grow.
export const PAGE_REPLY_SITE_SETTINGS = ["blur_on_load", "focus_on_load", "editable_add", "editable_remove", "editable_remove_unsized", "escape_to_page", "vim_on_escape", "scroll_selector"] as const satisfies readonly PerSiteName[];
export const HINT_SITE_SETTINGS = ["hint_add", "hint_remove"] as const satisfies readonly PerSiteName[];
// The page, hints and background copy paths ask for the strip rule (`read_strip_patterns`).
export const STRIP_SITE_SETTINGS = ["strip_tracking"] as const satisfies readonly PerSiteName[];
// The background answers the quality bundle's report with its own (`quality_report`).
export const QUALITY_SITE_SETTINGS = ["media_quality"] as const satisfies readonly PerSiteName[];
// Resolved by the background for the frame that holds the list. Content.js never reads it.
export const ITEM_SELECT_SITE_SETTINGS = ["item_select"] as const satisfies readonly PerSiteName[];
// A literal, not a spread of the lists: the bundler keeps an unused spread in content.js.
export const FRAME_SITE_SETTINGS = ["blur_on_load", "focus_on_load", "editable_add", "editable_remove", "editable_remove_unsized", "escape_to_page", "vim_on_escape", "scroll_selector", "hint_add", "hint_remove", "media_quality", "strip_tracking", "item_select"] as const satisfies readonly [...typeof PAGE_REPLY_SITE_SETTINGS, ...typeof HINT_SITE_SETTINGS, ...typeof QUALITY_SITE_SETTINGS, ...typeof STRIP_SITE_SETTINGS, ...typeof ITEM_SELECT_SITE_SETTINGS];
export type FrameSiteName = (typeof FRAME_SITE_SETTINGS)[number];
export type FrameSiteValues<Name extends FrameSiteName = FrameSiteName> = Partial<Pick<Settings, Name>>;

// `site_values` holds the page reply site settings resolved for the frame's own address, each only when it differs from its default.
// What a site mode adds to the page's normal tree: its badge label and the top-level children that differ from the normal tree, which the content script lays over it.
export type PageSiteMode = { label: string; tree: Record<string, TreeNode> };

export type PageKeymap = { keymap: Omit<CompiledKeymap, "site_rules" | "frame_site_globals" | "item_navigator" | "item_select_keys" | "mode_parents">; all_off: boolean; site_modes?: Record<string, PageSiteMode>; frees?: PageFrees; recording?: string; join?: "insert" | "media" | "item"; site_values?: FrameSiteValues<(typeof PAGE_REPLY_SITE_SETTINGS)[number]> };

// A tree stored by an older build has another shape, and the page then gets no keymap until the background recompiles.
export const current_keymap = (stored: CompiledKeymap | undefined): CompiledKeymap | undefined =>
  stored?.format_version === COMPILED_KEYMAP_VERSION ? stored : undefined;
