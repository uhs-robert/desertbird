// What the `message` and `attachments` reads say about links and pictures, through `create_bridge_reads`. The HTML is parsed by jsdom here. The e2e piece `bridge/links` checks Thunderbird's own parser and that it loads nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ADDRESS_CHARS, MAX_DOCUMENT_LINKS, MAX_OTHER_LINKS } from "../src/background/bridge/message_links.ts";
import { MAX_FIELD_CHARS, MAX_REPLY_BYTES, create_bridge_reads } from "../src/background/bridge/reads.ts";
import { SETTING_DEFAULTS } from "../src/background/config/settings.ts";
import type { ReadsApi, ShareSettings } from "../src/background/bridge/reads.ts";
import { fake_attachment_deps, fake_reads_api, parse_html } from "./fake_api.ts";

const ALL_ON: ShareSettings = { bridge: true, bridge_share_headers: true, bridge_share_bodies: true, bridge_share_attachments: true, bridge_share_attachment_files: true, bridge_share_folders: true, bridge_share_contacts: true, bridge_allow_link_downloads: true, bridge_allow_drafts: true };
const REF = /^[0-9a-f]{32}$/;

interface Link { kind: string; text: string; host: string; url?: string; ref?: string; matched_by?: string }
interface Shown { body: string; links?: Link[]; links_truncated?: boolean; pictures?: Record<string, number> }
interface Listed { ok: boolean; message?: string; attachments: { part: string; inline: boolean; ref: string }[]; linked_documents?: number }

const part = (contentType: string, body: string) => ({ contentType, body });
const message_of = (...parts: object[]) => ({ contentType: "message/rfc822", decryptionStatus: "none", parts: [{ contentType: "multipart/alternative", parts }] });
const html_message = (html: string) => message_of(part("text/plain", "See the offer."), part("text/html", html));

function reads_of(full: object, { settings = {}, header = {}, attachments = [], parse = parse_html, recipients = ["me@x.invalid"] }: { settings?: Partial<ShareSettings>; header?: object; attachments?: { name?: string; partName: string; contentDisposition?: string; headers?: Record<string, string[]> }[]; parse?: typeof parse_html; recipients?: string[] } = {}) {
    const { api } = fake_reads_api({ headers: [1, 2].map((id) => ({ id, folder: "a1://INBOX", subject: "Offer", author: "Ann <ann@x.invalid>", recipients, ...header })), full: { 1: full, 2: full }, attachments: { 1: attachments } });
    const deps = fake_attachment_deps(api);
    const reads = create_bridge_reads({ api: api as unknown as ReadsApi, ...deps, parse_html: parse, compose: async () => ({ ok: true }), read_settings: async () => ({ ...ALL_ON, ...settings }), address_books_granted: async () => true });
    return {
        deps,
        reads,
        shown: async (id = 1) => ((await reads.read("message", { id })) as unknown as { message: Shown }).message,
        listed: async () => (await reads.read("attachments", { id: 1 })) as unknown as Listed,
        linked: async (ref: unknown, id: unknown = 1) => (await reads.read("linked_document", { id, ref })) as Record<string, unknown>,
    };
}
const links_in = async (html: string): Promise<Link[]> => (await reads_of(html_message(html)).shown()).links ?? [];
const without_ref = ({ ref: _ref, ...link }: Link) => link;

test("a link named as a document is reported in full beside a body that comes from the plain part", async () => {
    const shown = await reads_of(html_message('<a href="https://files.example/r/abc?t=1">Offer\n  <b>12.pdf</b></a> <a href="https://news.example/u?id=7">Unsubscribe</a>')).shown();
    assert.equal(shown.body, "See the offer.");
    assert.match(shown.links?.[0]?.ref ?? "", REF);
    assert.deepEqual(shown.links?.map(without_ref), [
        { kind: "document", text: "Offer 12.pdf", host: "files.example", url: "https://files.example/r/abc?t=1", matched_by: "text" },
        { kind: "other", text: "Unsubscribe", host: "news.example" },
    ]);
    assert.equal("ref" in shown.links![1]!, false);
    assert.equal(shown.links_truncated, false);
});

