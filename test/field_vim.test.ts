import assert from "node:assert/strict";
import { test } from "node:test";
import { create_field_vim } from "../src/chrome/field_vim.ts";
import type { FieldVim, VimKeyEvent, VimLabel } from "../src/chrome/field_vim.ts";
import { compose_window, fake_input } from "./support/compose_window.ts";
import type { FakeInput } from "./support/compose_window.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const event = (key: string, modifiers: Partial<VimKeyEvent> = {}): VimKeyEvent => ({ key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers });

// One compose window with a subject, focused, whose text and caret the test sets. `labels` records what the host was told, `normal` for the end of vim mode.
function start_vim(text = "hello world", caret = 0) {
    const compose = compose_window(1);
    const labels: string[] = [];
    const vim: FieldVim<never> = create_field_vim<never>({ set_label: (_window, label) => labels.push(label === "normal" ? "normal" : (label as VimLabel).name), replay: (window, event) => void vim.press(window, event, false, []), focus_field() {}, wrapped_rows: () => true });
    const window = compose.window as never;
    const subject = compose.fields.subject;
    Object.assign(subject, { value: text });
    subject.setSelectionRange(caret, caret);
    compose.focus("subject");
    vim.enter(window, false);
    const press = (key: string, modifiers: Partial<VimKeyEvent> = {}, bound = false, prefix: string[] = []) => vim.press(window, event(key, modifiers), bound, prefix);
    // Several keys in a row, as typed one at a time. Each answer is kept.
    const type = (keys: string) => [...keys].map((key) => press(key));
    return { compose, vim, window, subject, labels, press, type, status: () => compose.window.document.status.textContent };
}

test("dw then u in the subject restores the text, and the label stays VIM [N]", async () => {
    const { subject, type, labels } = start_vim("hello world");
    assert.deepEqual(type("dw"), ["take", "take"]);
    await settle();
    assert.equal(subject.value, "world");
    type("u");
    await settle();
    assert.equal(subject.value, "hello world");
    assert.deepEqual([...new Set(labels)], ["VIM [N]"]);
});

test("motions, an operator with a count and a text object edit the text and leave the caret on a character", async () => {
    const { subject, type, press } = start_vim("one two three four", 0);
    type("2dw");
    await settle();
    assert.equal(subject.value, "three four");
    type("wciw");
    // The typing of the insert is the field's own.
    subject.exec("insertText", "x");
    press("Escape");
    await settle();
    assert.equal(subject.value, "three x");
    assert.equal(subject.selectionStart, 6);
});

test("e and s are vim's while vim mode is on, even though the compose keys bind them", async () => {
    const { subject, press } = start_vim("hello world", 0);
    assert.equal(press("e", {}, true), "take");
    assert.equal(subject.selectionStart, 4);
    assert.equal(press("s", {}, true), "take");
    await settle();
    assert.equal(subject.value, "hell world");
});

test("a bound key that vim does not claim goes to the compose keys, and an unbound key goes to vim", () => {
    const { press, subject } = start_vim("hello world", 0);
    assert.equal(press("?", {}, true), "tree");
    assert.equal(press("l", {}, false), "take");
    assert.equal(subject.selectionStart, 1);
});

test("g reaches the compose keys, then gg, ge and gE are vim's and the other g keys are the compose keys'", () => {
    const { press, subject } = start_vim("one two three", 8);
    assert.equal(press("g", {}, true), "tree");
    assert.equal(press("e", {}, false, ["g"]), "take");
    assert.equal(subject.selectionStart, 6);
    assert.equal(press("g", {}, true), "tree");
    assert.equal(press("g", {}, false, ["g"]), "take");
    assert.equal(subject.selectionStart, 0);
    assert.equal(press("g", {}, true), "tree");
    assert.equal(press("c", {}, true, ["g"]), "tree");
    assert.equal(press("g", {}, true), "tree");
    assert.equal(press("x", {}, false, ["g"]), "take");
    assert.equal(subject.value, "one two three");
});

test("Ctrl+E and Ctrl+S and every other chord but Ctrl+R and Ctrl+V stay with the compose keys and Thunderbird", () => {
    const { press } = start_vim();
    for (const key of ["e", "s", "n", "x"]) assert.equal(press(key, { ctrlKey: true }), "tree", `Ctrl+${key}`);
    assert.equal(press("Enter", { ctrlKey: true }), "tree");
    assert.equal(press("n", { altKey: true }, true), "tree");
    assert.equal(press("v", { ctrlKey: true, shiftKey: true }), "tree", "Ctrl+Shift+V");
});

