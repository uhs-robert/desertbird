import assert from "node:assert/strict";
import { test } from "node:test";
import { registry } from "../src/background/commands/index.ts";
import { create_router } from "../src/background/router.ts";
import type { RouterApi } from "../src/background/router.ts";

interface FakeWindow {
    id: number;
    type: string;
}

const MAIN = 3;

// `fail` lists window ids whose close rejects. A failing id leaves the list unless it is in `stays`. `cancel` lists window ids whose save prompt is answered Cancel, so the close answers false and the window stays. `on_close` runs when a close starts, to change the list mid-loop. `open_closes` counts the closes running at once, to show they run one at a time.
function with_windows(windows: FakeWindow[], options: { fail?: number[]; stays?: number[]; cancel?: number[]; on_close?: (id: number) => void } = {}) {
    const calls: string[] = [];
    let open_closes = 0;
    let most_at_once = 0;
    const api = {
        app: {
            appCloseWindow: async ({ windowId: id }: { windowId: number }) => {
                calls.push(`close ${id}`);
                most_at_once = Math.max(most_at_once, ++open_closes);
                options.on_close?.(id);
                await new Promise((resolve) => setTimeout(resolve, 5));
                open_closes--;
                const at = windows.findIndex((window) => window.id === id);
                if (options.fail?.includes(id)) {
                    if (!options.stays?.includes(id) && at >= 0) windows.splice(at, 1);
                    throw new Error("no such window");
                }
                if (options.cancel?.includes(id)) return false;
                if (at >= 0) windows.splice(at, 1);
                return true;
            },
        },
        windows: {
            create: async (properties: object) => void calls.push(`windows.create ${JSON.stringify(properties)}`),
            getAll: async () => windows.map((window) => ({ ...window })),
            update: async (id: number) => void calls.push(`focus ${id}`),
        },
        toasts: { toast: async (_id: number, text: string, is_error: boolean) => (calls.push(`toast ${is_error ? "error" : "result"} ${text}`), true) },
        notifications: { create: async (_id: string, notification: { message: string }) => (calls.push(`notify ${notification.message}`), "n1") },
    };
    return { api: api as unknown as RouterApi, calls, windows, most_at_once: () => most_at_once };
}

const run = (api: RouterApi, command: string, window_id = MAIN) => create_router(registry, api).run({ command, args: {}, count: 1, windowId: window_id, messageIds: [] });
const removed = (calls: string[]) => calls.filter((call) => call.startsWith("close ")).sort();
const notes = (calls: string[]) => calls.filter((call) => call.startsWith("notify") || call.startsWith("toast"));

test("window.new opens a normal window and window.close closes the window of the key through the Experiment", async () => {
    const opened = with_windows([{ id: MAIN, type: "normal" }]);
    await run(opened.api, "window.new");
    assert.deepEqual(opened.calls, ['windows.create {"type":"normal"}']);
    const closed = with_windows([{ id: MAIN, type: "normal" }, { id: 4, type: "normal" }]);
    await run(closed.api, "window.close", 4);
    assert.deepEqual(removed(closed.calls), ["close 4"]);
});

test("window.close_others closes the other main and message windows, and never a compose window or its own window", async () => {
    const { api, calls, windows } = with_windows([{ id: MAIN, type: "normal" }, { id: 4, type: "normal" }, { id: 5, type: "messageDisplay" }, { id: 6, type: "messageCompose" }, { id: 7, type: "popup" }]);
    await run(api, "window.close_others");
    assert.deepEqual(removed(calls), ["close 4", "close 5"]);
    assert.deepEqual(windows.map((window) => window.id), [MAIN, 6, 7]);
    assert.deepEqual(notes(calls), ["toast result Closed 2 windows, 2 windows stayed open."]);
});

test("run from a message window, window.close_others closes the main windows and the other message windows but not itself", async () => {
    const { api, calls } = with_windows([{ id: 8, type: "messageDisplay" }, { id: MAIN, type: "normal" }, { id: 9, type: "messageDisplay" }, { id: 6, type: "messageCompose" }]);
    await run(api, "window.close_others", 8);
    assert.deepEqual(removed(calls), [`close ${MAIN}`, "close 9"]);
});

