// Command definition: the one shape the registry stores, the validator checks
// and `commands.json` is cut from. Types, plus the list of runtime modes and the value lists the commands and their content handlers share.

import type { BundleName } from "./bundles.ts";
import type { Outcome } from "./messages/content.ts";

// `key` is one key press. A key binding that leaves a required `key` param out captures the next key into it.
export type ParamType = "int" | "float" | "string" | "bool" | "enum" | "key";

// Runtime modes. `browser` is not here: it is a keymap section, see KeymapMode. `vim` is normal mode inside a focused text field: the field keeps the focus and no key types.
export const MODES = ["normal", "insert", "ignore", "hint", "cmdline", "caret", "visual", "visual_line", "media", "grab", "item", "item_visual", "tab_visual", "vim", "list", "list_tab", "list_mark", "list_quickmark", "list_session", "list_workspace", "list_bookmark", "list_history", "list_group", "list_window", "sidebar", "popup", "devtools"] as const;
export type Mode = (typeof MODES)[number];

// The parts of a vim session that no runtime mode names. Inside the session, insert mode reads `vim_insert`, then the two visual kinds and Replace mode. The badge and the browser module's status bar draw them, and the page reports them beside its mode.
export const VIM_BADGE_MODES = ["vim_insert", "vim_visual", "vim_visual_line", "vim_visual_block", "vim_replace"] as const;
export type VimBadgeMode = (typeof VIM_BADGE_MODES)[number];
export type BadgeMode = Mode | VimBadgeMode;

// The command line's list mode. `list` holds the keys every row kind shares, and each `list_<kind>` adds the letters of one kind (`MODE_PARENTS`).
export const LIST_KIND_MODES = ["list_tab", "list_mark", "list_quickmark", "list_session", "list_workspace", "list_bookmark", "list_history", "list_group", "list_window"] as const;

// The modes `mode.set` can switch to.
export const SETTABLE_MODES = ["normal", "insert", "ignore", "caret", "visual", "visual_line", "item", "item_visual"] as const;

// The values of the `format` param of `copy.url`.
export const COPY_FORMATS = ["plain", "canonical", "short", "title", "markdown", "org"] as const;
export type CopyFormat = (typeof COPY_FORMATS)[number];

// The `axis` default of `scroll.to`.
export const SCROLL_TO_DEFAULT_AXIS = "y";

// The reading modes: a caret in the page text, with or without a selection.
const CARET_MODES: readonly Mode[] = ["caret", "visual", "visual_line"];
export const is_caret_mode = (mode: Mode): boolean => CARET_MODES.includes(mode);

export type RunsIn = "background" | "chrome" | "message" | "compose";

export type ContextSourceName = "current_url" | "selection" | "clipboard" | "bookmark_title" | "search_query";

// `then` is read when `from` has nothing: `{ from: "selection", then: "search_query" }` is the selection, else the query of the results page. A command's default and a snippet header (`default=selection,search_query`) carry it.
export type ContextSource = { from: ContextSourceName; then?: ContextSourceName };

export type ParamValue = string | number | boolean;

// The param is valid only if the named sibling param has one of these values.
export type ParamWhen = Record<string, readonly ParamValue[]>;

// One arm of a default list: its value is the default while every named sibling param has one of its listed values.
export type DefaultArm = { value: ParamValue; when: ParamWhen };

// A text pattern that holds while every named sibling param has one of its listed values.
export type PatternArm = { pattern: string; when: ParamWhen };

// A plain value, a context source, or an ordered list of arms with an optional plain value last. The first arm that holds wins, else the last value applies, else the param has no default and is required.
export type ParamDefault = ParamValue | ContextSource | readonly (DefaultArm | ParamValue)[];

// Value lists filled at run time from the user's config or from Firefox. `tabs`, `bookmarks`, `history`, `windows`, `headings`, `sessions`, `registers`, `folders`, `marks`, `quickmarks`, `saved_quickmarks` and `groups` go on a string param and
// only feed the completion list. The page asks the background for the first three (`complete_items`) and the host script for the headings, nobody checks a typed value against them.
export type DynamicValues = { from: "search_engines" | "containers" | "tabs" | "bookmarks" | "history" | "open" | "windows" | "headings" | "chapters" | "sessions" | "registers" | "folders" | "marks" | "quickmarks" | "saved_quickmarks" | "anything" | "groups" | "workspaces" | "here_workspaces" | "send_workspaces" | "addon_panels" | "tags" };

