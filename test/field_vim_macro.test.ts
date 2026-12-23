// Macros of the vim mode of a compose window: `q`, `@` and the registers they share with yanked text. The tests on hostile text are in `field_vim_macro_hostile.test.ts`.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { stub_copy_encoder } from "./support/fake_body.ts";
import { macro_window, settle, stop_clock } from "./support/macro_window.ts";

let stub: ReturnType<typeof stub_copy_encoder>;
let start_clock: () => void;
beforeEach(() => ((stub = stub_copy_encoder()), (start_clock = stop_clock())));
afterEach(() => (stub.restore(), start_clock()));
const clipboard_text = (text: string) => void (stub.clipboard.flavors = new Map([["text/plain", text]]));

test("qa records, @a, a count and @@ run it, and the label shows the recording", async () => {
    const { subject, type, label } = macro_window("a b c d e f g h");
    await type("qa");
    assert.equal(label(), "VIM [N] recording @a");
    await type("dwq");
    assert.equal(label(), "VIM [N]");
    assert.equal(subject.value, "b c d e f g h");
    await type("@a");
    assert.equal(subject.value, "c d e f g h");
    await type("3@a");
    assert.equal(subject.value, "f g h");
    await type("@@");
    assert.equal(subject.value, "g h");
    await type("2@@");
    assert.equal(subject.value, "");
});

test("@@ runs the last macro of any window, and a name with no text says so", async () => {
    const first = macro_window("one two three");
    await first.type("qbdwq@b");
    const second = macro_window("four five");
    await second.type("@@");
    assert.equal(second.subject.value, "five");
    await second.type("@z");
    assert.match(second.status()!, /Register z is empty/);
});

test("q and @ are vim's while the compose keys bind them, and the letter of a register is never a compose key", async () => {
    const { press, subject, label } = macro_window("ab cd");
    assert.equal(press("q", true), "take");
    assert.equal(press("s", true), "take");
    assert.equal(label(), "VIM [N] recording @s");
    assert.equal(press("x"), "take");
    assert.equal(press("q", true), "take");
    assert.equal(press("@", true), "take");
    assert.equal(press("s", true), "take");
    await settle();
    assert.equal(subject.value, " cd");
});

test("q and @ are characters after f and r and in Replace mode, and a held key starts nothing twice", async () => {
    const { subject, type, label, press_event } = macro_window("a q @ b");
    await type("fq");
    assert.equal(subject.selectionStart, 2);
    await type("r@Rq<Esc>");
    assert.equal(subject.value, "a q @ b");
    assert.equal(label(), "VIM [N]");
    const held = { key: "q", code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: true };
    press_event(held);
    press_event(held);
    assert.equal(label(), "VIM [N]");
});

test("Escape after q or @ drops the command, and a key that names no register does too", async () => {
    const { subject, type, label } = macro_window("one two");
    await type("q<Esc>x");
    assert.equal(subject.value, "ne two");
    await type("q1x@<Esc>x");
    assert.equal(subject.value, " two");
    assert.equal(label(), "VIM [N]");
});

test("while a macro records, Escape does not leave vim mode, still ends what is half typed, and is recorded only then", async () => {
    const { type, labels, subject } = macro_window("one two");
    await type("qa<Esc><Esc>v<Esc>d<Esc>xq");
    assert.ok(!labels.includes("normal"));
    subject.setSelectionRange(0, 0);
    await type('"aP');
    assert.equal(subject.value, "v<Esc>d<Esc>xne two");
});

test("a macro that runs itself can be recorded in an empty register, and runs to its end", async () => {
    const { type, subject, finish } = macro_window("aaaaaa");
    await type("qzqqzx@zq");
    assert.equal(subject.value, "aaaaa");
    await type('"zP');
    assert.equal(subject.value, "x@zaaaaa");
    subject.value = "aaaaa";
    subject.setSelectionRange(0, 0);
    await type("@z");
    await finish(20);
    assert.equal(subject.value, "");
    // A name that no register has is no part of a macro.
    await type('qy@_@<Esc>2@xq"yP');
    assert.equal(subject.value, "2@x");
});

for (const keys of ['"byw"bP', '"b2yw3"bp', '"+yw"+p', '"byl"bd$"bP', 'v"byv"bp', '"Byw"bP', 'yw"0P"-Pp', '"bdw"_dl"*P']) {
    test(`a register is recorded with its name once, as typed: ${keys}`, async () => {
        const { type, subject } = macro_window("one two three four");
        await type(`qa${keys}q`);
        subject.value = "";
        subject.setSelectionRange(0, 0);
        await type('"aP');
        assert.equal(subject.value, keys);
    });
}

