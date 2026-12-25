// Rich registers in the message body: what a yank or delete keeps beside its text and what a put brings back, over the fake editor of `support/fake_body.ts`. The e2e piece `field_vim_rich_html` drives the same in both mail apps.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { create_field_vim } from "../src/chrome/field_vim.ts";
import type { FieldVim } from "../src/chrome/field_vim.ts";
import { compose_window } from "./support/compose_window.ts";
import { stub_copy_encoder } from "./support/fake_body.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const LINK = '<a href="https://example.org/">link</a>';
const TEXT_ONLY = "Only the text was kept";

let encoder: ReturnType<typeof stub_copy_encoder>;
beforeEach(() => (encoder = stub_copy_encoder()));
afterEach(() => encoder.restore());

const vim_of = () => {
    const vim: FieldVim<never> = create_field_vim<never>({ set_label: () => {}, replay: (window, event) => void vim.press(window, event, false, []), focus_field() {}, wrapped_rows: () => true });
    return vim;
};

function open(html: string, { vim = vim_of(), id = 1, plain_text = false } = {}) {
    const compose = compose_window(id, html);
    const body = compose.body!;
    body.plain_text = plain_text;
    const window = compose.window as never;
    compose.focus("body");
    body.select(body.document.body.firstChild!.firstChild!, 0);
    vim.enter(window, false);
    const press = async (key: string, ctrlKey = false) => {
        vim.press(window, { key, code: "", ctrlKey, altKey: false, shiftKey: false, metaKey: false }, false, []);
        await settle();
    };
    const type = async (keys: string) => {
        for (const key of keys) await press(key);
    };
    const start = body.document.body.innerHTML;
    return { compose, vim, window, body, press, type, start, html: () => body.document.body.innerHTML, status: () => compose.window.document.status.textContent };
}

for (const [what, row] of [["a link", `<p>see ${LINK} now</p>`], ["an image", '<p>a <img src="data:,x"> b</p>'], ["bold text", "<p>a <b>bold</b> b</p>"]] as const) {
    test(`dd then p moves a line with ${what}, and u restores the body after each`, async () => {
        const { type, html, start, status } = open(`${row}<p>two</p>`);
        await type("dd");
        const without = html();
        await type("p");
        assert.equal(html(), `<p>two</p>${row}`);
        assert.equal(status(), "");
        await type("u");
        assert.equal(html(), without);
        await type("u");
        assert.equal(html(), start);
    });
}

test("counts, named registers, P and the dot carry the link", async () => {
    const row = `<p>see ${LINK} now</p>`;
    for (const [keys, want] of [
        ["yy3p", `${row}${row}${row}${row}<p>two</p>`],
        ['"ayyj"ap', `${row}<p>two</p>${row}`],
        ["yyjP", `${row}${row}<p>two</p>`],
        ["yyp.", `${row}${row}${row}<p>two</p>`],
    ] as const) {
        const { type, html } = open(`${row}<p>two</p>`);
        await type(keys);
        assert.equal(html(), want, keys);
    }
});

test("a list item goes into a list as an item, and outside a list as a list of one", async () => {
    const { type, html, start } = open(`<ul><li>one ${LINK}</li><li>two</li></ul><p>tail</p>`);
    await type("yyp");
    assert.equal(html(), `<ul><li>one ${LINK}</li><li>one ${LINK}</li><li>two</li></ul><p>tail</p>`);
    await type("uGp");
    assert.equal(html(), `${start}<ul><li>one ${LINK}</li></ul>`);
    await type("u");
    assert.equal(html(), start);
});

test("p on an empty bullet adds an item below it, and one u restores the list", async () => {
    const { type, html, start } = open(`<p>see ${LINK}</p><ul><li>one</li><li><br></li><li>three</li></ul>`);
    await type("yyjjp");
    assert.equal(html(), `<p>see ${LINK}</p><ul><li>one</li><li><br></li><li>see ${LINK}</li><li>three</li></ul>`);
    await type("u");
    assert.equal(html(), start);
});