test("a document is found by its label or its address, and by nothing else", async () => {
    const cases: [string, string, string | undefined][] = [
        ['<a href="https://a.example/x"><img alt="Quote.PDF" src="cid:p"></a>', "Quote.PDF", "text"],
        ['<a href="https://a.example/x" title="Quote.docx">Open</a>', "Quote.docx", "text"],
        ['<a href="https://a.example/x" download="Quote.xlsx">Open</a>', "Quote.xlsx", "text"],
        ['<a href="https://a.example/files/quote%2Epdf?sig=1">Open</a>', "Open", "address"],
        ['<a href="https://a.example/get?name=quote%20one.rtf&x=1">Open</a>', "Open", "address"],
        ['<a href="https://click.example/c?u=https%3A%2F%2Fa.example%2Fquote.pdf%3Ftoken%3D1">Open</a>', "Open", "address"],
        ['<map><area href="https://a.example/plan.odt"></map>', "", "address"],
        ['<a href="https://a.example/100%.pdf">Open</a>', "Open", "address"],
        ['<a href="https://a.example/x">View offer</a>', "View offer", undefined],
        ['<a href="https://a.example/x">list.csv</a>', "list.csv", undefined],
        ['<a href="https://pdf.example/pdf">About pdf files</a>', "About pdf files", undefined],
    ];
    for (const [html, text, matched_by] of cases) {
        const [link] = await links_in(html);
        assert.deepEqual([link?.kind, link?.text, link?.matched_by], [matched_by ? "document" : "other", text, matched_by], html);
        assert.equal(link?.url !== undefined, matched_by !== undefined, html);
    }
});

test("a redirect keeps its own address and host", async () => {
    const [link] = await links_in('<a href="https://click.example/c?u=https%3A%2F%2Fa.example%2Fquote.pdf">Open</a>');
    assert.deepEqual([link?.host, link?.url], ["click.example", "https://click.example/c?u=https%3A%2F%2Fa.example%2Fquote.pdf"]);
});

test("anything but a web address is left out, and a base in the mail redirects nothing", async () => {
    const html = ["mailto:a@x.example", "tel:1", "javascript:alert(1)", "data:text/html,x.pdf", "file:///etc/x.pdf", "/x.pdf", "//a.example/x.pdf", "x.pdf", "#x.pdf", "", "https://", "https://[bad/x.pdf", `https://${"a.".repeat(200)}example/x.pdf`].map((href) => `<a href="${href}">x.pdf</a>`).join("");
    assert.deepEqual(await links_in(`<base href="https://evil.example/">${html}`), []);
});

test("addresses are normalized, so no host or mark in them misleads", async () => {
    const links = await links_in('<a href=" HTTPS://2130706433/a.pdf ">1</a><a href="https://b\u00fccher.example/\u202Ea.pdf">2</a>');
    assert.deepEqual(links.map((link) => link.url), ["https://127.0.0.1/a.pdf", "https://xn--bcher-kva.example/%E2%80%AEa.pdf"]);
    assert.ok(links.every((link) => /^[\x21-\x7e]+$/.test(link.url!)));
});

test("a ref goes only to a link that a download could save", async () => {
    const long = `https://a.example/${"x".repeat(MAX_ADDRESS_CHARS)}.pdf`;
    const links = await links_in(`<a href="http://a.example/a.pdf">a</a><a href="https://me:pw@a.example/b.pdf">b</a><a href="https://me@a.example/c.pdf">c</a><a href="${long}">d</a><a href="https://a.example/e.pdf">e</a>`);
    assert.deepEqual(links.map((link) => [link.kind, link.ref !== undefined, link.url !== undefined]), [["document", false, true], ["document", false, true], ["document", false, true], ["document", false, false], ["document", true, true]]);
});

