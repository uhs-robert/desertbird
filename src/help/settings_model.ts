// The logic behind the Settings page, free of the DOM so tests drive it directly. Every change saves at once: the page sends it to the background, which writes it.

import type { KeyBinding } from "../../vendor/desertfox/invocation.ts";
import { DEFAULT_KEYMAP, is_menu_command } from "../background/commands/index.ts";
import { default_menu_keymap, menu_direction_of, menu_key_table } from "../background/commands/tab_keymaps.ts";
import { parse_sequence } from "../../vendor/desertfox/keys/notation.ts";
import { compile_effective_keymap } from "../background/config/keymap.ts";
import type { UserKeymap } from "../background/config/keymap.ts";
import { SETTING_DEFAULTS, SETTING_KINDS, SETTING_NAMES, parse_setting_text, setting_to_text } from "../background/config/settings.ts";
import { keep_chain } from "../shared/swallow.ts";
import type { SettingName, SettingParse, Settings } from "../background/config/settings.ts";
import { bridge_preset_values, current_bridge_preset } from "../background/config/bridge_presets.ts";
import type { BridgePreset } from "../background/config/bridge_presets.ts";
import { SETTING_HELP } from "../background/config/setting_help.ts";
import { SETTING_DOCS } from "../background/config/setting_docs.ts";

// The parser and the form text moved to the config folder, where the `:set` command shares them.
export { parse_setting_text, setting_to_text };
export type { SettingParse } from "../background/config/settings.ts";

export interface FieldRow {
    name: SettingName;
    label: string;
    summary: string;
    long_text: string;
}

/** The text of each setting row, in the order of the form. */
export function field_rows(): FieldRow[] {
    return (Object.keys(SETTING_KINDS) as SettingName[]).map((name) => ({ name, ...SETTING_HELP[name], long_text: SETTING_DOCS[name] }));
}

export interface SettingsGroup {
    title: string;
    intro: string;
    /** A setting belongs to the first group with a prefix its name starts with. */
    prefixes: string[];
}

/** The topics of the Settings page, in page order. No group takes what is left over: a setting that matches none fails `test/settings_model.test.ts`, so each new setting names its topic. */
export const GROUPS: SettingsGroup[] = [
    { title: "Appearance", intro: "Colors, the look of the panels, the mode label and the which-key panel.", prefixes: ["theme", "ui_style", "mode_indicator", "which_key_"] },
    { title: "Start page", intro: "What the DesertBird start page shows.", prefixes: ["start_page", "newtab_"] },
    { title: "Command line", intro: "How the command line looks and what it shows at its right end.", prefixes: ["cmdline_", "statusbar_"] },
    { title: "Keys and hints", intro: "How far a key scrolls, which letters label hints and how other layouts type keys.", prefixes: ["message_scroll_", "hint_", "layout_"] },
    { title: "Notices", intro: "Which events show a notice and how long it stays.", prefixes: ["toast_", "notify_", "notice_"] },
    { title: "Compose", intro: "Writing and sending in a compose window.", prefixes: ["external_editor", "compose_", "vim_"] },
    { title: "Bridge", intro: "What outside programs may read and do through the native host, an optional small Linux program.", prefixes: ["bridge"] },
];

/** The group a setting belongs to, or undefined when no prefix matches. */
export const group_of = (name: SettingName): SettingsGroup | undefined => GROUPS.find((group) => group.prefixes.some((prefix) => name.startsWith(prefix)));

export interface BindingRow {
    keys: string;
    command: string;
    /** JSON text of the args, empty for none. */
    args: string;
}

export interface BindingEdits {
    /** Default key sequences the user unbinds. */
    removed: string[];
    /** The user's own bindings, which also replace a default of the same keys. */
    rows: BindingRow[];
}

const single = (binding: KeyBinding | null | undefined) => (binding && !Array.isArray(binding) ? binding : undefined);

export function default_rows(): BindingRow[] {
    return Object.entries(DEFAULT_KEYMAP.normal ?? {}).flatMap(([keys, binding]) => {
        const one = single(binding);
        return one ? [{ keys, command: one.id, args: one.args ? JSON.stringify(one.args) : "" }] : [];
    });
}