test("a put in a reply quote stays in the quote, also after its last line", async () => {
    const { type, body, html, start } = open(`<p>see ${LINK}</p><blockquote type="cite"><p>quoted</p></blockquote><p>tail</p>`);
    await type("yyjp");
    assert.equal(body.document.querySelectorAll("blockquote").length, 1);
    assert.equal(body.document.querySelectorAll("blockquote a").length, 1);
    assert.ok(!body.ran.includes("insertParagraph"));
    await type("u");
    assert.equal(html(), start);
});

for (const [what, row, keys, want] of [
    ["below a row that ends in a link", `see ${LINK}`, "yyjp", `see ${LINK}<br>new <b>bold</b>`],
    ["above a row that starts with a link", `${LINK} see`, "yyjP", `new <b>bold</b><br>${LINK} see`],
    ["between the rows of one link", '<a href="https://example.org/">one<br>two</a>', "yyjp", '<a href="https://example.org/">one<br>new <b>bold</b><br>two</a>'],
] as const) {
    test(`a put in a quote ${what} changes no text of the link`, async () => {
        const { type, html, start } = open(`<p>new <b>bold</b></p><blockquote type="cite"><p>${row}</p></blockquote>`);
        await type(keys);
        assert.equal(html(), start.replace(row, want));
        await type("u");
        assert.equal(html(), start);
    });
}

test("a put after an item with a list inside it lands above the first inner item, and one u restores the body", async () => {
    const { type, html, start, status } = open(`<p>see ${LINK}</p><ul><li>one<ul><li>inner</li></ul></li><li>two</li></ul>`);
    await type("yyj2p");
    assert.equal(html(), start.replace("<li>inner", `<li>see ${LINK}</li><li>see ${LINK}</li><li>inner`));
    assert.equal(status(), "");
    await type("u");
    assert.equal(html(), start);
});

test("an empty list item put outside a list stays a list item, and one u takes it out", async () => {
    const { type, html, start } = open("<ul><li>one</li><li><br></li></ul><p>tail</p>");
    await type("jyyjp");
    assert.equal(html(), `${start}<ul><li><br></li></ul>`);
    await type("u");
    assert.equal(html(), start);
});

test("a list item and the paragraph after it, put inside a list, end that list before the paragraph", async () => {
    for (const paragraph of ["<p>plain</p>", "<p><br></p>"]) {
        const { type, html, start } = open(`<ul><li>one</li></ul>${paragraph}<ul><li>two</li><li>three</li></ul>`);
        await type("yjjjp");
        assert.equal(html(), start.replace("<li>three", `<li>one</li></ul>${paragraph}<ul><li>three`));
        await type("u");
        assert.equal(html(), start);
    }
});

test("a delete of many rows with links looks at all of them through one range", async () => {
    const { type } = open(`<p>see ${LINK}</p>`.repeat(5));
    await type("dG");
    assert.equal(encoder.copies(), 5);
    assert.equal(encoder.ranges.size, 1);
});

test("a yank and a delete make no second image element, since the editor would load it", async () => {
    const { type, body } = open('<p>a <img src="https://example.org/track.png"> <b>b</b></p><p>two</p>');
    const clone = body.window.Range.prototype.cloneContents;
    let clones = 0;
    body.window.Range.prototype.cloneContents = function (this: Range) {
        clones++;
        return clone.call(this);
    };
    await type("yydd");
    // The stand-in for the encoder clones once for each copy.
    assert.equal(clones, encoder.copies());
});

const block_images = (body: ReturnType<typeof open>["body"], request: object | null) => void Object.assign(body.window.HTMLImageElement.prototype, { getRequest: () => request });

