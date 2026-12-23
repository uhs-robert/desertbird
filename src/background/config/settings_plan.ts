// What `:set`, `:toggle`, `:unset` and `:bridge` do to the stored overrides, as pure functions: overrides in, new overrides and the toast text out. A setting equal to its default is no override, as on the Settings page.

import { SETTING_DEFAULTS, SETTING_KINDS, SETTING_NAMES, parse_setting_text, setting_to_text } from "./settings.ts";
import type { SettingName, Settings } from "./settings.ts";
import { BRIDGE_PRESET_LABELS, bridge_preset_values } from "./bridge_presets.ts";
import type { BridgePreset } from "./bridge_presets.ts";

/** `overrides` is absent when nothing changes: a value toast or a refusal. */
export interface SettingPlan {
    toast: string;
    overrides?: Partial<Settings>;
    refused?: true;
}

/** The names `:toggle` takes. */
export const BOOLEAN_SETTING_NAMES: readonly SettingName[] = SETTING_NAMES.filter((name) => SETTING_KINDS[name].kind === "boolean");

const text_of = (name: SettingName, value: unknown): string => {
    const text = setting_to_text(name, value);
    return text === "" ? "[]" : text;
};

/** The value toast of `:set name`. */
export function show(overrides: Partial<Settings>, name: SettingName): SettingPlan {
    const is_edited = Object.hasOwn(overrides, name);
    const note = is_edited ? `, default ${text_of(name, SETTING_DEFAULTS[name])}` : ", the default";
    return { toast: `${name} is ${text_of(name, is_edited ? overrides[name] : SETTING_DEFAULTS[name])}${note}` };
}

function with_value(overrides: Partial<Settings>, name: SettingName, value: unknown): Partial<Settings> {
    const { [name]: _dropped, ...rest } = overrides;
    return JSON.stringify(value) === JSON.stringify(SETTING_DEFAULTS[name]) ? rest : { ...rest, [name]: value };
}

/** No `text` shows the setting. Text that is empty or only spaces is a value like any other, since a line takes spaces. A value that does not parse is refused with the reason. */
export function plan_set(overrides: Partial<Settings>, name: SettingName, text: string | undefined): SettingPlan {
    if (text === undefined) return show(overrides, name);
    const parsed = parse_setting_text(name, text);
    if ("error" in parsed) return { toast: `${name}: ${parsed.error}`, refused: true };
    return { toast: `${name} is ${text_of(name, parsed.value)}`, overrides: with_value(overrides, name, parsed.value) };
}

export function plan_toggle(overrides: Partial<Settings>, name: SettingName): SettingPlan {
    if (SETTING_KINDS[name].kind !== "boolean") return { toast: `${name} is not a true or false setting`, refused: true };
    const value = !(Object.hasOwn(overrides, name) ? overrides[name] : SETTING_DEFAULTS[name]);
    return { toast: `${name} is ${value}`, overrides: with_value(overrides, name, value) };
}

/** `all` drops every override. */
export function plan_unset(overrides: Partial<Settings>, name: SettingName | "all"): SettingPlan {
    if (name === "all") {
        const count = Object.keys(overrides).length;
        return count === 0 ? { toast: "No settings are edited" } : { toast: `Cleared ${count} edited ${count === 1 ? "setting" : "settings"}`, overrides: {} };
    }
    if (!Object.hasOwn(overrides, name)) return { toast: `${name} is already the default, ${text_of(name, SETTING_DEFAULTS[name])}` };
    const { [name]: _dropped, ...rest } = overrides;
    return { toast: `${name} is back to the default, ${text_of(name, SETTING_DEFAULTS[name])}`, overrides: rest };
}

/** One edit of every setting the preset writes, so no reader sees half a preset. */
export function plan_bridge_preset(overrides: Partial<Settings>, preset: BridgePreset): SettingPlan {
    const values = Object.entries(bridge_preset_values(preset)) as [SettingName, boolean][];
    return { toast: `Bridge preset is ${BRIDGE_PRESET_LABELS[preset]}`, overrides: values.reduce((edited, [name, value]) => with_value(edited, name, value), overrides) };
}
