// The settings DesertBird stores, cut from the vendored table. A setting is listed here when a DesertBird consumer reads it or will read it soon. The rest of the table is left out, because it belongs to web pages or DesertBird chose not to support it. `tools/check_default_settings.ts` records the reason for each left-out default.

import { DEFAULT_SETTINGS } from "../../../vendor/desertfox/config.ts";
import type { Settings as VendoredSettings } from "../../../vendor/desertfox/config.ts";
import { parse_sequence } from "../../../vendor/desertfox/keys/notation.ts";
import { MESSAGE_SCROLL_STEP_PX, MODE_INDICATORS, MODE_LABEL_STYLES } from "../../shared/protocol.ts";
import type { ModeLabelStyle } from "../../shared/protocol.ts";
import { DEFAULT_THEME, OASIS_THEME_NAMES } from "../../shared/theme_choice.ts";
import { DEFAULT_UI_STYLE, UI_STYLE_NAMES } from "../../shared/ui_style_names.ts";

/** The vendored table plus the settings only DesertBird has. The vendored table is a pinned copy and stays as it is. */
export type Settings = Omit<VendoredSettings, "layout_fallback"> & { message_scroll_step_px: number; notify_new_mail: boolean; notice_show_subject: boolean; mode_indicator_style: ModeLabelStyle; theme: string; ui_style: string; external_editor: boolean; compose_send: boolean; vim_wrapped_rows: boolean; cmdline_prompt: string; statusbar_widgets: string[]; hint_letters: string } & StartPageSettings & BridgeShareSettings & BridgeAllowSettings;

/** The start page settings DesertFox lacks: the switch that makes DesertBird's page Thunderbird's start page, and the two folder lists that stand in for bookmarks and top sites. The clock, date, command hint and open tabs keep their DesertFox `newtab_*` names in the vendored table. */
export type StartPageSettings = { start_page: boolean; newtab_favorite_folders: boolean; newtab_favorite_folders_max: number; newtab_recent_folders: boolean; newtab_recent_folders_max: number };

/** What the bridge may read. Each is inert while `bridge` is off. */
export type BridgeShareSettings = { bridge_share_headers: boolean; bridge_share_bodies: boolean; bridge_share_attachments: boolean; bridge_share_attachment_files: boolean; bridge_share_folders: boolean; bridge_share_tags: boolean; bridge_share_contacts: boolean };

/** What a program may do through the bridge beyond reading. Each is inert while `bridge` is off. */
export type BridgeAllowSettings = { bridge_allow_link_downloads: boolean; bridge_allow_drafts: boolean; bridge_allow_send: boolean; bridge_allow_actions: boolean; bridge_confirm_actions: boolean };


export type SettingName = "message_scroll_step_px" | "which_key_delay_ms" | "toast_ms" | "toast_error_ms" | "which_key_border" | "which_key_skip" | "mode_indicator" | "mode_indicator_style" | "notify_new_mail" | "notice_show_subject" | "theme" | "ui_style" | "external_editor" | "compose_send" | "vim_on_escape" | "vim_wrapped_rows" | "cmdline_prompt" | "statusbar_widgets" | "hint_letters" | StartPageSettingName | "bridge" | keyof BridgeShareSettings | keyof BridgeAllowSettings;

/** The settings of the start page, its own and the ones it shares with DesertFox's New Tab page. */
export type StartPageSettingName = keyof StartPageSettings | "newtab_clock" | "newtab_clock_format" | "newtab_date" | "newtab_command_hint" | "newtab_recent_tabs" | "newtab_recent_tabs_max";

/** The longest custom prompt the line draws, as in DesertFox. `caret` and `colon` are the two named looks. */
const CMDLINE_PROMPT_MAX_LENGTH = 8;

/** The widgets the right end of the command line can show, in the names the `statusbar_widgets` setting takes. */
export const STATUS_WIDGET_NAMES = ["folder", "position"] as const;

