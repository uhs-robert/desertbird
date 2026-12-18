// Which key runs a command, read from the keymaps the user runs. The Quick Start text names a key by a short name from `BINDINGS`, so a rebind or an unbind reaches the page.

import { ANY_KEY } from "../../vendor/desertfox/prefix_tree.ts";
import type { TreeBranch, TreeNode } from "../../vendor/desertfox/prefix_tree.ts";
import { default_of } from "../../vendor/desertfox/registry/params.ts";
import { registry } from "../background/commands/index.ts";

/** The compiled tree of each place a key works: the mail tab, a message document and a compose window. These are the trees the runtime matches against, so a key the compiler dropped is not here. */
export type Scope = "mail" | "message" | "compose";
export type ScopedKeymaps = Record<Scope, TreeBranch | undefined>;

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
    compose_vim: { scope: "compose", id: "vim.enter" },
    compose_to: { scope: "compose", id: "compose.focus", args: { field: "to" } },
    compose_subject: { scope: "compose", id: "compose.focus", args: { field: "subject" } },
    compose_body: { scope: "compose", id: "compose.focus", args: { field: "body" } },
    help: { scope: "mail", id: "help.open" },
    whichkey: { scope: "mail", id: "help.whichkey" },
    settings: { scope: "mail", id: "options.open" },
} as const satisfies Record<string, Binding>;

export type BindingName = keyof typeof BINDINGS;

/** The args with the command's defaults filled in, so a binding that leaves a default out equals one that spells it. */
function with_defaults(id: string, args: Record<string, unknown> | undefined): Record<string, unknown> {
    const command = registry.get(id);
    const filled: Record<string, unknown> = { ...args };
    for (const param of command?.params ?? []) {
        const value = default_of(command!, param, filled);
        if (filled[param.name] === undefined && value !== undefined && typeof value !== "object") filled[param.name] = value;
    }
    return filled;
}

function same_args(id: string, found: Record<string, unknown> | undefined, wanted: Record<string, unknown> | undefined): boolean {
    const left = with_defaults(id, found);
    const right = with_defaults(id, wanted);
    const names = new Set([...Object.keys(left), ...Object.keys(right)]);
    return [...names].every((name) => JSON.stringify(left[name]) === JSON.stringify(right[name]));
}

/** Every key that runs the binding as its only step, fewest presses first. A tie keeps the tree's own order. */
export function bound_keys(keymaps: ScopedKeymaps, binding: Binding): string[][] {
    const found: string[][] = [];
    const walk = (node: TreeNode, path: string[]): void => {
        if (node.kind === "branch") {
            for (const [token, child] of Object.entries(node.children)) if (token !== ANY_KEY) walk(child, [...path, token]);
            return;
        }
        const [step] = node.steps;
        if (node.steps.length === 1 && step!.invocation.id === binding.id && same_args(binding.id, step!.invocation.args, binding.args)) found.push(path);
    };
    const root = keymaps[binding.scope];
    if (root !== undefined) walk(root, []);
    return found.sort((left, right) => left.length - right.length);
}

/** The key with the fewest presses for a binding, or `undefined` when none is bound. */
export const bound_key = (keymaps: ScopedKeymaps, name: BindingName): string | undefined => bound_keys(keymaps, BINDINGS[name])[0]?.join("");
