import { set_setting, toggle_setting, unset_setting } from "../handlers/settings.ts";
import type { SettingsApi } from "../handlers/settings.ts";
import { BOOLEAN_SETTING_NAMES } from "../config/settings_plan.ts";
import { SETTING_NAMES } from "../config/settings.ts";
import { needing, scoped } from "./define.ts";
import type { CommandGroup } from "./define.ts";

// `main` lets a message window run them too. Settings are global, so every tab kind offers the same edit. Each saves at once: the grant of a permission a setting needs is a separate command.
export const setting_commands: CommandGroup = {
    commands: needing("main", {
        "settings.set": {
            bridge: false,
            runs_in: "background",
            name: "set",
            label: "Set a setting",
            intent: "Set a setting of the options page. Without a value, show it. A list takes items split by spaces or commas, and [] is the empty list.",
            repeatable: false,
            params: [
                { name: "name", type: "string", strict: true, values: SETTING_NAMES, description: "Name the setting." },
                { name: "value", type: "string", main: true, rest: true, optional: true, value_of: "name", description: "Write the new value." },
            ],
            run: scoped<SettingsApi>((scope, args) => set_setting(scope, args as { name: string; value?: string })),
        },
        "settings.toggle": {
            bridge: false,
            runs_in: "background",
            name: "toggle",
            label: "Toggle a setting",
            intent: "Flip a true or false setting.",
            repeatable: false,
            params: [{ name: "name", type: "string", strict: true, values: BOOLEAN_SETTING_NAMES, description: "Name the setting." }],
            run: scoped<SettingsApi>((scope, args) => toggle_setting(scope, args as { name: string })),
        },
        "settings.unset": {
            bridge: false,
            runs_in: "background",
            name: "unset",
            label: "Unset a setting",
            intent: "Return a setting, or all, to its default.",
            repeatable: false,
            params: [{ name: "name", type: "string", strict: true, values: [...SETTING_NAMES, "all"], description: "Name the setting, or all." }],
            run: scoped<SettingsApi>((scope, args) => unset_setting(scope, args as { name: string })),
        },
    }),
    normal_keys: {},
};
