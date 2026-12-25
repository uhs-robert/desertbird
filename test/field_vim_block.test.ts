// Visual block mode of the compose windows: which Ctrl+V starts it, what its keys do in a field and in the body, what is drawn and when the drawing goes. The e2e piece `field_vim_block` drives the same in both mail apps.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { create_field_vim } from "../src/chrome/field_vim.ts";
import type { FieldVim, VimLabel } from "../src/chrome/field_vim.ts";
import * as field_vim_block from "../src/chrome/field_vim_block.ts";
import { compose_window } from "./support/compose_window.ts";
import { stub_copy_encoder } from "./support/fake_body.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const NAME = "desertbird-block";

const globals = globalThis as { ChromeUtils?: unknown };
let loads: string[];
let load: () => unknown;
let encoder: ReturnType<typeof stub_copy_encoder>;
beforeEach(() => {
    encoder = stub_copy_encoder();
    loads = [];
    load = () => field_vim_block;
    globals.ChromeUtils = { importESModule: (url: string) => (loads.push(url), load()) };
});
afterEach(() => {
    encoder.restore();
    delete globals.ChromeUtils;
});

function open(html: string, { field = "body" as "body" | "subject", text = "", plain_text = false } = {}) {
    const compose = compose_window(1, html);
    const body = compose.body!;
    body.plain_text = plain_text;
    const labels: string[] = [];
    const vim: FieldVim<never> = create_field_vim<never>({ set_label: (_window, label) => void labels.push(label === "normal" ? "normal" : (label as VimLabel).name), replay: (window, event) => void vim.press(window, event, false, []), focus_field() {}, wrapped_rows: () => true });
    const window = compose.window as never;
    const { subject } = compose.fields;
    Object.assign(subject, { value: text });
    subject.setSelectionRange(0, 0);
    compose.focus(field);
    if (body.document.body.firstChild?.firstChild) body.select(body.document.body.firstChild.firstChild, 0);
    vim.enter(window, false);
    const press = (key: string, ctrlKey = false, bound = false) => vim.press(window, { key, code: "", ctrlKey, altKey: false, shiftKey: false, metaKey: false }, bound, []);
    // `^` is Ctrl+V. A key that passes is typed by the field itself.
    const type = async (keys: string) => {
        for (const key of keys) {
            const typed = press(key === "^" ? "v" : key, key === "^") === "pass";
            if (typed && compose.window.document.activeElement === subject) subject.exec("insertText", key);
            else if (typed) body.document.execCommand("insertText", false, key);
            await settle();
        }
    };
    const escape = async () => (press("Escape"), settle());
    const drawn = () => body.highlights.get(NAME)?.ranges.map(({ startContainer, startOffset, endContainer, endOffset }) => {
        const range = body.document.createRange();
        range.setStart(startContainer, startOffset);
        range.setEnd(endContainer, endOffset);
        return range.toString();
    });
    const rows = () => [...body.document.body.querySelectorAll("p,li,div")].map((row) => row.textContent);
    return { compose, vim, window, body, subject, labels, press, type, escape, drawn, rows, html: () => body.document.body.innerHTML, status: () => compose.window.document.status.textContent };
}

const ROWS = "<p>abcdef</p><p>ghijkl</p><p>mnopqr</p>";
// The editor turns the blanks of a shift into no-break spaces, and the fake one does not, so they would collapse.
const ROWS_WITH_BLANKS = ROWS.replaceAll("<p>", '<p style="white-space: pre-wrap">');

