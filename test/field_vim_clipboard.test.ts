// The registers `+` and `*` in the vim editing of a compose window, over the fake clipboard and editor of `support/fake_body.ts`. The e2e piece `field_vim_clipboard` drives the same against other programs in both mail apps.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { create_field_vim } from "../src/chrome/field_vim.ts";
import type { FieldVim } from "../src/chrome/field_vim.ts";
import { compose_window } from "./support/compose_window.ts";
import { stub_copy_encoder } from "./support/fake_body.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const LINK = '<a href="https://example.org/">link</a>';
const OTHER_LINK = '<a href="https://example.org/other">link</a>';
const TEXT_ONLY = "Only the text was kept";
const NO_TEXT = "No text on the clipboard";

let stub: ReturnType<typeof stub_copy_encoder>;
beforeEach(() => (stub = stub_copy_encoder()));
afterEach(() => stub.restore());

const vim_of = () => {
    const vim: FieldVim<never> = create_field_vim<never>({ set_label: () => {}, replay: (window, event) => void vim.press(window, event, false, []), focus_field() {}, wrapped_rows: () => true });
    return vim;
};

function open(html = "<p>abcdef</p>", { vim = vim_of(), id = 1, plain_text = false, subject = undefined as string | undefined } = {}) {
    const compose = compose_window(id, html);
    const body = compose.body!;
    body.plain_text = plain_text;
    const window = compose.window as never;
    if (subject === undefined) {
        compose.focus("body");
        body.select(body.document.body.firstChild!.firstChild!, 0);
    } else {
        compose.fields.subject.value = subject;
        compose.fields.subject.setSelectionRange(0, 0);
        compose.focus("subject");
    }
    vim.enter(window, false);
    const press = (key: string) => vim.press(window, { key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, false, []);
    const type = async (keys: string) => {
        for (const key of keys) {
            press(key);
            await settle();
        }
    };
    const start = body.document.body.innerHTML;
    return { compose, vim, window, body, press, type, start, subject: compose.fields.subject, html: () => body.document.body.innerHTML, status: () => compose.window.document.status.textContent };
}

const copy_elsewhere = (text: string | undefined, html?: string) => void (stub.clipboard.flavors = new Map([...(text === undefined ? [] : [["text/plain", text] as const]), ...(html === undefined ? [] : [["text/html", html] as const])]));
const clipboard_text = () => stub.clipboard.flavors.get("text/plain");

for (const name of ["+", "*"]) {
    test(`"${name} takes and gives the text of the clipboard in the subject`, async () => {
        const { type, subject } = open(undefined, { subject: "one two" });
        await type(`"${name}yw`);
        assert.equal(clipboard_text(), "one ");
        copy_elsewhere("new ");
        await type(`"${name}P`);
        assert.equal(subject.value, "new one two");
    });
}

test("a single line of another program goes in at the cursor with its formatting, and one u takes it out", async () => {
    copy_elsewhere("a link b", `a ${LINK} b`);
    const { type, html, start, status } = open();
    await type('"+P');
    assert.equal(html(), `<p>a ${LINK} babcdef</p>`);
    assert.equal(status(), "");
    await type("u");
    assert.equal(html(), start);
});

test("several lines of another program go on lines of their own below the cursor, also with no line break at the end", async () => {
    copy_elsewhere("one link\r\ntwo", `<p>one ${LINK}</p><p>two</p>`);
    const { type, html, start } = open(undefined);
    await type('"+p');
    assert.match(html(), /^<p>abcdef<\/p>/);
    assert.equal(html().split(LINK).length, 2);
    assert.ok(html().includes("<p>two</p>"));
    await type("u");
    assert.equal(html(), start);
});

test("plain text of several lines and text that ends in a line break go on lines of their own too", async () => {
    for (const [text, want] of [["one\ntwo", "<p>abcdef</p><p>one</p><p>two</p>"], ["one\n", "<p>abcdef</p><p>one</p>"]] as const) {
        copy_elsewhere(text);
        const { type, html } = open();
        await type('"+p');
        assert.equal(html(), want);
    }
});

test("several lines of another program go into a field of one line at the cursor", async () => {
    for (const text of ["new title\nsecond", "new title\nsecond\n"]) {
        copy_elsewhere(text);
        const { type, subject } = open(undefined, { subject: "one two six" });
        await type('w"+P');
        assert.equal(subject.value, "one new titlesecondtwo six");
    }
});

test("markup that is offered and cannot be read, or not in time, leaves the text and says so", async (context) => {
    context.mock.method(console, "warn", () => {});
    let now = 0;
    context.mock.method(Date, "now", () => now);
    for (const on_read of [(flavor: string) => { if (flavor === "text/html") throw new Error("gone"); }, () => void (now += 1000)]) {
        copy_elsewhere("a link b", `a ${LINK} b`);
        stub.clipboard.on_read = on_read;
        const { type, html, status } = open();
        await type('"+P');
        assert.equal(html(), "<p>a link babcdef</p>");
        assert.equal(status(), TEXT_ONLY);
    }
    copy_elsewhere("plain");
    const { type, status } = open();
    await type('"+P');
    assert.equal(status(), "");
});

test("text yanked in vim keeps its type while the clipboard holds it, also several lines yanked by characters", async () => {
    const { type, html } = open("<p>abc</p><p>def</p>");
    await type('lv"+jy');
    await type('v');
    await type('"+j"+y');
    const text = clipboard_text();
    await type('gg0"+P');
    assert.ok(!text!.endsWith("\n"));
    assert.ok(html().startsWith(`<p>${text!.split("\n")[0]}`), html());
});

test("a blank row that the editor leaves below pasted blocks goes, for each copy of a count", async () => {
    copy_elsewhere("one\ntwo", `<p>one</p><p>${LINK.replace("link", "two")}</p>`);
    const { type, body, html, start } = open("<p>abc</p><p>tail</p>");
    body.paste = (paste_copy) => {
        const row = (body.window.getSelection()!.focusNode as Element).closest?.("p") ?? body.window.getSelection()!.focusNode!.parentElement!;
        const holder = body.document.createElement("div");
        row.before(holder);
        body.select(holder, 0);
        paste_copy();
        const last = holder.lastElementChild!;
        holder.replaceWith(...holder.childNodes);
        body.select(last, last.childNodes.length);
    };
    await type('"+2p');
    assert.equal(body.document.body.textContent, "abconetwoonetwotail");
    assert.ok(!html().includes("<br>"), html());
    await type("u");
    assert.equal(html(), start);
});

test("numbered and black hole registers still put", async () => {
    const { type, subject } = open(undefined, { subject: "one two" });
    await type('dw"-P"_P');
    assert.equal(subject.value, "one two");
});

test("counts before and after the name, P and the dot work", async () => {
    for (const [keys, want] of [['3"+P', "ZZZabcdef"], ['"+3P', "ZZZabcdef"], ['"+P.', "ZZabcdef"], ['"+P3.', "ZZZZabcdef"]] as const) {
        copy_elsewhere("Z");
        const { type, subject } = open(undefined, { subject: "abcdef" });
        await type(keys);
        assert.equal(subject.value.replaceAll("Z", "").length, 6, keys);
        assert.equal(subject.value.length, want.length, keys);
    }
});

test("the dot of a put reads the clipboard again, also with a count, and the dot of a delete writes it again", async () => {
    copy_elsewhere("A");
    const { type, subject } = open(undefined, { subject: "one two three" });
    await type('"+P');
    copy_elsewhere("B");
    await type("02.");
    assert.equal(subject.value, "BBAone two three");
    await type('w0"+dw');
    assert.equal(clipboard_text(), "BBAone ");
    await type(".");
    assert.equal(clipboard_text(), "two ");
});

test('v"+p puts the typed register over the selection, and the old text goes to the unnamed register only', async () => {
    copy_elsewhere("new");
    const { type, subject } = open(undefined, { subject: "one two" });
    await type('yyve"+p');
    assert.equal(subject.value, "new two");
    assert.equal(clipboard_text(), "new");
    await type("P");
    assert.ok(subject.value.includes("one"));
});

test("a yank of a formatted range goes out with its markup and its text, and comes back with the link", async () => {
    const { type, html, start } = open(`<p>see ${LINK} now</p><p>a <b>bold</b> b</p>`);
    await type('"+2yy');
    assert.equal(clipboard_text(), "see link now\na bold b\n");
    assert.ok(stub.clipboard.flavors.get("text/html")!.includes(LINK));
    assert.ok(stub.clipboard.flavors.get("text/html")!.includes("<b>bold</b>"));
    await type('G"+p');
    assert.equal(html(), start + start);
});

test("plain text goes out without markup, and a plain y, d and p leave the clipboard alone", async () => {
    const { type } = open(`<p>plain</p><p>see ${LINK}</p>`);
    await type('"+yy');
    assert.equal(stub.clipboard.flavors.has("text/html"), false);
    copy_elsewhere("the user's");
    const { writes } = stub.clipboard;
    stub.clipboard.reads.length = 0;
    await type('jyyddp"ayy"ap.x');
    assert.equal(clipboard_text(), "the user's");
    assert.equal(stub.clipboard.writes, writes);
    assert.deepEqual(stub.clipboard.reads, []);
});

test("the same text copied in another program after a yank brings the formatting of that program", async () => {
    const { type, html } = open(`<p>${LINK}</p><p>two</p>`);
    await type('"+yy');
    copy_elsewhere("link\n", `<p>${OTHER_LINK}</p>`);
    await type('"+p');
    assert.ok(html().includes(OTHER_LINK));
});

test("a range with an image that the window blocks goes out as text only", async () => {
    const { type, body, status } = open(`<p>see ${LINK}</p><p>a <img src="https://example.org/track.png"> <b>b</b></p>`);
    Object.assign(body.window.HTMLImageElement.prototype, { getRequest: () => null });
    await type('"+2yy');
    assert.equal(status(), "An embedded item was left out");
    assert.equal(stub.clipboard.flavors.has("text/html"), false);
    assert.equal(clipboard_text(), "see link\na  b\n");
});

for (const [where, row] of [
    ["in the row", `<p>a <span style="background: url(https://example.org/track.png)">b</span> ${LINK}</p>`],
    ["named in capitals", `<p>a <span style="background: URL(https://example.org/track.png)">b</span> ${LINK}</p>`],
    ["of an image set", `<p>a <span style="background-image: Image-Set('https://example.org/track.png' 1x)">b</span> ${LINK}</p>`],
    ["named with an escape", `<p>a <span style="background: \\75rl(https://example.org/track.png)">b</span> ${LINK}</p>`],
    ["on its block", `<p style="background-image: url(https://example.org/track.png)">a b ${LINK}</p>`],
    ["on a table around it", `<table background="https://example.org/track.png"><tbody><tr><td>a b ${LINK}</td></tr></tbody></table>`],
] as const) {
    test(`a range with a background picture ${where} goes out as text only`, async () => {
        const { type, status } = open(row + `<p>see ${LINK}</p>`);
        await type('"+yy');
        assert.equal(status(), "An embedded item was left out");
        assert.equal(stub.clipboard.flavors.has("text/html"), false);
        assert.equal(clipboard_text(), "a b link\n");
        // A row with none is not held back by its neighbour.
        await type('j"+yy');
        assert.equal(stub.clipboard.flavors.has("text/html"), true);
    });
}

test("a range with a loaded image goes out with no placeholder in its text, and comes back with the image", async () => {
    const { type, body } = open('<p>a <img src="data:,x"> b</p><p>two</p>');
    await type('"+yy');
    assert.equal(clipboard_text(), "a  b\n");
    await type('"+p');
    assert.equal(body.document.querySelectorAll("img").length, 2);
});

test("a put of another program's copy lets no image load in any paste of a count, and gives the window its settings back, also when the put fails", async (context) => {
    context.mock.method(console, "warn", () => {});
    for (const allowed of [false, true]) for (const fails of [false, true]) {
        copy_elsewhere("a link b", `a ${LINK} b`);
        const { type, html, body, status } = open();
        body.compose.allowRemoteContent = allowed;
        if (fails) body.paste = () => { throw new Error("no paste"); };
        await type('3"+P');
        assert.equal(status(), fails ? TEXT_ONLY : "");
        assert.ok(body.images_in_paste.length && body.images_in_paste.every((can_load) => !can_load));
        assert.equal(body.shell.allowImages, true);
        assert.equal(body.compose.allowRemoteContent, allowed);
        if (fails) assert.equal(html(), "<p>a link ba link ba link babcdef</p>");
    }
});

test("a window that closes while the copy is pasted gets its settings back", async (context) => {
    context.mock.method(console, "warn", () => {});
    copy_elsewhere("a link b", `a ${LINK} b`);
    const { type, body, vim, window } = open();
    body.paste = () => {
        vim.exit(window, true);
        throw new TypeError("can't access dead object");
    };
    await type('"+P');
    assert.equal(body.shell.allowImages, true);
    assert.equal(body.compose.allowRemoteContent, false);
});

test("an image or a background picture of another program leaves the text only, with one u to undo it", async (context) => {
    context.mock.method(console, "warn", () => {});
    for (const markup of ['pic <img src="https://example.org/a.png"> end', '<span style="background: url(https://example.org/a.png)">pic  end</span>']) {
        copy_elsewhere("pic  end", markup);
        const { type, body, html, start, status } = open();
        await type('"+P');
        assert.equal(status(), TEXT_ONLY);
        assert.equal(body.document.body.textContent, "pic  endabcdef");
        assert.equal(body.document.querySelectorAll("img,span").length, 0);
        await type("u");
        assert.equal(html(), start);
    }
});

test("a clipboard with no text changes nothing and says so on a put, but not on a yank or delete", async () => {
    for (const html of [undefined, "<p>only markup</p>"]) {
        copy_elsewhere(undefined, html);
        const { type, html: now, start, status } = open("<p>one</p><p>two</p>");
        for (const keys of ['"+p', 'v"+p']) {
            await type(keys);
            assert.equal(status(), NO_TEXT, keys);
            assert.equal(now(), start, keys);
        }
        const fresh = open("<p>one</p><p>two</p>");
        await fresh.type('"+yy');
        copy_elsewhere(undefined, html);
        await fresh.type('"+dd');
        assert.equal(fresh.status(), "");
        assert.equal(clipboard_text(), "one\n");
    }
});

test("a yank and a delete never read the clipboard, so a slow program cannot hold them up", async () => {
    const { type } = open(undefined, { subject: "one two" });
    await type('"+yw"*dw');
    assert.deepEqual(stub.clipboard.reads, []);
});

test("a refused delete leaves the clipboard as it was", async () => {
    copy_elsewhere("before");
    const { type, subject, status } = open(undefined, { subject: "locked" });
    subject.readOnly = true;
    await type('"+dd');
    assert.match(status(), /read-only/);
    assert.equal(clipboard_text(), "before");
    assert.equal(stub.clipboard.writes, 0);
});

test("a clipboard that refuses a write says so, and the delete stands with its text in the unnamed register", async (context) => {
    context.mock.method(console, "warn", () => {});
    const { type, subject, status } = open(undefined, { subject: "one two" });
    stub.clipboard.refuses = true;
    await type('"+dw');
    assert.equal(status(), "Could not copy to the clipboard");
    assert.equal(subject.value, "two");
    await type("P");
    assert.equal(subject.value, "one two");
});

test("a plain-text window takes and gives text only, and never asks for markup", async () => {
    copy_elsewhere("a link b", `a ${LINK} b`);
    const { type, html, status } = open("<div>abc</div>", { plain_text: true });
    await type('"+P');
    assert.equal(html(), "<div>a link babc</div>");
    assert.equal(status(), "");
    assert.deepEqual(stub.clipboard.reads, ["text/plain"]);
});

test("a copy of one window goes into another, after the first closed", async () => {
    const first = open(`<p>see ${LINK}</p>`);
    await first.type('"+yy');
    first.vim.exit(first.window, true);
    first.body.replace("<p>gone</p>");
    const second = open("<p>other</p>", { vim: first.vim, id: 2 });
    await second.type('"+p');
    assert.equal(second.html(), `<p>other</p><p>see ${LINK}</p>`);
});

// A slow program: the keys arrive inside the read, as Gecko delivers them while it waits.
test("keys typed while the clipboard is read and while its copy is pasted run after the put, in order", async () => {
    copy_elsewhere("Z", "<b>Z</b>");
    const { body, press, html } = open();
    const typed_in_read = ["x", "l"];
    stub.clipboard.on_read = () => typed_in_read.splice(0).forEach(press);
    let in_paste = "";
    body.paste = (paste_copy) => {
        press("x");
        in_paste = html();
        paste_copy();
        in_paste += html();
    };
    for (const key of '"+p') press(key);
    await settle();
    await settle();
    assert.equal(in_paste, "<p>abcdef</p><p>a<b>Z</b>bcdef</p>");
    assert.equal(html(), "<p>a<b></b>bdef</p>");
});

test("two puts and an edit typed at once run one after the other", async () => {
    copy_elsewhere("Z");
    const { press, subject } = open(undefined, { subject: "abc" });
    for (const key of '"+P"+P"+Px') press(key);
    await settle();
    await settle();
    assert.equal(subject.value.replaceAll("Z", ""), "abc");
    assert.equal(subject.value.length, 5);
});

test("an insert typed while the clipboard is read goes in as text, not as commands", async () => {
    copy_elsewhere("Z");
    const { press, subject } = open(undefined, { subject: "abc" });
    stub.clipboard.on_read = () => ["A", "d", "d", " ", "x", "Escape", "0", "x"].forEach(press);
    for (const key of '"+P') press(key);
    await settle();
    await settle();
    assert.equal(subject.value, "abcdd x");
});

test("a chord held behind an i types no letter, and the keys around it go in", async () => {
    for (const subject_text of ["abc", undefined]) {
        copy_elsewhere("Z");
        const { press, subject, vim, window, body } = open(undefined, { subject: subject_text });
        const chord = (key: string, mods: object, bound: boolean) => vim.press(window, { key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods }, bound, []);
        for (const key of '"+Pix') press(key);
        assert.equal(chord("v", { ctrlKey: true }, false), "take");
        assert.equal(chord("r", { ctrlKey: true }, false), "take");
        for (const mods of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) assert.equal(chord("e", mods, true), "take");
        chord("Enter", { ctrlKey: true }, true);
        for (const key of " Y") press(key);
        await settle();
        await settle();
        assert.equal(subject_text ? subject.value : body.document.body.textContent, subject_text ? "x YZabc" : "x YZabcdef");
    }
});

test("a focus that moves while the clipboard is read drops the put and the keys typed before the move, and keeps those after it", async () => {
    copy_elsewhere("Z");
    const { press, subject, compose } = open(undefined, { subject: "abc" });
    const { to } = compose.fields;
    to.value = "ann";
    to.setSelectionRange(0, 0);
    stub.clipboard.on_read = () => {
        press("D");
        compose.focus("to");
        press("x");
    };
    for (const key of '"+P') press(key);
    await settle();
    await settle();
    assert.equal(subject.value, "abc");
    assert.equal(to.value, "nn");
});

for (const [what, closed] of [["leaves vim", false], ["closes", true]] as const) {
    test(`a window that ${what} while the clipboard is read takes no put and no held key`, async () => {
        copy_elsewhere("Z");
        const { press, subject, vim, window, compose, status } = open(undefined, { subject: "abc" });
        stub.clipboard.on_read = () => {
            press("x");
            vim.exit(window, closed);
            if (closed) Object.defineProperty(compose.window.document, "activeElement", { get() { throw new TypeError("can't access dead object"); } });
        };
        for (const key of '"+P') press(key);
        await settle();
        await settle();
        assert.equal(subject.value, "abc");
        assert.deepEqual(subject.ran, []);
        assert.equal(status(), "");
    });
}
