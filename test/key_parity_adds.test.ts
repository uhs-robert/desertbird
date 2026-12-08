import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_KEYMAP } from "../src/background/commands/index.ts";
import { default_keymap_of } from "../src/background/commands/tab_keymaps.ts";
import type { TabKind } from "../src/background/commands/tab_keymaps.ts";

const tab_keys = {
    gT: { id: "tab.prev", label: "Previous tab" },
    gl: { id: "tab.alternate", label: "Last used tab" },
    g0: { id: "tab.switch", args: { tab: "1" }, label: "First tab" },
    "g$": { id: "tab.goto", args: { index: -1 }, label: "Last tab" },
    "[T": { id: "tab.switch", args: { tab: "1" }, label: "First tab" },
    "]T": { id: "tab.goto", args: { index: -1 }, label: "Last tab" },
    "<<": { id: "tab.move", args: { offset: -1 }, label: "Move tab left" },
    ">>": { id: "tab.move", args: { offset: 1 }, label: "Move tab right" },
    tt: { id: "cmdline.open", args: { text: "tab " }, label: "Switch tab" },
};
const line_keys = {
    ",,": { id: "cmdline.open", label: "Command palette" },
    ",t": { id: "cmdline.open", args: { text: "toggle " }, label: "Toggle a setting" },
};
const find_keys = { "<C-g>": { id: "message.find_next" }, "<CS-g>": { id: "message.find_prev" } };
const help_key = { "<F1>": { id: "help.open", label: "Help" } };
const history_keys = { "]j": { id: "jump.forward" }, "[j": { id: "jump.back" } };
const folder_key = { ",e": { id: "pane.focus", args: { pane: "folders" }, label: "Folder pane" } };

function assert_bound(keymap: Record<string, unknown>, expected: Record<string, unknown>, where: string) {
    for (const [keys, binding] of Object.entries(expected)) assert.deepEqual(keymap[keys], binding, `${where} ${keys}`);
}

test("the cheap parity keys bind in the mail tab", () => {
    const mail = DEFAULT_KEYMAP.normal ?? {};
    for (const keys of [tab_keys, line_keys, help_key, history_keys, folder_key]) assert_bound(mail, keys, "mail");
    for (const keys of Object.keys(find_keys)) assert.equal(mail[keys], undefined, `mail ${keys}`);
});

test("the cheap parity keys bind in the trees whose commands run there", () => {
    for (const kind of ["message", "own"] as TabKind[]) {
        const keymap = default_keymap_of(kind).normal ?? {};
        for (const keys of [tab_keys, line_keys, find_keys, help_key, folder_key]) assert_bound(keymap, keys, kind);
    }
    assert_bound(default_keymap_of("page").normal ?? {}, { ...tab_keys, ...line_keys, ...help_key }, "page");
    const window = default_keymap_of("window").normal ?? {};
    assert_bound(window, { ...find_keys, ...help_key, ...line_keys }, "window");
    for (const keys of ["gT", "g0", "<<", "tt", ",e"]) assert.equal(window[keys], undefined, `window ${keys}`);
});
