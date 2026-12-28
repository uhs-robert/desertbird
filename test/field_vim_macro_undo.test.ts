// One `u` for all that a run did in a field and one Ctrl+R that brings it back, in each field that the run went through and however it ended.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { stub_copy_encoder } from "./support/fake_body.ts";
import { macro_window, settle, stop_clock } from "./support/macro_window.ts";
import type { MacroWindow } from "./support/macro_window.ts";

let stub: ReturnType<typeof stub_copy_encoder>;
let start_clock: () => void;
beforeEach(() => ((stub = stub_copy_encoder()), (start_clock = stop_clock())));
afterEach(() => (stub.restore(), start_clock()));

type Field = "to" | "subject" | "body";

async function hold(text: string): Promise<void> {
    const other = macro_window(text, { id: 9 });
    await other.type('"ay$');
    other.vim.exit(other.window, true);
}
function window_with(subject: string, html = "<div>one two three</div><div>four</div>", field: Field = "subject"): MacroWindow {
    const window = macro_window(subject, { html });
    window.compose.focus(field);
    return window;
}
async function run(window: MacroWindow, text: string): Promise<void> {
    await hold(text);
    await window.type("@a");
    await window.finish(20);
}
const markup = (window: MacroWindow) => window.body!.document.body.innerHTML;
const text_of = (window: MacroWindow, field: Field) => (field === "body" ? markup(window) : window.compose.fields[field].value);

for (const [field, what, text, more] of [
    ["subject", "commands", "xxdwP", {}],
    ["subject", "typing", "Abc<BS>d<Esc>Ie<Esc>", {}],
    ["subject", "a change with typing, a repeat and a Replace run", "cwnew<Esc>w.0Rzz<Esc>", {}],
    ["subject", "an undo of its own in the middle", "xxux", {}],
    ["subject", "a run that ends in typing", "xAend", {}],
    ["subject", "a run that ends with a jump back", "xgm<Esc>gsnew", {}],
    ["body", "commands", "xdwjx", {}],
    ["body", "Enter first of all", "i<CR>x<Esc>", {}],
    ["body", "Enter and Shift+Enter in the middle", "A<CR>new<S-CR>line<Esc>kx", {}],
    ["body", "a put of formatted text", "wyw$pP", { html: "<div>one <b>two</b> three</div>" }],
    ["body", "a whole line of formatted text put twice", "yy2p", { html: "<div>one <b>two</b> three</div>" }],
    ["to", "typing", "ibob<Esc>x", {}],
] as const) {
    test(`one u takes back ${what} in ${field}, and one Ctrl+R brings it back`, async () => {
        const window = window_with("one two three", (more as { html?: string }).html, field);
        const before = text_of(window, field);
        await run(window, text);
        const after = text_of(window, field);
        assert.notEqual(after, before);
        if (window.label() === "VIM [I]") window.press("<Esc>");
        await window.type("u");
        assert.equal(text_of(window, field), before);
        await window.type("<C-r>");
        assert.equal(text_of(window, field), after);
        await window.type("u");
        assert.equal(text_of(window, field), before);
    });
}

test("the changes before the run keep a u of their own, and typing right before it does not go with it", async () => {
    const window = window_with("one two three");
    await window.type("xAab<Esc>");
    await run(window, "0dwx");
    assert.equal(window.subject.value, "wo threeab");
    await window.type("u");
    assert.equal(window.subject.value, "ne two threeab");
    await window.type("u");
    assert.equal(window.subject.value, "ne two three");
    await window.type("u");
    assert.equal(window.subject.value, "one two three");
    await window.type("3<C-r>");
    assert.equal(window.subject.value, "wo threeab");
});

test("a run over two fields leaves each its own u, whichever is taken first", async () => {
    for (const order of [["subject", "body"], ["body", "subject"]] as const) {
        const window = window_with("one two three");
        const before = markup(window);
        await run(window, "dwxgmA!<Esc>gsnew<Esc>");
        const after = { subject: window.subject.value, body: markup(window) };
        for (const field of order) {
            window.compose.focus(field);
            await window.type("u");
            assert.equal(text_of(window, field), field === "body" ? before : "one two three", field);
            const other = field === "body" ? "subject" : "body";
            if (field === order[0]) assert.equal(text_of(window, other), after[other], "the other field stays");
            await window.type("<C-r>");
            assert.equal(text_of(window, field), after[field]);
        }
    }
});