test("a put in a quote leaves out the image that the window blocks, and keeps the quote whole and the links of the other lines", async () => {
    const quoted = (middle: string) => `<blockquote type="cite"><p>one ${LINK} x</p><p>a <img src="https://example.org/track.png"> <b>b</b></p><p>three ${LINK} y${middle}</p></blockquote>`;
    const { type, body, html, start, status } = open(quoted(""));
    block_images(body, null);
    await type("3yy");
    assert.equal(status(), "An embedded item was left out");
    assert.equal(encoder.copies(), 2);
    await type("jjp");
    assert.equal(html(), quoted(`<br>one ${LINK} x<br>a  b<br>three ${LINK} y<br>`));
    await type("u");
    assert.equal(html(), start);
    // A visual put takes the row it replaces into the register, as a delete does.
    await type('ggj"ayyVpp');
    assert.equal(body.document.querySelectorAll("blockquote").length, 1);
    assert.equal(body.document.querySelectorAll("img").length, 0);
});

test("a line with an image that the window loaded is put with the image", async () => {
    const { type, body, status } = open('<p>a <img src="https://example.org/photo.png"> <b>b</b></p><p>two</p>');
    block_images(body, {});
    await type("yyp");
    assert.equal(status(), "");
    assert.equal(body.document.querySelectorAll("img").length, 2);
});

test("an image that the window blocks leaves the register alone, one character or appended, with a message", async () => {
    const { type, body, html, status } = open('<p>a<img src="https://example.org/track.png">b</p><p>two</p>');
    block_images(body, null);
    await type("lx");
    assert.equal(status(), "An embedded item was left out");
    await type("p");
    assert.equal(html(), "<p>ab</p><p>two</p>");
    await type('u"ayyj"Ayy');
    assert.equal(status(), TEXT_ONLY);
    await type('"ap');
    assert.equal(body.document.querySelectorAll("img").length, 1);
});

test("plain lines make no copy, and neither does a plain range beside a link", async () => {
    const { type } = open(`<p>two words ${LINK}</p><p>plain <span>span</span></p>`);
    await type("dwjyyp");
    assert.equal(encoder.copies(), 0);
});

test("an append, a signature line and a copy that is too large keep the text and say so", async () => {
    const append = open(`<p>see ${LINK}</p><p>two</p>`);
    await append.type('"ayyj"Ayy');
    assert.equal(append.status(), TEXT_ONLY);
    assert.equal(encoder.copies(), 1);

    const signature = open(`<p>top</p><div class="moz-signature">me ${LINK}</div>`);
    await signature.type("jyy");
    assert.equal(signature.status(), TEXT_ONLY);
    await signature.type("kp");
    assert.equal(signature.body.document.querySelectorAll("a").length, 1);

    const large = open(`<p>see <a href="https://example.org/${"x".repeat(1 << 20)}">link</a></p><p>two</p>`);
    await large.type("yy");
    assert.equal(large.status(), TEXT_ONLY);
    await large.type("jp");
    assert.equal(large.body.document.body.lastElementChild!.outerHTML, "<p>see link</p>");
});

test("a copy encoder that throws or is missing keeps the text, says so and completes the delete", async (context) => {
    context.mock.method(console, "warn", () => {});
    for (const break_it of [() => void (encoder.broken = true), () => void delete (globalThis as { Cu?: unknown }).Cu]) {
        break_it();
        const { type, html, status } = open(`<p>see ${LINK}</p><p>two</p>`);
        await type("dd");
        assert.equal(status(), TEXT_ONLY);
        await type("p");
        assert.equal(html(), "<p>two</p><p>see link</p>");
    }
});