/** The bounds of the toast time settings, as in DesertFox. */
export const TOAST_MIN_MS = 500;
export const TOAST_MAX_MS = 30000;

/** A choice can be text, a number or true and false, as in the DesertFox table: `newtab_clock` takes `true` or `"digital"`. */
export type ChoiceValue = string | number | boolean;

/** `whole` means an integer. `key_list` is a list of key sequences in keymap notation, as DesertFox checks `which_key_skip`. `letters` is the hint alphabet: two or more distinct characters, none of them `/`. */
export type SettingKind = { kind: "number"; min?: number; max?: number; whole?: boolean } | { kind: "boolean" } | { kind: "list" } | { kind: "key_list" } | { kind: "letters" } | { kind: "choice"; choices: readonly ChoiceValue[] } | { kind: "choice_list"; choices: readonly string[] } | { kind: "line"; max_length: number };

export const SETTING_KINDS: Record<SettingName, SettingKind> = {
    message_scroll_step_px: { kind: "number", min: 1 },
    which_key_delay_ms: { kind: "number" },
    toast_ms: { kind: "number", whole: true, min: TOAST_MIN_MS, max: TOAST_MAX_MS },
    toast_error_ms: { kind: "number", whole: true, min: TOAST_MIN_MS, max: TOAST_MAX_MS },
    which_key_border: { kind: "choice", choices: ["style", "square", "round", "chamfer"] },
    which_key_skip: { kind: "key_list" },
    mode_indicator: { kind: "choice", choices: MODE_INDICATORS },
    mode_indicator_style: { kind: "choice", choices: MODE_LABEL_STYLES },
    notify_new_mail: { kind: "boolean" },
    notice_show_subject: { kind: "boolean" },
    theme: { kind: "choice", choices: OASIS_THEME_NAMES },
    ui_style: { kind: "choice", choices: UI_STYLE_NAMES },
    external_editor: { kind: "boolean" },
    compose_send: { kind: "boolean" },
    vim_on_escape: { kind: "boolean" },
    vim_wrapped_rows: { kind: "boolean" },
    cmdline_prompt: { kind: "line", max_length: CMDLINE_PROMPT_MAX_LENGTH },
    statusbar_widgets: { kind: "choice_list", choices: STATUS_WIDGET_NAMES },
    hint_letters: { kind: "letters" },
    start_page: { kind: "boolean" },
    newtab_clock: { kind: "choice", choices: [true, false, "analog", "digital"] },
    newtab_clock_format: { kind: "choice", choices: [12, 24] },
    newtab_date: { kind: "boolean" },
    newtab_command_hint: { kind: "boolean" },
    newtab_favorite_folders: { kind: "boolean" },
    newtab_favorite_folders_max: { kind: "number", whole: true },
    newtab_recent_folders: { kind: "boolean" },
    newtab_recent_folders_max: { kind: "number", whole: true },
    newtab_recent_tabs: { kind: "boolean" },
    newtab_recent_tabs_max: { kind: "number", whole: true },
    bridge: { kind: "boolean" },
    bridge_share_headers: { kind: "boolean" },
    bridge_share_bodies: { kind: "boolean" },
    bridge_share_attachments: { kind: "boolean" },
    bridge_share_attachment_files: { kind: "boolean" },
    bridge_share_folders: { kind: "boolean" },
    bridge_share_tags: { kind: "boolean" },
    bridge_share_contacts: { kind: "boolean" },
    bridge_allow_link_downloads: { kind: "boolean" },
    bridge_allow_drafts: { kind: "boolean" },
    bridge_allow_send: { kind: "boolean" },
    bridge_allow_actions: { kind: "boolean" },
    bridge_confirm_actions: { kind: "boolean" },
};