test("a run that fails, stops before a recipient or is capped halfway leaves one u for what it did", async () => {
    stub.clipboard.flavors = new Map([["text/plain", "y".repeat(30_000)]]);
    for (const [field, text, says] of [
        ["subject", "xxfzx", /^$/],
        ["subject", "xxgzx", /stopped at z/],
        ["subject", "xiab<C-CR>", /never sends/],
        ["to", "ibob<Esc>xA<Tab>", /cannot add a recipient/],
        ["subject", '"+p@a', /too much text/],
        ["subject", "5iab<C-CR>", /never sends/],
        ["body", "xA<CR>b<Esc>fz", /^$/],
    ] as const) {
        const window = window_with("one two three", undefined, field);
        const before = text_of(window, field);
        await run(window, text);
        assert.match(window.last_message(), says, text);
        assert.notEqual(text_of(window, field), before, text);
        const stopped_at = text_of(window, field);
        if (window.label() === "VIM [I]") window.press("<Esc>");
        assert.equal(text_of(window, field), stopped_at, "the Escape repeats nothing of the run");
        await window.type("u");
        assert.equal(text_of(window, field), before, text);
    }
});

test("Escape in a run leaves one u for what it did, in typing with a count too", async () => {
    const { now } = Date;
    let clock = 0;
    Date.now = () => (clock += 60);
    try {
        for (const text of ["xxxxxxxx", "x5iabcdefgh<Esc>", "xAabcdefgh<Esc>"]) {
            const window = window_with("one two three");
            await hold(text);
            await window.type("@a");
            await window.finish(4);
            window.press("<Esc>");
            await window.finish(4);
            assert.equal(window.last_message(), "Macro stopped");
            const stopped_at = window.subject.value;
            assert.notEqual(stopped_at, "one two three");
            await window.type("u");
            assert.equal(window.subject.value, "one two three", text);
            await window.type("<C-r>");
            assert.equal(window.subject.value, stopped_at, text);
        }
    } finally {
        Date.now = now;
    }
});

test("what the user types where the run ended is a change of its own, after a jump, a Tab or an insert", async () => {
    for (const text of ["gsX", "gm<Esc>i<S-Tab>X", "iX", "gm<Esc>gs"]) {
        const window = window_with("subject");
        await run(window, text);
        const after = window.subject.value;
        await window.type("yz<Esc>");
        assert.notEqual(window.subject.value, after, text);
        await window.type("u");
        assert.equal(window.subject.value, after, text);
        if (after === "subject") continue;
        await window.type("u");
        assert.equal(window.subject.value, "subject", text);
    }
});

test("two runs take two u, and a nested run belongs to the one that ran it", async () => {
    const window = window_with("abcdefgh");
    await run(window, "xx");
    await window.type("@@");
    await window.finish(5);
    assert.equal(window.subject.value, "efgh");
    await window.type("u");
    assert.equal(window.subject.value, "cdefgh");
    await window.type("u");
    assert.equal(window.subject.value, "abcdefgh");
    const other = macro_window("x@a", { id: 9 });
    await other.type('"by$');
    await window.type("@b");
    await window.finish(5);
    assert.equal(window.subject.value, "defgh");
    await window.type("u");
    assert.equal(window.subject.value, "abcdefgh");
});

test("a field whose undo history is gone gets its old text back", async () => {
    const window = window_with("one two three");
    await run(window, "dwx");
    // As a program that writes the value: the history of the field goes with it.
    const { exec } = window.subject;
    window.subject.exec = (command, text) => !/do$/.test(command) && exec(command, text);
    await window.type("u");
    assert.equal(window.subject.value, "one two three");
});

test("a run that changed nothing takes no u of the change before it", async () => {
    const window = window_with("one two three");
    await window.type("x");
    await run(window, "wlb");
    await window.type("u");
    assert.equal(window.subject.value, "one two three");
});

test("a run of only motions between u and Ctrl+R leaves the whole redo in one press", async () => {
    for (const field of ["subject", "body"] as const) {
        const window = window_with("one two three", undefined, field);
        await run(window, "xxx");
        const after = text_of(window, field);
        await window.type("u");
        await run(window, "l");
        await window.type("<C-r>");
        assert.equal(text_of(window, field), after, field);
    }
});

test("Ctrl+R after a run does not bring back an edit that was refused in it", async () => {
    const window = window_with("subject", "<div>abcdef</div>", "body");
    const { document } = window.body!;
    const run_in_body = document.execCommand.bind(document);
    let deletes = 0;
    // An editor that lands the second delete as another text, which the session takes back and refuses.
    document.execCommand = (command, ui, text) => (command === "delete" && ++deletes === 2 ? run_in_body("insertText", ui, "ZZ") : run_in_body(command, ui, text));
    await run(window, "xx");
    assert.equal(window.last_message(), "The field changed the edit");
    assert.equal(document.body.textContent, "bcdef");
    await window.type("<C-r>");
    assert.equal(document.body.textContent, "bcdef");
    assert.equal(window.last_message(), "Nothing to redo");
    await window.type("u");
    assert.equal(document.body.textContent, "abcdef");
});

test("the end of vim mode in a run leaves one u for what it did", async () => {
    const { now } = Date;
    let clock = 0;
    Date.now = () => (clock += 60);
    try {
        const window = window_with("abcdefgh");
        await hold("xxxxxx");
        await window.type("@a");
        await window.finish(2);
        window.vim.exit(window.window);
        assert.notEqual(window.subject.value, "abcdefgh");
        window.vim.enter(window.window, false);
        window.press("u");
        await settle();
        assert.equal(window.subject.value, "abcdefgh");
    } finally {
        Date.now = now;
    }
});

