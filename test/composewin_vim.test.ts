import assert from "node:assert/strict";
import { test } from "node:test";
import { LABEL, compose_tree, compose_window, setup } from "./support/compose_window.ts";
import type { FakeCompose } from "./support/compose_window.ts";
import { stub_copy_encoder, wrap_rows } from "./support/fake_body.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const taken = (event: { cancelled: boolean }) => event.cancelled;
const passed = (event: { cancelled: boolean }) => !event.cancelled;
const alt_n = { altKey: true };

// A compose window with the subject focused and holding `text`, caret at the start.
function window_with(id: number, text = "hello world"): FakeCompose {
    const compose = compose_window(id);
    Object.assign(compose.fields.subject, { value: text });
    compose.fields.subject.setSelectionRange(0, 0);
    compose.focus("subject");
    return compose;
}

// A compose window with the body focused, an editor over `html`, and the subject holding `text`.
function body_window(id: number, html: string, text = "hello world"): FakeCompose {
    const compose = compose_window(id, html);
    Object.assign(compose.fields.subject, { value: text });
    compose.fields.subject.setSelectionRange(0, 0);
    compose.focus("body");
    return compose;
}

const body_text = (compose: FakeCompose) => compose.body!.document.body.textContent;
const type = (compose: FakeCompose, keys: string) => [...keys].map((key) => compose.press(key));

test("with vim_on_escape off, Escape in the subject acts as before, and Alt+N starts vim from typing, from normal mode and in the address fields", async () => {
    const a = window_with(1);
    const { done } = await setup([a]);
    try {
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- NORMAL --");
        assert.ok(taken(a.press("n", alt_n)));
        assert.equal(a.label(), "-- VIM [N] --");
        a.press("Escape");
        assert.equal(a.label(), "-- NORMAL --");
        a.press("i");
        assert.equal(a.label(), "-- INSERT --");
        assert.ok(taken(a.press("n", alt_n)));
        assert.equal(a.label(), "-- VIM [N] --");
        a.focus("to");
        a.press("Escape");
        a.press("Escape");
        a.focus("cc");
        a.press("n", alt_n);
        assert.equal(a.label(), "-- VIM [N] --");
    } finally {
        done();
    }
});

test("with vim_on_escape on, Escape from typing in a field starts vim, a second Escape leaves it for the compose normal mode, and a third passes", async () => {
    const a = window_with(1);
    const { done } = await setup([a], { vim_on_escape: true });
    try {
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- VIM [N] --");
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- NORMAL --");
        assert.ok(passed(a.press("Escape")));
        assert.equal(a.label(), "-- NORMAL --");
        assert.ok(taken(a.press("n", alt_n)));
        assert.equal(a.label(), "-- VIM [N] --");
    } finally {
        done();
    }
});

test("in the body Escape with the setting on and Alt+N enter vim as they do in a field, and Escape leaves it", async () => {
    const a = body_window(1, "<div>hello world</div>");
    const { done } = await setup([a], { vim_on_escape: true });
    try {
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- VIM [N] --");
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- NORMAL --");
        a.press("i");
        assert.equal(a.label(), "-- INSERT --");
        a.press("Escape");
        a.press("Escape");
        a.press("n", alt_n);
        assert.equal(a.label(), "-- VIM [N] --");
    } finally {
        done();
    }
});

test("the setting off and Alt+N unused: no vim module is read, and every key does what it did", async () => {
    const a = window_with(1);
    const { done } = await setup([a]);
    const globals = globalThis as unknown as { ChromeUtils: { importESModule(url: string): unknown } };
    const real = globals.ChromeUtils.importESModule;
    const loaded: string[] = [];
    globals.ChromeUtils = { importESModule: (url) => (loaded.push(url), real(url)) };
    try {
        a.press("Escape");
        type(a, "qx?");
        a.press("i");
        type(a, "hello");
        assert.deepEqual(loaded.filter((url) => url.endsWith("fieldvim.sys.mjs")), []);
        a.press("Escape");
        a.press("n", alt_n);
        assert.deepEqual(loaded.filter((url) => url.endsWith("fieldvim.sys.mjs")), ["resource://desertbird-keys-1/experiment/fieldvim.sys.mjs"]);
    } finally {
        globals.ChromeUtils.importESModule = real;
        done();
    }
});

