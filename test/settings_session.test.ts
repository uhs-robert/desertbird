import assert from "node:assert/strict";
import { test } from "node:test";
import { create_settings_session } from "../src/help/settings_model.ts";
import type { SettingsSessionDeps } from "../src/help/settings_model.ts";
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
    const session = create_settings_session(overrides, { write: held.write, write_preset: async () => {}, on_change: (name) => void changes.push(name), ...deps });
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

test("a refresh moves the stored value of every field, and a field with a draft goes on showing the draft", async () => {
    const { session } = session_with();
    session.draft("toast_ms", "12");
    await session.refresh(async () => ({ toast_ms: 900, vim_wrapped_rows: false }));
    assert.equal(session.field("toast_ms").draft, "12");
    assert.equal(session.field("toast_ms").stored_text, "900");
    assert.equal(session.field("vim_wrapped_rows").stored_text, "false");
    // Typing back to the stored value ends the draft, so the field shows what is stored.
    session.draft("toast_ms", "900");
    assert.deepEqual(session.field("toast_ms"), { name: "toast_ms", stored_text: "900" });
});

test("a refresh that read storage before a commit landed does not undo the committed value", async () => {
    const { session, writes } = session_with();
    const committed = session.commit("toast_ms", "700");
    let release_read = (_value: Partial<Settings>) => {};
    const refreshed = session.refresh(() => new Promise((resolve) => void (release_read = resolve)));
    writes[0]!.release();
    await committed;
    release_read({});
    await refreshed;
    assert.deepEqual(session.field("toast_ms"), { name: "toast_ms", stored_text: "700" });
});

test("when a first commit lands and a second fails, the stored value is the first", async () => {
    const { session, writes } = session_with();
    const first = session.commit("toast_ms", "700");
    const second = session.commit("toast_ms", "800");
    writes[0]!.release();
    writes[1]!.release(new Error("read only"));
    await Promise.all([first, second]);
    session.revert("toast_ms", "not saved");
    assert.deepEqual(session.field("toast_ms"), { name: "toast_ms", stored_text: "700", error: "not saved" });
});

test("two quick commits end on the second value, whatever order the writes answer in", async () => {
    const { session, writes } = session_with();
    const first = session.commit("vim_wrapped_rows", "true");
    const second = session.commit("vim_wrapped_rows", "false");
    writes[1]!.release();
    writes[0]!.release();
    await Promise.all([first, second]);
    assert.deepEqual(session.field("vim_wrapped_rows"), { name: "vim_wrapped_rows", stored_text: "false" });
});

test("a preset drops the edits of what it writes, and an older answer of one of them does not move it back", async () => {
    const { session, writes } = session_with();
    const row = session.commit("bridge", "true");
    session.draft("bridge_share_tags", "true");
    await session.commit_preset("read");
    assert.equal(session.bridge_preset(), "read");
    assert.equal(session.field("bridge_share_tags").draft, undefined);
    writes[0]!.release();
    await row;
    assert.equal(session.field("bridge").stored_text, "true");
    assert.equal(session.bridge_preset(), "read");
});

test("a preset that fails to write moves no stored value", async () => {
    const { session } = session_with({}, { write_preset: () => Promise.reject(new Error("read only")) });
    await assert.rejects(session.commit_preset("all"), /read only/);
    assert.equal(session.bridge_preset(), "off");
    assert.equal(session.field("bridge_allow_actions").stored_text, "false");
});
