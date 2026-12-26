// The body box over a jsdom document: how the flat text reads, where the caret lands, how an edit lands and what survives it. The editing commands are the fake of `support/fake_body.ts`, written after the behavior measured on Thunderbird and Betterbird (`docs/thunderbird-behavior.md`, "Vim editing in the message body").

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_body_box } from "../src/chrome/field_body.ts";
import { fake_body } from "./support/fake_body.ts";

const REPLY = '<div class="moz-cite-prefix">On Fri, Fixture wrote:<br></div><blockquote type="cite"><pre class="moz-quote-pre">Body of one.\nSecond line.\n</pre></blockquote><p><br></p>';

function open(html: string) {
    const body = fake_body(html);
    const host = body.document.body;
    const box = create_body_box(body.window, host, body.editor as never, () => body.editor.focus());
    return { body, host, box };
}

test("each block is a line, a <br> ends a line, a list item is a line and an image is one placeholder", () => {
    const { box } = open("<div>one</div><div>two<br>three</div><ul><li>item</li></ul><div>a<img src=x>b</div>");
    assert.equal(box.value, "one\ntwo\nthree\nitem\na\ufffcb");
});

test("the signature, a link and a run of spaces read as the text the editor shows", () => {
    const { box } = open('<div>mail <a href="https://example.org/">the link</a> now</div><pre class="moz-signature">-- \nName</pre>');
    assert.equal(box.value, "mail the link now\n-- \nName");
});

test("the line feed that ends a quote's text is no line: the last quoted line is followed by the empty line of the draft", () => {
    const { box } = open(REPLY);
    assert.equal(box.value, "On Fri, Fixture wrote:\nBody of one.\nSecond line.\n");
});

test("every boundary of a reply with a quote places a caret and reads back as itself, and no boundary lacks a DOM point", () => {
    const { box } = open(REPLY);
    for (let index = 0; index <= box.value.length; index++) {
        box.setSelectionRange(index, index);
        assert.equal(box.stale_, false, `index ${index}`);
        assert.equal(box.selectionStart, index, `index ${index}`);
    }
});

test("a range with no DOM point leaves the selection alone and the edit after it runs no command", () => {
    const { box, body } = open("<div>abc</div>");
    box.setSelectionRange(99, 100);
    assert.equal(box.stale_, true);
    assert.equal(box.exec("insertText", "x"), false);
    assert.equal(box.exec("delete"), false);
    assert.deepEqual(body.ran, []);
});

test("a one-character delete at each character of the reply lands as the flat text says, in the quote too", () => {
    for (let index = 0; index < 49; index++) {
        const { box } = open(REPLY);
        const before = box.value;
        if (index >= before.length) break;
        // Joining two blocks is the editor's own work, which the fake does not model.
        if (before[index] === "\n") continue;
        box.setSelectionRange(index, index + 1);
        box.exec("delete");
        assert.equal(box.value, before.slice(0, index) + before.slice(index + 1), `delete at ${index}`);
    }
});

test("the editor is focused before every edit, undo and redo included", () => {
    const { box, body } = open("<div>abc</div>");
    const before = body.focused();
    box.setSelectionRange(0, 1);
    box.exec("delete");
    box.exec("undo");
    box.exec("redo");
    assert.ok(body.focused() - before >= 4);
    assert.deepEqual(body.ran, ["delete", "undo", "redo"]);
});

test("undo and redo go straight to the document's commands and restore the text", () => {
    const { box } = open("<div>hello world</div>");
    box.setSelectionRange(0, 6);
    box.exec("delete");
    assert.equal(box.value, "world");
    assert.equal(box.exec("undo"), true);
    assert.equal(box.value, "hello world");
    assert.equal(box.exec("redo"), true);
    assert.equal(box.value, "world");
});

// What Gecko's editor does to the body in one `undo`, with the spell checker on or off.
const BROKEN_OFF_UNDO = [
    { name: "joins the rows and leaves no selection", changes: true, selects: false, broke_off: true },
    { name: "changes the text and leaves a caret", changes: true, selects: true, broke_off: false },
    { name: "changes nothing that shows and leaves no selection", changes: false, selects: false, broke_off: false },
];

for (const { name, changes, selects, broke_off } of BROKEN_OFF_UNDO) {
    test(`an undo that ${name} is ${broke_off ? "" : "not "}taken for broken off`, () => {
        const { box, body, host } = open("<div>a</div><div>b</div>");
        body.document.execCommand = (() => {
            if (changes) host.replaceChildren(Object.assign(body.document.createElement("div"), { textContent: "ab" }));
            const selection = body.window.getSelection()!;
            if (selects) selection.collapse(host, 0);
            else selection.removeAllRanges();
            return true;
        }) as Document["execCommand"];
        assert.equal(box.exec("undo"), !broke_off);
        assert.equal(box.undo_broke_off_, broke_off);
        // A later step says that it went through, and the session must not read the old mark then.
        host.dispatchEvent(new body.window.Event("input"));
        assert.equal(box.undo_broke_off_, false);
    });
}

test("a text that changes from outside is read again, the caret reads from the editor's own selection, and the quote phantom is found again", () => {
    const { box, body, host } = open("<div>hello</div>");
    body.select(host.firstChild!.firstChild!, 3);
    assert.equal(box.selectionStart, 3);
    (host.firstChild!.firstChild as Text).data = "hello there";
    assert.equal(box.value, "hello there");
    host.innerHTML = REPLY;
    assert.equal(box.value, "On Fri, Fixture wrote:\nBody of one.\nSecond line.\n");
});

test("an edit over a line leaves the link of the unchanged text in place, as the rows of an edit land one at a time", () => {
    const { box, host } = open('<div>aa <a href="https://example.org/">link</a> bb</div>');
    box.setSelectionRange(0, box.value.length);
    box.exec("insertText", "AA link bb");
    assert.equal(box.value, "AA link bb");
    assert.equal(host.querySelectorAll("a").length, 1);
    assert.equal(host.querySelector("a")!.textContent, "link");
});

test("a multi-line insert lands a line and a paragraph at a time, so the text and the image after it survive", () => {
    const { box, host } = open("<div>start</div><div><img src=x></div>");
    box.setSelectionRange(5, 5);
    box.exec("insertText", "\nnext");
    assert.equal(box.value, "start\nnext\n\ufffc");
    assert.equal(host.querySelectorAll("img").length, 1);
});