test("dw then u in the subject restores the text, and e and s go to vim while Ctrl+E and Ctrl+S still pass", async () => {
    const a = window_with(1, "hello world");
    const { done, emitted } = await setup([a]);
    try {
        a.press("n", alt_n);
        assert.ok(taken(a.press("d")));
        assert.ok(taken(a.press("w")));
        await settle();
        assert.equal(a.fields.subject.value, "world");
        a.press("u");
        await settle();
        assert.equal(a.fields.subject.value, "hello world");
        assert.ok(taken(a.press("e")));
        assert.equal(a.fields.subject.selectionStart, 4);
        assert.ok(taken(a.press("s")));
        await settle();
        assert.equal(a.fields.subject.value, "hell world");
        assert.ok(passed(a.press("e", { ctrlKey: true })));
        assert.ok(passed(a.press("s", { ctrlKey: true })));
        assert.deepEqual(emitted, []);
    } finally {
        done();
    }
});

test("without vim the e and s keys are the compose keys', and in vim mode the other compose keys still run", async () => {
    const a = window_with(1);
    const { done, emitted } = await setup([a]);
    try {
        a.press("Escape");
        a.press("e");
        a.press("s");
        assert.deepEqual(emitted.map((event) => event.command), ["compose.edit_external", "compose.save"]);
        a.press("n", alt_n);
        a.press("e");
        a.press("s");
        a.press("Escape");
        a.press("?");
        a.press("q");
        assert.deepEqual(emitted.map((event) => event.command), ["compose.edit_external", "compose.save", "help.open"]);
        a.run_timers();
        assert.deepEqual(a.commands, [], "q begins a macro in vim mode and does not close the window");
    } finally {
        done();
    }
});