for (const field of ["subject", "body"] as const) {
    test(`Ctrl+V in the ${field} starts and ends block mode in vim's normal and visual modes, and is left alone while typing and in Replace mode`, async () => {
        const { press, type, escape, labels } = open(ROWS, { field, text: "abcdef" });
        assert.equal(press("v", true), "take");
        assert.equal(labels.at(-1), "VIM [VB]");
        assert.equal(press("v", true), "take");
        assert.equal(labels.at(-1), "VIM [N]");
        for (const [key, label] of [["v", "VIM [V]"], ["V", "VIM [VL]"]] as const) {
            await type(key);
            assert.equal(labels.at(-1), label);
            assert.equal(press("v", true), "take");
            assert.equal(labels.at(-1), "VIM [VB]");
            await escape();
        }
        assert.equal(press("v", true, true), "take", "bound by the compose keys");
        await escape();
        await type("d");
        assert.equal(press("v", true), "take", "after an operator");
        await type("i");
        assert.equal(press("v", true), "pass", "while typing");
        await escape();
        await type("R");
        assert.equal(press("v", true), "tree", "in Replace mode");
        assert.equal(loads.length, 1);
        assert.match(loads[0]!, /^file:.*\/fieldvim_block\.sys\.mjs$/);
    });
}

test("after a change the editor refused, Ctrl+V starts nothing until Escape", async () => {
    const { subject, press, type, labels } = open(ROWS, { field: "subject", text: "abcdef" });
    Object.assign(subject, { exec: () => true });
    await type("cw");
    assert.equal(press("v", true), "take");
    assert.notEqual(labels.at(-1), "VIM [VB]");
});

test("a block module that does not load says so, the mode stays and the keys work, and the next Ctrl+V tries again", async (context) => {
    context.mock.method(console, "warn", () => {});
    const { press, type, labels, status, rows } = open(ROWS);
    load = () => {
        throw new Error("no such file");
    };
    press("v", true);
    await settle();
    assert.equal(status(), "Visual block mode did not load");
    assert.equal(labels.at(-1), "VIM [N]");
    await type("x");
    assert.equal(rows()[0], "bcdef");
    load = () => field_vim_block;
    await type("^");
    assert.equal(labels.at(-1), "VIM [VB]");
});

// [keys, rows after them]. `^` is Ctrl+V and `!` is Escape.
for (const [keys, after] of [
    ["l^jld", ["adef", "gjkl", "mnopqr"]],
    ["l^jlcXY!", ["aXYdef", "gXYjkl", "mnopqr"]],
    ["l^jIXY!", ["aXYbcdef", "gXYhijkl", "mnopqr"]],
    ["l^jAXY!", ["abXYcdef", "ghXYijkl", "mnopqr"]],
    ["l^jlrx", ["axxdef", "gxxjkl", "mnopqr"]],
    ["l^jlU", ["aBCdef", "gHIjkl", "mnopqr"]],
    ["l^j$d", ["a", "g", "mnopqr"]],
    ["l^jlohd", ["def", "jkl", "mnopqr"]],
    ["l^jlyP", ["abcbcdef", "ghihijkl", "mnopqr"]],
    ["l^j>", ["a  bcdef", "g  hijkl", "mnopqr"]],
    ["v>", ["  abcdef", "ghijkl", "mnopqr"]],
    ["Vj>", ["  abcdef", "  ghijkl", "mnopqr"]],
] as const) {
    test(`${keys} over the rows of a body, and one u brings them back`, async () => {
        const { type, escape, rows, drawn, html } = open(keys.endsWith(">") ? ROWS_WITH_BLANKS : ROWS);
        const before = html();
        for (const key of keys) await (key === "!" ? escape() : type(key));
        assert.deepEqual(rows(), after);
        assert.equal(drawn(), undefined);
        await type("u");
        assert.equal(html(), before);
    });
}

test("< takes back what > put in, in all three visual modes", async () => {
    for (const start of ["^j", "v", "Vj"]) {
        const { type, rows } = open(ROWS_WITH_BLANKS);
        await type(`${start}>gg0${start}<`);
        assert.deepEqual(rows(), ["abcdef", "ghijkl", "mnopqr"], start);
    }
});