export type ParamDef = {
  name: string;
  type: ParamType;
  // Allowed values. Required for `enum`. A `string` param uses it for completion, and for membership when `strict`.
  values?: readonly string[] | DynamicValues;
  // Per enum value, the sibling values under which that value is allowed, in the syntax of `when` but with several siblings (all must hold). A value with no entry is allowed everywhere. `check_args` checks the final value, explicit or default.
  value_when?: Readonly<Record<string, ParamWhen>>;
  // Which-key phrase per enum value, added to the command label when a binding sets that value. The default value has none. A value missing here reads as the raw value with spaces for underscores.
  value_labels?: Readonly<Record<string, string>>;
  // One-letter flag. A string for a bool or valued param (`-r`, `-c=Work`), a value-to-letter map for a static enum (`{ tab: "t" }` gives `-t`). Never on main, rest or a dynamic enum.
  short?: string | Readonly<Record<string, string>>;
  // What the flag does, one sentence with the verb first (`Close the tabs after this one.`). A string for a bool or valued param, a value-to-sentence map for a static enum. Every flag of a built-in command has one. The completion list shows it.
  description?: string | Readonly<Record<string, string>>;
  // A `string` param that takes all remaining words.
  rest?: boolean;
  // The one free-text param that config and the command line take as a bare word. At most one per command, `string` only.
  main?: boolean;
  // On the `main` param: it takes the raw typed text from its first word to the end of the line, end-trimmed, with quotes and backslashes kept. Flags must come before it, and a value that starts with `-` needs `--` first. For text the shell rules would mangle, such as a CSS selector.
  verbatim?: boolean;
  // A param with no default that applies, no `optional` and no `when` is required. A param with `when` and a default list is required too once its `when` holds and no arm does: `media seek percent` needs its count, `media seek up` defaults to one.
  default?: ParamDefault;
  // A `string` or `enum` param that may be left out or empty: it then reads as "". Stands for `default: ""`.
  optional?: boolean;
  // A `string` param whose text may be only tabs and line breaks. Without it such a text reads as left out.
  blank?: true;
  // Smallest value of an `int` param.
  min?: number;
  // Largest value of an `int` param.
  max?: number;
  // A `string` or `key` param whose text must match this regular expression (source text, so it travels in `commands.json`). An optional param may still be empty.
  pattern?: string;
  // What the user reads when the text fails `pattern`, in place of the pattern itself. For a pattern that is a length cap or another rule the user has no way to read from a regular expression.
  pattern_message?: string;
  // A `string` param whose text must match the pattern of the first arm whose `when` holds, so each value of a sibling (an action) takes its own value set. The final value is checked, explicit or default. With no arm holding, the plain `pattern` applies instead.
  pattern_arms?: readonly PatternArm[];
  // A `string` param with a static `values` list accepts only those values, compared exactly like an enum value. Without it the list is for completion only.
  strict?: boolean;
  // A `string` param whose text must be an absolute address, as `URL.canParse` reads it (`url`), or a key sequence in config notation, as `parse_sequence` reads it (`keys`). An optional param may still be empty.
  format?: "url" | "keys";
  // A `string` param that holds the value of the setting named by the sibling param of this name. `check_args` checks it with that setting's entry in `SETTING_SPECS`. An empty value passes.
  value_of?: string;
  // Exactly one key, so `{ param: [values] }`.
  when?: ParamWhen;
};

export type CountBehavior =
  | "repeat" // run the command that many times
  | "ignore" // drop the count
  | { param: string }; // fill this param with the count

// An Experiment verb that must be loaded (`view.rows`), or any other string, an optional permission name.
export type Need = string;

export type CommandContext = {
  tab_id: number | undefined;
  window_id: number | undefined;
  frame_id: number;
  mode: Mode;
  // A page's content script sent the request, so text in its args (a hinted link, the selection, the clipboard) may come from the page.
  from_page?: true;
  // The command line submitted the request, so the text is what the user typed. The content script that hosts the line sets it, and the page cannot send a message of its own.
  from_line?: true;
  // The background checked that the line this request came from is open: its page redeemed the ticket of its tab. Only that line may name tabs by id (`tab.act --tabs`).
  from_open_line?: true;
  // An arg of this step was read from a context source (@clipboard, @selection, the page address), so it is not text the user typed even when the line submitted it.
  from_source?: true;
  // The count of a command that `counts_itself`, set only above 1. The router calls such a command once.
  count?: number;
};

// What a handler throws for a failure that depends on the state of the browser or the config, such as a tab that is gone or a search engine the config lacks. A bad argument value is never one of these: the param schema rules it out before the handler runs.
export class RuntimeRefusal extends Error {
  override name = "RuntimeRefusal";
}

// Args reach `run` after the one validator has checked them and filled defaults.
export type CheckedArgs = Record<string, unknown>;

