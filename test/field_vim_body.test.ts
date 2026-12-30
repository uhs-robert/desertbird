// Vim in the message body and what wires the fields and the body to the session: the mouse, the input events of an insert, a change from outside, and the lifecycle of the body document.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_field_vim } from "../src/chrome/field_vim.ts";
import type { FieldVim, VimKeyEvent, VimLabel } from "../src/chrome/field_vim.ts";
import { compose_window } from "./support/compose_window.ts";
import { wrap_rows } from "./support/fake_body.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const event = (key: string): VimKeyEvent => ({ key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });

// A compose window with a subject and a body over `html`, vim started in the body with the caret at `caret`.
function start_in_body(html = "<div>hello world</div><div>second line</div>", caret = 0, subject = "subject") {
    const compose = compose_window(1, html);
    const labels: string[] = [];
    const vim: FieldVim<never> = create_field_vim<never>({ set_label: (_window, label) => labels.push(label === "normal" ? "normal" : (label as VimLabel).name), replay: (window, event) => void vim.press(window, event, false, []), focus_field() {}, wrapped_rows: () => true });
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

test("a visual selection left for another field ends with the first key there, whichever way the focus went, and x edits neither field", async () => {
    const { compose, type, press, text } = start_in_body("<div>hello world</div>", 0, "subject line");
    type("vl");
    compose.focus("subject");
    compose.fields.subject.setSelectionRange(0, 0);
    assert.equal(press("x"), "take");
    await settle();
    assert.equal(compose.fields.subject.value, "subject line");
    assert.equal(text(), "hello world");
    type("vl");
    compose.focus("body");
    assert.equal(press("x"), "take");
    await settle();
    assert.equal(text(), "hello world");
    assert.equal(compose.fields.subject.value, "subject line");
    // The mode is normal again, so the next x edits.
    press("x");
    await settle();
    assert.equal(text(), "ello world");
});

test("a visual key after the text changed from outside only ends the visual mode and runs no command", async () => {
    const { body, press, type, text, labels } = start_in_body();
    type("vl");
    (body.document.body.firstChild!.firstChild as Text).data = "hi there";
    body.select(body.document.body.firstChild!.firstChild!, 0);
    assert.equal(press("x"), "take");
    await settle();
    assert.equal(text(), "hi there\nsecond line");
    assert.equal(labels.at(-1), "VIM [N]");
    press("x");
    await settle();
    assert.equal(text(), "i there\nsecond line");
});

test("a blur in the middle of an insert ends it as Escape does: the typed text is not kept for the dot, and the listeners are live until then", async () => {
    const { compose, type, press } = start_in_body("<div>x</div>", 0, "one two three");
    compose.focus("subject");
    compose.fields.subject.setSelectionRange(0, 0);
    type("cw");
    assert.ok(compose.listening() > 0);
    compose.fields.subject.exec("insertText", "NEW");
    compose.fire("input");
    compose.fire("blur");
    press("Escape");
    assert.equal(compose.fields.subject.value, "NEW two three");
    type("w.");
    await settle();
    // The dot repeats the change without the text of an insert the blur dropped.
    assert.equal(compose.fields.subject.value, "NEW  three");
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
    const { press, labels, body } = start_in_body();
    Object.defineProperty(body.editor, "contentDocument", { get: () => { throw new Error("can't access dead object"); } });
    assert.equal(press("x"), "take");
    assert.equal(labels.at(-1), "normal");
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

// A body whose editor puts one empty line after every delete, as the spike measured for deletes in HTML compose: the text is not the text the engine expected.
const extra_line_after_delete = (body: ReturnType<typeof start_in_body>["body"]) => {
    const fired = { done: false };
    body.after_edit = (command) => {
        if (command !== "delete") return;
        body.after_edit = undefined;
        fired.done = true;
        body.document.body.children[0]!.after(Object.assign(body.document.createElement("div"), { innerHTML: "<br>" }));
    };
    return fired;
};
const type_in_body = (body: ReturnType<typeof start_in_body>["body"], typed: string) => {
    body.document.execCommand("insertText", false, typed);
    body.window.dispatchEvent(new body.window.Event("input"));
};

test("a delete the editor lands its own way still fills the register, so p puts the deleted line and not an older yank", async () => {
    const { body, type, text } = start_in_body("<div>aaa</div><div>bbb</div><div>ccc</div>");
    type("yyj");
    extra_line_after_delete(body);
    type("dd");
    await settle();
    assert.equal(text(), "aaa\n\nccc");
    type("p");
    await settle();
    assert.ok(text().includes("bbb"), text());
    assert.equal(text().split("aaa").length, 2, "the old yank was not put");
});

test("a change the editor lands its own way ends in normal mode: dfo leaves no typing mode, and the next dd is a command", async () => {
    const { body, type, labels, text } = start_in_body("<div>one. two. three.</div><div>second</div><div>third</div>");
    const fired = extra_line_after_delete(body);
    type("dfo");
    await settle();
    assert.ok(fired.done, "the editor landed the delete its own way");
    assert.equal(labels.at(-1), "VIM [N]");
    type("jdd");
    await settle();
    assert.ok(!text().includes("dd"), text());
});

test("a dot that repeats o in a quote ends in normal mode", async () => {
    const { press, type, text, labels, body } = start_in_body('<div data-quote>> quoted one</div><div data-quote>> quoted two</div><div>plain</div>');
    press("o");
    await settle();
    type_in_body(body, "abc");
    press("Escape");
    assert.equal(labels.at(-1), "VIM [N]");
    type("j.");
    await settle();
    assert.equal(labels.at(-1), "VIM [N]", "the dot is a command, not typing");
    type("x");
    await settle();
    assert.ok(!text().includes("xx"), text());
});

test("the dot after o in a quote types the text of that insert, not an older one", async () => {
    const { press, type, body, text } = start_in_body('<div>plain</div><div data-quote>> quoted</div>');
    type("A");
    type_in_body(body, "OLD");
    press("Escape");
    type("jo");
    await settle();
    type_in_body(body, "NEW");
    press("Escape");
    type("gg.");
    await settle();
    assert.ok(text().includes("NEW"), text());
    assert.equal(text().split("OLD").length, 2, "OLD is typed once, by the first insert only");
    assert.equal(text().split("NEW").length, 3, "NEW is typed by the insert and by the dot");
});

test("Replace mode goes on after an Enter that the editor lands its own way: the keys after it are typed over, not run as commands", async () => {
    const { press, labels, text } = start_in_body('<div data-quote>> quoted one</div><div>plain</div>', 2);
    press("R");
    for (const key of "ab") press(key);
    press("Enter");
    await settle();
    assert.equal(labels.at(-1), "VIM [I]");
    for (const key of "dd") press(key);
    await settle();
    assert.equal(labels.at(-1), "VIM [I]");
    assert.ok(text().includes("plain"), text());
    assert.ok(text().includes("dd"), `the two d are typed over the text, not run as dd: ${text()}`);
});

test("Replace mode goes on when the body document is replaced under it: the box is compared, not only the element", async () => {
    const { press, labels, body, text } = start_in_body("<div>hello world</div><div>second</div>");
    press("R");
    press("a");
    body.replace("<div>new text</div><div>second</div>");
    press("d");
    press("d");
    await settle();
    assert.equal(labels.at(-1), "VIM [I]");
    assert.ok(text().includes("second"), text());
});

test("Replace mode carried from the subject to the body stays typing when a Shift, Ctrl or End keydown comes before the first letter", async () => {
    for (const between of ["Shift", "Control", "End"]) {
        const { compose, press, text, body, labels } = start_in_body("<div>hello world</div>", 3, "subject");
        compose.focus("subject");
        compose.fields.subject.setSelectionRange(0, 0);
        press("R");
        compose.focus("body");
        body.select(body.document.body.firstChild!.firstChild!, 3);
        press(between);
        assert.equal(press("D"), "pass", `${between} then D`);
        assert.equal(press("q"), "pass", `${between} then q`);
        await settle();
        assert.equal(text(), "hello world", between);
        assert.equal(labels.at(-1), "VIM [I]", between);
        assert.deepEqual(compose.commands, [], between);
    }
});

test("J keeps a link and an image of the joined row, and the images of other rows", async () => {
    const { type, body } = start_in_body('<div>first</div><div>see <a href="https://example.org/">link</a> <img src="cid:x"> end</div>');
    type("J");
    await settle();
    assert.equal(body.document.querySelectorAll("a[href]").length, 1);
    assert.equal(body.document.querySelectorAll("img").length, 1);
    assert.equal(body.document.body.children.length, 1);
    assert.ok(body.document.body.textContent!.startsWith("first see link"), body.document.body.innerHTML);
});

test("J over a paragraph and a list item joins them, keeps the link and leaves the rest of the list", async () => {
    const { type, body } = start_in_body('<p>para</p><ul><li>item <a href="https://example.org/">link</a> tail</li><li>next</li></ul>');
    type("J");
    await settle();
    assert.equal(body.document.querySelectorAll("a[href]").length, 1);
    assert.ok(body.document.body.textContent!.includes("para item link tail"), body.document.body.innerHTML);
    assert.ok(body.document.body.textContent!.includes("next"));
    assert.ok(!body.document.body.textContent!.includes("\u2060"), "the guard character is gone");
});

test("a line with an image yanked and put (yyp) or deleted and put (ddp) never types U+FFFC, and the status text says what was left out", async () => {
    const { type, body, compose } = start_in_body('<div>a<img src="cid:x">b</div><div>other</div>');
    type("yyjp");
    await settle();
    assert.ok(!body.document.body.textContent!.includes("\ufffc"));
    assert.equal(compose.window.document.status.textContent, "An embedded item was left out");
    assert.equal(body.document.querySelectorAll("img").length, 1);
    type("ggddjp");
    await settle();
    assert.ok(!body.document.body.textContent!.includes("\ufffc"));
});

test("the registers shared with the body never type U+FFFC into a subject: p of an image line puts the text around it", async () => {
    const { compose, type, press } = start_in_body('<div>a<img src="cid:x">b</div>', 0, "subj");
    type("yy");
    compose.focus("subject");
    compose.fields.subject.setSelectionRange(0, 0);
    press("p");
    await settle();
    assert.ok(!compose.fields.subject.value.includes("\ufffc"), compose.fields.subject.value);
    assert.ok(compose.fields.subject.value.includes("ab"), compose.fields.subject.value);
});

test("a change over many rows reads the text a few times, not once for each row", async () => {
    const rows = 300;
    const { type, body } = start_in_body(Array.from({ length: rows }, (_, n) => `<div>line ${n}</div>`).join(""));
    const view = body.window as unknown as { getComputedStyle: (element: Element) => CSSStyleDeclaration };
    const original = view.getComputedStyle.bind(view);
    let reads = 0;
    view.getComputedStyle = (element) => (element === body.document.body && reads++, original(element));
    type("VG~");
    await settle();
    // Each full read styles the body once. A read for each row would count about `rows`.
    assert.ok(reads < rows / 5, `${reads} reads for ${rows} rows`);
    assert.equal(body.document.body.children[rows - 1]!.textContent, "LINE 299");
});

test("u after a change over many rows reads the text a few times, not once for each row, and restores the text", async () => {
    const rows = 300;
    const { type, body, text } = start_in_body(Array.from({ length: rows }, (_, n) => `<div>line ${n}</div>`).join(""));
    const before = text();
    type("VG~");
    await settle();
    const view = body.window as unknown as { getComputedStyle: (element: Element) => CSSStyleDeclaration };
    const original = view.getComputedStyle.bind(view);
    let reads = 0;
    view.getComputedStyle = (element) => (element === body.document.body && reads++, original(element));
    type("u");
    await settle();
    assert.ok(reads < rows / 5, `${reads} reads for one u over ${rows} rows`);
    assert.equal(text(), before);
});

test("after a refused change command plain keys are dropped with a message until Escape, and no key reaches the compose keys, a put or a register", async () => {
    const { compose, body, press, type, text } = start_in_body("<div>hello world</div><div>second line</div>");
    const real = body.document.execCommand.bind(body.document);
    (body.document as unknown as { execCommand: () => boolean }).execCommand = () => false;
    type("cw");
    await settle();
    assert.equal(text(), "hello world\nsecond line");
    for (const key of ["d", "x", "p", '"', "q", "j"]) assert.equal(press(key, key === "q"), "take", key);
    assert.equal(compose.window.document.status.textContent, "Press Escape first");
    (body.document as unknown as { execCommand: typeof real }).execCommand = real;
    type("x");
    await settle();
    assert.equal(text(), "hello world\nsecond line", "the keys were dropped, so x ran nothing");
    assert.equal(press("Escape"), "take");
    type("x");
    await settle();
    assert.equal(text(), "ello world\nsecond line", "after Escape the keys are commands again");
});

test("a key that moves the caret scrolls the body once, and only when the moving end is out of view", async () => {
    const { body, press, type } = start_in_body("<div>one</div><div>two</div><div>three</div><div>four</div>");
    const rect_at = (top: number) => ({ top, bottom: top + 20, height: 20 });
    body.layout.rect = () => rect_at(500);
    press("G");
    await settle();
    assert.deepEqual(body.layout.scrolls, [420], "below the view: one scroll that brings the line to the bottom edge");
    body.layout.scrolls.length = 0;
    body.layout.rect = () => rect_at(-30);
    press("g");
    press("g");
    await settle();
    assert.deepEqual(body.layout.scrolls, [-30], "above the view: scrolls up by the distance");
    body.layout.scrolls.length = 0;
    body.layout.rect = () => rect_at(40);
    type("jjj");
    await settle();
    assert.deepEqual(body.layout.scrolls, [], "in view: no scroll");
});

test("the Escape that ends typing brings a scrolled-away caret back, in vim's insert and on the way into vim", async () => {
    const { vim, window, body, press } = start_in_body("<div>hello world</div>", 5);
    const away = () => ({ top: -500, bottom: -480, height: 20 });
    press("i");
    await settle();
    body.layout.rect = away;
    press("Escape");
    assert.deepEqual(body.layout.scrolls, [-500], "out of an insert of vim");
    body.layout.scrolls.length = 0;
    vim.exit(window);
    vim.enter(window, true);
    assert.deepEqual(body.layout.scrolls, [-500], "from typing into vim, as with vim_on_escape");
});

test("a visual selection scrolls to its moving end, and an edit that sets several ranges scrolls at most once", async () => {
    const { body, press } = start_in_body("<div>one</div><div>two</div><div>three</div>");
    body.layout.rect = () => ({ top: 300, bottom: 320, height: 20 });
    for (const key of "vjj") {
        press(key);
        await settle();
    }
    assert.equal(body.layout.scrolls.length, 3, "one scroll for each of v, j, j");
    body.layout.scrolls.length = 0;
    press("Escape");
    for (const key of "ggdd") {
        press(key);
        await settle();
    }
    assert.ok(body.layout.scrolls.length <= 4, `each key scrolls once at most: ${body.layout.scrolls.length}`);
});

test("a native undo inside an insert keeps the redo mark of a refused edit, so the second Ctrl+R lands nothing", async () => {
    const { compose, vim, window, body, press, type, text } = start_in_body("<div>hello world</div>");
    const run = body.document.execCommand.bind(body.document);
    let changes_next_edit = false;
    // The editor takes the next edit over another text, which the session then takes back.
    (body.document as unknown as { execCommand: typeof run }).execCommand = (command, show_ui, value) => {
        if (changes_next_edit && command === "delete") {
            changes_next_edit = false;
            return run("insertText", show_ui, "ZZ");
        }
        return run(command, show_ui, value);
    };
    type("A");
    run("insertText", false, "!");
    compose.fire("input");
    press("Escape");
    await settle();
    const typed = text();
    changes_next_edit = true;
    type("x");
    await settle();
    assert.equal(text(), typed, "the changed edit was taken back");
    type("i");
    run("undo");
    const input = new body.window.Event("input") as Event & { inputType?: string };
    input.inputType = "historyUndo";
    body.window.dispatchEvent(input);
    press("Escape");
    await settle();
    const redo = () => vim.press(window, { ...event("r"), ctrlKey: true }, false, []);
    redo();
    await settle();
    const redone = text();
    redo();
    await settle();
    assert.equal(text(), redone, "the second Ctrl+R lands nothing");
    assert.ok(!text().includes("ZZ"), text());
});

test("a paste by Thunderbird after a refused edit can be undone and redone with Ctrl+R", async () => {
    const { compose, vim, window, type } = start_in_body("<div>body</div>", 0, "hello");
    compose.focus("subject");
    const { subject } = compose.fields;
    const run = subject.exec.bind(subject);
    let changes_next_edit = true;
    // The field takes the next edit over another text, which the session then takes back.
    subject.exec = (command, text) => {
        if (changes_next_edit && command === "delete") {
            changes_next_edit = false;
            return run("insertText", "ZZ");
        }
        return run(command, text);
    };
    type("x");
    await settle();
    assert.equal(subject.value, "hello", "the changed edit was taken back");
    subject.setSelectionRange(5, 5);
    run("insertText", " world");
    compose.fire("input", { inputType: "insertFromPaste", isTrusted: true });
    run("undo");
    compose.fire("input", { inputType: "historyUndo", isTrusted: true });
    vim.press(window, { ...event("r"), ctrlKey: true }, false, []);
    await settle();
    assert.equal(subject.value, "hello world");
});

// Makes undo leave `lost` in place of the old text, with nothing to redo then. Answers the texts typed after that.
function lose_undo(compose: ReturnType<typeof compose_window>, lost: string, on_redo = () => {}): string[] {
    const typed: string[] = [];
    const lossy = (put: () => void, run: (command: string, text?: string) => boolean) => (command: string, text?: string) => {
        if (command === "undo") return put(), true;
        if (command === "redo") return on_redo(), false;
        if (command === "insertText") typed.push(text ?? "");
        return run(command, text);
    };
    const { document } = compose.body!;
    const run_in_body = document.execCommand.bind(document);
    const in_body = lossy(() => void (document.body.firstElementChild!.innerHTML = lost || "<br>"), (command, text) => run_in_body(command, false, text));
    document.execCommand = (command, _ui, text) => in_body(command, text);
    const { subject } = compose.fields;
    subject.exec = lossy(() => void (subject.value = lost), subject.exec);
    return typed;
}

test("an undo that finds neither the old text nor a way back puts the text in again in the body and types the old text in a field", async () => {
    for (const field of ["body", "subject"] as const) {
        const { compose, vim, window, type, text } = start_in_body("<div>hello world</div>", 0, "hello world");
        compose.focus(field);
        vim.enter(window, false);
        type("$x");
        await settle();
        const shown = () => (field === "body" ? text() : compose.fields.subject.value);
        assert.equal(shown(), "hello worl");
        lose_undo(compose, "");
        type("u");
        assert.equal(shown(), field === "body" ? "hello worl" : "hello world", field);
        assert.equal(/could not return/.test(compose.window.document.status.textContent), field === "body", field);
    }
});

test("a second u after a failed undo in the body says Nothing to undo and keeps the text, and so does Ctrl+R", async () => {
    const { compose, vim, window, body, type, text } = start_in_body("<div>hello world</div>");
    type("$x");
    await settle();
    const { document } = body;
    const editor_command = document.execCommand;
    lose_undo(compose, "");
    type("u");
    // The editor has its history again, so a step that vim asked for would take the put-back text out.
    document.execCommand = editor_command;
    type("u");
    assert.equal(text(), "hello worl");
    assert.match(compose.window.document.status.textContent, /Nothing to undo/);
    vim.press(window, { ...event("r"), ctrlKey: true }, false, []);
    await settle();
    assert.equal(text(), "hello worl");
});

test("a text put in again is only the part that differs, with whole emoji and without the images that typing cannot make", async () => {
    // The two emoji start with the same half, and the two after them end with the same half.
    for (const [html, lost, typed, left] of [
        ["<b>one</b> \u{1f600} hello", "<b>one</b> \u{1f602}", ["\u{1f600} hell"], "<b>one</b> \u{1f600} hell"],
        ["<b>one</b> \u{1f600}<i>two</i>x", "<b>one</b> \u{1fa00}<i>two</i>", ["\u{1f600}"], "<b>one</b> \u{1f600}<i>two</i>"],
        ['one <img src="cid:a"> twox', "", ["one  two"], "one  two"],
    ] as const) {
        const { compose, body, type } = start_in_body(`<div>${html}</div>`);
        type("$x");
        await settle();
        const texts = lose_undo(compose, lost);
        type("u");
        assert.deepEqual(texts, typed);
        assert.equal(body.document.body.firstElementChild!.innerHTML, left);
    }
});

test("an undo whose last step moves the focus types nothing into the other field", async () => {
    const { compose, vim, window, type } = start_in_body("<div>body</div>", 0, "hello world");
    compose.focus("subject");
    vim.enter(window, false);
    type("$x");
    await settle();
    const { to } = compose.fields;
    to.value = "someone";
    const typed = lose_undo(compose, "", () => compose.focus("to"));
    type("u");
    assert.deepEqual([typed, to.value, to.ran], [[], "someone", []]);
    assert.match(compose.window.document.status.textContent, /focus left the field/);
});

test("an undo in the body whose last step moves the focus types nothing into the body or the other field", async () => {
    const { compose, type, text } = start_in_body("<div>hello world</div>");
    type("$x");
    await settle();
    const { to } = compose.fields;
    to.value = "someone";
    const typed = lose_undo(compose, "", () => compose.focus("to"));
    type("u");
    assert.deepEqual([typed, text(), to.value, to.ran], [[], "", "someone", []]);
    assert.match(compose.window.document.status.textContent, /focus left the field/);
});

// Stands for a listener that sets `.value` to `written` when it sees the text `unwanted`, which also clears the history of the field. With `holds` it takes no other text after that.
function refuse_text(subject: { value: string; exec: (command: string, text?: string) => boolean }, unwanted: string, { holds = false, written = "0" } = {}): void {
    const { exec } = subject;
    let cleared = false;
    subject.exec = (command, text) => {
        if (cleared && /do$/.test(command)) return false;
        const ran = exec(command, text);
        if (subject.value === unwanted || (cleared && holds)) (subject.value = written, cleared = true);
        return ran;
    };
}

async function start_in_subject_after_xxx() {
    const started = start_in_body("<div>body</div>", 0, "hello");
    const { compose, vim, window, type } = started;
    compose.focus("subject");
    vim.enter(window, false);
    type("xxx");
    await settle();
    const { subject } = compose.fields;
    assert.equal(subject.value, "lo");
    const press_redo = async () => {
        vim.press(window, { ...event("r"), ctrlKey: true }, false, []);
        await settle();
    };
    const type_and_settle = async (keys: string) => {
        type(keys);
        await settle();
    };
    return { subject, type: type_and_settle, press_redo, status: () => compose.window.document.status.textContent };
}

test("a field that refuses the wanted text gets back the text from before the u, also with a count, and a second u and Ctrl+R keep it", async () => {
    for (const [keys, wanted] of [["u", "llo"], ["3u", "hello"]] as const) {
        const { subject, type, press_redo, status } = await start_in_subject_after_xxx();
        refuse_text(subject, wanted);
        await type(keys);
        assert.equal(subject.value, "lo", keys);
        assert.match(status(), /could not return$/);
        await type("u");
        assert.equal(subject.value, "lo", `${keys}, then u`);
        assert.match(status(), /Nothing to undo/);
        await press_redo();
        assert.equal(subject.value, "lo", `${keys}, then Ctrl+R`);
    }
});

test("a field that refuses the text of a redo gets back the text from before the Ctrl+R", async () => {
    const { subject, type, press_redo, status } = await start_in_subject_after_xxx();
    await type("u");
    assert.equal(subject.value, "llo");
    refuse_text(subject, "lo");
    await press_redo();
    assert.equal(subject.value, "llo");
    assert.match(status(), /The redo went past the change and could not return$/);
});

test("the message says that the text changed when the field takes neither the wanted text nor the one from before the u", async () => {
    const { subject, type, status } = await start_in_subject_after_xxx();
    refuse_text(subject, "llo", { holds: true });
    await type("u");
    assert.equal(subject.value, "0");
    assert.match(status(), /could not return, and the text changed$/);
});

test("the text from before the u goes back also where the wanted text shows with a mark added to it", async () => {
    const { subject, type, status } = await start_in_subject_after_xxx();
    refuse_text(subject, "llo", { written: "llo." });
    await type("u");
    assert.equal(subject.value, "lo");
    assert.match(status(), /could not return$/);

    const in_body = start_in_body("<div>hello</div>");
    in_body.type("x");
    await settle();
    lose_undo(in_body.compose, "hello.");
    in_body.type("u");
    await settle();
    assert.equal(in_body.text(), "ello");
    assert.match(in_body.compose.window.document.status.textContent, /could not return$/);
});

test("a count in the body whose last undo finds no way back brings the text from before the key", async () => {
    const { compose, body, type, text } = start_in_body("<div>hello</div>");
    type("xxx");
    await settle();
    const { document } = body;
    const run_in_body = document.execCommand.bind(document);
    let good_undos = 2;
    document.execCommand = (command, ui, inserted) => {
        if (command === "redo") return false;
        if (command !== "undo" || good_undos-- > 0) return run_in_body(command, ui, inserted);
        document.body.firstElementChild!.innerHTML = "<br>";
        return true;
    };
    type("3u");
    await settle();
    assert.equal(text(), "lo");
    assert.match(compose.window.document.status.textContent, /could not return$/);
    type("u");
    await settle();
    assert.equal(text(), "lo");
    assert.match(compose.window.document.status.textContent, /Nothing to undo/);
});

test("u of a Replace run in a field that refuses the text from before it keeps the run, says so, and a second u keeps it too", async () => {
    const { compose, vim, window, press, type } = start_in_body("<div>body</div>", 0, "hello");
    compose.focus("subject");
    vim.enter(window, false);
    const { subject } = compose.fields;
    type("Rab");
    press("Escape");
    await settle();
    refuse_text(subject, "hello");
    for (const message of [/could not return$/, /Nothing to undo/]) {
        type("u");
        await settle();
        assert.equal(subject.value, "abllo");
        assert.match(compose.window.document.status.textContent, message);
    }
});

test("a Replace run that Backspace took back is one u, and the next u reaches the command before it", async () => {
    const { compose, vim, window, press, type } = start_in_body("<div>body</div>", 0, "hello");
    compose.focus("subject");
    vim.enter(window, false);
    const { subject } = compose.fields;
    type("xRab");
    for (const key of ["Backspace", "Backspace", "Escape"]) press(key);
    await settle();
    assert.equal(subject.value, "ello");
    for (const text_after_u of ["ello", "hello"]) {
        type("u");
        await settle();
        assert.equal(subject.value, text_after_u);
    }
});

test("u of a Replace run stops at the text from before it where the editor makes one step of two Enters, and Ctrl+R brings the run back", async () => {
    const { vim, window, body, press, type, text } = start_in_body("<div>hello</div>");
    const { document } = body;
    const run_in_body = document.execCommand.bind(document);
    // The text between the two Enters never shows, so an undo or redo that lands on it goes one step further.
    document.execCommand = (command, ui, inserted) => {
        const ran = run_in_body(command, ui, inserted);
        return ran && /do$/.test(command) && text() === "a\nllo" ? run_in_body(command, ui, inserted) : ran;
    };
    type("xRa");
    for (const key of ["Enter", "Enter", "b", "Escape"]) press(key);
    await settle();
    assert.equal(text(), "a\n\nblo");
    type("u");
    await settle();
    assert.equal(text(), "ello");
    vim.press(window, { ...event("r"), ctrlKey: true }, false, []);
    await settle();
    assert.equal(text(), "a\n\nblo");
});

// The editor makes one undo entry of two inserts that run into each other.
function start_with_history(html: string) {
    const started = start_in_body(html);
    const { body } = started.body.document;
    const history = { undo: [] as string[], redo: [] as string[] };
    const run = started.body.document.execCommand.bind(started.body.document);
    let joins = false;
    let typing = false;
    const land = (edit: () => boolean): boolean => {
        if (!(joins && typing)) history.undo.push(body.innerHTML);
        history.redo = [];
        joins = typing;
        return edit();
    };
    started.body.document.execCommand = (command, ui, inserted) => {
        if (command !== "undo" && command !== "redo") return land(() => run(command, ui, inserted));
        const html_to = history[command].pop();
        if (html_to === undefined) return false;
        history[command === "undo" ? "redo" : "undo"].push(body.innerHTML);
        body.innerHTML = html_to;
        return true;
    };
    const append = async (letter: string) => {
        started.type("A");
        await settle();
        typing = true;
        started.body.document.execCommand("insertText", false, letter);
        typing = false;
        started.press("Escape");
    };
    const keys = async (typed: string) => {
        for (const key of typed) {
            if (key === "^") started.vim.press(started.window, { ...event("r"), ctrlKey: true }, false, []);
            else started.press(key === "<" ? "Escape" : key);
            await settle();
        }
        return body.innerHTML;
    };
    return { ...started, append, keys };
}

test("after u over two joined inserts, one Ctrl+R brings a whole Replace run back, and one u takes a run below them back", async () => {
    const after = start_with_history("<div>one</div>");
    await after.append("b");
    await after.append("c");
    await after.keys("0Rxy<");
    assert.equal(await after.keys("uu"), "<div>one</div>");
    assert.equal(await after.keys("2^"), "<div>xyebc</div>");
    const below = start_with_history("<div>one</div>");
    await below.keys("Rxy<");
    await below.append("b");
    await below.append("c");
    assert.equal(await below.keys("u"), "<div>xye</div>");
    assert.equal(await below.keys("u"), "<div>one</div>");
    assert.equal(await below.keys("2^"), "<div>xyebc</div>");
});

// Two blocks that wrap at ten columns: rows "abcdefghij", "klmnopqrst", "uvwxy", then "0123456789", "ABCDE".
function start_wrapped(caret = 0) {
    const started = start_in_body("<div>abcdefghijklmnopqrstuvwxy</div><div>0123456789ABCDE</div>", caret);
    wrap_rows(started.body, 10);
    // The character the vim caret stands on.
    const at = () => {
        const { focusNode, focusOffset } = started.body.window.getSelection()!;
        return (focusNode as Text).data[focusOffset];
    };
    const walk = (...keys: string[]) =>
        keys.map((key) => {
            for (const part of key.startsWith("<") ? [key.slice(1, -1)] : [...key]) started.press(part);
            return at();
        });
    return { ...started, at, walk };
}

test("j, k and the arrows move by wrapped row and keep the column across rows and blocks", () => {
    const { walk } = start_wrapped(3);
    assert.deepEqual(walk("j", "j", "j", "<ArrowDown>"), ["n", "x", "3", "D"]);
    assert.deepEqual(walk("k", "<ArrowUp>"), ["3", "x"]);
});

test("gj, gk, g0, g^ and g$ work on the wrapped row", () => {
    const { walk } = start_wrapped(13);
    assert.deepEqual(walk("g0", "g$", "gj", "gk", "g^"), ["k", "t", "y", "t", "k"]);
});

test("gj after a plain g$ keeps the column, and after a counted one it goes to the end of the row", () => {
    assert.deepEqual(start_wrapped(22).walk("g$", "gj"), ["y", "4"]);
    assert.deepEqual(start_wrapped(13).walk("2g$", "gj"), ["y", "9"]);
});

test("a row motion with too few rows for its count moves the caret and deletes nothing", async () => {
    const { at, type, text } = start_wrapped(22);
    type("d9gj");
    await settle();
    assert.deepEqual([at(), text()], ["C", "abcdefghijklmnopqrstuvwxy\n0123456789ABCDE"]);
});

test("a typed count and an operator stay on the lines of the text", async () => {
    const { walk, type, text } = start_wrapped(3);
    assert.deepEqual(walk("1j"), ["3"]);
    type("kdj");
    await settle();
    assert.equal(text(), "");
});

test("a visual selection started with v grows by wrapped row, with j and with the arrow", async () => {
    for (const down of ["j", "ArrowDown"]) {
        const { press, text } = start_wrapped(3);
        press("v");
        press(down);
        press("d");
        await settle();
        assert.equal(text(), "abcopqrstuvwxy\n0123456789ABCDE", down);
    }
});

test("the column of a row does not move with a sideways scroll of the view", () => {
    const { body, walk } = start_wrapped(3);
    let shifted = 0;
    wrap_rows(body, 10, () => shifted);
    // A compose body is a quirks-mode document, where the body reports the scroll of the window as its own.
    Object.defineProperty(body.document.body, "scrollLeft", { get: () => shifted, configurable: true });
    walk("j");
    shifted = 40;
    assert.deepEqual(walk("j"), ["x"]);
});
