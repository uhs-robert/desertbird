// The typing in a macro of the vim mode: what a recording keeps of it, and what a run does with it in the subject, the address fields and the body.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { stub_copy_encoder } from "./support/fake_body.ts";
import { macro_window } from "./support/macro_window.ts";
import type { MacroWindow } from "./support/macro_window.ts";

let stub: ReturnType<typeof stub_copy_encoder>;
beforeEach(() => (stub = stub_copy_encoder()));
afterEach(() => stub.restore());

// The text of register `a`, read by a put into another window.
async function held(): Promise<string> {
    const other = macro_window("", { id: 8 });
    await other.type('"aP');
    return other.subject.value;
}
async function hold(text: string): Promise<void> {
    const other = macro_window(text, { id: 9 });
    await other.type('"ay$');
}
async function run_in(window: MacroWindow, text: string): Promise<void> {
    await hold(text);
    await window.type("@a");
}

test("typed text is recorded as its keys and typed again, with Backspace and the arrows as they were pressed", async () => {
    const { type, subject } = macro_window("one two three");
    await type("qacwfox<BS>o<Left><Left>X<Esc>wq");
    assert.equal(subject.value, "fXoo two three");
    assert.equal(await held(), "cwfox<BS>o<Left><Left>X<Esc>w");
    await type("@a");
    assert.equal(subject.value, "fXoo fXoo three");
});

test("a typed < and q and an emoji are text in a macro", async () => {
    const { type, subject } = macro_window("");
    await type("qai<lt>Esc> q@\u{1f600}<Esc>q");
    assert.equal(subject.value, "<Esc> q@\u{1f600}");
    assert.equal(await held(), "i<lt>Esc> q@\u{1f600}<Esc>");
    subject.value = "";
    await type("@a");
    assert.equal(subject.value, "<Esc> q@\u{1f600}");
});

test("a count repeats the typing of a macro", async () => {
    const { type, subject } = macro_window("-");
    await type("qa3iab<Esc>q");
    assert.equal(subject.value, "ababab-");
    subject.value = "-";
    subject.setSelectionRange(0, 0);
    await type("@a");
    assert.equal(subject.value, "ababab-");
});

test("text that a paste or a completion puts in is recorded as text", async () => {
    const { type, subject, compose } = macro_window("");
    await type("qaia");
    compose.fire("paste", { isTrusted: true });
    subject.exec("insertText", "pasted <b> text");
    await type("z<Esc>q");
    assert.equal(await held(), "iapasted <lt>b> textz<Esc>");
});

test("a macro that types in the body breaks lines as Enter and Shift+Enter do, by the editor's own command", async () => {
    const window = macro_window("", { html: "<p>one</p><p>two</p>" });
    const { type, rows, body } = window;
    await type("qaAx<CR>y<S-CR>z<Esc>q");
    const typed = body!.document.body.innerHTML;
    assert.equal(await held(), "Ax<CR>y<S-CR>z<Esc>");
    const again = macro_window("", { html: "<p>one</p><p>two</p>" });
    await again.type("@a");
    assert.equal(again.body!.document.body.innerHTML, typed);
    assert.deepEqual(again.body!.ran, ["insertText", "insertParagraph", "insertText", "insertLineBreak", "insertText"]);
    assert.equal(rows()[0], "onex");
});

test("Enter in a quote is one key, though the editor adds two lines for it", async () => {
    const html = '<div data-quote="">quoted text</div><div>mine</div>';
    const { type, body } = macro_window("", { html });
    await type("qawi<CR>x<Esc>q");
    assert.equal(await held(), "wi<CR>x<Esc>");
    const again = macro_window("", { html });
    await again.type("@a");
    assert.equal(again.body!.document.body.innerHTML, body!.document.body.innerHTML);
    assert.deepEqual(again.rows(), ["quoted ", "", "xtext", "mine"]);
});

test("the caret keys of the body go where the layout says, in typing and in normal mode", async () => {
    const html = "<div>first</div><div>second</div><div>third</div>";
    const keys = "i<End>1<Down>2<Home>3<PageDown>4<PageUp>5<Up>6<Esc><PageDown><Home>";
    const live = macro_window("", { html });
    await live.type(`qa${keys}q`);
    assert.equal(await held(), keys);
    const again = macro_window("", { html });
    await again.type("@a");
    assert.deepEqual(again.rows(), live.rows());
    assert.deepEqual(again.rows().map((row) => row!.replace(/[a-z]/g, "").length), [3, 2, 1]);
    // The last two keys were pressed in normal mode.
    await again.type("x");
    assert.equal(again.rows().at(-1), "hird4");
});

test("the page keys are the ends of a field of one line", async () => {
    const window = macro_window("middle");
    await run_in(window, "li<PageUp>a<PageDown>z<Esc>");
    assert.equal(window.subject.value, "amiddlez");
});

