// The life of a run in a compose window: what ends it from outside, and what it leaves behind. The clock here jumps, so a run gives the window its events after each key, and a test goes on key by key with `step`.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { stub_copy_encoder } from "./support/fake_body.ts";
import { macro_window, settle } from "./support/macro_window.ts";
import type { MacroWindow } from "./support/macro_window.ts";

let stub: ReturnType<typeof stub_copy_encoder>;
const real_now = Date.now;
beforeEach(() => {
    stub = stub_copy_encoder();
    let now = 0;
    Date.now = () => (now += 60);
});
afterEach(() => {
    stub.restore();
    Date.now = real_now;
});

// Puts a macro in register `a` with no key recorded for it, from another window.
async function hold(text: string): Promise<void> {
    const other = macro_window(text, { id: 9 });
    await other.type('"ay$');
}
async function step(window: MacroWindow, keys = 1): Promise<void> {
    for (let nth = 0; nth < keys; nth++) {
        window.compose.timers.splice(0).forEach((timer) => timer());
        await settle();
    }
}
const clipboard_text = (text: string) => void (stub.clipboard.flavors = new Map([["text/plain", text]]));

test("Escape stops a run between two keys, drops what was half typed and says so", async () => {
    await hold("xxxxd");
    const window = macro_window("abcdefgh");
    await window.type("@a");
    assert.equal(window.subject.value, "bcdefgh");
    await step(window, 4);
    assert.equal(window.subject.value, "efgh");
    window.press("<Esc>");
    assert.equal(window.status(), "Macro stopped");
    assert.equal(window.label(), "VIM [N]");
    await step(window, 5);
    assert.equal(window.subject.value, "efgh");
    // The `d` of the macro does not wait for the user's key.
    await window.type("l");
    assert.equal(window.subject.value, "efgh");
    assert.equal(window.subject.selectionStart, 1);
});

test("Escape in a run that made a selection ends the selection", async () => {
    await hold("vlllllllll");
    const window = macro_window("abcdefghijkl");
    await window.type("@a");
    await step(window, 2);
    window.press("<Esc>");
    assert.equal(window.label(), "VIM [N]");
    await window.type("x");
    assert.equal(window.subject.value.length, 11);
});

test("a window that closes in a run ends it, and nothing of the dead window is touched", async () => {
    await hold("xxxxxx");
    const { vim, window, subject, compose, type } = macro_window("abcdefgh");
    await type("@a");
    vim.exit(window, true);
    const timers = compose.timers.splice(0);
    Object.defineProperty(compose.window.document, "activeElement", { get() { throw new TypeError("can't access dead object"); } });
    Object.defineProperty(compose.window.document, "getElementById", { value() { throw new TypeError("can't access dead object"); } });
    timers.forEach((timer) => timer());
    await settle();
    assert.equal(subject.value, "bcdefgh");
});

test("vim mode that ends in a run ends it", async () => {
    await hold("xxxxxx");
    const window = macro_window("abcdefgh");
    await window.type("@a");
    window.vim.exit(window.window);
    await step(window, 5);
    assert.equal(window.subject.value, "bcdefgh");
    // A new start of vim mode is not taken for the run's.
    window.vim.enter(window.window, false);
    await step(window, 5);
    assert.equal(window.subject.value, "bcdefgh");
});

test("a focus that moves in a run stops it before it edits the other field", async () => {
    await hold("xxxxxx");
    const window = macro_window("abcdefgh");
    window.compose.fields.to.value = "ann@example.org";
    window.compose.fields.to.setSelectionRange(0, 0);
    await window.type("@a");
    window.compose.focus("to");
    window.compose.fire("blur");
    await step(window);
    assert.match(window.status()!, /stopped: the focus left the field/);
    await step(window, 5);
    assert.equal(window.compose.fields.to.value, "ann@example.org");
    assert.equal(window.subject.value, "bcdefgh");
});

test("a key typed in another field ends the run there and does its own work", async () => {
    await hold("xxxxxx");
    const window = macro_window("abcdefgh");
    window.compose.fields.to.value = "ann";
    window.compose.fields.to.setSelectionRange(0, 0);
    await window.type("@a");
    window.compose.focus("to");
    window.press("x");
    await step(window, 5);
    assert.equal(window.compose.fields.to.value, "nn");
    assert.equal(window.subject.value, "bcdefgh");
});

test("a text that something else changes between two keys stops the run", async () => {
    await hold("xxxxxx");
    const window = macro_window("abcdefgh");
    await window.type("@a");
    window.subject.value = "set by another program";
    await step(window);
    assert.match(window.status()!, /the text changed/);
    await step(window, 5);
    assert.equal(window.subject.value, "set by another program");
});

// Gecko runs other events while the read of the clipboard waits for the program that owns it.
for (const [what, act] of [
    ["an Escape", (window: MacroWindow) => void window.press("<Esc>")],
    ["the end of vim mode", (window: MacroWindow) => window.vim.exit(window.window)],
    ["a closed window", (window: MacroWindow) => window.vim.exit(window.window, true)],
    ["a focus that moves", (window: MacroWindow) => window.compose.focus("to")],
] as const) {
    test(`${what} during the read of the clipboard ends the run, and the late answer edits nothing`, async () => {
        for (const text of ['"+Px', "@+x"]) {
            stub.clipboard.on_read = undefined;
            await hold(text);
            const window = macro_window("abcdefgh");
            clipboard_text("xx");
            stub.clipboard.on_read = () => {
                stub.clipboard.on_read = undefined;
                act(window);
            };
            await window.type("@a");
            await step(window, 8);
            assert.deepEqual([window.subject.value, window.compose.fields.to.value], ["abcdefgh", ""], text);
        }
    });
}

test("a second @ typed in a run does not start another one inside it", async () => {
    await hold("xxxx");
    const window = macro_window("abcdefghijkl");
    await window.type("@a");
    window.press("@");
    window.press("a");
    await step(window, 3);
    assert.equal(window.subject.value, "efghijkl");
});

test("while a run goes on, a close or a switch of the window goes through, and Ctrl+Enter and Ctrl+S do nothing", async () => {
    await hold("xxxxxx");
    const window = macro_window("abcdefgh");
    await window.type("@a");
    const chord = (key: string, modifier: "ctrlKey" | "altKey") => window.press_event({ key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, [modifier]: true });
    assert.equal(chord("w", "ctrlKey"), "tree");
    assert.equal(chord("F4", "altKey"), "tree");
    assert.equal(chord("Enter", "ctrlKey"), "take");
    assert.equal(chord("s", "ctrlKey"), "take");
});

test("the label is drawn once for a run, not once for each key", async () => {
    await hold("v<Esc>v<Esc>v<Esc>");
    const window = macro_window("abcdefgh");
    const before = window.labels.length;
    await window.type("@a");
    await step(window, 8);
    assert.equal(window.labels.length - before, 1);
});