test("one u in a new plain text message takes back a run of several characters and keeps the typing before it", async () => {
    const window = window_with("", "<div><br></div>", "body");
    window.body!.plain_text = true;
    await window.type("iOrder<Esc>");
    await run(window, "A-checked<Esc>");
    assert.equal(window.body!.document.body.textContent, "Order-checked");
    await window.type("u");
    assert.equal(window.body!.document.body.textContent, "Order");
    await window.type("<C-r>");
    assert.equal(window.body!.document.body.textContent, "Order-checked");
});

test("an undo of a run that finds no way back types the old text into a field", async () => {
    const window = window_with("one two three");
    await run(window, "xx");
    // An editor whose undo empties the field and that has nothing to redo.
    const { exec } = window.subject;
    window.subject.exec = (command, text) => {
        if (command === "undo") window.subject.value = "";
        return /do$/.test(command) ? command === "undo" : exec(command, text);
    };
    await window.type("u");
    assert.equal(window.subject.value, "one two three");
    assert.doesNotMatch(window.last_message() ?? "", /could not return/);
});

test("an undo of a run in the body that finds no way back keeps the text", async () => {
    const window = window_with("subject", "<div>one two three</div>", "body");
    await run(window, "xx");
    const { document } = window.body!;
    const run_in_body = document.execCommand.bind(document);
    // An editor whose undo empties the body and that has nothing to redo.
    document.execCommand = (command, ui, text) => {
        if (command === "undo") document.body.firstElementChild!.innerHTML = "<br>";
        return /do$/.test(command) ? command === "undo" : run_in_body(command, ui, text);
    };
    await window.type("u");
    assert.equal(document.body.textContent, "e two three");
    assert.match(window.last_message(), /could not return/);
});

test("an undo of a run in a field that refuses the old text keeps the text", async () => {
    const window = window_with("one two three");
    await run(window, "xx");
    // A listener that writes "0" over the old text, which clears the history too.
    const { exec } = window.subject;
    window.subject.exec = (command, text) => {
        const ran = command !== "redo" && exec(command, text);
        if (command === "undo" || window.subject.value === "one two three") window.subject.value = "0";
        return ran;
    };
    await window.type("u");
    assert.equal(window.subject.value, "e two three");
    assert.match(window.last_message(), /could not return$/);
});

test("one u takes back a run in the body whose undo the editor breaks off", async () => {
    const window = window_with("subject", "<p>xyzw</p><p>keep</p>", "body");
    const { document } = window.body!;
    const start = markup(window);
    const run_in_body = document.execCommand.bind(document);
    let broken = false;
    // The undo that would show the first text stops short, as Gecko's does with the spell checker on: the rows are one again, no selection is left, no input event comes, and there is nothing to redo.
    document.execCommand = (command, ui, text) => {
        if (command !== "undo") return command === "redo" && broken ? false : run_in_body(command, ui, text);
        const took = run_in_body(command, ui, text);
        if (took && document.body.innerHTML === start) {
            broken = true;
            document.body.innerHTML = "<p>a</p><p>keep</p>";
            window.body!.window.getSelection()!.removeAllRanges();
        }
        return took;
    };
    await run(window, "3Ra<CR>b<Esc>");
    await window.type("u");
    assert.ok(broken);
    assert.equal(markup(window), start);
    assert.equal(window.last_message() ?? "", "");
    await window.type("u");
    assert.equal(markup(window), start);
    assert.equal(window.last_message(), "Nothing to undo");
});

test("the text typed after a broken-off undo stays in the body though its markup is not the old one", async () => {
    const window = window_with("subject", "<p><b>xy</b>zw</p><p>keep</p>", "body");
    const { document } = window.body!;
    const run_in_body = document.execCommand.bind(document);
    let broken = false;
    // As above, but the row that is left has one bold run, so the typed text cannot get the old formats back.
    document.execCommand = (command, ui, text) => {
        if (command !== "undo") return command === "redo" && broken ? false : run_in_body(command, ui, text);
        const took = run_in_body(command, ui, text);
        if (took && document.body.textContent === "xyzwkeep") {
            broken = true;
            document.body.innerHTML = "<p><b>a</b></p><p>keep</p>";
            window.body!.window.getSelection()!.removeAllRanges();
        }
        return took;
    };
    await run(window, "3Ra<CR>b<Esc>");
    await window.type("u");
    assert.ok(broken);
    assert.equal(document.body.textContent, "xyzwkeep");
    assert.match(window.last_message(), /could not return$/);
    await window.type("u");
    assert.equal(document.body.textContent, "xyzwkeep");
    assert.equal(window.last_message(), "Nothing to undo");
});