test("a ref is stable, names one link of one message, and is no attachment ref", async () => {
    const { reads, deps, shown, listed } = reads_of(html_message('<a href="https://a.example/1">a.pdf</a><a href="https://a.example/2">a.pdf</a>'), { attachments: [{ name: "a.pdf", partName: "1.2" }] });
    const [first, second] = (await shown()).links!;
    assert.equal((await shown()).links![0]!.ref, first!.ref);
    assert.notEqual(first!.ref, second!.ref);
    assert.notEqual((await shown(2)).links![0]!.ref, first!.ref, "the same link in another message");
    assert.equal(await deps.refs.link_ref_of({ id: 1, subject: "Offer", author: "Ann <ann@x.invalid>" }, { url: first!.url!, text: first!.text }), first!.ref);
    const [attachment] = (await listed()).attachments;
    assert.notEqual(attachment!.ref, first!.ref);
    const answer = await reads.read("attachment", { id: 1, part: "1.2", ref: first!.ref });
    assert.equal(answer.ok, false, "a link ref opens no attachment");
});

test("links to one address become one row that keeps the most telling text", async () => {
    const links = await links_in('<a href="https://a.example/x"><img src="https://a.example/p.png"></a><a href="https://b.example/">B</a><a href="https://a.example/x">Offer.pdf</a><a href="https://a.example/x">Open</a>');
    assert.deepEqual(links.map((link) => [link.kind, link.text]), [["document", "Offer.pdf"], ["other", "B"]]);
});

test("each kind of link has its own limit, and one past it says truncated", async () => {
    const many = (count: number, name: string) => Array.from({ length: count }, (_, index) => `<a href="https://a.example/${name}/${index}">${name}</a>`).join("");
    const at_limit = await reads_of(html_message(many(MAX_OTHER_LINKS, "o") + many(MAX_DOCUMENT_LINKS, "d.pdf"))).shown();
    assert.deepEqual([at_limit.links?.length, at_limit.links_truncated], [MAX_OTHER_LINKS + MAX_DOCUMENT_LINKS, false]);
    const over = reads_of(html_message(many(MAX_OTHER_LINKS + 1, "o") + many(MAX_DOCUMENT_LINKS + 9, "d.pdf")));
    const shown = await over.shown();
    assert.deepEqual([shown.links?.filter((link) => link.kind === "document").length, shown.links?.length, shown.links_truncated], [MAX_DOCUMENT_LINKS, MAX_OTHER_LINKS + MAX_DOCUMENT_LINKS, true]);
    assert.equal((await over.listed()).linked_documents, MAX_DOCUMENT_LINKS + 9, "the count covers the documents past the limit");
});

test("link text loses marks that hide or reorder it and is cut", async () => {
    const [marked, long] = await links_in(`<a href="https://a.example/1">Of\u202Efer\u200B\n.pdf</a><a href="https://a.example/2">${"\u{1F600}".repeat(MAX_FIELD_CHARS + 5)}</a>`);
    assert.equal(marked?.text, "Offer .pdf");
    assert.equal(Array.from(long!.text).length, MAX_FIELD_CHARS);
});

test("the largest reply stays under the cap with the whole body", async () => {
    const wide = '"'.repeat(MAX_FIELD_CHARS - 4);
    const link = (index: number, name: string) => `<a href='https://a.example/${index}${name}?${"\\".repeat(MAX_ADDRESS_CHARS - 60)}'>${wide}${name}</a>`;
    const html = Array.from({ length: 60 }, (_, index) => link(index, ".pdf") + link(index, "")).join("");
    const body = "\n".repeat(64 * 1024);
    const { reads } = reads_of(message_of(part("text/plain", `${body.slice(1)}x`), part("text/html", html)), { recipients: Array.from({ length: 100 }, () => "\u{1F600}".repeat(600)) });
    const answer = (await reads.read("message", { id: 1 })) as unknown as { message: Shown };
    assert.ok(new TextEncoder().encode(JSON.stringify(answer)).length <= MAX_REPLY_BYTES);
    assert.equal(answer.message.body.length, body.length);
    assert.equal(answer.message.links_truncated, true);
    assert.ok(answer.message.links!.length > 50);
});

