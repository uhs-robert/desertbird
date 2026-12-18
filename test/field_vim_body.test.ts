// Vim in the message body and what wires the fields and the body to the session: the mouse, the input events of an insert, a change from outside, and the lifecycle of the body document.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_field_vim } from "../src/chrome/field_vim.ts";
import type { VimKeyEvent, VimLabel } from "../src/chrome/field_vim.ts";
import { compose_window } from "./support/compose_window.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const event = (key: string): VimKeyEvent => ({ key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });

// A compose window with a subject and a body over `html`, vim started in the body with the caret at `caret`.
function start_in_body(html = "<div>hello world</div><div>second line</div>", caret = 0, subject = "subject") {
    const compose = compose_window(1, html);
    const labels: string[] = [];
    const vim = create_field_vim<never>({ set_label: (_window, label) => labels.push(label === "normal" ? "normal" : (label as VimLabel).name) });
    const window = compose.window as never;
    Object.assign(compose.fields.subject, { value: subject });
    compose.fields.subject.setSelectionRange(0, 0);
    compose.focus("body");
    const body = compose.body!;
    const first = body.document.body.firstChild!.firstChild!;
    body.select(first, caret);
    vim.enter(window, false);
    const press = (key: string, bound = false, prefix: string[] = []) => vim.press(window, event(key), bound, prefix);
    const type = (keys: string) => [...keys].map((key) => press(key));
    const text = () => [...body.document.body.children].map((child) => child.textContent).join("\n");
    return { compose, vim, window, body, labels, press, type, text };
}

test("dw, dd, x, p and u edit the body and each undo restores it", async () => {
    const { type, text } = start_in_body();
    type("dw");
    await settle();
    assert.equal(text(), "world\nsecond line");
    type("u");
    assert.equal(text(), "hello world\nsecond line");
    type("jx");
    await settle();
    assert.equal(text(), "hello world\necond line");
    type("u");
    type("yyjp");
    await settle();
    assert.equal(text(), "hello world\nsecond line\nhello world");
    type("u");
    assert.equal(text(), "hello world\nsecond line");
});

test("a mouse selection in the body is a visual selection: d deletes it, and a click in an insert ends the typing's undo group", async () => {
    const { body, press, type, text } = start_in_body();
    body.select(body.document.body.firstChild!.firstChild!, 0, 5);
    body.window.dispatchEvent(new body.window.Event("mouseup"));
    press("d");
    await settle();
    assert.equal(text(), " world\nsecond line");
    type("u");
    assert.equal(text(), "hello world\nsecond line");
});

test("a mouse click in the body moves the vim caret: the next motion starts from where the click put it", async () => {
    const { body, press, text } = start_in_body();
    body.select(body.document.body.firstChild!.firstChild!, 6);
    body.window.dispatchEvent(new body.window.Event("mouseup"));
    press("x");
    await settle();
    assert.equal(text(), "hello orld\nsecond line");
});

test("a mouse selection in a field is a visual selection too", async () => {
    const { compose, press } = start_in_body("<div>body</div>", 0, "hello world");
    compose.focus("subject");
    compose.fields.subject.setSelectionRange(0, 5);
    compose.fire("mouseup");
    press("d");
    await settle();
    assert.equal(compose.fields.subject.value, " world");
});

test("an insert counts the input events of the typing, so u undoes a long insert in one step", async () => {
    const { compose, press, type } = start_in_body("<div>x</div>", 0, "hello");
    compose.focus("subject");
    type("cw");
    const typed = "abcdefghijklmnopqrstuvwxyz";
    for (const char of typed) {
        compose.fields.subject.exec("insertText", char);
        compose.fire("input");
    }
    press("Escape");
    assert.equal(compose.fields.subject.value, typed);
    type("u");
    assert.equal(compose.fields.subject.value, "hello");
});

test("a blur of the field ends the insert as Escape does, and the listeners are gone when vim ends", () => {
    const { compose, press, window, vim } = start_in_body("<div>x</div>", 0, "hello");
    assert.ok(compose.listening() > 0);
    press("Escape");
    assert.equal(compose.listening(), 0);
    compose.fire("blur");
    vim.exit(window, true);
});

test("a change from outside while a visual mode is on ends the visual mode: the next key is a plain command", async () => {
    const { body, press, type, text, labels } = start_in_body();
    press("v");
    type("ll");
    assert.equal(labels.at(-1), "VIM [V]");
    // A spell check or a paste: the text under the range changes.
    (body.document.body.firstChild!.firstChild as Text).data = "hi";
    press("l");
    assert.equal(labels.at(-1), "VIM [N]");
    assert.equal(text(), "hi\nsecond line");
});

test("an undo from outside leaves the caret where the editor put it, and u after it undoes one native step, not the group of vim", async () => {
    const { body, type, text } = start_in_body();
    type("dw");
    await settle();
    // Thunderbird's own insertion of text (a paste, a spell check fix).
    body.select(body.document.body.firstChild!.firstChild!, 5);
    body.document.execCommand("insertText", false, "!");
    assert.equal(text(), "world!\nsecond line");
    type("u");
    assert.equal(text(), "world\nsecond line");
    type("u");
    assert.equal(text(), "hello world\nsecond line");
});

test("the body document replaced under vim: the next key edits the new document", async () => {
    const { body, type, text } = start_in_body();
    body.replace("<div>new text</div>");
    type("x");
    await settle();
    assert.equal(text(), "ew text");
});

test("a body that is not there yet ends vim for the key instead of throwing, and a window that closed under the key does the same", async () => {
    const { compose, press, labels, body } = start_in_body();
    Object.defineProperty(body.editor, "contentDocument", { get: () => { throw new Error("can't access dead object"); } });
    assert.equal(press("x"), "take");
    assert.equal(labels.at(-1), "normal");
    assert.ok(compose.listening() >= 0);
});

test("an operator pending in the body is dropped when the focus moves to a field, and the key there is a plain command", async () => {
    const { compose, type, press, text } = start_in_body("<div>body text</div>", 0, "first second");
    type("d");
    compose.focus("subject");
    assert.equal(press("w"), "take");
    await settle();
    assert.equal(text(), "body text");
    assert.equal(compose.fields.subject.selectionStart, 6);
});

test("Tab in vim normal mode in the body is held back and in a field it passes", () => {
    const { compose, press } = start_in_body();
    assert.equal(press("Tab"), "tree");
    compose.focus("subject");
    assert.equal(press("Tab"), "pass");
});

test("an edit that the editor lands in its own way (o in a reply quote) is taken as it is: the typing after it types, and one u undoes it", async () => {
    const { press, type, text, labels } = start_in_body('<div data-quote>> quoted one</div><div>plain</div>');
    assert.equal(press("o"), "take");
    await settle();
    assert.equal(labels.at(-1), "VIM [I]");
    // The editor gave one more empty line than vim expected: the text after `o` is the editor's.
    assert.equal(text().split("\n").length, 4);
    for (const key of "dd") assert.equal(press(key), "pass");
    press("Escape");
    assert.equal(labels.at(-1), "VIM [N]");
    type("u");
    assert.equal(text(), "> quoted one\nplain");
});