test("a block edit keeps a link, a quote, a list and an image outside its columns", async () => {
    const { type, html } = open('<p>aaaa <a href="https://x.org/">link</a></p><blockquote><p>bbbb <b>bold</b></p></blockquote><ul><li>cccc <img src="data:,x"></li></ul>');
    const before = html();
    await type("^jjld");
    assert.equal(html(), '<p>aa <a href="https://x.org/">link</a></p><blockquote><p>bb <b>bold</b></p></blockquote><ul><li>cc <img src="data:,x"></li></ul>');
    await type("u");
    assert.equal(html(), before);
});

test("a block put with more rows than an HTML body has left is refused with a message and changes neither the body nor the register", async () => {
    for (const put of ["Gp", "GP", "Gvp", "G^p", "jGp"]) {
        const { type, html, status, labels, rows } = open(ROWS);
        const before = html();
        await type(`^jly${put}`);
        assert.equal(html(), before, put);
        assert.equal(status(), "Not enough lines below the cursor for the block", put);
        assert.equal(labels.at(-1), "VIM [N]", put);
        // Where the rows are there, the same block goes in.
        await type("gg0P");
        assert.deepEqual(rows(), ["ababcdef", "ghghijkl", "mnopqr"], put);
    }
});

// [keys that lead to the refused put, the row and column the caret stood at].
for (const [keys, row, column] of [["Glllp", 2, 3], ["GlllP", 2, 3], ["Gllvlp", 2, 3], ["Glllvhhp", 2, 1], ["G0^lllp", 2, 3], ["Glll^hhp", 2, 1], ["Glll.", 2, 3]] as const) {
    test(`${keys} refused for its rows leaves the caret where it stood`, async () => {
        const { body, type, status, html } = open(ROWS);
        await type("^jly");
        if (keys.endsWith(".")) await type("Pu");
        const before = html();
        await type(keys);
        assert.equal(status(), "Not enough lines below the cursor for the block");
        assert.equal(html(), before);
        const { focusNode, focusOffset, isCollapsed } = body.window.getSelection()!;
        assert.deepEqual([focusNode!.textContent, focusOffset, isCollapsed], [["abcdef", "ghijkl", "mnopqr"][row], column, true]);
    });
}

// A refused put leaves the ends of its selection in the session. After a click on the last row, `.` must not take them for the caret. [keys of the first refused put, the column the click puts the caret at]
for (const [first, column] of [["G0vlP", 3], ["G0^jlP", 3], ["G0^jllP", 4]] as const) {
    test(`. of a refused block put after ${first} and a click leaves the caret where the click put it`, async () => {
        const { compose, body, type, status, html } = open(ROWS);
        await type("^jly");
        await type(first);
        body.select(body.document.body.lastChild!.firstChild!, column);
        compose.fire("mouseup");
        const before = html();
        await type(".");
        assert.equal(status(), "Not enough lines below the cursor for the block");
        assert.equal(html(), before);
        const { focusNode, focusOffset, isCollapsed } = body.window.getSelection()!;
        assert.deepEqual([focusNode!.textContent, focusOffset, isCollapsed], ["mnopqr", column, true]);
    });
}

// The editor's own undo leaves the text it restored selected, and the vim mode is still normal.
test(". of a refused block put after a native undo selected text leaves the caret at the start of the selection", async () => {
    const { body, type, status, html } = open(ROWS);
    await type("^jly");
    await type("G0vlP");
    body.select(body.document.body.lastChild!.firstChild!, 3, 5);
    const before = html();
    await type(".");
    assert.equal(status(), "Not enough lines below the cursor for the block");
    assert.equal(html(), before);
    const { focusNode, focusOffset, isCollapsed } = body.window.getSelection()!;
    assert.deepEqual([focusNode!.textContent, focusOffset, isCollapsed], ["mnopqr", 3, true]);
});