test("hostile lengths take no quadratic time", async () => {
    const run = 300_000;
    const nested = Array.from({ length: 150 }, (_, index) => `<a href="https://a.example/${index}"><marquee>`).join("");
    const started = performance.now();
    await links_in(`<a href="https://a.example/x">${".".repeat(run)}x</a><img src="https://a.example/p" width="1${" ".repeat(run)}x" style="width:1px${" ".repeat(run)}x">`);
    await reads_of(message_of(part("text/plain", `https://a.example/${".".repeat(run)}x https://a.example/${"()".repeat(run)} ${"https://".repeat(run / 10)}`))).shown();
    assert.equal((await links_in(`${nested}${"\u{1F600}".repeat(run)}`)).length, MAX_OTHER_LINKS);
    assert.equal((await links_in(`${nested}${'<img alt="x">'.repeat(15_000)}`)).length, MAX_OTHER_LINKS);
    assert.ok(performance.now() - started < 5000, `${performance.now() - started} ms`);
});

const PARAGRAPHS = "<p>x".repeat(200);
const OPEN_TAGS: [string, number, string][] = [
    ["200 open formatting tags are", 0, `<p>${Array.from({ length: 200 }, (_, index) => `<b id=${index}>`).join("")}${PARAGRAPHS}`],
    ["an open link with many attributes is", 1, `<p><a href="https://a.example/x" ${Array.from({ length: 200 }, (_, index) => `a${index}`).join(" ")}>${PARAGRAPHS}`],
    ["an open link with a long address is", 1, `<p><a href="https://a.example/${"y".repeat(20_000)}">${PARAGRAPHS}`],
];
for (const [what, link_count, html] of OPEN_TAGS) {
    test(`${what} not copied into later paragraphs`, async () => {
        let elements = 0;
        let attribute_chars = 0;
        const parse = (given: string) => {
            const parsed = parse_html(given);
            for (const element of parsed.querySelectorAll("*")) {
                elements++;
                for (const { name, value } of element.attributes) attribute_chars += name.length + value.length;
            }
            return parsed;
        };
        const { links } = await reads_of(html_message(html), { parse }).shown();
        assert.equal(links?.length, link_count);
        assert.ok(elements < 500, `${elements} elements`);
        // Each renamed tag gains a mark of fewer than 100 characters.
        assert.ok(attribute_chars < html.length + 200 * 100, `${attribute_chars} characters of attributes from ${html.length} of HTML`);
    });
}

test("a tag inside a value or a text comes back as written", async () => {
    const [link] = await links_in('<a href="https://a.example/?q=<b>&r=</A >" title="<A x></a><B >Offer.pdf"><b>Op</b>en</a>');
    assert.deepEqual([link?.url, link?.text], ["https://a.example/?q=%3Cb%3E&r=%3C/A%20%3E", "<A x></a><B >Offer.pdf"]);
    assert.equal((await links_in('<a href="https://a.example/x"><textarea><A b></a></I/>.pdf</textarea></a>'))[0]?.text, "<A b></a></I/>.pdf");
    assert.equal((await links_in('<A\nHREF="https://a.example/x"><FONT color=red>Off</FONT>er<b>.pdf</b></A\n>'))[0]?.text, "Offer.pdf");
    assert.deepEqual((await links_in('<abbr href="https://a.example/x">x.pdf</abbr><wbr href="https://a.example/x">')), []);
});

test("HTML that could hold the parser too long is not parsed, and the reply claims no zero", async () => {
    const { warn } = console;
    console.warn = () => {};
    try {
        for (const html of ["<div>".repeat(40_001), `<a ${"x ".repeat(100_001)}>`, `<a ${'x=""'.repeat(50_001)}>`]) {
            let is_parsed = false;
            const parse = (given: string) => ((is_parsed = true), parse_html(given));
            const message = await reads_of(html_message(html), { parse }).shown();
            assert.equal(is_parsed, false);
            assert.equal(message.body, "See the offer.");
            assert.equal("links" in message, false);
        }
    } finally {
        console.warn = warn;
    }
});

test("an invisible mark or white space after the file name does not hide the document", async () => {
    for (const end of ["\u200B", "&zwnj;", " \u200B\n ", "\uFEFF", "&nbsp;", "</span>\u200B<span>"]) {
        const [link] = await links_in(`<a href="https://a.example/x"><span>Offer.pdf${end}</span></a>`);
        assert.deepEqual([link?.kind, link?.text, link?.ref !== undefined], ["document", "Offer.pdf", true], JSON.stringify(end));
    }
    const [titled] = await links_in('<a href="https://a.example/x" title="Offer.pdf\u200B">Open</a>');
    assert.equal(titled?.kind, "document");
    const [long] = await links_in(`<a href="https://a.example/x">${"a".repeat(3000)}.docx\u200B</a>`);
    assert.deepEqual([long?.kind, long?.text.length], ["document", MAX_FIELD_CHARS]);
});