test("a macro works in visual mode: it can start, stop and run there, with a count that keeps the selection", async () => {
    const { type, subject, label } = macro_window("abcdefghijkl");
    await type("vqalq");
    assert.equal(label(), "VIM [V]");
    await type("3@a");
    assert.equal(label(), "VIM [V]");
    await type("d");
    assert.equal(subject.value, "fghijkl");
    await type("qbvldq@b");
    assert.equal(subject.value, "jkl");
});

test("arrows and the caret keys of the field are recorded where vim or the field used them", async () => {
    const { type, subject } = macro_window("abc def");
    await type("qa<Right><Home><C-Right>q");
    await type('0"aP');
    assert.equal(subject.value, "l<Home><C-Right>abc def");
});

test("a failed motion stops the run, and the keys of the user go on", async () => {
    const { type, subject } = macro_window("a-b-c");
    await type("qafcxq");
    assert.equal(subject.value, "a-b-");
    await type("05@ax");
    assert.equal(subject.value, "-b-");
});

test("a counted macro goes on until a motion fails", async () => {
    const { type, subject } = macro_window("a,b,c,d");
    await type("qaf,r;q100@a");
    assert.equal(subject.value, "a;b;c;d");
});

test("a macro pasted as text, edited and yanked back runs as edited", async () => {
    const { type, subject } = macro_window("one two three four five");
    await type("qadwq");
    subject.value = "";
    await type('"ap');
    assert.equal(subject.value, "dw");
    subject.value = "2dw";
    subject.setSelectionRange(0, 0);
    await type('0"ay$');
    subject.value = "one two three four five";
    subject.setSelectionRange(0, 0);
    await type("@a");
    assert.equal(subject.value, "three four five");
});

test("yanked text runs as keys: of a line with its break, and of a block row by row", async () => {
    const { compose, type, rows, subject, body } = macro_window("one two three four", { html: "<div>dw</div><div>xx</div>" });
    await type("yy");
    compose.focus("subject");
    subject.setSelectionRange(0, 0);
    await type("@0");
    assert.equal(subject.value, "two three four");
    compose.focus("body");
    body!.select(body!.document.body.firstChild!.firstChild!, 0);
    await type('"by<Down>');
    compose.focus("subject");
    subject.setSelectionRange(0, 0);
    await type("@b");
    assert.equal(subject.value, "ree four");
    assert.deepEqual(rows(), ["dw", "xx"]);
});

test("the registers of the session and the clipboard run, and the ones that hold no keys say so", async () => {
    const { type, subject, status } = macro_window("x dw a b c d e f g h");
    await type('xxwby$0');
    subject.value = "x a b c d e f";
    await type('"zyl@"');
    assert.equal(subject.value, " a b c d e f");
    subject.value = "x a b c d e f";
    subject.setSelectionRange(0, 0);
    // `-` holds the x that `x` deleted, and an x deletes the blank after it.
    await type("x@-");
    assert.equal(subject.value, "a b c d e f");
    clipboard_text("dw");
    await type("@+");
    assert.equal(subject.value, "b c d e f");
    await type("@*");
    assert.equal(subject.value, "c d e f");
    for (const name of ["_", "/", ":", "."]) {
        await type(`@${name}`);
        assert.equal(status(), `Register ${name} cannot run`);
    }
});

test('a run reads the clipboard for "+p, writes it for "+y, and does not read it for a yank', async () => {
    const { type, subject } = macro_window('"+yw ab');
    clipboard_text("new ");
    await type('"ayW');
    subject.setSelectionRange(5, 5);
    const reads = stub.clipboard.reads.length;
    await type("@a");
    assert.equal(stub.clipboard.flavors.get("text/plain"), "ab");
    assert.equal(stub.clipboard.reads.length, reads);
    clipboard_text("new ");
    subject.value = '"+P';
    subject.setSelectionRange(0, 0);
    await type('"ay$@a');
    assert.equal(subject.value, 'new "+P');
});

test("a run puts the numbered registers of the session", async () => {
    const { type, subject } = macro_window("one two");
    await type('ywqa"0Pq');
    assert.equal(subject.value, "one one two");
    await type("0@a");
    assert.equal(subject.value, "one one one two");
});

test("qA and an uppercase yank add to the register as it is now, from normal and from visual mode", async () => {
    const { type, subject } = macro_window("a b c d e f g");
    await type("qadwqqAxq");
    assert.equal(subject.value, " c d e f g");
    await type("0@a");
    // `dw` and `x`.
    assert.equal(subject.value, " d e f g");
    subject.value = "xyz";
    subject.setSelectionRange(0, 0);
    // The session last saw another text in `a`.
    await type('qapq0v"Ay');
    subject.value = "";
    await type('"ap');
    assert.equal(subject.value, "px");
    subject.value = "xyz";
    subject.setSelectionRange(0, 0);
    await type('qalq02"Ayl');
    subject.value = "";
    await type('"ap');
    assert.equal(subject.value, "lxy");
});