test("a paste that does nothing, loses its link, throws or leaves the quote is taken back and goes in as text, with one u to undo it", async (context) => {
    context.mock.method(console, "warn", () => {});
    const quote = "<blockquote type=\"cite\"><p>quoted</p></blockquote>";
    for (const [what, paste] of [
        ["nothing", () => {}],
        ["throws", () => { throw new Error("refused"); }],
        ["no link", "strip"],
        ["leaves", "leave"],
    ] as const) {
        const { type, body, html, start, status } = open(`<p>see ${LINK}</p>${quote}<p>tail</p>`);
        body.paste = (paste_copy) => {
            if (typeof paste === "function") return paste();
            paste_copy();
            const pasted = body.document.querySelector("blockquote a")!;
            if (paste === "strip") pasted.replaceWith("link");
            else body.document.querySelector("blockquote")!.after(pasted.parentElement!);
        };
        await type("yyjp");
        assert.equal(status(), TEXT_ONLY, what);
        assert.equal(body.document.querySelectorAll("a").length, 1, what);
        assert.equal(body.document.body.textContent!.split("see link").length - 1, 2, what);
        await type("u");
        assert.equal(html(), start, what);
    }
});

test("a put over the same text is one paste that one u takes back, and a count of it is declined", async (context) => {
    context.mock.method(console, "warn", () => {});
    const { type, body, html, start, status } = open(`<p>${LINK}</p><p>link</p>`);
    await type('"ayiwjviw"ap');
    assert.equal(html(), `<p>${LINK}</p><p>${LINK}</p>`);
    assert.deepEqual(body.ran, ["paste"]);
    await type("u");
    assert.equal(html(), start);
    await type('jviw"a2p');
    assert.equal(html(), `<p>${LINK}</p><p>linklink</p>`);
    assert.equal(status(), TEXT_ONLY);
    await type("u");
    assert.equal(html(), start);
});

test("over the same text a paste that does nothing leaves the undo and redo of older edits, and one that lost its link stands as one step", async (context) => {
    context.mock.method(console, "warn", () => {});
    const { type, body, press, html, start } = open(`<p>${LINK}</p><p>ab link here</p>`);
    await type('"ayiwjx');
    const older = html();
    body.paste = () => {
        throw new Error("refused");
    };
    await type('wviw"ap');
    assert.equal(html(), older);
    await press("r", true);
    assert.equal(html(), older, "Ctrl+R brings back no half put");
    await type("u");
    assert.equal(html(), start);
    await press("r", true);
    assert.equal(html(), older);

    body.paste = (paste_copy) => {
        paste_copy();
        body.document.querySelectorAll("a")[1]!.removeAttribute("href");
    };
    await type('jwviw"ap');
    const stripped = html();
    assert.notEqual(stripped, older);
    await type("u");
    assert.equal(html(), older);
    await press("r", true);
    assert.equal(html(), stripped);
});

test("a payload put in a second window after the first one closed brings the link, and holds nothing of the first window", async () => {
    const first = open(`<p>see ${LINK}</p>`);
    await first.type("yy");
    first.vim.exit(first.window, true);
    first.body.replace("<p>gone</p>");
    const second = open("<p>other</p>", { vim: first.vim, id: 2 });
    await second.type("p");
    assert.equal(second.html(), `<p>other</p><p>see ${LINK}</p>`);
});

test("a plain-text compose window and the subject take the text of a rich register", async () => {
    const first = open(`<p>see ${LINK}</p>`);
    await first.type("yy");
    const plain = open("<div>other</div>", { vim: first.vim, id: 2, plain_text: true });
    await plain.type("p");
    assert.ok(!plain.body.ran.includes("paste"));
    assert.equal(plain.html(), "<div>other</div><div>see link</div>");
    const copies = encoder.copies();
    await plain.type("yy");
    assert.equal(encoder.copies(), copies);

    first.compose.focus("subject");
    await first.type("P");
    assert.ok(first.compose.fields.subject.value.includes("see link"));
});

test("a yank and a put end no vim session through the blur the editor sends while it works", async () => {
    const { type, body, html } = open(`<p>see ${LINK}</p><p>two</p>`);
    body.paste = (paste_copy) => {
        body.window.dispatchEvent(new body.window.Event("blur"));
        paste_copy();
    };
    await type("yyjp");
    await type("kx");
    assert.ok(html().includes(`<p>see ${LINK}</p>`));
    assert.ok(body.ran.includes("delete"), "the key after the put is still a command");
});
