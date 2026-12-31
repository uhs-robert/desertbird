import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG_VERSION, MIGRATIONS } from "../src/background/config/migrations.ts";
import { SETTINGS_KEY, VERSION_KEY, create_config_store } from "../src/background/config/store.ts";

const LAYOUT_FALLBACK_VERSION = 5;
const step = MIGRATIONS[LAYOUT_FALLBACK_VERSION - 2]!;

test("the config version counts the layout_fallback step", () => {
    assert.equal(CONFIG_VERSION, LAYOUT_FALLBACK_VERSION);
});

for (const value of [true, false]) {
    test(`a stored layout_fallback of ${value} goes and the other settings stay`, () => {
        const stored = { [SETTINGS_KEY]: { toast_ms: 900, layout_fallback: value, vim_wrapped_rows: false }, other: { layout_fallback: value } };
        const once = step(stored);
        assert.deepEqual(once, { [SETTINGS_KEY]: { toast_ms: 900, vim_wrapped_rows: false }, other: { layout_fallback: value } });
        assert.deepEqual(step(once), once);
    });
}

test("data with no layout_fallback, or no settings at all, comes back as it was", () => {
    for (const stored of [{ [SETTINGS_KEY]: { toast_ms: 900 } }, {}, { [SETTINGS_KEY]: [] }, { [SETTINGS_KEY]: null }]) assert.deepEqual(step(stored), stored);
});

test("the store deletes the value from a version 4 record on read and stamps the new version", async () => {
    const stored: Record<string, unknown> = { [VERSION_KEY]: 4, [SETTINGS_KEY]: { toast_ms: 900, layout_fallback: false } };
    const api = {
        storage: {
            local: {
                get: async (keys: string[]) => Object.fromEntries(keys.filter((key) => key in stored).map((key) => [key, structuredClone(stored[key])])),
                set: async (items: Record<string, unknown>) => void Object.assign(stored, structuredClone(items)),
            },
            onChanged: { addListener: () => undefined },
        },
    };
    await create_config_store(api).read();
    assert.equal(stored[VERSION_KEY], CONFIG_VERSION);
    assert.deepEqual(stored[SETTINGS_KEY], { toast_ms: 900 });
});
