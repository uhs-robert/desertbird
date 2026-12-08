// Which key runs a command, read from the keymaps the user runs. The Quick Start text names a key by a short name from `BINDINGS`, so a rebind or an unbind reaches the page.

import type { KeymapConfig } from "../../vendor/desertfox/keymap.ts";
import type { KeyBinding } from "../../vendor/desertfox/invocation.ts";

/** The keymap of each place a key works: the mail tab, a message document and a compose window. */
export type Scope = "mail" | "message" | "compose";
export type ScopedKeymaps = Record<Scope, KeymapConfig>;

/** A key fits when it runs exactly this command with exactly these args and no other step. */
export type Binding = { scope: Scope; id: string; args?: Record<string, unknown> };

/** Shown where a command has no key, so a sentence never ends in an empty keycap. */
export const NOT_BOUND = "(not bound)";

export const BINDINGS = {
    down: { scope: "mail", id: "motion.down" },
    up: { scope: "mail", id: "motion.up" },
    top: { scope: "mail", id: "motion.top" },
    bottom: { scope: "mail", id: "motion.bottom" },
    archive: { scope: "mail", id: "msg.archive" },
    undo: { scope: "mail", id: "msg.undo" },
    open: { scope: "mail", id: "msg.open" },
    focus_message: { scope: "mail", id: "pane.focus", args: { pane: "message" } },
    read_down: { scope: "message", id: "message.scroll_down" },
    read_up: { scope: "message", id: "message.scroll_up" },
    read_half_page: { scope: "message", id: "message.half_page_down" },
    reply: { scope: "mail", id: "msg.reply", args: { to: "sender" } },
    new_message: { scope: "mail", id: "msg.new" },
    hint: { scope: "mail", id: "hint.window" },
    cmdline: { scope: "mail", id: "cmdline.open" },
    open_folder: { scope: "mail", id: "cmdline.open", args: { text: "open " } },
    compose_save: { scope: "compose", id: "compose.save" },
    compose_edit: { scope: "compose", id: "compose.edit_external" },
    compose_send: { scope: "compose", id: "compose.send" },
    compose_to: { scope: "compose", id: "compose.focus", args: { field: "to" } },
    compose_subject: { scope: "compose", id: "compose.focus", args: { field: "subject" } },
    compose_body: { scope: "compose", id: "compose.focus", args: { field: "body" } },
    help: { scope: "mail", id: "help.open" },
    whichkey: { scope: "mail", id: "help.whichkey" },
    settings: { scope: "mail", id: "options.open" },
} as const satisfies Record<string, Binding>;

export type BindingName = keyof typeof BINDINGS;

const same_args = (found: Record<string, unknown> | undefined, wanted: Record<string, unknown> | undefined): boolean => {
    const left = Object.entries(found ?? {});
    const right = wanted ?? {};
    return left.length === Object.keys(right).length && left.every(([name, value]) => JSON.stringify(right[name]) === JSON.stringify(value));
};

const fits = (binding: Binding, step: KeyBinding | null | undefined): boolean => {
    const only = Array.isArray(step) ? (step.length === 1 ? step[0] : undefined) : step;
    return only !== null && only !== undefined && only.id === binding.id && same_args(only.args, binding.args);
};

/** Every key that runs the binding, shortest first. A tie keeps the keymap's own order. */
export function bound_keys(keymaps: ScopedKeymaps, binding: Binding): string[] {
    const keys = Object.entries(keymaps[binding.scope].normal ?? {}).filter(([, step]) => fits(binding, step)).map(([text]) => text);
    return keys.sort((left, right) => left.length - right.length);
}

/** The shortest key of a binding, or `undefined` when none is bound. */
export const bound_key = (keymaps: ScopedKeymaps, name: BindingName): string | undefined => bound_keys(keymaps, BINDINGS[name])[0];