test("Tab, the function keys and the keys that move the caret natively pass to the field", () => {
    const { press } = start_vim();
    for (const key of ["Tab", "F6", "Home", "End", "PageUp", "PageDown"]) assert.equal(press(key), "pass", key);
    assert.equal(press("Tab", { shiftKey: true }), "pass");
    assert.equal(press("Shift"), "pass");
});

test("Ctrl+R redoes, and a key of vim that has no meaning is held back from the field", async () => {
    const { subject, type, press } = start_vim("hello world");
    type("xu");
    await settle();
    assert.equal(subject.value, "hello world");
    assert.equal(press("r", { ctrlKey: true }), "take");
    await settle();
    assert.equal(subject.value, "ello world");
    assert.equal(press("Enter"), "take");
    assert.equal(press("Backspace"), "take");
    assert.equal(subject.value, "ello world");
});

test("Escape with nothing pending ends vim and reports it, and a half-typed command or a visual selection takes the Escape first", async () => {
    const { type, press, labels, subject } = start_vim("hello world");
    type("d");
    assert.equal(press("Escape"), "take");
    assert.deepEqual(labels.slice(-1), ["VIM [N]"]);
    type("v");
    assert.equal(labels.at(-1), "VIM [V]");
    assert.equal(press("Escape"), "take");
    assert.equal(labels.at(-1), "VIM [N]");
    assert.equal(press("Escape"), "take");
    assert.equal(labels.at(-1), "normal");
    await settle();
    assert.equal(subject.value, "hello world");
    // The session is gone: the runtime keeps no vim mode, and a late key finds nothing to serve.
    assert.equal(press("x"), "tree");
});

test("Ctrl+[ is Escape", () => {
    const { press, labels } = start_vim();
    assert.equal(press("[", { ctrlKey: true }), "take");
    assert.equal(labels.at(-1), "normal");
});

test("the label follows the mode: VIM [V] for v, VIM [VL] for V, INSERT for Replace mode, and typing is VIM [I]", () => {
    const { type, press, labels } = start_vim("hello world");
    type("v");
    assert.equal(labels.at(-1), "VIM [V]");
    press("Escape");
    type("V");
    assert.equal(labels.at(-1), "VIM [VL]");
    press("Escape");
    type("R");
    assert.equal(labels.at(-1), "VIM [I]");
    press("Escape");
    assert.equal(labels.at(-1), "VIM [N]");
    type("i");
    assert.equal(labels.at(-1), "VIM [I]");
});

test("in the insert of vim the keys pass to the field, and Escape returns to normal with the caret one to the left", () => {
    const { type, press, subject, labels } = start_vim("hello", 5);
    type("i");
    assert.equal(press("x"), "pass");
    assert.equal(press("Enter"), "pass");
    subject.setSelectionRange(5, 5);
    assert.equal(press("Escape"), "take");
    assert.equal(labels.at(-1), "VIM [N]");
    assert.equal(subject.selectionStart, 4);
});

test("visual mode with d deletes the selection, and v then y then p puts it back", async () => {
    const { type, subject } = start_vim("hello world", 0);
    type("vlld");
    await settle();
    assert.equal(subject.value, "lo world");
    type("vly$p");
    await settle();
    assert.equal(subject.value, "lo worldlo");
});

test("a count and a motion before an operator work, and . repeats the last change", async () => {
    const { type, subject } = start_vim("a b c d e f", 0);
    type("dw.");
    await settle();
    assert.equal(subject.value, "c d e f");
    type("2.");
    await settle();
    assert.equal(subject.value, "e f");
});

test("the registers are shared by every window: a yank in one window puts in another", async () => {
    const first = start_vim("shared text", 0);
    first.type("yw");
    const second = start_vim("target", 0);
    second.type("P");
    await settle();
    assert.equal(second.subject.value, "shared target");
});

test("a key typed while a put waits for its register runs after it, in the order typed", async () => {
    const { type, subject, press } = start_vim("one two", 0);
    type("yw");
    // The put leaves the caret on the space it put, and the two x then delete it and the o after it. Run first, they would have eaten the start of the line.
    press("P");
    press("x");
    press("x");
    await settle();
    assert.equal(subject.value, "onene two");
});