test("qA onto a yanked line keeps it a line", async () => {
    const { type, rows } = macro_window("", { html: "<div>x</div><div>last</div>" });
    await type('"ayyqAjqG"ap');
    assert.deepEqual(rows(), ["x", "last", "x", "j"]);
});

test("a macro that runs another one records the name, and the run in it is not written out", async () => {
    const { type, subject } = macro_window("a b c d e f g h i j");
    await type("qadwqqb2@aq");
    assert.equal(subject.value, "d e f g h i j");
    await type("@b");
    assert.equal(subject.value, "f g h i j");
    await type('0"bP');
    assert.equal(subject.value, "2@af g h i j");
});

test("a macro that ends by running itself goes on until a motion fails", async () => {
    const { type, finish, subject } = macro_window("a.".repeat(3000));
    subject.value = "f.r,@a";
    await type('"ay$');
    subject.value = "a.".repeat(3000);
    subject.setSelectionRange(0, 0);
    await type("@a");
    await finish();
    assert.equal(subject.value, "a,".repeat(3000));
});

test("puts in a run go in the order of the keys", async () => {
    const { type, subject } = macro_window("ab cd");
    await type("qaylPxq");
    await type("0@a");
    assert.equal(subject.value, "ab cd");
    await type("qbylPPq0@b");
    assert.equal(subject.value, "aaaaab cd");
});

test("a click in the text of a visual selection by mouse is not recorded, and the macro stays in step", async () => {
    const { type, subject, compose } = macro_window("hello world");
    await type("qa");
    subject.setSelectionRange(0, 5);
    compose.fire("mouseup");
    await type("dxq");
    assert.equal(subject.value, "world");
    await type('0"aP');
    assert.equal(subject.value, "xworld");
});

test("a recording ends when the focus moves, keeps what it has and says so", async () => {
    const { type, compose, subject, label, status, finish } = macro_window("one two three");
    await type("qadw");
    compose.focus("to");
    // Thunderbird's own move of the focus, with no key after it.
    compose.fire("blur");
    await finish(2);
    assert.equal(label(), "VIM [N]");
    compose.focus("subject");
    await type("@a");
    assert.equal(subject.value, "three");
});

test("a recording ends at the first key in another field, and that key is not in it", async () => {
    const { type, compose, subject, status } = macro_window("one two three");
    compose.fields.to.value = "ann bob";
    compose.fields.to.setSelectionRange(0, 0);
    await type("qadw");
    compose.focus("to");
    await type("x");
    assert.match(status()!, /Recording ended: the focus left the field/);
    assert.equal(compose.fields.to.value, "nn bob");
    compose.focus("subject");
    await type("@a");
    assert.equal(subject.value, "three");
});

test("a blur that leaves the focus where it is, as for another window, ends nothing", async () => {
    const { type, compose, label, finish } = macro_window("one two");
    await type("qa");
    compose.fire("blur");
    await finish(2);
    assert.equal(label(), "VIM [N] recording @a");
});

test("the end of vim mode keeps the recording, and so does a window that closes, with no word to it", async () => {
    const { type, vim, window, status, labels, subject } = macro_window("one two three");
    await type("qadw");
    vim.exit(window);
    assert.match(status()!, /Recording ended/);
    assert.equal(labels.at(-1), "VIM [N] recording @a", "no label is drawn after the window left vim mode");
    vim.enter(window, false);
    await type("@a");
    assert.equal(subject.value, "three");
    const closing = macro_window("four five six");
    await closing.type("qadw");
    closing.vim.exit(closing.window, true);
    assert.equal(closing.status(), "");
    await type("@a");
    assert.equal(subject.value, "");
});

test("a recording that grows too long ends, keeps what it has and says so", async () => {
    const { type, status, label } = macro_window("abc");
    await type(`qa${"lh".repeat(5001)}`);
    assert.match(status()!, /too long/);
    assert.equal(label(), "VIM [N]");
});

test("a compose key pressed while a macro records is not in it", async () => {
    const { press, type, subject } = macro_window("ab cd");
    await type("qa");
    assert.equal(press("?", true), "tree");
    await type("xq@a");
    assert.equal(subject.value, " cd");
    await type('"aP');
    assert.equal(subject.value, "x cd");
});