/** The short phrase for the kind of value each setting takes, which the name rows of `:set`, `:toggle` and `:unset` show. It sits beside the kinds, as DesertFox keeps it in the per-setting spec. */
export const SETTING_EXPECTATIONS: Record<SettingName, string> = {
    message_scroll_step_px: "a number of pixels, 1 or more",
    which_key_delay_ms: "a number of milliseconds, 0 or more",
    toast_ms: "a whole number of milliseconds, from 500 to 30000",
    toast_error_ms: "a whole number of milliseconds, from 500 to 30000",
    which_key_border: "\"style\", \"square\", \"round\" or \"chamfer\"",
    which_key_skip: "a list of key prefixes in keymap notation",
    mode_indicator: "\"always\", \"not_normal\" or \"off\"",
    mode_indicator_style: "\"classic\" or \"badge\"",
    notify_new_mail: "true or false",
    notice_show_subject: "true or false",
    theme: "the name of an Oasis theme",
    ui_style: "\"reticle\", \"neovim\", \"terminal\" or \"modern\"",
    external_editor: "true or false",
    compose_send: "true or false",
    vim_on_escape: "true or false",
    vim_wrapped_rows: "true or false",
    cmdline_prompt: "a string of 1 to 8 characters on one line",
    statusbar_widgets: "a list of \"folder\" and \"position\"",
    hint_letters: "a string of 2 or more distinct letters, without /",
    start_page: "true or false",
    newtab_clock: "true, false, \"analog\" or \"digital\"",
    newtab_clock_format: "12 or 24",
    newtab_date: "true or false",
    newtab_command_hint: "true or false",
    newtab_favorite_folders: "true or false",
    newtab_favorite_folders_max: "a whole number, 0 or more",
    newtab_recent_folders: "true or false",
    newtab_recent_folders_max: "a whole number, 0 or more",
    newtab_recent_tabs: "true or false",
    newtab_recent_tabs_max: "a whole number, 0 or more",
    bridge: "true or false",
    bridge_share_headers: "true or false",
    bridge_share_bodies: "true or false",
    bridge_share_attachments: "true or false",
    bridge_share_attachment_files: "true or false",
    bridge_share_folders: "true or false",
    bridge_share_tags: "true or false",
    bridge_share_contacts: "true or false",
    bridge_allow_link_downloads: "true or false",
    bridge_allow_drafts: "true or false",
    bridge_allow_send: "true or false",
    bridge_allow_actions: "true or false",
    bridge_confirm_actions: "true or false",
};

export const expectation_of = (name: SettingName): string => SETTING_EXPECTATIONS[name];

export const SETTING_NAMES = Object.keys(SETTING_KINDS) as SettingName[];

export const is_setting_name = (name: string): name is SettingName => Object.hasOwn(SETTING_KINDS, name);

function number_problem(value: unknown, spec: { min?: number; max?: number; whole?: boolean }): string | undefined {
    const min = spec.min ?? 0;
    const bounds = spec.max === undefined ? `of at least ${min}` : `from ${min} to ${spec.max}`;
    const ok = typeof value === "number" && Number.isFinite(value) && value >= min && (spec.max === undefined || value <= spec.max) && (!spec.whole || Number.isInteger(value));
    return ok ? undefined : `expected a ${spec.whole ? "whole " : ""}number ${bounds}`;
}

/** Why the value is not valid for the setting, or `undefined` when it is. */
export function setting_problem(name: SettingName, value: unknown): string | undefined {
    const spec = SETTING_KINDS[name];
    switch (spec.kind) {
        case "number":
            return number_problem(value, spec);
        case "boolean":
            return typeof value === "boolean" ? undefined : "expected true or false";
        case "list":
            return Array.isArray(value) && value.every((item) => typeof item === "string") ? undefined : "expected a list of text";
        case "key_list":
            return Array.isArray(value) && value.every((item) => typeof item === "string" && parse_sequence(item).error === undefined) ? undefined : "expected a list of key prefixes in keymap notation";
        case "letters":
            return typeof value === "string" && [...value].length >= 2 && new Set(value.toLowerCase()).size === [...value].length && !value.includes("/") ? undefined : "expected 2 or more distinct letters, without /";
        case "choice":
            return spec.choices.includes(value as ChoiceValue) ? undefined : `expected one of ${spec.choices.join(", ")}`;
        case "choice_list":
            return Array.isArray(value) && value.every((item) => typeof item === "string" && spec.choices.includes(item)) ? undefined : `expected a list of ${spec.choices.join(", ")}`;
        case "line":
            return typeof value === "string" && value.length >= 1 && value.length <= spec.max_length ? undefined : `expected 1 to ${spec.max_length} characters`;
    }
}