/** The default menu keys, shown on the Settings page apart from the thread list keys. */
export function default_menu_rows(): BindingRow[] {
    return Object.entries(default_menu_keymap().normal ?? {}).flatMap(([keys, binding]) => {
        const one = single(binding);
        return one ? [{ keys, command: one.id, args: "" }] : [];
    });
}

/** The edits of the `menu` section of the user keymap, which `edits_from_user_keymap` leaves out. */
export const menu_edits_from_user_keymap = (user: UserKeymap): BindingEdits => edits_from_user_keymap(user.menu ? { normal: user.menu } : {});

export function edits_from_user_keymap(user: UserKeymap): BindingEdits {
    const entries = Object.entries(user.normal ?? {});
    return {
        removed: entries.filter(([, binding]) => binding === null).map(([keys]) => keys),
        rows: entries.flatMap(([keys, binding]) => {
            const one = single(binding);
            return one ? [{ keys, command: one.id, args: one.args ? JSON.stringify(one.args) : "" }] : [];
        }),
    };
}

/** Whether the compiled tree runs the row's command on the row's keys. The tree says it, so no compiler message is parsed. */
function binding_is_active(root: unknown, row: BindingRow): boolean {
    const { tokens } = parse_sequence(row.keys.trim());
    let node = root as { kind?: string; children?: Record<string, unknown>; steps?: { invocation: { id: string } }[] } | undefined;
    for (const token of tokens ?? []) node = node?.children?.[token] as typeof node;
    return node?.kind === "leaf" && node.steps?.[0]?.invocation.id === row.command.trim();
}


export interface BindingCheck {
    /** The valid rows only, ready to store. */
    user_keymap: UserKeymap;
    /** One message per invalid row. A blank row the person just added is left out of the keymap and has no message. */
    row_errors: Map<BindingRow, string>;
    /** Compiler messages that block nothing, such as a default key skipped because of a user key. */
    messages: string[];
}

const is_blank = (row: BindingRow) => row.keys.trim() === "" && row.command.trim() === "" && row.args.trim() === "";

function normal_row_problem(row: BindingRow): string | undefined {
    if (row.keys.trim() === "" || row.command.trim() === "") return "every binding needs keys and a command";
    if (is_menu_command(row.command.trim())) return "a menu command belongs in the menu keys section";
    if (row.args.trim() === "") return undefined;
    let args: unknown;
    try {
        args = JSON.parse(row.args);
    } catch {
        return "the args are not valid JSON";
    }
    return typeof args === "object" && args !== null && !Array.isArray(args) ? undefined : "the args must be a JSON object";
}

const binding_of = (row: BindingRow): KeyBinding => ({ id: row.command.trim(), ...(row.args.trim() !== "" && { args: JSON.parse(row.args) as Record<string, unknown> }) });