test("a link ends at its end tag, the next link or the end of its table cell", async () => {
    const cases: [string, string[]][] = [
        ['<a href="https://a.example/1">One</a> after <a href="https://a.example/2">Two<a href="https://a.example/3">Three', ["One", "Two", "Three"]],
        ['<a href="https://a.example/1">One <marquee><a href="https://a.example/2">Two</a></marquee> end</a>', ["One", "Two"]],
        ['<a href="https://a.example/1">One<a name="x">anchor</a>', ["One"]],
        ['<table><tr><td><a href="https://a.example/1">One</td><td>beside</td></tr></table>', ["One"]],
        ['<a href="https://a.example/1"><table><tr><td><img alt=""></td><td>Offer.pdf</td></tr></table></a>after', ["Offer.pdf"]],
        ['<a href="https://a.example/1"><div><p>Offer</p> 1.pdf</div></a>', ["Offer 1.pdf"]],
        ['<a href="https://a.example/1"><img alt=""><img alt="Three"></a><img alt="Four.pdf">', ["Three"]],
    ];
    for (const [html, texts] of cases) assert.deepEqual((await links_in(html)).map((link) => link.text), texts, html);
});

test("a closing bracket stays when the address opens it", async () => {
    const cases: [string, string][] = [
        ["(see https://a.example/offer.pdf?x=(1))", "https://a.example/offer.pdf?x=(1)"],
        ["[https://a.example/b.pdf?x=[1]].", "https://a.example/b.pdf?x=[1]"],
        ["(https://a.example/c.pdf),", "https://a.example/c.pdf"],
        ["https://a.example/d.pdf?x={1}!", "https://a.example/d.pdf?x={1}"],
    ];
    for (const [text, url] of cases) assert.equal((await reads_of(message_of(part("text/plain", text))).shown()).links?.[0]?.url, new URL(url).href, text);
});

test("plain text gives its addresses only when the message has no HTML", async () => {
    const text = "Offer (https://a.example/offer.pdf). More: https://b.example/a_b_, http://c.example/x.pdf!";
    for (const parts of [[part("text/plain", text)], [part("text/plain", text), part("text/html", " \n")]]) {
        assert.deepEqual((await reads_of(message_of(...parts)).shown()).links?.map(without_ref), [
            { kind: "document", text: "", host: "a.example", url: "https://a.example/offer.pdf", matched_by: "address" },
            { kind: "other", text: "", host: "b.example" },
            { kind: "document", text: "", host: "c.example", url: "http://c.example/x.pdf", matched_by: "address" },
        ]);
    }
    assert.deepEqual((await reads_of(message_of(part("text/plain", text), part("text/html", "<p>Hi</p>"))).shown()).links, []);
});

test("pictures are counted by where they come from", async () => {
    const html = `<img src="https://a.example/1.png"><img src="http://a.example/2.gif" width="1" height="40"><img src="https://a.example/3" style="border:0; HEIGHT: 1px"><img src="https://a.example/4" width="100" style="max-width:1px">
        <img src="https://a.example/6" width="2.5" height="2.9px" style="width:2.5px; height: 2.1px"><img src="https://a.example/7" width="2.0"><img src="https://a.example/8" style="width:40px;height:2px !important">
        <img srcset="https://a.example/5 2x"><img src="data:image/png;base64,AA"><img src="data:text/html,x"><img src="cid:logo%40x"><img src="CID:b"><img src="spacer.gif"><img>`;
    assert.deepEqual((await reads_of(html_message(html)).shown()).pictures, { remote: 8, remote_tiny: 4, data: 1, embedded: 2 });
});