test("g c still jumps to the Cc field in vim mode, enters insert mode and ends vim, and gg and ge are vim's", async () => {
    const a = window_with(1, "one two three");
    const { done, reports } = await setup([a]);
    try {
        a.press("n", alt_n);
        a.fields.subject.setSelectionRange(8, 8);
        a.press("g");
        a.press("e");
        assert.equal(a.fields.subject.selectionStart, 6);
        a.press("g");
        a.press("g");
        assert.equal(a.fields.subject.selectionStart, 0);
        a.press("g");
        a.press("c");
        assert.deepEqual(a.revealed, ["addressRowCc"]);
        assert.equal(a.label(), "-- INSERT --");
        assert.ok(reports.length > 0);
        assert.ok(passed(a.press("x")));
        // Vim ended with the jump: Escape is the plain Escape again.
        a.press("Escape");
        assert.equal(a.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("the g motions over rows reach vim, not the compose keys, in a field and in the body", async () => {
    const a = window_with(1, "one two three");
    const b = body_window(2, "<div>first</div><div>second</div>");
    const { done, emitted } = await setup([a, b]);
    try {
        a.press("n", alt_n);
        for (const [motion, at] of [["$", 12], ["0", 0], ["^", 0]] as const) {
            a.fields.subject.setSelectionRange(8, 8);
            type(a, `g${motion}`);
            assert.equal(a.fields.subject.selectionStart, at, `g${motion}`);
        }
        b.body!.select(b.body!.document.body.firstChild!.firstChild!, 0);
        b.press("n", alt_n);
        type(b, "gjx");
        await settle();
        assert.equal(body_text(b), "firstecond");
        type(b, "gkx");
        await settle();
        assert.equal(body_text(b), "irstecond");
        assert.deepEqual([emitted, a.label(), b.label()], [[], "-- VIM [N] --", "-- VIM [N] --"]);
    } finally {
        done();
    }
});

test("vim_wrapped_rows decides whether j goes by screen row or by line, and a change reaches an open window at its next key", async () => {
    const a = body_window(1, "<div>abcdefghijklmnopqrstuvwxy</div><div>0123456789</div>");
    wrap_rows(a.body!, 10);
    const { api, done } = await setup([a], { vim_wrapped_rows: false });
    const install = (vimWrappedRows: boolean) => api.install({ composeTree: compose_tree() as never, allowSend: false, ...LABEL, vimWrappedRows });
    const caret = () => {
        const { focusNode, focusOffset } = a.body!.window.getSelection()!;
        return (focusNode as Text).data[focusOffset];
    };
    try {
        a.body!.select(a.body!.document.body.firstChild!.firstChild!, 3);
        a.press("n", alt_n);
        a.press("j");
        assert.equal(caret(), "3", "off: the next line");
        a.press("k");
        await install(true);
        a.press("j");
        assert.equal(caret(), "n", "on: the next row of the same line");
        a.press("k");
        await install(false);
        a.press("j");
        assert.equal(caret(), "3");
        a.press("g");
        a.press("k");
        assert.equal(caret(), "x", "gk goes by row either way");
    } finally {
        done();
    }
});

test("keys typed at once after the key that starts vim all arrive, in order, though the module has only just loaded", async () => {
    const a = window_with(1, "one two three four");
    const { done } = await setup([a]);
    try {
        const results = [a.press("n", alt_n), ...type(a, "dwdwdw")];
        assert.ok(results.every(taken));
        await settle();
        assert.equal(a.fields.subject.value, "four");
    } finally {
        done();
    }
});

test("a module that fails to load leaves the key to Thunderbird and the window in its mode, and the next key tries again", async () => {
    const a = window_with(1);
    const { done } = await setup([a], { vim_on_escape: true });
    const globals = globalThis as unknown as { ChromeUtils: { importESModule(url: string): unknown } };
    const real = globals.ChromeUtils.importESModule;
    let failing = true;
    globals.ChromeUtils = { importESModule: (url) => (failing && url.endsWith("fieldvim.sys.mjs") ? (() => { throw new Error("no module"); })() : real(url)) };
    try {
        // Escape falls back to what it did before vim: the compose normal mode.
        assert.throws(() => a.press("Escape"), /no module/);
        assert.equal(a.label(), "-- NORMAL --");
        a.press("i");
        assert.throws(() => a.press("n", alt_n), /no module/);
        assert.equal(a.label(), "-- INSERT --");
        failing = false;
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- VIM [N] --");
    } finally {
        globals.ChromeUtils.importESModule = real;
        done();
    }
});

test("the setting changing while a window is open takes effect on the next Escape, and a window already in vim stays in it", async () => {
    const a = window_with(1);
    const b = window_with(2);
    const { api, done } = await setup([a, b]);
    try {
        a.press("Escape");
        assert.equal(a.label(), "-- NORMAL --");
        a.press("i");
        await api.install({ composeTree: compose_tree() as never, allowSend: false, ...LABEL, vimOnEscape: true });
        a.press("Escape");
        assert.equal(a.label(), "-- VIM [N] --");
        await api.install({ composeTree: compose_tree() as never, allowSend: false, ...LABEL, vimOnEscape: false });
        assert.equal(a.label(), "-- VIM [N] --");
        type(a, "x");
        await settle();
        assert.equal(a.fields.subject.value, "ello world");
        a.press("Escape");
        assert.equal(a.label(), "-- NORMAL --");
        b.press("Escape");
        assert.equal(b.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("several windows share the module, and each keeps its own vim mode, label and session", async () => {
    const a = window_with(1, "alpha beta");
    const b = window_with(2, "gamma delta");
    const { done } = await setup([a, b]);
    try {
        a.press("n", alt_n);
        b.press("n", alt_n);
        a.press("y");
        a.press("w");
        a.press("v");
        assert.deepEqual([a.label(), b.label()], ["-- VIM [V] --", "-- VIM [N] --"]);
        a.press("Escape");
        assert.deepEqual([a.label(), b.label()], ["-- VIM [N] --", "-- VIM [N] --"]);
        // The yank of one window is the put of the other, with a count too.
        b.press("2");
        b.press("P");
        await settle();
        assert.equal(b.fields.subject.value, "alpha alpha gamma delta");
        a.press("Escape");
        assert.deepEqual([a.label(), b.label()], ["-- NORMAL --", "-- VIM [N] --"]);
    } finally {
        done();
    }
});

test("a window that closes or is recycled in the middle of a command leaves no vim state, and the same window object starts again in insert mode", async () => {
    const a = window_with(1, "one two");
    const { done, listener } = await setup([a]);
    try {
        a.press("n", alt_n);
        a.press("y");
        a.press("w");
        a.press("P");
        a.press("d");
        listener()!.onUnloadWindow(a.window);
        assert.equal(a.label(), null);
        assert.equal(a.listener_count(), 0);
        await settle();
        assert.equal(a.fields.subject.value, "one two");
        listener()!.onLoadWindow(a.window);
        assert.equal(a.label(), "-- INSERT --");
        assert.ok(passed(a.press("x")));
        a.press("Escape");
        a.press("n", alt_n);
        a.press("x");
        await settle();
        assert.equal(a.fields.subject.value, "ne two");
    } finally {
        done();
    }
});

test("Escape with an address popup open passes and closes the popup in every mode, and leaves vim only on the next Escape", async () => {
    const a = window_with(1);
    const { done } = await setup([a], { vim_on_escape: true });
    try {
        a.focus("to");
        a.fields.to.popupOpen = true;
        assert.ok(passed(a.press("Escape")));
        assert.equal(a.label(), "-- INSERT --");
        a.fields.to.popupOpen = false;
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- VIM [N] --");
        a.fields.to.popupOpen = true;
        assert.ok(passed(a.press("Escape")));
        assert.equal(a.label(), "-- VIM [N] --");
        a.fields.to.popupOpen = false;
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("in an address field vim holds back Enter, Backspace and letters, and Tab passes, so a typed address still becomes a pill", async () => {
    const a = window_with(1);
    const { done } = await setup([a]);
    try {
        a.focus("to");
        a.press("n", alt_n);
        assert.ok(taken(a.press("Enter")));
        assert.ok(taken(a.press("Backspace")));
        assert.ok(taken(a.press("x")));
        assert.ok(passed(a.press("Tab")));
        // An arrow moves the caret in vim normal mode, as h, l, k and j do. Down is taken and the text stays.
        assert.ok(taken(a.press("ArrowDown")));
        assert.equal(a.fields.to.value, "");
    } finally {
        done();
    }
});

test("a window in vim mode edits the body as a field: x deletes and u undoes it, e and s are vim's, and Tab is held back", async () => {
    const a = body_window(1, "<div>hello world</div>");
    const { done, emitted } = await setup([a]);
    try {
        const text = a.body!.document.body.firstChild!.firstChild!;
        a.body!.select(text, 0);
        a.press("n", alt_n);
        assert.equal(a.label(), "-- VIM [N] --");
        assert.ok(taken(a.press("x")));
        assert.equal(body_text(a), "ello world");
        assert.ok(taken(a.press("u")));
        assert.equal(body_text(a), "hello world");
        assert.ok(taken(a.press("e")));
        assert.deepEqual(emitted, []);
        assert.ok(taken(a.press("Tab")));
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("moving from the body to a field and back keeps the window's vim mode, and each field is edited by its own box", async () => {
    const a = body_window(1, "<div>hello world</div>", "subject line");
    const { done } = await setup([a]);
    try {
        a.body!.select(a.body!.document.body.firstChild!.firstChild!, 0);
        a.press("n", alt_n);
        a.focus("subject");
        assert.ok(taken(a.press("x")));
        await settle();
        assert.equal(a.fields.subject.value, "ubject line");
        assert.equal(body_text(a), "hello world");
        a.focus("body");
        assert.ok(taken(a.press("x")));
        assert.equal(body_text(a), "ello world");
        assert.equal(a.label(), "-- VIM [N] --");
    } finally {
        done();
    }
});

test("typing in the body after leaving a field in VIM [I] is typing: no letter is a compose command, and Escape there goes to vim's normal mode in the body", async () => {
    const a = body_window(1, "<div>hello world</div>");
    const { done, emitted } = await setup([a], { allow_send: true });
    try {
        a.focus("subject");
        a.press("n", alt_n);
        a.press("i");
        assert.equal(a.label(), "-- VIM [I] --");
        a.focus("body");
        for (const key of [..."see q gS?,hes"]) assert.ok(passed(a.press(key)), key);
        assert.ok(passed(a.press("Enter")));
        assert.deepEqual(emitted, []);
        assert.deepEqual(a.commands, []);
        a.run_timers();
        assert.deepEqual(a.commands, []);
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- VIM [N] --");
    } finally {
        done();
    }
});

test("Replace mode in a field is typing too: the body after it reads no letter as a command, and the label stays the typing one", async () => {
    const a = body_window(1, "<div>hello world</div>");
    const { done, emitted } = await setup([a]);
    try {
        a.focus("subject");
        a.press("n", alt_n);
        a.press("R");
        assert.equal(a.label(), "-- VIM [I] --");
        a.focus("body");
        assert.ok(passed(a.press("q")));
        assert.ok(passed(a.press("e")));
        assert.deepEqual(emitted, []);
        assert.equal(a.label(), "-- VIM [I] --");
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- VIM [N] --");
    } finally {
        done();
    }
});

test("a visual mode that the focus leaves ends with the first key in the other field, which runs no command: q closes nothing", async () => {
    const a = body_window(1, "<div>hello world</div>", "subject line");
    const { done, emitted } = await setup([a]);
    try {
        a.focus("subject");
        a.press("n", alt_n);
        type(a, "vl");
        assert.equal(a.label(), "-- VIM [V] --");
        a.focus("body");
        a.body!.select(a.body!.document.body.firstChild!.firstChild!, 0);
        assert.ok(taken(a.press("q")));
        a.run_timers();
        assert.equal(a.label(), "-- VIM [N] --");
        assert.deepEqual(emitted, []);
        assert.deepEqual(a.commands, []);
        assert.equal(body_text(a), "hello world");
        assert.equal(a.fields.subject.value, "subject line");
    } finally {
        done();
    }
});

test("the dot, the last find and the named registers survive leaving vim and entering it again, and a named register is shared by the windows", async () => {
    const a = window_with(1, "hello world");
    const b = window_with(2, "target");
    const { done } = await setup([a, b]);
    const again = (window: FakeCompose) => (window.press("Escape"), window.press("n", alt_n));
    try {
        a.press("n", alt_n);
        type(a, "x");
        await settle();
        again(a);
        type(a, ".");
        await settle();
        assert.equal(a.fields.subject.value, "llo world");
        again(a);
        type(a, "fo");
        again(a);
        type(a, ";");
        assert.equal(a.fields.subject.selectionStart, 5);
        a.fields.subject.setSelectionRange(0, 0);
        type(a, '"qyw');
        await settle();
        again(a);
        a.fields.subject.setSelectionRange(0, 0);
        type(a, '"qP');
        await settle();
        assert.equal(a.fields.subject.value, "llo llo world");
        b.press("n", alt_n);
        type(b, '"qP');
        await settle();
        assert.equal(b.fields.subject.value, "llo target");
    } finally {
        done();
    }
});

test(", is the reverse find in vim mode and the prefix of the compose keys in the compose normal mode", async () => {
    const a = window_with(1, "a b a b a");
    const { done, emitted } = await setup([a]);
    try {
        a.press("n", alt_n);
        type(a, "fa;,");
        assert.equal(a.fields.subject.selectionStart, 4);
        type(a, "h");
        assert.equal(emitted.length, 0);
        a.press("Escape");
        type(a, ",h");
        assert.deepEqual(emitted.map((event) => event.command), ["help.open"]);
    } finally {
        done();
    }
});

test("g then Escape cancels the prefix and stays in vim, and the next Escape leaves it", async () => {
    const a = window_with(1, "hello world");
    const { done } = await setup([a]);
    try {
        a.press("n", alt_n);
        a.press("g");
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- VIM [N] --");
        assert.ok(taken(a.press("x")));
        await settle();
        assert.equal(a.fields.subject.value, "ello world");
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("a plain key bound to vim.enter still types in insert mode, and starts vim from normal mode and with a modifier", async () => {
    const a = window_with(1, "hello world");
    const { done } = await setup([a], { tree: compose_tree({ x: { id: "vim.enter" }, "<A-m>": { id: "vim.enter" } }) });
    try {
        assert.ok(passed(a.press("x")));
        assert.equal(a.label(), "-- INSERT --");
        a.focus("body");
        assert.ok(passed(a.press("x")));
        a.focus("subject");
        assert.ok(taken(a.press("m", alt_n)));
        assert.equal(a.label(), "-- VIM [N] --");
        a.press("Escape");
        assert.ok(taken(a.press("x")));
        assert.equal(a.label(), "-- VIM [N] --");
    } finally {
        done();
    }
});

test("after the z prefix of the compose keys a key is not read as vim's g key: z e does not move the caret as ge does", async () => {
    const a = window_with(1, "one two three");
    const { done } = await setup([a]);
    try {
        a.press("n", alt_n);
        a.fields.subject.setSelectionRange(8, 8);
        a.press("z");
        a.press("e");
        assert.equal(a.fields.subject.selectionStart, 8);
    } finally {
        done();
    }
});

test("the vim label takes the color of its part: normal, insert and visual, and in the badge look it has no second pair of brackets", async () => {
    const a = window_with(1);
    const { done, api } = await setup([a]);
    try {
        a.press("n", alt_n);
        assert.match(a.label_css()!, /color: #aaaaaa;/);
        a.press("i");
        assert.match(a.label_css()!, /color: #cccccc;/);
        a.press("Escape");
        a.press("v");
        assert.equal(a.label(), "-- VIM [V] --");
        assert.match(a.label_css()!, /color: #bbbbbb;/);
        await api.install({ composeTree: compose_tree() as never, allowSend: false, ...LABEL, vimOnEscape: false, labelStyle: "badge", labelLook: { ...LABEL.labelLook, bracketed: true } });
        assert.equal(a.label(), "VIM [V]");
        a.press("Escape");
        a.press("Escape");
        assert.equal(a.label(), "[NORMAL]");
    } finally {
        done();
    }
});

test("shutdown ends every vim session, and a window hooked again starts in insert mode", async () => {
    const a = window_with(1);
    const first = await setup([a]);
    a.press("n", alt_n);
    first.done();
    const second = await setup([a]);
    try {
        assert.equal(a.label(), "-- INSERT --");
        assert.ok(passed(a.press("x")));
    } finally {
        second.done();
    }
});

// A window whose vim waits for the clipboard: `during` runs inside the read, as Gecko runs key events while it waits.
async function put_while(compose: FakeCompose, during: () => void, text: string | null = "Z"): Promise<void> {
    const stub = stub_copy_encoder();
    try {
        if (text !== null) stub.clipboard.flavors = new Map([["text/plain", text]]);
        let is_first = true;
        stub.clipboard.on_read = () => {
            if (is_first) during();
            is_first = false;
        };
        type(compose, '"+P');
        await settle();
        await settle();
    } finally {
        stub.restore();
    }
}

test("compose keys typed while a put waits run after it, sequences included", async () => {
    const a = body_window(1, "<p>abc</p>");
    const { done, emitted } = await setup([a]);
    try {
        a.press("n", alt_n);
        await put_while(a, () => {
            assert.ok(type(a, "gsq").every(taken));
            assert.equal(a.label(), "-- VIM [N] --");
        });
        assert.equal(body_text(a), "Zabc");
        assert.equal(a.window.document.activeElement, a.fields.subject);
        assert.equal(a.label(), "-- INSERT --");
        // The jump left vim, so the key after it went with the wait.
        a.run_timers();
        assert.deepEqual(a.commands, []);

        a.focus("body");
        a.press("Escape");
        a.press("n", alt_n);
        await put_while(a, () => void type(a, "??"));
        assert.deepEqual(emitted.map(({ command }) => command), ["help.open", "help.open"]);
    } finally {
        done();
    }
});

test("keys that waited for a put alone do what they did before macros: Enter in a line field does nothing, and a jump leaves an address as a live one does", async () => {
    for (const [field, text] of [["subject", ""], ["to", ""], ["to", "bob@example.org"]] as const) {
        for (const shiftKey of [false, true]) {
            const a = window_with(1);
            const { done } = await setup([a]);
            try {
                a.focus(field);
                const input = a.fields[field];
                input.value = text;
                input.setSelectionRange(0, 0);
                a.press("n", alt_n);
                await put_while(a, () => {
                    type(a, "i");
                    a.press("Enter", { shiftKey });
                    type(a, "x");
                });
                assert.deepEqual([a.window.document.activeElement === input, input.value.includes("x"), a.recipients], [true, true, []], `${field} ${text}`);
            } finally {
                done();
            }
        }
    }
    const a = window_with(1);
    const { done } = await setup([a]);
    try {
        a.focus("to");
        a.fields.to.value = "bob@example.org";
        a.press("n", alt_n);
        // The rule for the keys of a run is in the macro module, so that is loaded.
        type(a, "qaq");
        await put_while(a, () => void type(a, "gs"));
        assert.equal(a.window.document.activeElement, a.fields.subject);
    } finally {
        done();
    }
});

test("native keys and shortcuts do nothing while a put waits, and work again however it ends", async () => {
    const NATIVE: [string, object?][] = [["ArrowLeft"], ["ArrowRight", { shiftKey: true }], ["Home"], ["End"], ["PageDown"], ["Tab"], ["F6"], ["z", { ctrlKey: true }], ["s", { ctrlKey: true }], ["ArrowLeft", { ctrlKey: true }], ["Enter", { ctrlKey: true }]];
    const a = window_with(1);
    const b = window_with(2);
    const { done } = await setup([a, b]);
    try {
        a.press("n", alt_n);
        b.press("n", alt_n);
        for (const text of ["Z", null]) {
            const before = a.fields.subject.value;
            await put_while(a, () => {
                for (const [key, modifiers] of NATIVE) assert.ok(taken(a.press(key, modifiers)), key);
                for (const [key, modifiers] of [["w", { ctrlKey: true }], ["w", { ctrlKey: true, shiftKey: true }], ["w", { metaKey: true, shiftKey: true }], ["q", { ctrlKey: true }], ["F4", { altKey: true }], ["Control", { ctrlKey: true }]] as const) assert.ok(passed(a.press(key, modifiers)), key);
                assert.ok(passed(b.press("Home")));
                assert.ok(passed(b.press("z", { ctrlKey: true })));
            }, text);
            assert.equal(a.fields.subject.value, `${text ?? ""}${before}`);
            for (const [key, modifiers] of [["Home"], ["z", { ctrlKey: true }]] as [string, object?][]) assert.ok(passed(a.press(key, modifiers)), key);
        }
        // Vim that ends during the wait, and starts again before the read does.
        await put_while(a, () => {
            a.focus("from");
            a.focus("subject");
            assert.ok(taken(a.press("Home")));
            a.fields.to.value = "ann";
            a.focus("to");
            assert.ok(passed(a.press("Home")), "the field that the focus moved to keeps its keys");
        });
        assert.ok(passed(a.press("Home")));
    } finally {
        done();
    }
});

test("a window that leaves vim while a put waits ignores no key, also when it starts vim again", async () => {
    const a = body_window(1, "<p>abc</p>");
    const { api, done } = await setup([a]);
    try {
        a.press("n", alt_n);
        await put_while(a, () => {
            api.act({ windowId: 1, action: "focus", field: "subject" });
            assert.ok(passed(a.press("Home")));
            a.press("n", alt_n);
            assert.ok(passed(a.press("Home")));
            assert.ok(passed(a.press("z", { ctrlKey: true })));
            a.press("x");
            assert.equal(a.fields.subject.value, "ello world");
        });
        assert.equal(body_text(a), "abc");
    } finally {
        done();
    }
});

test("a key that fails after a put does not keep the next ones waiting", async (context) => {
    context.mock.method(console, "warn", () => {});
    const a = window_with(1);
    const { done } = await setup([a]);
    try {
        a.press("n", alt_n);
        await put_while(a, () => {
            const broken = a.press("x");
            Object.defineProperty(broken, "key", { get: () => { throw new Error("gone"); } });
            a.press("x");
        });
        // The put ends on its last character, which the second x deletes.
        assert.equal(a.fields.subject.value, "hello world");
    } finally {
        done();
    }
});
