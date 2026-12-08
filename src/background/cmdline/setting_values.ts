// The values `:set name <Tab>` offers, read from the setting's kind: true and false, the choices, or the items of a choice list. A number, a line and a free list offer nothing, since any value in range is valid.

import { SETTING_DEFAULTS, SETTING_KINDS, is_setting_name, setting_to_text } from "../config/settings.ts";

export interface SettingValue {
    value: string;
    description: string;
}

export function setting_values(name: string): SettingValue[] {
    if (!is_setting_name(name)) return [];
    const spec = SETTING_KINDS[name];
    const default_text = setting_to_text(name, SETTING_DEFAULTS[name]);
    const described = (value: string): SettingValue => ({ value, description: value === default_text ? "default" : "" });
    if (spec.kind === "boolean") return ["true", "false"].map(described);
    if (spec.kind === "choice") return spec.choices.map((choice) => described(String(choice)));
    if (spec.kind === "choice_list") return spec.choices.map((choice) => ({ value: choice, description: "" }));
    return [];
}