test("every HTML part is read, and an attached message or file is not", async () => {
    const link = (name: string) => part("text/html", `<a href="https://a.example/${name}">${name}.pdf</a>`);
    const full = { contentType: "message/rfc822", parts: [{ contentType: "multipart/mixed", parts: [link("one"), link("two"), { ...link("file"), name: "file.html" }, { ...link("nameless"), name: "" }, { contentType: "message/rfc822", parts: [link("inner")] }] }] };
    assert.deepEqual((await reads_of(full).shown()).links?.map((each) => each.text), ["one.pdf", "two.pdf"]);
});

test("a failed scan keeps the body and the list and claims no zero", async () => {
    const parse = () => {
        throw new Error("no parser");
    };
    const { warn } = console;
    console.warn = () => {};
    try {
        const { shown, listed } = reads_of(html_message('<a href="https://a.example/x">a.pdf</a>'), { parse, attachments: [{ name: "a.pdf", partName: "1.2", contentDisposition: "attachment" }, { name: "b.png", partName: "1.3", contentDisposition: "inline" }] });
        const message = await shown();
        assert.equal(message.body, "See the offer.");
        assert.deepEqual(["links", "links_truncated", "pictures"].filter((field) => field in message), []);
        const list = await listed();
        assert.deepEqual(list.attachments.map((row) => row.inline), [undefined, true]);
        assert.equal("inline" in list.attachments[0]!, false);
        assert.equal("linked_documents" in list, false);
    } finally {
        console.warn = warn;
    }
});

test("a failed ref keeps the body and claims no zero", async () => {
    const { shown, deps } = reads_of(html_message('<a href="https://a.example/x">a.pdf</a>'));
    deps.refs.link_ref_of = async () => Promise.reject(new Error("no session storage"));
    const message = await shown();
    assert.equal(message.body, "See the offer.");
    assert.equal("links" in message, false);
});

test("a message with only its headers downloaded reports no counts", async () => {
    const { shown, listed } = reads_of(html_message("<p>placeholder</p>"), { header: { headersOnly: true } });
    assert.equal("links" in (await shown()), false);
    assert.equal("linked_documents" in (await listed()), false);
});

test("with body sharing off only the count of linked documents leaves", async () => {
    const { reads, listed } = reads_of(html_message('<a href="https://secret.example/x">Secret.pdf</a><a href="https://b.example/">B</a>'), { settings: { bridge_share_bodies: false } });
    const list = await listed();
    assert.deepEqual(list, { ok: true, attachments: [], truncated: false, linked_documents: 1 });
    const refused = await reads.read("message", { id: 1 });
    assert.equal(refused.ok, false);
    assert.doesNotMatch(JSON.stringify(refused), /ecret/);
});

test("an encrypted message gives no count and no link", async () => {
    const { reads } = reads_of({ ...html_message('<a href="https://a.example/x">a.pdf</a>'), decryptionStatus: "skipped" });
    for (const verb of ["message", "attachments"] as const) assert.deepEqual(await reads.read(verb, { id: 1 }), { ok: false, message: "the message is encrypted, so its body never leaves Thunderbird" });
});

test("a part is inline by its disposition or because the HTML shows it", async () => {
    const attachments = [
        { name: "a.png", partName: "1.2", contentDisposition: "inline" },
        { name: "b.png", partName: "1.3", contentDisposition: "attachment", headers: { "content-id": ["<b@x>"] } },
        { name: "c.png", partName: "1.4", contentDisposition: "attachment", headers: { "content-id": ["<unused@x>"] } },
        { name: "d.pdf", partName: "1.5", contentDisposition: "attachment" },
    ];
    const { listed } = reads_of(html_message('<img src="cid:b%40x">'), { attachments });
    assert.deepEqual((await listed()).attachments.map((row) => row.inline), [true, true, false, false]);
});

const OFFER = '<a href="https://files.example/r/abc?t=1">Offer 12.pdf</a>';
const NO_SUCH_LINK = { ok: false, message: "no such document link in the message, read the message again" };
const UNREADABLE = { ok: false, message: "the links of the message could not be read" };

async function silencing_warnings(run: () => Promise<void>): Promise<void> {
    const { warn } = console;
    console.warn = () => {};
    try {
        await run();
    } finally {
        console.warn = warn;
    }
}