test("window.close_others refuses when no other window is open, and says what stayed open when only compose windows are", async () => {
    const alone = with_windows([{ id: MAIN, type: "normal" }]);
    await run(alone.api, "window.close_others");
    assert.deepEqual(removed(alone.calls), []);
    assert.deepEqual(notes(alone.calls), ["toast error No other window to close."]);
    const drafts = with_windows([{ id: MAIN, type: "normal" }, { id: 6, type: "messageCompose" }, { id: 10, type: "messageCompose" }]);
    await run(drafts.api, "window.close_others");
    assert.deepEqual(removed(drafts.calls), []);
    assert.deepEqual(notes(drafts.calls), ["toast error No other window to close, 2 windows stayed open."]);
});

test("a window that closes during the loop makes its close fail, the others still close, and it is not counted as open", async () => {
    const { api, calls, windows } = with_windows([{ id: MAIN, type: "normal" }, { id: 4, type: "normal" }, { id: 5, type: "normal" }, { id: 6, type: "normal" }], { fail: [5] });
    await run(api, "window.close_others");
    assert.deepEqual(removed(calls), ["close 4", "close 5", "close 6"]);
    assert.deepEqual(windows.map((window) => window.id), [MAIN]);
    assert.deepEqual(notes(calls), []);
});

test("a close that fails on a window that stays open is counted as stayed open", async () => {
    const { api, calls } = with_windows([{ id: MAIN, type: "normal" }, { id: 4, type: "normal" }, { id: 5, type: "normal" }], { fail: [5], stays: [5] });
    await run(api, "window.close_others");
    assert.deepEqual(notes(calls), ["toast error Closed 1 window, 1 window stayed open."]);
});

test("a window that opens during the loop is never closed", async () => {
    const windows: FakeWindow[] = [{ id: MAIN, type: "normal" }, { id: 4, type: "normal" }, { id: 5, type: "normal" }];
    const { api, calls } = with_windows(windows, { on_close: (id) => void (id === 4 && windows.push({ id: 99, type: "normal" })) });
    await run(api, "window.close_others");
    assert.deepEqual(removed(calls), ["close 4", "close 5"]);
    assert.ok(windows.some((window) => window.id === 99));
});

test("window.close says nothing when Cancel in a save prompt keeps the window open", async () => {
    const { api, calls, windows } = with_windows([{ id: MAIN, type: "normal" }], { cancel: [MAIN] });
    await run(api, "window.close");
    assert.deepEqual(removed(calls), [`close ${MAIN}`]);
    assert.deepEqual(notes(calls), []);
    assert.deepEqual(windows.map((window) => window.id), [MAIN]);
});

test("window.close_others closes one window at a time, counts a cancelled window as stayed open in a result toast, and gives the focus back", async () => {
    const { api, calls, windows, most_at_once } = with_windows([{ id: MAIN, type: "normal" }, { id: 4, type: "normal" }, { id: 5, type: "messageDisplay" }, { id: 6, type: "normal" }], { cancel: [5] });
    await run(api, "window.close_others");
    assert.equal(most_at_once(), 1);
    assert.deepEqual(calls.filter((call) => call.startsWith("close ") || call.startsWith("focus")), ["close 4", "close 5", "close 6", `focus ${MAIN}`]);
    assert.deepEqual(windows.map((window) => window.id), [MAIN, 5]);
    assert.deepEqual(notes(calls), ["toast result Closed 2 windows, 1 window stayed open."]);
});

test("window.close_others with every prompt cancelled closes nothing and says so as a result, not an error", async () => {
    const { api, calls } = with_windows([{ id: MAIN, type: "normal" }, { id: 4, type: "normal" }, { id: 6, type: "messageCompose" }], { cancel: [4] });
    await run(api, "window.close_others");
    assert.deepEqual(notes(calls), ["toast result Closed 0 windows, 2 windows stayed open."]);
});

test("window.close and window.close_others refuse without the Experiment verb", async () => {
    const { api, calls } = with_windows([{ id: MAIN, type: "normal" }, { id: 4, type: "normal" }]);
    delete (api as unknown as { app?: unknown }).app;
    await run(api, "window.close");
    await run(api, "window.close_others");
    assert.deepEqual(removed(calls), []);
    assert.equal(notes(calls).length, 2);
});