test("a window that leaves vim while a put waits for its register is not edited", async () => {
    const { type, subject, press, vim, window } = start_vim("one two", 0);
    type("yw");
    press("P");
    vim.exit(window);
    await settle();
    assert.equal(subject.value, "one two");
    assert.equal(subject.ran.length, 0);
});

test("a window that closes with keys held for a register touches nothing of the dead window", async () => {
    const { type, subject, press, vim, window, compose } = start_vim("one two", 0);
    type("yw");
    press("P");
    press("x");
    vim.exit(window);
    Object.defineProperty(compose.window.document, "activeElement", { get() { throw new TypeError("can't access dead object"); } });
    await settle();
    assert.equal(subject.value, "one two");
});

test("focus moving to another field with an operator pending drops the half-typed command: the next key is a plain key of the new field", async () => {
    const { type, press, subject, compose } = start_vim("first field", 0);
    type("d");
    compose.focus("to");
    const to = compose.fields.to;
    Object.assign(to, { value: "second field" });
    to.setSelectionRange(0, 0);
    assert.equal(press("w"), "take");
    await settle();
    assert.equal(subject.value, "first field");
    assert.equal(to.value, "second field");
    assert.equal(to.selectionStart, 7);
});

test("vim mode on an address input edits it, and the text of a finished address pill is never part of it", async () => {
    const { compose, vim, window } = start_vim("subject", 0);
    const to = compose.fields.to;
    Object.assign(to, { value: "ann@example.org" });
    to.setSelectionRange(0, 0);
    compose.focus("to");
    vim.enter(window, false);
    vim.press(window, event("d"), false, []);
    vim.press(window, event("w"), false, []);
    await settle();
    assert.equal(to.value, "@example.org");
});

test("a focus that lands on something with no vim box ends vim mode at the next key", async () => {
    const { press, compose, labels } = start_vim("text");
    const checkbox = { ...fake_input("check"), type: "checkbox", selectionStart: null } as FakeInput;
    compose.window.document.activeElement = checkbox as never;
    assert.equal(press("x"), "take");
    assert.equal(labels.at(-1), "normal");
    await settle();
    assert.equal(checkbox.ran.length, 0);
});

test("a command that cannot run says why in the status text, which clears itself", () => {
    const { type, status, compose } = start_vim("text");
    type("u");
    assert.match(status(), /Nothing to undo/);
    assert.equal(compose.timers.length, 1);
    compose.run_timers();
    assert.equal(status(), "");
});

test("a repeated status message stays up for its full time after the first timer fires", () => {
    const { type, status, compose } = start_vim("text");
    type("u");
    type("u");
    assert.equal(compose.timers.length, 2);
    compose.timers.shift()!();
    assert.match(status(), /Nothing to undo/);
    compose.timers.shift()!();
    assert.equal(status(), "");
});

test("a status text set by the app during the message is not cleared by its timer", () => {
    const { type, status, compose } = start_vim("text");
    type("u");
    compose.window.document.status.textContent = "Message saved";
    compose.run_timers();
    assert.equal(status(), "Message saved");
});

test("entering vim again starts a fresh session, and the typed text of the first one is not repeated", async () => {
    const { type, vim, window, subject } = start_vim("abc", 0);
    type("d");
    vim.enter(window, false);
    type("x");
    await settle();
    assert.equal(subject.value, "bc");
});

test("a readonly field takes no edit and says so", async () => {
    const { type, subject, status } = start_vim("locked");
    subject.readOnly = true;
    type("x");
    await settle();
    assert.equal(subject.value, "locked");
    assert.match(status(), /read-only/);
});

test("the dot, the last find and the registers stay in a window across leaving and entering vim", async () => {
    const { subject, type, vim, window } = start_vim("hello world", 0);
    type("x");
    await settle();
    vim.exit(window);
    vim.enter(window, false);
    type(".");
    await settle();
    assert.equal(subject.value, "llo world");
    type("fo");
    assert.equal(subject.selectionStart, 2);
    vim.exit(window);
    vim.enter(window, false);
    type(";");
    assert.equal(subject.selectionStart, 5);
    subject.setSelectionRange(0, 0);
    type("yw");
    vim.exit(window);
    vim.enter(window, false);
    subject.setSelectionRange(0, 0);
    type("P");
    await settle();
    assert.equal(subject.value, "llo llo world");
});