test("a linked document gives its address and name for the ref the message read gave", async () => {
    const { shown, linked } = reads_of(html_message(`<a href="https://news.example/u">Unsubscribe</a>${OFFER}<a href="https://b.example/plan.docx"></a>`));
    const [, offer, plan] = (await shown()).links!;
    assert.deepEqual(await linked(offer!.ref), { ok: true, url: "https://files.example/r/abc?t=1", name: "Offer 12.pdf" });
    assert.deepEqual(await linked(plan!.ref), { ok: true, url: "https://b.example/plan.docx", name: "plan.docx" });
});

test("the name of every linked document ends in a document extension, from its text or else its address", async () => {
    const long_name = "a".repeat(300);
    const cases: [string, string][] = [
        ['<a href="https://a.example/plan.docx">Offer.pdf</a>', "Offer.pdf"],
        ['<a href="https://a.example/files/plan%20B.docx?t=1">Open</a>', "plan B.docx"],
        ['<a href="https://a.example/get?t=1&file=docs%2Fprice%20list.XLSX">Open</a>', "price list.XLSX"],
        ['<a href="https://click.example/c?u=https%3A%2F%2Fa.example%2Fmy%2520plan.pptx%3Ft%3D1">Open</a>', "my plan.pptx"],
        ['<a href="https://a.example/plan.odt"></a>', "plan.odt"],
        ['<a href="https://a.example/plan.ods%EF%BB%BF">Open</a>', "plan.ods"],
        ['<a href="https://a.example/.docx">Open</a>', "document.docx"],
        ['<a href="https://a.example/x">.. .pdf</a>', "document.pdf"],
        [`<a href="https://a.example/${long_name}.docx">Open</a>`, `${"a".repeat(95)}.docx`],
        [`<a href="https://a.example/x">${long_name.repeat(4)}.xlsx</a>`, `${"a".repeat(95)}.xlsx`],
        ['<a href="https://a.example/..%2F..%2Fetc%2Fx%E2%80%AE.pdf">Open</a>', "_.._etc_x_.pdf"],
    ];
    for (const [html, name] of cases) {
        const { shown, linked } = reads_of(html_message(html));
        const [link] = (await shown()).links!;
        assert.equal("named_as" in link!, false);
        assert.equal((await linked(link!.ref)).name, name, html.slice(0, 120));
    }
});

test("the name of a linked document is one safe, short file name that keeps its extension", async () => {
    const { shown, linked } = reads_of(html_message(`<a href="https://a.example/1">../../etc/Offer\u202e:12.pdf</a><a href="https://a.example/2">${"long ".repeat(60)}.docx</a>`));
    const names = await Promise.all((await shown()).links!.map(async (link) => (await linked(link.ref)).name as string));
    assert.equal(names[0], "_.._etc_Offer_12.pdf");
    assert.match(names[1]!, /^long .*\.docx$/);
    assert.ok(names[1]!.length <= 100);
});

test("a ref that names no downloadable link of the message is refused, and the refusal shows no address", async () => {
    const html = `${OFFER}<a href="http://plain.example/x">Plain.pdf</a><a href="https://ann:pw@login.example/x">Login.pdf</a><a href="https://news.example/u">Unsubscribe</a>`;
    const { shown, listed, linked, deps } = reads_of(html_message(html), { attachments: [{ name: "a.pdf", partName: "1.2" }] });
    const header = { id: 1, folder: "a1://INBOX", subject: "Offer", author: "Ann <ann@x.invalid>", recipients: ["me@x.invalid"] };
    // The refs these links would have, had the report given them one.
    const unlisted = await Promise.all([["http://plain.example/x", "Plain.pdf"], ["https://ann:pw@login.example/x", "Login.pdf"], ["https://news.example/u", "Unsubscribe"], ["https://made-up.example/x.pdf", "x.pdf"]].map(([url, text]) => deps.refs.link_ref_of(header, { url: url!, text: text! })));
    assert.equal(await deps.refs.link_ref_of(header, { url: "https://files.example/r/abc?t=1", text: "Offer 12.pdf" }), (await shown()).links![0]!.ref);
    const other_message = (await shown(2)).links![0]!.ref;
    assert.deepEqual(await linked(other_message, 2), { ok: true, url: "https://files.example/r/abc?t=1", name: "Offer 12.pdf" });
    for (const ref of ["0".repeat(32), other_message, (await listed()).attachments[0]!.ref, ...unlisted]) assert.deepEqual(await linked(ref), NO_SUCH_LINK);
});