test("Tab types a tab in the body and stops a run in a header field, where the focus stays", async () => {
    const in_body = macro_window("", { html: "<div>x</div>" });
    await run_in(in_body, "i<Tab>y<Esc>");
    assert.deepEqual(in_body.rows(), ["\tyx"]);
    for (const key of ["<Tab>", "<S-Tab>", "<CR>", "<S-CR>"]) {
        const { compose, subject, status, ...window } = macro_window("x");
        await run_in({ compose, subject, status, ...window }, `iy${key}z`);
        assert.equal(subject.value, "yx", key);
        assert.equal(compose.window.document.activeElement, subject);
        assert.match(status()!, /Macro stopped at </, key);
    }
});

test("Enter with Ctrl or Alt edits nothing in the body, sends the page nothing and stops the run", async () => {
    for (const key of ["<C-CR>", "<C-S-CR>", "<A-CR>", "<M-CR>"]) {
        for (const before of ["i", ""]) {
            const window = macro_window("", { html: "<div>draft</div>" });
            const events: string[] = [];
            for (const type of ["keydown", "keypress", "keyup", "beforeinput", "input"]) window.body!.window.addEventListener(type, () => events.push(type), true);
            await run_in(window, `${before}${key}x`);
            assert.deepEqual([window.body!.ran, events, window.rows()], [[], [], ["draft"]], before + key);
            assert.match(window.status()!, /never sends/);
        }
    }
});

test("Enter with Ctrl held during a run is not made an edit when the run ends in typing", async () => {
    const window = macro_window("", { html: "<div>draft</div>" });
    await hold("ia");
    window.press("@");
    window.press("a");
    window.press_event({ key: "Enter", code: "", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    await window.finish(3);
    assert.deepEqual(window.body!.ran, ["insertText"]);
});

test("Ctrl with an arrow, Delete or Shift keeps an emoji and an accented letter whole", async () => {
    for (const [text, keys, wanted] of [
        ["\u{1f600} x", "i<C-Right>Z<Esc>", "\u{1f600}Z x"],
        ["\u{1f600} x", "i<C-Del>Z<Esc>", "Z x"],
        ["\u{1f600} x", "i<C-S-Right>Z<Esc>", "Z x"],
        ["ae\u0301 x", "i<C-Right>Z<Esc>", "ae\u0301Z x"],
        ["ab x", "i<C-Right>Z<Esc>", "abZ x"],
    ] as const) {
        const window = macro_window(text);
        await run_in(window, keys);
        assert.equal(window.subject.value, wanted, `${keys} on ${text}`);
    }
});

test("a comma that Thunderbird makes a recipient of is recorded as a comma, not as the deletes that emptied the field", async () => {
    const window = macro_window("");
    const { to } = window.compose.fields;
    window.compose.focus("to");
    await window.type("qaiann@example.org");
    // Thunderbird takes the key and empties the field with no event.
    window.vim.press(window.window, Object.assign({ key: ",", code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, { type: "keydown", isTrusted: true }), false, []);
    to.value = "";
    to.setSelectionRange(0, 0);
    await window.type("bob<Esc>q");
    assert.equal(await held(), "iann@example.org,bob<Esc>");
});

test("a run in an address field types text only, and never moves the focus or finishes the address", async () => {
    for (const text of ["iann@example.org,", "iann@example.org<CR>", "iann@example.org<Tab>", "iann@example.org<Esc><CR>", "iann@example.org<Esc><Tab>", "iann@example.org<Esc>gs"]) {
        const window = macro_window("");
        const { to } = window.compose.fields;
        window.compose.focus("to");
        await run_in(window, text);
        assert.equal(window.compose.window.document.activeElement, to, text);
        assert.match(to.value, /^ann@example\.org,?$/, text);
        assert.deepEqual(window.compose.revealed, [], text);
    }
});

test("a click while a macro records says that it is not recorded, and the text after it is still right", async () => {
    const { type, subject, compose, status } = macro_window("");
    await type("qaiab");
    compose.fire("mousedown", { isTrusted: true });
    subject.setSelectionRange(0, 0);
    compose.fire("mouseup", { isTrusted: true });
    assert.match(status()!, /click is not recorded/);
    await type("c<Esc>q");
    assert.equal(subject.value, "cab");
    assert.equal(await held(), "iabc<Esc>");
});

test("text of an input method after a key that was kept as itself is recorded", async () => {
    const { type, compose } = macro_window("");
    compose.focus("to");
    await type("qaia,");
    // Its keys never reach vim, and only what it leaves counts.
    compose.fire("compositionstart", { isTrusted: true });
    compose.fields.to.exec("insertText", "\u3042");
    await type("<Esc>q");
    assert.equal(await held(), "ia,\u3042<Esc>");
});