/** Keeps the valid known entries of what storage holds. Stored data is untrusted: another version or a hand edit may have written it. */
export function sanitize_settings(raw: unknown, on_problem: (message: string) => void = () => {}): Partial<Settings> {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
    const kept: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(raw)) {
        if (!is_setting_name(name)) {
            on_problem(`ignored the unknown setting "${name}"`);
            continue;
        }
        const problem = setting_problem(name, value);
        if (problem === undefined) kept[name] = value;
        else on_problem(`ignored ${name}: ${problem}`);
    }
    return kept as Partial<Settings>;
}

// Split off so it is not carried: no DesertBird runtime reads it.
const { layout_fallback: _not_carried, ...VENDORED_DEFAULTS } = DEFAULT_SETTINGS;

/** Every setting at its default: the vendored defaults DesertBird carries plus its own. */
export const SETTING_DEFAULTS: Settings = { ...VENDORED_DEFAULTS, message_scroll_step_px: MESSAGE_SCROLL_STEP_PX, notify_new_mail: false, notice_show_subject: true, mode_indicator: "always", mode_indicator_style: "classic", theme: DEFAULT_THEME, ui_style: DEFAULT_UI_STYLE, external_editor: false, compose_send: false, vim_wrapped_rows: true, cmdline_prompt: "caret", statusbar_widgets: ["folder", "position"], hint_letters: "asdfghjkl", start_page: false, newtab_favorite_folders: false, newtab_favorite_folders_max: 8, newtab_recent_folders: false, newtab_recent_folders_max: 8, bridge_share_headers: false, bridge_share_bodies: false, bridge_share_attachments: false, bridge_share_attachment_files: false, bridge_share_folders: false, bridge_share_tags: false, bridge_share_contacts: false, bridge_allow_link_downloads: false, bridge_allow_drafts: false, bridge_allow_send: false, bridge_allow_actions: false, bridge_confirm_actions: true };

export const settings_with_defaults = (overrides: Partial<Settings>): Settings => ({ ...SETTING_DEFAULTS, ...overrides });

const is_list_kind = (kind: string) => kind === "list" || kind === "key_list" || kind === "choice_list";

/** The form text of a setting value: a list reads as comma-separated text. */
export function setting_to_text(name: SettingName, value: unknown): string {
    return is_list_kind(SETTING_KINDS[name].kind) ? (value as string[]).join(", ") : String(value);
}

export type SettingParse = { value: Settings[SettingName] } | { error: string };

/** Reads the text of a setting value, from the Settings page or the command line. A list takes commas or, without a comma, spaces between items, and `[]` or nothing is the empty list. */
export function parse_setting_text(name: SettingName, text: string): SettingParse {
    const spec = SETTING_KINDS[name];
    const trimmed = text.trim();
    // A line keeps its spaces: a prompt such as "$ " needs the one at its end.
    let value: unknown = spec.kind === "line" ? text : trimmed;
    if (spec.kind === "number") value = trimmed === "" ? Number.NaN : Number(trimmed);
    else if (spec.kind === "choice") value = spec.choices.find((choice) => String(choice) === trimmed) ?? trimmed;
    else if (spec.kind === "boolean") value = trimmed === "true" ? true : trimmed === "false" ? false : trimmed;
    else if (is_list_kind(spec.kind)) value = trimmed === "[]" || trimmed === "" ? [] : trimmed.includes(",") ? trimmed.split(",").map((item) => item.trim()) : trimmed.split(/\s+/);
    const problem = setting_problem(name, value);
    return problem === undefined ? { value: value as Settings[SettingName] } : { error: problem };
}