/** Checks each binding row on its own and builds the user keymap from the valid ones, so one bad row never holds back the others. A row the compiled tree does not run counts as invalid, so a typo never reaches storage. */
export function check_bindings(edits: BindingEdits, settings: Partial<Settings> = {}, menu_edits: BindingEdits = { removed: [], rows: [] }): BindingCheck {
    const row_errors = new Map<BindingRow, string>();
    const keep_if_valid = (row: BindingRow, problem: string | undefined) => {
        if (is_blank(row)) return false;
        if (problem !== undefined) row_errors.set(row, problem);
        return problem === undefined;
    };
    let normal_rows = edits.rows.filter((row) => keep_if_valid(row, normal_row_problem(row)));
    const menu_rows = menu_edits.rows.filter((row) => keep_if_valid(row, row.keys.trim() === "" || row.command.trim() === "" ? "every menu key needs a key and a command" : undefined));
    // The table keeps a key only when it is one typed character that runs a menu command.
    const typed_menu_keys = menu_key_table(Object.fromEntries(menu_rows.map((row) => [row.keys.trim(), { id: row.command.trim() }])));
    const good_menu_rows = menu_rows.filter((row) => keep_if_valid(row, is_menu_command(row.command.trim()) && typed_menu_keys[row.keys.trim()] === menu_direction_of(row.command.trim()) ? undefined : "must be one typed character and a menu command"));
    const keymap_of = (rows: BindingRow[]): UserKeymap => {
        const normal: NonNullable<UserKeymap["normal"]> = Object.fromEntries(edits.removed.map((keys) => [keys, null]));
        for (const row of rows) normal[row.keys.trim()] = binding_of(row);
        const menu: NonNullable<UserKeymap["menu"]> = Object.fromEntries(menu_edits.removed.map((keys) => [keys, null]));
        for (const row of good_menu_rows) menu[row.keys.trim()] = { id: row.command.trim() };
        return { normal, ...(Object.keys(menu).length > 0 && { menu }) };
    };
    let result = compile_effective_keymap(keymap_of(normal_rows), settings);
    const skipped = normal_rows.filter((row) => !binding_is_active(result.compiled.modes.normal, row));
    for (const row of skipped) {
        const reason = result.warnings.find((warning) => warning.includes(`"${row.keys.trim()}"`));
        row_errors.set(row, reason ?? "the keys do not run this command");
    }
    if (skipped.length > 0) {
        normal_rows = normal_rows.filter((row) => !skipped.includes(row));
        result = compile_effective_keymap(keymap_of(normal_rows), settings);
    }
    return { user_keymap: keymap_of(normal_rows), row_errors, messages: result.warnings };
}

/** Runs writes one at a time, in call order, so the last action decides what storage holds. A failed write does not stop the ones behind it. */
export function create_write_queue(): <T>(step: () => Promise<T>) => Promise<T> {
    let tail: Promise<void> = Promise.resolve();
    return (step) => {
        const run = tail.then(step);
        tail = keep_chain(run);
        return run;
    };
}

export interface SettingField {
    name: SettingName;
    /** The form text of the value in storage, as far as the page knows. A refresh keeps it current even while the person edits the field. */
    stored_text: string;
    /** Text the person typed or picked that is not stored yet. The field shows it in place of `stored_text`. */
    draft?: string;
    /** The check's or the write's message, shown under the field. */
    error?: string;
}

export interface SettingsSessionDeps {
    /** Has one setting stored from its form text. It rejects with a message the page can show. */
    write: (name: SettingName, text: string) => Promise<void>;
    /** Has a bridge preset stored in one write. It rejects with a message the page can show. */
    write_preset: (preset: BridgePreset) => Promise<void>;
    /** Called with the field that changed, or undefined when any may have. */
    on_change: (name: SettingName | undefined) => void;
}