test("a block put that never lands in the body leaves a later put of the same characters alone", async () => {
    for (const plain_text of [false, true]) {
        for (const read_only of [false, true]) {
            const { compose, body, type, status, rows } = open("<p>abend</p><p>gh</p><p>end</p>", { plain_text, text: "end" });
            // Both puts insert "abend" and "gh" at the start of a text "end", first as a block and then as characters.
            await type("^jly");
            if (read_only) {
                body.document.body.ariaReadOnly = "true";
                await type("G0P");
                assert.equal(status(), "This field is read-only");
                body.document.body.ariaReadOnly = null;
            } else {
                compose.focus("subject");
                await type("P");
                compose.focus("body");
            }
            compose.window.document.status.textContent = "";
            body.ran_over.length = 0;
            await type("gg0vjlyG0P");
            assert.equal(status(), "");
            assert.deepEqual(rows(), ["abend", "gh", "abend", "ghend"]);
            assert.ok(!body.ran.includes("delete"), "landed as an ordinary put");
        }
    }
});

test("a plain-text body takes the rows that a block put adds", async () => {
    const { type, rows, status, html } = open(ROWS, { plain_text: true });
    await type("^jlyG0P");
    assert.deepEqual(rows(), ["abcdef", "ghijkl", "abmnopqr", "gh"]);
    assert.equal(status(), "");
    await type("u");
    assert.equal(html(), ROWS);
    await type("gg0^jlyG0v$p");
    assert.deepEqual(rows(), ["abcdef", "ghijkl", "ab", "gh"]);
    await type("u");
    assert.equal(html(), ROWS);
});

test('a block goes through "+ and comes back as a block, with a blank for an image', async () => {
    const { type, rows } = open('<p>a<img src="data:,x">cdef</p><p>ghijkl</p>');
    await type('^jl"+y');
    assert.equal(encoder.clipboard.flavors.get("text/plain"), "a \ngh");
    encoder.clipboard.reads = [];
    await type('$"+p');
    assert.deepEqual(rows(), ["acdefa ", "ghijklgh"]);
    assert.ok(encoder.clipboard.reads.length > 0);
});

test("a block of the body goes into the subject with its line breaks dropped and the second row padded to its column", async () => {
    const { type, compose, subject, press } = open(ROWS, { text: "end" });
    await type("^jly");
    compose.focus("subject");
    press("p");
    await settle();
    assert.equal(subject.value, "eabnd gh");
});

test("the rows of a block but the caret's are drawn, over no change of the body, and the sheet loads once", async () => {
    const { body, type, drawn, html, escape } = open(ROWS);
    const before = html();
    await type("l^jl");
    assert.deepEqual(drawn(), ["bc"]);
    await type("j");
    assert.deepEqual(drawn(), ["bc", "hi"]);
    assert.equal(body.window.getSelection()!.toString(), "no");
    await type("$");
    assert.deepEqual(drawn(), ["bcdef", "hijkl"]);
    await type("kk");
    assert.equal(drawn(), undefined);
    await type("j");
    await escape();
    assert.equal(drawn(), undefined);
    assert.equal(html(), before);
    assert.equal(body.sheets.length, 1);
    assert.match(body.sheets[0]!, /::highlight\(desertbird-block\)/);
});

test("a block in the subject is the selection of the field, and draws nothing in the body", async () => {
    const { subject, body, type } = open(ROWS, { field: "subject", text: "abcdef" });
    await type("l^ll");
    assert.deepEqual([subject.selectionStart, subject.selectionEnd], [1, 4]);
    assert.equal(body.highlights.size, 0);
    await type("IXY");
    assert.equal(subject.value, "aXYbcdef");
});

test("the drawing goes before the edit lands", async () => {
    const { body, type, drawn } = open(ROWS);
    const seen: unknown[] = [];
    body.after_edit = () => void seen.push(drawn());
    await type("^jlld");
    assert.deepEqual([...new Set(seen)], [undefined]);
    assert.ok(seen.length > 0);
});

