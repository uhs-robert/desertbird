import assert from "node:assert/strict";
import { test } from "node:test";
import { create_settings_session, create_slot_writer, store_setting } from "../src/options/model.ts";
import type { SettingsSessionDeps } from "../src/options/model.ts";
import { SETTINGS_KEY } from "../src/background/config/store.ts";
import { SETTING_DEFAULTS } from "../src/background/config/settings.ts";
import type { SettingName, Settings } from "../src/background/config/settings.ts";

/** A write the test releases by hand, so it can act while the write is in flight. */
function held_writes() {
    const writes: { name: SettingName; text: string; release: (error?: Error) => void }[] = [];
    const write: SettingsSessionDeps["write"] = (name, text) => new Promise<void>((resolve, reject) => void writes.push({ name, text, release: (error) => (error ? reject(error) : resolve()) }));
    return { writes, write };
}

function session_with(overrides: Partial<Settings> = {}, deps: Partial<SettingsSessionDeps> = {}) {
    const changes: (SettingName | undefined)[] = [];
    const held = held_writes();
    const session = create_settings_session(overrides, { write: held.write, on_change: (name) => void changes.push(name), is_editing: () => false, ...deps });
    return { session, changes, ...held };
}

test("a valid commit writes one name and clears the draft", async () => {
    const { session, writes } = session_with();
    const committed = session.commit("toast_ms", "700");
    assert.deepEqual(writes.map(({ name, text }) => [name, text]), [["toast_ms", "700"]]);
    writes[0]!.release();
    assert.equal(await committed, true);
    assert.deepEqual(session.field("toast_ms"), { name: "toast_ms", stored_text: "700" });
});

test("an invalid commit writes nothing, keeps the text and sets the error", async () => {
    const { session, writes } = session_with({ toast_ms: 800 });
    assert.equal(await session.commit("toast_ms", "soon"), false);
    assert.equal(writes.length, 0);
    const field = session.field("toast_ms");
    assert.equal(field.draft, "soon");
    assert.equal(field.stored_text, "800");
    assert.match(field.error!, /whole number/);
});

test("revert drops the draft, so the stored value shows, and keeps the reason", () => {
    const { session } = session_with();
    session.draft("external_editor", "true");
    session.revert("external_editor", "not granted");
    assert.deepEqual(session.field("external_editor"), { name: "external_editor", stored_text: "false", error: "not granted" });
});

test("a draft typed while a write is in flight survives the write's answer", async () => {
    const { session, writes } = session_with();
    const committed = session.commit("toast_ms", "700");
    session.draft("toast_ms", "70");
    writes[0]!.release();
    await committed;
    const field = session.field("toast_ms");
    assert.equal(field.stored_text, "700");
    assert.equal(field.draft, "70");
});

test("a failed write shows its message under the field", async () => {
    const { session, writes } = session_with();
    const committed = session.commit("toast_ms", "700");
    writes[0]!.release(new Error("read only"));
    assert.equal(await committed, false);
    assert.equal(session.field("toast_ms").error, "read only");
});

test("a refresh skips the field with a draft, the field in focus and a field whose write began after the read", async () => {
    let editing: SettingName | undefined = "toast_error_ms";
    const { session, writes } = session_with({}, { is_editing: (name) => name === editing });
    session.draft("toast_ms", "12");
    let release_read = (_value: Partial<Settings>) => {};
    const refreshed = session.refresh(() => new Promise((resolve) => void (release_read = resolve)));
    const committed = session.commit("which_key_delay_ms", "300");
    release_read({ toast_ms: 900, toast_error_ms: 4000, which_key_delay_ms: 50, layout_fallback: true });
    await refreshed;
    assert.equal(session.field("toast_ms").draft, "12");
    assert.notEqual(session.field("toast_ms").stored_text, "900");
    assert.notEqual(session.field("toast_error_ms").stored_text, "4000");
    assert.notEqual(session.field("which_key_delay_ms").stored_text, "50");
    assert.equal(session.field("layout_fallback").stored_text, "true");
    writes[0]!.release();
    await committed;
    editing = undefined;
    await session.refresh(async () => ({ toast_error_ms: 4000 }));
    assert.equal(session.field("toast_error_ms").stored_text, "4000");
});

test("two quick commits end on the second value, whatever order the writes answer in", async () => {
    const { session, writes } = session_with();
    const first = session.commit("layout_fallback", "true");
    const second = session.commit("layout_fallback", "false");
    writes[1]!.release();
    writes[0]!.release();
    await Promise.all([first, second]);
    assert.deepEqual(session.field("layout_fallback"), { name: "layout_fallback", stored_text: "false" });
});

/** A `storage.local` in memory for the store's write path. */
function memory_storage(initial: Record<string, unknown> = {}) {
    const backing: Record<string, unknown> = { ...initial };
    return {
        backing,
        storage: {
            local: {
                get: async (keys: string | string[]) => Object.fromEntries((typeof keys === "string" ? [keys] : keys).filter((key) => key in backing).map((key) => [key, structuredClone(backing[key])])),
                set: async (items: Record<string, unknown>) => void Object.assign(backing, structuredClone(items)),
            },
            onChanged: { addListener: () => {} },
        },
    };
}

test("store_setting changes one name of the stored overrides and drops a value equal to its default", async () => {
    const api = memory_storage({ [SETTINGS_KEY]: { toast_ms: 900, which_key_delay_ms: 300 } });
    await store_setting(api, "layout_fallback", String(!SETTING_DEFAULTS.layout_fallback));
    await store_setting(api, "toast_ms", String(SETTING_DEFAULTS.toast_ms));
    assert.deepEqual(api.backing[SETTINGS_KEY], { which_key_delay_ms: 300, layout_fallback: !SETTING_DEFAULTS.layout_fallback });
    await assert.rejects(store_setting(api, "toast_ms", "soon"), /toast_ms: /);
});

test("a quick reply commit changes its one slot, and two quick commits both land", async () => {
    let stored = ["a", "b", "c", "", "", "", "", "", ""];
    const store = {
        read_all: async () => [...stored],
        write_all: async (slots: string[]) => {
            await new Promise((resolve) => setTimeout(resolve, 0));
            stored = [...slots];
        },
    };
    const write_slot = create_slot_writer(store);
    await Promise.all([write_slot(0, "first"), write_slot(2, "third")]);
    assert.deepEqual(stored.slice(0, 4), ["first", "b", "third", ""]);
});