const text_in = (overrides: Partial<Settings>, name: SettingName) => setting_to_text(name, Object.hasOwn(overrides, name) ? overrides[name] : SETTING_DEFAULTS[name]);
/** Whether a setting's form text is not the text of its default. */
export const is_changed = (name: SettingName, text: string): boolean => text !== setting_to_text(name, SETTING_DEFAULTS[name]);
const message_of = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The settings form without the DOM, shaped like DesertFox's `create_settings_session`. Typing only checks. A commit stores one setting. A refresh moves the stored value of every field, and a field with a draft goes on showing the draft. */
export function create_settings_session(overrides: Partial<Settings>, deps: SettingsSessionDeps) {
    const fields = new Map<SettingName, SettingField>(SETTING_NAMES.map((name) => [name, { name, stored_text: text_in(overrides, name) }]));
    // Per field: the number of the last commit started, of the last one stored, and the commits still waiting for their answer.
    const started = new Map<SettingName, number>();
    const landed = new Map<SettingName, number>();
    const in_flight = new Map<SettingName, number>();
    let refresh_running = false;
    let refresh_again = false;

    const field = (name: SettingName) => fields.get(name)!;
    const count = (map: Map<SettingName, number>, name: SettingName, step: number) => map.set(name, (map.get(name) ?? 0) + step).get(name)!;

    function check(name: SettingName, text: string): SettingParse {
        const edited = field(name);
        edited.draft = text;
        const parsed = parse_setting_text(name, text);
        if ("error" in parsed) edited.error = parsed.error;
        else delete edited.error;
        return parsed;
    }

    /** Marks the person's typing: the check runs, nothing is stored. Text back at the stored value is no draft, unless a write of the field is in flight. */
    function draft(name: SettingName, text: string): void {
        const edited = field(name);
        check(name, text);
        if (text === edited.stored_text && (in_flight.get(name) ?? 0) === 0) {
            delete edited.draft;
            delete edited.error;
        }
        deps.on_change(name);
    }

    /** Stores the text unless the check refuses it. Resolves true when the text is stored. */
    async function commit(name: SettingName, text: string): Promise<boolean> {
        const parsed = check(name, text);
        deps.on_change(name);
        if ("error" in parsed) return false;
        const committed = field(name);
        const sequence = count(started, name, 1);
        count(in_flight, name, 1);
        try {
            await deps.write(name, text);
        } catch (error) {
            // A later commit of this field is in flight. Its answer decides what shows.
            if (started.get(name) === sequence && committed.draft === text) committed.error = message_of(error);
            deps.on_change(name);
            return false;
        } finally {
            count(in_flight, name, -1);
        }
        // An answer can overtake an earlier one, so only a newer stored write moves the stored value.
        if (sequence > (landed.get(name) ?? 0)) {
            landed.set(name, sequence);
            committed.stored_text = setting_to_text(name, parsed.value);
        }
        // The person typed again while the write was in flight. That draft and its check stay.
        if (committed.draft === text) {
            delete committed.draft;
            delete committed.error;
        }
        deps.on_change(name);
        return true;
    }

    /** Drops the draft, so the field shows the stored value again, and shows why. */
    function revert(name: SettingName, message: string): void {
        delete field(name).draft;
        field(name).error = message;
        deps.on_change(name);
    }

    /** Stores a bridge preset. It replaces the unsaved edits of the settings it writes, and counts as a commit of each, so an older answer or read never moves them back. It rejects when nothing was written. */
    async function commit_preset(preset: BridgePreset): Promise<void> {
        const written = Object.entries(bridge_preset_values(preset)) as [SettingName, boolean][];
        const sequences = written.map(([name]) => {
            delete field(name).draft;
            delete field(name).error;
            count(in_flight, name, 1);
            return count(started, name, 1);
        });
        deps.on_change(undefined);
        try {
            await deps.write_preset(preset);
        } finally {
            for (const [name] of written) count(in_flight, name, -1);
        }
        written.forEach(([name, value], index) => {
            if (sequences[index]! <= (landed.get(name) ?? 0)) return;
            landed.set(name, sequences[index]!);
            field(name).stored_text = String(value);
        });
        deps.on_change(undefined);
    }

    /** The preset the stored values match, whatever is being edited. */
    function bridge_preset() {
        const stored = SETTING_NAMES.map((name) => [name, field(name).stored_text === "true"]);
        return current_bridge_preset(Object.fromEntries(stored) as Parameters<typeof current_bridge_preset>[0]);
    }

    async function refresh_once(read: () => Promise<Partial<Settings>>): Promise<void> {
        const landed_before_read = new Map(landed);
        const stored = await read();
        for (const name of SETTING_NAMES) {
            // A commit of the field stored its value after this read began, so the read is older than the field.
            if (landed.get(name) !== landed_before_read.get(name)) continue;
            field(name).stored_text = text_in(stored, name);
        }
        deps.on_change(undefined);
    }

    // One write sets off several storage events, so overlapping calls share one more pass.
    async function refresh(read: () => Promise<Partial<Settings>>): Promise<void> {
        if (refresh_running) {
            refresh_again = true;
            return;
        }
        refresh_running = true;
        try {
            do {
                refresh_again = false;
                await refresh_once(read);
            } while (refresh_again);
        } finally {
            refresh_running = false;
        }
    }

    return { field, fields: () => [...fields.values()], draft, commit, commit_preset, bridge_preset, revert, refresh };
}

export type SettingsSession = ReturnType<typeof create_settings_session>;
