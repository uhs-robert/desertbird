import assert from "node:assert/strict";
import { test } from "node:test";
import { create_options_requests } from "../src/background/options_requests.ts";
import { plan_set } from "../src/background/config/settings_plan.ts";
import { SETTING_DEFAULTS } from "../src/background/config/settings.ts";
import type { Settings } from "../src/background/config/settings.ts";
import type { UserKeymap } from "../src/background/config/keymap.ts";

const OPTIONS_URL = "moz-extension://abc/options/options.html";

function setup(options: { keymap_delay?: (index: number) => number } = {}) {
    let overrides: Partial<Settings> = {};
    const keymaps: UserKeymap[] = [];
    const replies: [number, string][] = [];
    let keymap_writes = 0;
    const handle = create_options_requests({
        options_url: () => OPTIONS_URL,
        set_setting: async (name, text) => {
            const planned = plan_set(overrides, name, text);
            if (planned.overrides) overrides = planned.overrides;
            return planned;
        },
        set_keymap: async (user_keymap) => {
            await new Promise((resolve) => setTimeout(resolve, options.keymap_delay?.(keymap_writes++) ?? 0));
            keymaps.push(user_keymap);
        },
        set_quick_reply: async (slot, text) => void replies.push([slot, text]),
    });
    return { handle, keymaps, replies, overrides: () => overrides };
}

test("a setting from the options page is planned as :set plans it, and a refusal comes back as its message", async () => {
    const { handle, overrides } = setup();
    assert.deepEqual(await handle({ type: "options.set_setting", name: "toast_ms", text: "700" }, { url: OPTIONS_URL }), { ok: true });
    assert.deepEqual(await handle({ type: "options.set_setting", name: "toast_ms", text: String(SETTING_DEFAULTS.toast_ms) }, { url: `${OPTIONS_URL}#x` }), { ok: true });
    assert.deepEqual(overrides(), {});
    const refused = await handle({ type: "options.set_setting", name: "toast_ms", text: "soon" }, { url: OPTIONS_URL });
    assert.equal(refused?.ok, false);
    assert.equal((await handle({ type: "options.set_setting", name: "no_such", text: "1" }, { url: OPTIONS_URL }))?.ok, false);
});

test("another page writes nothing, and a message of another type is left to other handlers", async () => {
    const { handle, overrides, replies } = setup();
    assert.equal((await handle({ type: "options.set_setting", name: "toast_ms", text: "700" }, { url: "moz-extension://abc/help/help.html" }))?.ok, false);
    assert.equal((await handle({ type: "options.set_quick_reply", slot: 1, text: "x" }, {}))?.ok, false);
    assert.deepEqual(overrides(), {});
    assert.deepEqual(replies, []);
    assert.equal(handle({ type: "popup.run", command: "help.open" }, { url: OPTIONS_URL }), undefined);
});

test("keymap writes keep the order they came in, so the last change stays", async () => {
    // The first write is the slowest, so without the queue it would land last.
    const { handle, keymaps } = setup({ keymap_delay: (index) => (index === 0 ? 20 : 0) });
    const first = handle({ type: "options.set_keymap", user_keymap: { normal: { Z: { id: "msg.reply" } } } }, { url: OPTIONS_URL });
    const second = handle({ type: "options.set_keymap", user_keymap: { normal: {} } }, { url: OPTIONS_URL });
    await Promise.all([first, second]);
    assert.deepEqual(keymaps.at(-1), { normal: {} });
    assert.equal(keymaps.length, 2);
});

test("a quick reply slot must be 1 to 9", async () => {
    const { handle, replies } = setup();
    assert.deepEqual(await handle({ type: "options.set_quick_reply", slot: 2, text: "Later." }, { url: OPTIONS_URL }), { ok: true });
    for (const slot of [0, 10, 1.5]) assert.equal((await handle({ type: "options.set_quick_reply", slot, text: "x" }, { url: OPTIONS_URL }))?.ok, false);
    assert.deepEqual(replies, [[2, "Later."]]);
});

test("a failed write answers with its message", async () => {
    const handle = create_options_requests({
        options_url: () => OPTIONS_URL,
        set_setting: async () => {
            throw new Error("read only");
        },
        set_keymap: async () => {},
        set_quick_reply: async () => {},
    });
    assert.deepEqual(await handle({ type: "options.set_setting", name: "toast_ms", text: "700" }, { url: OPTIONS_URL }), { ok: false, message: "read only" });
});
