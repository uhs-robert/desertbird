import assert from "node:assert/strict";
import { test } from "node:test";
import { on_hints_done } from "../src/background/handlers/hint_window.ts";

function setup(open_context: (window_id: number) => Promise<unknown> | undefined = async () => undefined) {
    const calls: string[] = [];
    const listener = on_hints_done({ resume: (window_id) => void calls.push(`resume ${window_id}`), open_context: (window_id) => (calls.push(`open ${window_id}`), open_context(window_id)) });
    return { calls, listener };
}

test("a done event without the context flag only brings the held panel back", () => {
    const { calls, listener } = setup();
    listener({ windowId: 3 });
    assert.deepEqual(calls, ["resume 3"]);
});

test("a done event with the context flag opens the menu in the window of that event, after the panel is back, once per event", () => {
    const { calls, listener } = setup();
    listener({ windowId: 3, context: true });
    listener({ windowId: 9 });
    listener({ windowId: 5, context: true });
    assert.deepEqual(calls, ["resume 3", "open 3", "resume 9", "resume 5", "open 5"]);
});

test("a menu that fails to open is logged and never thrown into the event, and a missing context API is a no-op", async () => {
    const logged: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args[0]);
    try {
        setup(() => Promise.reject(new Error("no menu"))).listener({ windowId: 1, context: true });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal((logged[0] as Error).message, "no menu");
        assert.doesNotThrow(() => setup(() => undefined).listener({ windowId: 1, context: true }));
    } finally {
        console.error = original;
    }
});
