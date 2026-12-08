// The logic behind the options page, free of the DOM so tests drive it directly. Every change saves at once: a setting through the edit queue of the config store, the key bindings and the quick replies through write queues of their own.

import type { KeyBinding } from "../../vendor/desertfox/invocation.ts";
import { DEFAULT_KEYMAP, is_menu_command } from "../background/commands/index.ts";
import { default_menu_keymap, menu_direction_of, menu_key_table } from "../background/commands/tab_keymaps.ts";
import { parse_sequence } from "../../vendor/desertfox/keys/notation.ts";
import { compile_effective_keymap } from "../background/config/keymap.ts";
import type { UserKeymap } from "../background/config/keymap.ts";
import { SETTING_DEFAULTS, SETTING_KINDS, SETTING_NAMES, parse_setting_text, setting_to_text } from "../background/config/settings.ts";
import { keep_chain } from "../shared/swallow.ts";
import { edit_overrides } from "../background/config/store.ts";
import type { ConfigStorage } from "../background/config/store.ts";
import { plan_set } from "../background/config/settings_plan.ts";
import type { SettingName, SettingParse, Settings } from "../background/config/settings.ts";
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

/** The default menu keys, shown in the options page apart from the thread list keys. */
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

/** The nine quick reply texts as the store keeps them. */
export interface QuickReplySlots {
    read_all(): Promise<string[]>;
    write_all(slots: string[]): Promise<void>;
}

/** Writes one slot: it reads the stored texts, changes that slot and writes them back. The writes share one queue, so two quick edits never lose each other. */
export function create_slot_writer(store: QuickReplySlots): (index: number, text: string) => Promise<void> {
    const queue = create_write_queue();
    return (index, text) =>
        queue(async () => {
            const slots = await store.read_all();
            slots[index] = text;
            await store.write_all(slots);
        });
}

export interface SettingField {
    name: SettingName;
    /** The form text of the value in force. */
    stored_text: string;
    /** Text the person typed that is not stored yet. While it is set, a refresh leaves the field alone. */
    draft?: string;
    /** The check's or the write's message, shown under the field. */
    error?: string;
}

export interface SettingsSessionDeps {
    /** Stores one setting from its form text. It rejects with a message the page can show. */
    write: (name: SettingName, text: string) => Promise<void>;
    /** Called with the field that changed, or undefined when any may have. */
    on_change: (name: SettingName | undefined) => void;
    /** True while the person is in the field, so a refresh does not move what they look at. */
    is_editing: (name: SettingName) => boolean;
}

const text_in = (overrides: Partial<Settings>, name: SettingName) => setting_to_text(name, Object.hasOwn(overrides, name) ? overrides[name] : SETTING_DEFAULTS[name]);
const message_of = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The settings form without the DOM, shaped like DesertFox's `create_settings_session`: typing only checks, a commit stores one setting, and a refresh from storage skips the fields the person is working on. */
export function create_settings_session(overrides: Partial<Settings>, deps: SettingsSessionDeps) {
    const fields = new Map<SettingName, SettingField>(SETTING_NAMES.map((name) => [name, { name, stored_text: text_in(overrides, name) }]));
    // Bumped when a commit starts. A refresh or a write answer that began before a bump is stale for that field.
    const touched = new Map<SettingName, number>();
    const bump = (name: SettingName) => touched.set(name, (touched.get(name) ?? 0) + 1).get(name)!;
    let refresh_running = false;
    let refresh_again = false;

    const field = (name: SettingName) => fields.get(name)!;

    function draft(name: SettingName, text: string): SettingParse {
        const typed = field(name);
        typed.draft = text;
        const parsed = parse_setting_text(name, text);
        if ("error" in parsed) typed.error = parsed.error;
        else delete typed.error;
        deps.on_change(name);
        return parsed;
    }

    /** Stores the text unless the check refuses it. Resolves true when the text is stored. */
    async function commit(name: SettingName, text: string): Promise<boolean> {
        const parsed = draft(name, text);
        if ("error" in parsed) return false;
        const committed = field(name);
        const sequence = bump(name);
        try {
            await deps.write(name, text);
        } catch (error) {
            if (touched.get(name) === sequence && committed.draft === text) committed.error = message_of(error);
            deps.on_change(name);
            return false;
        }
        // A later commit of this field is in flight. Its answer decides.
        if (touched.get(name) !== sequence) return true;
        committed.stored_text = setting_to_text(name, parsed.value);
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

    async function refresh_once(read: () => Promise<Partial<Settings>>): Promise<void> {
        const seen = new Map(touched);
        const stored = await read();
        for (const name of SETTING_NAMES) {
            const shown = field(name);
            if (shown.draft !== undefined || touched.get(name) !== seen.get(name) || deps.is_editing(name)) continue;
            shown.stored_text = text_in(stored, name);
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

    return { field, fields: () => [...fields.values()], draft, commit, revert, refresh };
}

export type SettingsSession = ReturnType<typeof create_settings_session>;


/** Stores one setting the way `:set` does: through the shared edit queue, on the overrides as they are in storage now, so the page never writes back a stale copy of the others. */
export async function store_setting(api: ConfigStorage, name: SettingName, text: string): Promise<void> {
    const planned = await edit_overrides(api, (overrides) => plan_set(overrides, name, text));
    if (planned.refused) throw new Error(planned.toast);
}
