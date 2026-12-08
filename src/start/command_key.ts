// The key that opens the command line, read from the stored keymap the way the help page reads it. A keymap with no such key gives undefined. A failed read rejects, and the page keeps the key it drew.

import { effective_keymap } from "../background/config/keymap.ts";
import { create_config_store } from "../background/config/store.ts";
import type { ConfigStorage } from "../background/config/store.ts";
import type { UserKeymap } from "../background/config/keymap.ts";

export type CommandKeyReader = () => Promise<string | undefined>;

const COMMAND_LINE_ID = "cmdline.open";

/** The first key that runs the command line with no preset text. `:mt` and the like open it with text, so they are not the key to name. */
export function command_line_key(user_keymap: UserKeymap): string | undefined {
    for (const [keys, binding] of Object.entries(effective_keymap(user_keymap).normal ?? {})) {
        const steps = binding === null || binding === undefined ? [] : Array.isArray(binding) ? binding : [binding];
        const [step] = steps;
        if (steps.length === 1 && step?.id === COMMAND_LINE_ID && Object.keys(step.args ?? {}).length === 0) return keys;
    }
    return undefined;
}

export const command_key_reader = (api: ConfigStorage): CommandKeyReader => async () => command_line_key((await create_config_store(api).read()).user_keymap);