test("a linked document that left the message or changed its address is refused", async () => {
    const full = html_message(OFFER);
    const { shown, linked } = reads_of(full);
    const { ref } = (await shown()).links![0]!;
    for (const html of ["<p>Nothing</p>", OFFER.replace("t=1", "t=2"), OFFER.replace("12", "13")]) {
        full.parts = html_message(html).parts;
        assert.deepEqual(await linked(ref), NO_SUCH_LINK, html);
    }
});

test("a bad id or ref of a linked document is refused with fixed text", async () => {
    const { shown, linked } = reads_of(html_message(OFFER));
    const { ref } = (await shown()).links![0]!;
    for (const [bad_ref, id] of [[undefined, 1], ["https://files.example/r/abc?t=1", 1], [ref!.toUpperCase(), 1], [`${ref}0`, 1], [0, 1], [[ref], 1], [ref, "1"], [ref, 0], [ref, null]] as const) {
        assert.deepEqual(await linked(bad_ref, id), { ok: false, message: "the request has a missing or bad field" }, JSON.stringify([bad_ref, id]));
    }
    assert.deepEqual(await linked(ref, 999), { ok: false, message: "no such message" });
});

test("a scan or ref that fails is not reported as a missing link", async () => {
    let fails = false;
    const parse = (html: string) => {
        if (fails) throw new Error("no parser");
        return parse_html(html);
    };
    const full = html_message(OFFER);
    const { shown, linked, deps } = reads_of(full, { parse });
    const { ref } = (await shown()).links![0]!;
    await silencing_warnings(async () => {
        fails = true;
        assert.deepEqual(await linked(ref), UNREADABLE);
        fails = false;
        full.parts = html_message(OFFER + "<b>".repeat(40_001)).parts;
        assert.deepEqual(await linked(ref), UNREADABLE);
        full.parts = html_message(OFFER).parts;
        deps.refs.link_ref_of = async () => Promise.reject(new Error("no session storage"));
        assert.deepEqual(await linked(ref), UNREADABLE);
    });
});

test("an encrypted or partly downloaded message gives no linked document", async () => {
    const encrypted = reads_of({ ...html_message(OFFER), decryptionStatus: "skipped" });
    assert.deepEqual(await encrypted.linked("0".repeat(32)), { ok: false, message: "the message is encrypted, so its body never leaves Thunderbird" });
    const partial = reads_of(html_message(OFFER), { header: { headersOnly: true } });
    assert.deepEqual(await partial.linked("0".repeat(32)), { ok: false, message: "only the headers of the message are downloaded, so its links cannot be read" });
});

test("a linked document needs all four settings, before the scan and after it", async () => {
    assert.equal(SETTING_DEFAULTS.bridge_allow_link_downloads, false);
    for (const name of ["bridge", "bridge_share_headers", "bridge_share_bodies", "bridge_allow_link_downloads"] as const) {
        const settings: Partial<ShareSettings> = {};
        let scans = 0;
        let turn_off_in_scan = false;
        const parse = (html: string) => {
            scans++;
            if (turn_off_in_scan) settings[name] = false;
            return parse_html(html);
        };
        const { shown, linked } = reads_of(html_message(OFFER), { settings, parse });
        const { ref } = (await shown()).links![0]!;
        const refusal = { ok: false, message: name === "bridge" ? "the bridge is off, set bridge to true" : "link downloads are off, set bridge_share_headers, bridge_share_bodies and bridge_allow_link_downloads to true" };
        turn_off_in_scan = true;
        assert.deepEqual(await linked(ref), refusal, `${name} turned off during the scan`);
        assert.equal(scans, 2);
        assert.deepEqual(await linked(ref), refusal, `${name} off`);
        assert.equal(scans, 2, "a refused request scans nothing");
        settings[name] = true;
        turn_off_in_scan = false;
        assert.equal((await linked(ref)).ok, true);
    }
});
