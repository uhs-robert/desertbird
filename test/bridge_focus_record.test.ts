import assert from "node:assert/strict";
import { test } from "node:test";
import { FOCUS_RECORD_KEY, create_focus_record } from "../src/background/bridge/focus_record.ts";
import { MESSAGE_TARGET_REFUSALS, create_message_target } from "../src/background/bridge/message_target.ts";

const MAIN = 1;
const MESSAGE_WINDOW = "messageDisplay";
const COMPOSE = "messageCompose";

// Windows by id and type, and a session store that outlives one record (a restart of the background page builds a new record on the same store).
function fake_app(windows: Record<number, string>, drafting = { now: false }) {
    const stored: Record<string, unknown> = {};
    const session = { get: async (key: string) => ({ [key]: stored[key] }), set: async (items: Record<string, unknown>) => void Object.assign(stored, items) };
    const api = {
        session,
        draft_in_progress: () => drafting.now,
        windows: {
            get: async (id: number) => {
                if (!(id in windows)) throw new Error(`Invalid window ID: ${id}`);
                return { id, type: windows[id]! };
            },
            getAll: async ({ windowTypes }: { windowTypes: string[] }) => Object.entries(windows).filter(([, type]) => windowTypes.includes(type)).map(([id, type]) => ({ id: Number(id), type })),
        },
    };
    return { api, stored, windows };
}

test("each type keeps its own last focused window, most recent first", async () => {
    const app = fake_app({ [MAIN]: "normal", 2: "normal", 5: COMPOSE, 7: MESSAGE_WINDOW });
    const record = create_focus_record(app.api);
    for (const id of [MAIN, 5, 7, 2]) record.focus_changed(id);
    record.focus_changed(-1);
    assert.deepEqual(await record.recent(["normal"]), [2, MAIN]);
    assert.deepEqual(await record.recent(["normal", MESSAGE_WINDOW]), [2, 7, MAIN]);
    assert.deepEqual(await record.recent([COMPOSE]), [5]);
});

test("a window that closed with no removal event is skipped and a focus event for a closed window records nothing", async () => {
    const app = fake_app({ [MAIN]: "normal", 7: MESSAGE_WINDOW });
    const record = create_focus_record(app.api);
    record.focus_changed(MAIN);
    record.focus_changed(7);
    delete app.windows[7];
    assert.deepEqual(await record.recent(["normal", MESSAGE_WINDOW]), [MAIN]);
    record.focus_changed(8);
    assert.deepEqual(await record.recent(["normal", MESSAGE_WINDOW]), [MAIN]);
    record.removed(7);
    await record.recent([]);
    assert.deepEqual(app.stored[FOCUS_RECORD_KEY], [{ id: MAIN, type: "normal" }]);
});

test("a window id reused by another type does not count as the old type", async () => {
    const app = fake_app({ 7: MESSAGE_WINDOW });
    const record = create_focus_record(app.api);
    record.focus_changed(7);
    app.windows[7] = COMPOSE;
    assert.deepEqual(await record.recent([MESSAGE_WINDOW]), []);
});

test("the record survives a restart of the background page: a new record on the same session store reads it", async () => {
    const app = fake_app({ [MAIN]: "normal", 7: MESSAGE_WINDOW });
    const before = create_focus_record(app.api);
    before.focus_changed(MAIN);
    before.focus_changed(7);
    await before.recent([]);
    const after = create_focus_record(app.api);
    assert.deepEqual(await after.recent(["normal", MESSAGE_WINDOW]), [7, MAIN]);
});

test("a stored value of another shape reads as empty, and no session storage records nothing", async () => {
    const app = fake_app({ [MAIN]: "normal" });
    app.stored[FOCUS_RECORD_KEY] = "garbage";
    assert.deepEqual(await create_focus_record(app.api).recent(["normal"]), []);
    const bare = create_focus_record({ ...app.api, session: undefined });
    bare.focus_changed(MAIN);
    assert.deepEqual(await bare.recent(["normal"]), []);
});

test("a draft's own compose window stays out of the record while a main window focus still counts", async () => {
    const drafting = { now: false };
    const app = fake_app({ [MAIN]: "normal", 5: COMPOSE }, drafting);
    const record = create_focus_record(app.api);
    record.focus_changed(5);
    drafting.now = true;
    app.windows[9] = COMPOSE;
    record.focus_changed(9);
    record.focus_changed(MAIN);
    assert.deepEqual(await record.recent([COMPOSE]), [5]);
    assert.deepEqual(await record.recent(["normal"]), [MAIN]);
});

test("the record keeps a bounded number of windows per type", async () => {
    const windows: Record<number, string> = {};
    for (let id = 1; id <= 12; id++) windows[id] = "normal";
    windows[50] = COMPOSE;
    const app = fake_app(windows);
    const record = create_focus_record(app.api);
    record.focus_changed(50);
    for (let id = 1; id <= 12; id++) record.focus_changed(id);
    assert.equal((await record.recent(["normal"])).length, 8);
    assert.deepEqual(await record.recent([COMPOSE]), [50]);
});

function message_target_of(app: ReturnType<typeof fake_app>, showing: Set<number>) {
    const record = create_focus_record(app.api);
    const target = create_message_target({
        focus: record,
        windows: app.api.windows,
        shows_one_message: async (id) => {
            if (!(id in app.windows)) throw new Error("window closed");
            return showing.has(id);
        },
    });
    return { record, target: target.target };
}

test("the message target is the last focused main or message window that shows a message", async () => {
    const app = fake_app({ [MAIN]: "normal", 7: MESSAGE_WINDOW, 5: COMPOSE });
    const { record, target } = message_target_of(app, new Set([MAIN, 7]));
    record.focus_changed(7);
    record.focus_changed(MAIN);
    record.focus_changed(5);
    assert.deepEqual(await target(), { ok: true, window_id: MAIN });
    record.focus_changed(7);
    assert.deepEqual(await target(), { ok: true, window_id: 7 });
});

test("a front window that shows no message is skipped for an older one that does, and with none showing the answer is fixed", async () => {
    const app = fake_app({ [MAIN]: "normal", 7: MESSAGE_WINDOW });
    const showing = new Set([7]);
    const { record, target } = message_target_of(app, showing);
    record.focus_changed(7);
    record.focus_changed(MAIN);
    assert.deepEqual(await target(), { ok: true, window_id: 7 });
    showing.clear();
    assert.deepEqual(await target(), { ok: false, message: MESSAGE_TARGET_REFUSALS.no_message });
});

test("a window that closes between the record and the check is skipped, never thrown", async () => {
    const app = fake_app({ [MAIN]: "normal", 7: MESSAGE_WINDOW });
    const record = create_focus_record(app.api);
    const target = create_message_target({
        focus: record,
        windows: app.api.windows,
        shows_one_message: async (id) => {
            if (id === 7) throw new Error("window closed");
            return true;
        },
    });
    record.focus_changed(MAIN);
    record.focus_changed(7);
    assert.deepEqual(await target.target(), { ok: true, window_id: MAIN });
});

test("with nothing recorded any open main or message window is tried, and with none open the answer is fixed", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: COMPOSE });
    assert.deepEqual(await message_target_of(app, new Set([MAIN])).target(), { ok: true, window_id: MAIN });
    assert.deepEqual(await message_target_of(fake_app({ 5: COMPOSE }), new Set()).target(), { ok: false, message: MESSAGE_TARGET_REFUSALS.none });
});