test("a named register is shared by every window: a yank into it in one window puts in another", async () => {
    const first = start_vim("shared text", 0);
    first.type('"qyw');
    await settle();
    first.vim.exit(first.window);
    const second = start_vim("target", 0);
    second.type('"qP');
    await settle();
    assert.equal(second.subject.value, "shared target");
});

test("closing a window drops its session, so the dot of the next one with that window object starts empty", async () => {
    const { subject, type, vim, window } = start_vim("hello world", 0);
    type("x");
    await settle();
    vim.exit(window, true);
    vim.enter(window, false);
    type(".");
    await settle();
    assert.equal(subject.value, "ello world");
});

test("Home, End, PageUp and PageDown in the insert of vim pass to the field and tell the session the caret moved, so the change is no undo group", async () => {
    const { subject, type, press } = start_vim("abc def", 0);
    type("cw");
    subject.exec("insertText", "X");
    for (const key of ["Home", "End", "PageUp", "PageDown"]) assert.equal(press(key), "pass", key);
    press("Escape");
    type("u");
    await settle();
    assert.notEqual(subject.value, "abc def");
});

test("only the g prefix makes ge, gE and gg vim's: after another prefix such as z the key is not read as vim's", () => {
    const { press, subject } = start_vim("one two three", 8);
    assert.equal(press("z", {}, true), "tree");
    assert.equal(press("e", {}, false, ["z"]), "take");
    assert.equal(subject.selectionStart, 8);
    assert.equal(press("g", {}, true), "tree");
    assert.equal(press("e", {}, false, ["g"]), "take");
    assert.equal(subject.selectionStart, 6);
});

test(", is vim's reverse find though the compose keys bind it as a prefix, and ; repeats the find forward", () => {
    const { press, subject } = start_vim("a b a b a", 0);
    press("f");
    press("a");
    assert.equal(subject.selectionStart, 4);
    assert.equal(press(";", {}, false), "take");
    assert.equal(subject.selectionStart, 8);
    assert.equal(press(",", {}, true), "take");
    assert.equal(subject.selectionStart, 4);
});

test("the arrow keys move the caret in normal mode as h and l do, and Enter stays held back", () => {
    const { press, subject } = start_vim("hello world", 3);
    assert.equal(press("ArrowRight"), "take");
    assert.equal(subject.selectionStart, 4);
    assert.equal(press("ArrowLeft"), "take");
    assert.equal(press("ArrowLeft"), "take");
    assert.equal(subject.selectionStart, 2);
    assert.equal(press("ArrowUp"), "take");
    assert.equal(press("ArrowDown"), "take");
    assert.equal(press("Enter"), "take");
    assert.equal(subject.selectionStart, 2);
});

test("an arrow after a count or an operator acts as its h, j, k or l, and after f or r it is still a key for the command", async () => {
    const { press, type, subject } = start_vim("hello world", 0);
    type("3");
    press("ArrowRight");
    assert.equal(subject.selectionStart, 3);
    type("d");
    press("ArrowRight");
    await settle();
    assert.equal(subject.value, "helo world");
    // After `f` the arrow is the character to find, which no arrow is: the command ends and the caret stays.
    press("f");
    press("ArrowRight");
    assert.equal(subject.selectionStart, 3);
    assert.equal(subject.value, "helo world");
});

test("a half-typed quote of a register name is dropped when the focus moves to another field, so the next key there is a command", async () => {
    const { press, compose, subject } = start_vim("hello", 0);
    compose.fields.to.value = "world";
    compose.fields.to.setSelectionRange(0, 0);
    press('"');
    compose.focus("to");
    press("x");
    await settle();
    assert.equal(compose.fields.to.value, "orld");
    assert.equal(subject.value, "hello");
});

test("a window with no state answers the compose keys, and exit of an unknown window is harmless", () => {
    const vim = create_field_vim<never>({ set_label() {}, replay() {}, focus_field() {}, wrapped_rows: () => true });
    const compose = compose_window(3);
    assert.equal(vim.press(compose.window as never, event("x"), false, []), "tree");
    vim.exit(compose.window as never);
});
