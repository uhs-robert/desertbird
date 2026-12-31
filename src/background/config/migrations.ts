// Stored data carries a version. Each change to its shape adds one step here, so an installed copy keeps working after an update.

import { parse_sequence } from "../../../vendor/desertfox/keys/notation.ts";
import { SETTINGS_STORAGE_KEY } from "../../shared/protocol.ts";
import { TOAST_MAX_MS, TOAST_MIN_MS } from "./settings.ts";

export type StoredConfig = Record<string, unknown>;

const SETTINGS_KEY = SETTINGS_STORAGE_KEY;

/** Version 2 bounds the toast times and checks `which_key_skip`, which version 1 stored unchecked. A stored value that breaks the new rule would be dropped and reset to the default, so the toast times are clamped and rounded instead, and only the skip entries that are not key sequences go. */
const bound_settings: Migration = (stored) => {
    const settings = stored[SETTINGS_KEY];
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return stored;
    const next: Record<string, unknown> = { ...settings };
    for (const name of ["toast_ms", "toast_error_ms"]) {
        const value = next[name];
        if (typeof value === "number" && Number.isFinite(value)) next[name] = Math.min(TOAST_MAX_MS, Math.max(TOAST_MIN_MS, Math.round(value)));
    }
    const skip = next["which_key_skip"];
    if (Array.isArray(skip)) next["which_key_skip"] = skip.filter((entry) => typeof entry === "string" && parse_sequence(entry).error === undefined);
    return { ...stored, [SETTINGS_KEY]: next };
};

const USER_KEYMAP_STORAGE_KEY = "desertbird_user_keymap";

/** The default pane keys that moved from `w` to `e`, and `gm` (focus the message pane), which gave way to the fetch keys. */
const MOVED_PANE_KEYS: readonly (readonly [from: string, to: string])[] = [["wh", "eh"], ["wl", "el"], ["wm", "eM"], ["wf", "eF"], ["wr", "er"], ["gm", "em"]];

const token_form = (sequence: string): string => parse_sequence(sequence).tokens?.join(" ") ?? sequence;

/** Version 3 follows the pane keys to `e`. A stored `null` on a default that moved (`wh wl wm wf wr`, and `gm` for the message pane focus) would unbind nothing now, so the `null` moves to the key the command has. A row that is not `null` stays: `w` is free, and a row on `gm` is the user's own choice. The new key keeps a row the user already has, and a row on bare `e` stays too, because the compiler drops the pane keys under it and warns. The rows are matched by their parsed keys, so any spelling moves. */
const move_pane_keys: Migration = (stored) => {
    const keymap = stored[USER_KEYMAP_STORAGE_KEY];
    if (typeof keymap !== "object" || keymap === null || Array.isArray(keymap)) return stored;
    const normal = (keymap as { normal?: unknown }).normal;
    if (typeof normal !== "object" || normal === null || Array.isArray(normal)) return stored;
    const next: Record<string, unknown> = { ...normal };
    const has_row = (key: string): boolean => Object.keys(next).some((spelled) => token_form(spelled) === token_form(key));
    for (const [from, to] of MOVED_PANE_KEYS) {
        const old_row = Object.keys(next).find((spelled) => token_form(spelled) === token_form(from) && next[spelled] === null);
        if (old_row === undefined) continue;
        delete next[old_row];
        if (!has_row(to)) next[to] = null;
    }
    return { ...stored, [USER_KEYMAP_STORAGE_KEY]: { ...keymap, normal: next } };
};

/** Version 4 moves the folder pane toggle from `eF` to `eE`. Unlike version 3 it moves a user binding too, because `eF` held the default and a row there is a choice about that key. A `null` that unbinds the default moves to `eE` and a user binding moves with it. A row the user already has on `eE` wins: the `eF` row then goes if it is a `null` and stays if it is a binding, so no binding is lost. */
const move_folder_toggle: Migration = (stored) => {
    const keymap = stored[USER_KEYMAP_STORAGE_KEY];
    if (typeof keymap !== "object" || keymap === null || Array.isArray(keymap)) return stored;
    const normal = (keymap as { normal?: unknown }).normal;
    if (typeof normal !== "object" || normal === null || Array.isArray(normal)) return stored;
    const next: Record<string, unknown> = { ...normal };
    const old_row = Object.keys(next).find((spelled) => token_form(spelled) === token_form("eF"));
    if (old_row === undefined) return stored;
    const has_new_row = Object.keys(next).some((spelled) => token_form(spelled) === token_form("eE"));
    if (!has_new_row) {
        next["eE"] = next[old_row];
        delete next[old_row];
    } else if (next[old_row] === null) delete next[old_row];
    return { ...stored, [USER_KEYMAP_STORAGE_KEY]: { ...keymap, normal: next } };
};

/** Version 5 deletes the stored `layout_fallback`, a setting that was removed. Left in place it would be reported as unknown on every read. */
const drop_layout_fallback: Migration = (stored) => {
    const settings = stored[SETTINGS_KEY];
    if (typeof settings !== "object" || settings === null || Array.isArray(settings) || !("layout_fallback" in settings)) return stored;
    const { layout_fallback: _removed, ...kept } = settings as Record<string, unknown>;
    return { ...stored, [SETTINGS_KEY]: kept };
};

/** `MIGRATIONS[n]` turns data at version `n + 1` into version `n + 2`. Version 1 is the first shape, so the list starts empty. */
export type Migration = (stored: StoredConfig) => StoredConfig;
export const MIGRATIONS: readonly Migration[] = [bound_settings, move_pane_keys, move_folder_toggle, drop_layout_fallback];

export const CONFIG_VERSION = MIGRATIONS.length + 1;

/** A record with no version key is version 1: the key came with the first shape. */
export const FIRST_VERSION = 1;

export interface MigrationResult {
    stored: StoredConfig;
    /** The version the data ends at. A version above `target` means a newer add-on wrote it: the data stays as it is. */
    version: number;
    changed: boolean;
}

export function migrate(stored: StoredConfig, from_version: number, migrations: readonly Migration[] = MIGRATIONS): MigrationResult {
    const target = migrations.length + 1;
    if (from_version >= target) return { stored, version: from_version, changed: false };
    let current = stored;
    for (let version = from_version; version < target; version++) current = migrations[version - 1]!(current);
    return { stored: current, version: target, changed: true };
}