test("a change of the text without a vim key ends the drawing, and the next key ends the mode and runs no command", async () => {
    const { body, type, drawn, labels, rows } = open(ROWS);
    await type("^jj");
    body.document.querySelectorAll("p")[1]!.firstChild!.nodeValue = "other";
    await settle();
    assert.equal(drawn(), undefined);
    await type("d");
    assert.deepEqual(rows(), ["abcdef", "other", "mnopqr"]);
    assert.equal(labels.at(-1), "VIM [N]");
});

test("a change of the markup alone keeps the block drawn and the mode on", async () => {
    const { body, type, drawn, labels, rows } = open(ROWS);
    await type("^jjl");
    const text = body.document.querySelectorAll("p")[1]!.firstChild!;
    const bold = body.document.createElement("b");
    text.replaceWith(bold);
    bold.append("ghijkl");
    await settle();
    assert.deepEqual(drawn(), ["ab", "gh"]);
    assert.equal(labels.at(-1), "VIM [VB]");
    await type("d");
    assert.deepEqual(rows(), ["cdef", "ijkl", "opqr"]);
});

test("a text that changes and comes back keeps the block drawn, as the mode goes on", async () => {
    const { body, type, drawn } = open(ROWS);
    await type("^jj");
    const text = body.document.querySelectorAll("p")[1]!.firstChild!;
    text.nodeValue = "other";
    await settle();
    assert.equal(drawn(), undefined);
    text.nodeValue = "ghijkl";
    await settle();
    assert.deepEqual(drawn(), ["a", "g"]);
});

test("a blur hides the block and a focus shows it again, but not once the mode has ended", async () => {
    const { body, type, drawn, escape } = open(ROWS);
    const fire = (name: string) => body.window.dispatchEvent(new body.window.Event(name));
    await type("^jj");
    fire("blur");
    assert.equal(drawn(), undefined);
    for (const name of ["scroll", "resize"]) fire(name);
    assert.equal(drawn(), undefined, "without the focus");
    fire("focus");
    assert.deepEqual(drawn(), ["a", "g"]);
    fire("blur");
    await escape();
    for (const name of ["focus", "scroll", "resize"]) fire(name);
    assert.equal(drawn(), undefined);
});

test("leaving vim and closing the window clear the drawing, also when the document is gone", async () => {
    for (const closed of [false, true]) {
        const { vim, window, body, type, drawn } = open(ROWS);
        await type("^jj");
        if (closed) body.highlights.delete = () => {
            throw new TypeError("can't access dead object");
        };
        vim.exit(window, closed);
        if (!closed) assert.equal(drawn(), undefined);
        assert.equal(vim.press(window, { key: "x", code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, false, []), "tree");
    }
});

test("a drawing that fails leaves the block to work without it", async (context) => {
    context.mock.method(console, "warn", () => {});
    const { body, type, rows } = open(ROWS);
    Object.assign(body.window, { Highlight: undefined });
    await type("^jlld");
    assert.deepEqual(rows(), ["def", "jkl", "mnopqr"]);
});

test("a long block makes ranges for the rows near the view only, and a scroll brings the ones that came into view", async () => {
    const count = 2000;
    const { body, type, drawn } = open(Array.from({ length: count }, (_, row) => `<p>${String(row).padStart(4, "0")}</p>`).join(""));
    let top = 0;
    // Each row is 10 high in a view of 100.
    body.layout.rect = (range) => {
        const at = Number(range.startContainer.textContent) * 10 - top;
        return { top: at, bottom: at + 10, height: 10 };
    };
    await type("^");
    let made = 0;
    const StaticRange = body.window.StaticRange;
    Object.assign(body.window, { StaticRange: class extends StaticRange { constructor(init: StaticRangeInit) { super(init); made++; } } });
    await type("Glll");
    assert.ok(made < 100, `${made} ranges`);
    assert.equal(drawn()![0], "0000");
    top = 10000;
    body.window.dispatchEvent(new body.window.Event("scroll"));
    const shown = drawn()!;
    assert.ok(shown.includes("1000") && shown.includes("1010") && shown.length < 40, `${shown[0]} to ${shown.at(-1)}`);
});