// The args a handler sees for a param list, after the validator ran. A param with `when` or a `bool` without a default can be absent, so its key is optional. An enum with a literal `values` list is the union of those values, plus "" when `optional`. A `bool` whose default is a list of arms with no plain value last can also be absent. A strict `string` with a literal `values` list is the union of those values too, plus "" when `optional`. Anything else of type `string` or `key` is `string`. A list with a param typed as plain `ParamDef` (its `name` is `string`) gives `CheckedArgs`.
type EnumValue<P> = P extends { values: readonly (infer V)[] } ? V : string;
type ParamValueType<P extends ParamDef> = P["type"] extends "int" | "float" ? number : P["type"] extends "bool" ? boolean : P extends { type: "string"; strict: true; values: readonly string[] } ? (P extends { optional: true } ? EnumValue<P> | "" : EnumValue<P>) : P extends { type: "enum"; optional: true } ? EnumValue<P> | "" : P extends { type: "enum" } ? EnumValue<P> : string;
// A default list of arms only, with no plain value last, leaves a bool absent when no arm holds. Any other param with such a list is required by the validator.
type ArmsOnly<D> = D extends readonly unknown[] ? (D[number] extends object ? true : false) : false;
type MaybeAbsent<P extends ParamDef> = P extends { when: object } ? true : P extends { type: "bool" } ? (P extends { default: infer D } ? ArmsOnly<D> : true) : false;
export type ArgsOf<Ps extends readonly ParamDef[]> = string extends Ps[number]["name"]
  ? CheckedArgs
  : { [P in Ps[number] as MaybeAbsent<P> extends true ? never : P["name"]]: ParamValueType<P> } & { [P in Ps[number] as MaybeAbsent<P> extends true ? P["name"] : never]?: ParamValueType<P> };

// A content command may answer with an Outcome, or a promise of one that stays pending while it waits on the user. A background command returns nothing, or a cancelled Outcome to end its count.
export type CommandRun = (ctx: CommandContext, args: CheckedArgs) => Promise<void | Outcome> | void | Outcome;

type CommandCommon = {
  // `group.name`, lowercase with underscores.
  id: string;
  // Command line name, set by hand, never derived from the id.
  name?: string;
  aliases?: readonly string[];
  label: string;
  intent: string;
  params?: readonly ParamDef[];
  needs?: readonly Need[];
  // Absent means "ignore". The registry applies this default.
  count?: CountBehavior;
  // A command with the `repeat` count rule that takes the whole count in one run instead of the router running it that many times. A background command reads it as `context.count`. A content command reads it as `args.count`, which the router adds above 1 and which no param declares, so the compiled leaf and the args stay as they were. Reads once and writes once, so a count never shows the steps between.
  counts_itself?: true;
  // The router refuses a count prefix above this, for a command whose repeats are hard to undo. Needs a `count` rule other than ignore. A typed param count is not a prefix and is not limited.
  repeat_limit?: number;
  // Modes where a key can run the command. Default when omitted: ["normal"].
  modes?: readonly Mode[];
  // Where the command line list offers the command. Absent means always. "hidden" means never, for a command that
  // makes no sense typed. A list of modes means only when the line was opened from one of them. Typing the name still runs it.
  completion?: "hidden" | readonly Mode[];
  // Absent means true. `.` replays only a repeatable background command, so false keeps a command out of the memory.
  // A function decides per call from the checked args, for one command whose args differ in danger (`page.reload --all` must never replay).
  repeatable?: boolean | ((args: CheckedArgs) => boolean);
  // True when a successful run moves the view in the tab it ran in, so the router records the place it left in the jump list. Absent means false and costs nothing. A function decides per call from the checked args (`open.url` jumps only with `where` here).
  jumps?: boolean | ((args: CheckedArgs) => boolean);
  // True lets a program outside the browser run the command through the bridge socket. Absent means false. Built-in commands must say it: `define` in `registry/builtin.ts` requires it. A hard-coded never-list in `background/bridge_run.ts` wins over a true here.
  bridge?: boolean;
  // Rarely used. The help Commands page hides the card until its "Show advanced commands" toggle is on. Completion and keys are unaffected.
  advanced?: true;
  // The command runs the user's own code in the page (a snippet).
  user_code?: true;
};

export type BackgroundCommandDef = CommandCommon & { runs_in: "background"; run: CommandRun; bundle?: undefined };

// The code of a content command lives in the page: `content_handlers` in the content script, or a lazy bundle named by `bundle`. The definition holds no `run`.
export type ContentCommandDef = CommandCommon & {
  runs_in: Exclude<RunsIn, "background">;
  // The lazy bundle that holds the code. The content script loads it on the first run and asks it for the handler.
  bundle?: BundleName;
  run?: undefined;
};

export type CommandDef = BackgroundCommandDef | ContentCommandDef;

// A `commands.json` entry: the definition without the handler and the router fields.
export type CommandMeta = Pick<
  CommandDef,
  "id" | "name" | "aliases" | "label" | "intent" | "params" | "count" | "repeat_limit" | "modes" | "completion" | "advanced"
>;

export type CommandsFile = {
  format_version: 1;
  commands: CommandMeta[];
};
