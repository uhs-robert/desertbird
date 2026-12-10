import assert from "node:assert/strict";
import { test } from "node:test";
import { COMPOSE_TARGET_REFUSALS, create_compose_target } from "../src/background/bridge/compose_target.ts";
import { FOCUS_RECORD_KEY, create_focus_record } from "../src/background/bridge/focus_record.ts";

const MAIN = 1;

// The compose target now reads the shared focus record, so a tracker is the pair of them on one fake application.
type FakeApi = ReturnType<typeof fake_app>["api"];
function create_tracker(api: Omit<FakeApi, "session"> & { session: FakeApi["session"] | undefined }) {
    const focus = create_focus_record(api);
    const compose = create_compose_target({ focus, windows: api.windows });
    return { focus_changed: focus.focus_changed, removed: focus.removed, target: compose.target };
}

// Windows by id and type, a session store that outlives one tracker (a background page restart builds a new one on the same store), and `windows.get` answers that can be held back to land out of order.
function fake_app(windows: Record<number, string>, drafting = { now: false }) {
    const stored: Record<string, unknown> = {};
    const session = { get: async (key: string) => ({ [key]: stored[key] }), set: async (items: Record<string, unknown>) => void Object.assign(stored, items) };
    const held = new Map<number, () => void>();
    const hold = new Set<number>();
    const api = {
        session,
        draft_in_progress: () => drafting.now,
        windows: {
            get: async (id: number) => {
                if (hold.has(id)) await new Promise<void>((resolve) => held.set(id, resolve));
                if (!(id in windows)) throw new Error(`Invalid window ID: ${id}`);
                return { id, type: windows[id]! };
            },
            getAll: async ({ windowTypes }: { windowTypes: string[] }) => Object.entries(windows).filter(([, type]) => windowTypes.includes(type)).map(([id, type]) => ({ id: Number(id), type })),
        },
    };
    return { api, stored, windows, hold, release: (id: number) => (hold.delete(id), held.get(id)?.()) };
}

test("a focused compose window is the target, and focus moving to the main window keeps it", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose" });
    const tracker = create_tracker(app.api);
    tracker.focus_changed(5);
    tracker.focus_changed(MAIN);
    tracker.focus_changed(-1);
    assert.deepEqual(await tracker.target(), { ok: true, window_id: 5 });
});

test("the record survives a background page restart: a new tracker on the same session store finds it", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose" });
    const before = create_tracker(app.api);
    before.focus_changed(6);
    await before.target();
    assert.deepEqual(app.stored[FOCUS_RECORD_KEY], [{ id: 6, type: "messageCompose" }]);
    const after = create_tracker(app.api);
    assert.deepEqual(await after.target(), { ok: true, window_id: 6 });
});

test("a closed recorded window drops its record and falls back to the only open compose window", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose" });
    const tracker = create_tracker(app.api);
    tracker.focus_changed(6);
    assert.deepEqual(await tracker.target(), { ok: true, window_id: 6 });
    delete app.windows[6];
    tracker.removed(6);
    assert.deepEqual(await tracker.target(), { ok: true, window_id: 5 });
    assert.deepEqual(app.stored[FOCUS_RECORD_KEY], []);
});

test("a recorded window that closed with no removal event still falls back, and a removal of another window keeps the record", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose" });
    const tracker = create_tracker(app.api);
    tracker.focus_changed(5);
    tracker.removed(6);
    delete app.windows[6];
    assert.deepEqual(await tracker.target(), { ok: true, window_id: 5 });
    delete app.windows[5];
    app.windows[7] = "messageCompose";
    assert.deepEqual(await tracker.target(), { ok: true, window_id: 7 });
});

test("two compose windows with no record refuse with fixed text, and none open refuses too", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose" });
    const tracker = create_tracker(app.api);
    tracker.focus_changed(MAIN);
    assert.deepEqual(await tracker.target(), { ok: false, message: COMPOSE_TARGET_REFUSALS.several });
    assert.deepEqual(await create_tracker(fake_app({ [MAIN]: "normal" }).api).target(), { ok: false, message: COMPOSE_TARGET_REFUSALS.none });
});

test("rapid focus changes keep the latest compose window, even when the older window's type answers last", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose" });
    const tracker = create_tracker(app.api);
    app.hold.add(5);
    tracker.focus_changed(5);
    tracker.focus_changed(6);
    tracker.focus_changed(MAIN);
    const target = tracker.target();
    await new Promise((resolve) => setImmediate(resolve));
    app.release(5);
    assert.deepEqual(await target, { ok: true, window_id: 6 });
});

test("with no session storage nothing is recorded, and only a lone compose window is found", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose" });
    const tracker = create_tracker({ ...app.api, session: undefined });
    tracker.focus_changed(5);
    assert.deepEqual(await tracker.target(), { ok: false, message: COMPOSE_TARGET_REFUSALS.several });
});

test("a draft frame's own compose window neither replaces the record nor erases it when it closes", async () => {
    const drafting = { now: false };
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose" }, drafting);
    const tracker = create_tracker(app.api);
    tracker.focus_changed(5);
    drafting.now = true;
    app.windows[9] = "messageCompose";
    tracker.focus_changed(9);
    await tracker.target();
    drafting.now = false;
    delete app.windows[9];
    tracker.removed(9);
    assert.deepEqual(await tracker.target(), { ok: true, window_id: 5 });
});

test("three compose windows with the newest closed refuse as several, and never fall back to an older record entry", async () => {
    const app = fake_app({ [MAIN]: "normal", 5: "messageCompose", 6: "messageCompose", 7: "messageCompose" });
    const tracker = create_tracker(app.api);
    for (const id of [5, 6, 7]) tracker.focus_changed(id);
    assert.deepEqual(await tracker.target(), { ok: true, window_id: 7 });
    delete app.windows[7];
    tracker.removed(7);
    assert.deepEqual(await tracker.target(), { ok: false, message: COMPOSE_TARGET_REFUSALS.several });
});
