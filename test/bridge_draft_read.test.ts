import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { DRAFT_BLOCKERS, DRAFT_READ_REFUSALS, create_draft_read, revision_of_raw } from "../src/background/bridge/draft_read.ts";
import type { DraftReadApi, DraftReadSettings } from "../src/background/bridge/draft_read.ts";
import { NO_SUCH_MESSAGE } from "../src/background/bridge/reads.ts";
import type { FullPart } from "../src/background/bridge/reads.ts";
import { SETTING_DEFAULTS } from "../src/background/config/settings.ts";

const ID = 42;
const HEADERS = {
    "message-id": ["<v1@example.org>"],
    from: ["Robin Example <me@example.org>"],
    to: ["Dana <dana@example.org>, lee@example.org"],
    cc: ["sam@example.org"],
    bcc: ["audit@example.org"],
    "reply-to": ["team@example.org"],
    subject: ["Re: Meeting today"],
    "x-identity-key": ["id1"],
};
const RAW = "From: me@example.org\r\nTo: dana@example.org\r\nSubject: Meeting today\r\n\r\nSee you at noon.\r\n";

interface Draft {
    headers?: Record<string, string[] | undefined>;
    parts?: FullPart[];
    raw?: string;
    folder?: { specialUse?: string[]; isVirtual?: boolean; isUnified?: boolean };
    attachments?: { name?: string; size?: number }[];
    settings?: Partial<DraftReadSettings>;
    on_full?: () => void;
    /** The ids that a search of the first Drafts folder finds, one to a page. */
    found?: number[];
    /** The answer of each raw read in turn, the last one after that. */
    raws?: string[];
    html?: string[];
}

// Enough of Thunderbird's address parser for these headers: no quoted commas.
const parse = async (text: string) =>
    text.split(",").map((entry) => {
        const [, name, email] = /^\s*(.*?)\s*<([^>]*)>\s*$/.exec(entry) ?? [];
        return email === undefined ? { email: entry.trim() } : { name: name!.replace(/^"|"$/g, ""), email };
    });

function read_under_test(draft: Draft = {}) {
    const calls: string[] = [];
    const settings: DraftReadSettings = { bridge: true, bridge_allow_send: true, bridge_share_headers: true, bridge_share_bodies: true, ...draft.settings };
    const headers = Object.fromEntries(Object.entries({ ...HEADERS, ...draft.headers }).filter(([, value]) => value !== undefined)) as Record<string, string[]>;
    const header = (id: number) => ({ id, folder: draft.folder ?? { specialUse: ["drafts"] } });
    const page = ([first, ...rest]: number[]) => ({ id: rest.length > 0 ? JSON.stringify(rest) : null, messages: first === undefined ? [] : [header(first) as never] });
    const api: DraftReadApi = {
        folders: { query: async () => [{ id: "drafts-1" }, { id: "drafts-2" }, { id: "unified", isUnified: true }] },
        messages: {
            get: async (id) => {
                calls.push("get");
                if (id !== ID && !draft.found?.includes(id)) throw new Error("Message not found");
                return header(id);
            },
            getFull: async () => {
                calls.push("getFull");
                draft.on_full?.();
                return { contentType: "message/rfc822", headers, parts: draft.parts ?? [{ contentType: "text/plain", body: "See you at noon." }] };
            },
            getRaw: async () => (calls.push("getRaw"), ((draft.raws?.length ?? 0) > 1 ? draft.raws!.shift() : draft.raws?.[0]) ?? draft.raw ?? RAW),
            listAttachments: async () => (calls.push("listAttachments"), draft.attachments ?? [{ name: "agenda.pdf", size: 49152 }]),
            query: async (query) => {
                calls.push(`query ${JSON.stringify(query)}`);
                return page(query.folderId === "drafts-1" ? (draft.found ?? []) : []);
            },
            continueList: async (list_id) => page(JSON.parse(list_id) as number[]),
        },
        messengerUtilities: { convertToPlainText: async (html) => (draft.html?.push(html), new JSDOM(html).window.document.body.textContent ?? ""), parseMailboxString: parse },
        identities: { list: async () => [{ id: "id1", email: "me@example.org" }] },
    };
    const reader = create_draft_read({ api, read_settings: async () => settings, parse_html: (html) => new (new JSDOM("").window.DOMParser)().parseFromString(html, "text/html") });
    const show = async () => (await reader.show({ verb: "draft_show", request_id: 1, id: ID })) as { ok: boolean; draft: Record<string, unknown>; message?: string };
    return { reader, show, calls, settings };
}

test("sending is off by default", () => {
    assert.equal(SETTING_DEFAULTS.bridge_allow_send, false);
});

test("the read gives every recipient, Bcc and Reply-To among them, the subject, the attachments and the body", async () => {
    const { show } = read_under_test();
    assert.deepEqual(await show(), {
        ok: true,
        draft: {
            id: ID,
            revision: await revision_of_raw(RAW),
            from: "Robin Example <me@example.org>",
            to: ["Dana <dana@example.org>", "lee@example.org"],
            cc: ["sam@example.org"],
            bcc: ["audit@example.org"],
            reply_to: ["team@example.org"],
            subject: "Re: Meeting today",
            attachments: [{ name: "agenda.pdf", size: 49152 }],
            body: "See you at noon.",
            truncated: false,
            untrusted: true,
        },
    });
});

test("control and format characters leave every shown string, and a name that looks like an address is quoted", async () => {
    const { show } = read_under_test({ headers: { to: ["boss@example.org\u202e <eve@example.org>"], subject: ["Hi\u200b\u0007"] } });
    const { draft } = await show();
    assert.deepEqual([draft["to"], draft["subject"]], [['"boss@example.org" <eve@example.org>'], "Hi"]);
});

test("the revision is 32 hex characters and stays through a change of flags or tags", async () => {
    const stored = (status: string, keys: string) => `X-Mozilla-Status: ${status}\r\nX-Mozilla-Status2: 00000000\r\nX-Mozilla-Keys: ${keys}\r\n  more_keys\r\n${RAW}`;
    const revision = await revision_of_raw(stored("0000", "      "));
    assert.match(revision, /^[0-9a-f]{32}$/);
    assert.equal(await revision_of_raw(stored("0005", "$label1")), revision);
    assert.equal(await revision_of_raw(RAW), revision);
});

test("the revision changes with the sender, any recipient, the body or an attachment", async () => {
    const changes = [
        RAW.replace("me@", "other@"),
        RAW.replace("dana@", "dan@"),
        `Cc: x@example.org\r\n${RAW}`,
        `Bcc: x@example.org\r\n${RAW}`,
        `Reply-To: x@example.org\r\n${RAW}`,
        RAW.replace("noon", "one"),
        `${RAW}--part\r\nContent-Disposition: attachment\r\n\r\nQUJD\r\n`,
        // Only a header line is local state; the same text in the body is part of the message.
        `${RAW}X-Mozilla-Keys: in the body\r\n`,
        RAW.replace("noon.", "noon\u00e9."),
    ];
    const revisions = await Promise.all([RAW, ...changes].map(revision_of_raw));
    assert.equal(new Set(revisions).size, revisions.length);
});

test("each setting is needed, and a refused read touches no message", async () => {
    for (const name of ["bridge", "bridge_allow_send", "bridge_share_headers", "bridge_share_bodies"] as const) {
        const { show, calls } = read_under_test({ settings: { [name]: false } });
        assert.deepEqual(await show(), name === "bridge" ? DRAFT_READ_REFUSALS.bridge_off : DRAFT_READ_REFUSALS.sharing_off, name);
        assert.deepEqual(calls, []);
    }
});

test("a setting turned off during the read wins", async () => {
    const test_read = read_under_test({ on_full: () => (test_read.settings.bridge_share_bodies = false) });
    assert.deepEqual(await test_read.show(), DRAFT_READ_REFUSALS.sharing_off);
});

test("a bad request and an unknown message get fixed refusals", async () => {
    const { reader } = read_under_test();
    for (const request of [{}, { id: "42" }, { id: 1.5 }, { id: ID, extra: 1 }]) assert.deepEqual(await reader.show(request), DRAFT_READ_REFUSALS.bad_request);
    assert.deepEqual(await reader.show({ id: 7 }), NO_SUCH_MESSAGE);
});

test("a draft is blocked when its text is cut, since nobody can have read all of it, and not at the limit itself", async () => {
    const body_of = (length: number) => [{ contentType: "text/plain", body: "x".repeat(length) }];
    const at_limit = (await read_under_test({ parts: body_of(256 * 1024) }).show()).draft;
    assert.deepEqual([at_limit["truncated"], at_limit["blocker"]], [false, undefined]);
    const over = (await read_under_test({ parts: body_of(256 * 1024 + 1) }).show()).draft;
    assert.deepEqual([over["truncated"], over["blocker"]], [true, DRAFT_BLOCKERS.body_too_long]);
});

const withheld = (draft: Record<string, unknown>) => [draft["from"], draft["to"], draft["bcc"], draft["subject"], draft["attachments"], draft["body"]];
const NOTHING = ["", [], [], "", [], ""];

test("a message outside a Drafts folder gives its blocker and none of its content", async () => {
    for (const folder of [{ specialUse: ["inbox"] }, {}, { specialUse: ["drafts"], isVirtual: true }]) {
        const { show, calls } = read_under_test({ folder });
        const { draft } = await show();
        assert.equal(draft["blocker"], DRAFT_BLOCKERS.not_a_draft);
        assert.deepEqual(withheld(draft), NOTHING);
        assert.ok(!calls.includes("listAttachments"));
    }
});

test("an encrypted draft gives its blocker and none of its content, and its attachments are never listed", async () => {
    for (const parts of [[{ contentType: "multipart/encrypted" }], [{ contentType: "application/pkcs7-mime" }], [{ contentType: "text/plain", body: "-----BEGIN PGP MESSAGE-----" }]]) {
        const { show, calls } = read_under_test({ parts });
        const { draft } = await show();
        assert.equal(draft["blocker"], DRAFT_BLOCKERS.encrypted);
        assert.deepEqual(withheld(draft), NOTHING);
        assert.ok(!calls.includes("listAttachments"));
    }
});

test("a signed draft gives its blocker, and a signed mail attached to a draft does not", async () => {
    const signed = [[{ contentType: "multipart/signed" }], [{ contentType: "text/plain", body: "-----BEGIN PGP SIGNED MESSAGE-----\nhi" }]];
    for (const parts of signed) assert.equal((await read_under_test({ parts }).show()).draft["blocker"], DRAFT_BLOCKERS.signed);
    const attached = [{ contentType: "multipart/mixed", parts: [{ contentType: "text/plain", body: "see below" }, { contentType: "message/rfc822", parts: [{ contentType: "multipart/signed" }] }] }];
    assert.equal((await read_under_test({ parts: attached }).show()).draft["blocker"], undefined);
});

const many = (count: number) => Array.from({ length: count }, (_, index) => `p${index}@example.org`).join(", ");
const NO_RECIPIENTS = { to: undefined, cc: undefined, bcc: undefined };

const BLOCKED: [string, Draft, string | undefined][] = [
    ["no recipient", { headers: NO_RECIPIENTS }, DRAFT_BLOCKERS.no_recipient],
    ["only a Bcc", { headers: { to: undefined, cc: undefined } }, undefined],
    ["a mailing list", { headers: { to: ["Team <Team>"] } }, DRAFT_BLOCKERS.bad_recipient],
    ["a domain with no dot", { headers: { bcc: ["root@localhost"] } }, DRAFT_BLOCKERS.bad_recipient],
    ["a bad Reply-To", { headers: { "reply-to": ["Team <Team>"] } }, DRAFT_BLOCKERS.bad_recipient],
    ["a newsgroup", { headers: { newsgroups: ["example.test"] } }, DRAFT_BLOCKERS.newsgroup],
    ["20 recipients", { headers: { ...NO_RECIPIENTS, to: [many(20)] } }, undefined],
    ["21 recipients", { headers: { ...NO_RECIPIENTS, to: [many(20)], bcc: ["x@example.org"] } }, DRAFT_BLOCKERS.too_many_recipients],
    ["10 attachments", { attachments: Array.from({ length: 10 }, () => ({})) }, undefined],
    ["11 attachments", { attachments: Array.from({ length: 11 }, () => ({})) }, DRAFT_BLOCKERS.too_many_attachments],
    ["no subject", { headers: { subject: [" "] } }, DRAFT_BLOCKERS.no_subject],
    ["a sender of no identity", { headers: { from: ["who@example.net"], "x-identity-key": undefined } }, DRAFT_BLOCKERS.no_identity],
    ["another address on a known identity", { headers: { from: ["alias@example.net"] } }, undefined],
    ["two senders", { headers: { from: ["me@example.org, who@example.net"] } }, DRAFT_BLOCKERS.no_identity],
];
for (const [name, draft, blocker] of BLOCKED) {
    test(`a draft with ${name} ${blocker === undefined ? "has no blocker" : "is blocked"}`, async () => {
        assert.equal((await read_under_test(draft).show()).draft["blocker"], blocker);
    });
}

test("the version of a saved draft comes from its id, or from the one draft that has its Message-ID", async () => {
    const version = { id: ID, revision: await revision_of_raw(RAW) };
    assert.deepEqual(await read_under_test().reader.version_of({ id: ID }), version);
    assert.deepEqual(await read_under_test({ found: [ID] }).reader.version_of({ message_id: "v1@example.org" }), version);
    for (const found of [[], [ID, 43]]) assert.equal(await read_under_test({ found }).reader.version_of({ message_id: "v1@example.org" }), undefined);
});

test("the lookup searches each real Drafts folder and no other, and reads every page", async () => {
    const { reader, calls } = read_under_test({ found: [ID, 43] });
    assert.equal(await reader.version_of({ message_id: "v1@example.org" }), undefined, "the second page is read");
    assert.deepEqual(
        calls.filter((call) => call.startsWith("query")),
        ["drafts-1", "drafts-2"].map((folderId) => `query ${JSON.stringify({ folderId, headerMessageId: "v1@example.org", autoPaginationTimeout: 0 })}`),
    );
});

test("an HTML draft shows where each link leads and where each picture is, also beside a plain part", async () => {
    const html = [
        '<p><a href="https://wrong.example/pay">Invoice</a> <a href="https://same.example/">https://same.example</a> <a href="mailto:a@example.org">a@example.org</a></p>',
        '<a href="https://shop.example/"><img src="https://pix.example/t.gif" alt="logo"></a>',
        '<img src="data:image/png;base64,AAAA"><img src="mailbox:///home/u/Drafts?number=1">',
    ].join("");
    const parts = [{ contentType: "multipart/alternative", parts: [{ contentType: "text/plain", body: "only this" }, { contentType: "text/html", body: html }] }];
    const { draft } = await read_under_test({ parts }).show();
    assert.equal(draft["body"], 'Invoice <https://wrong.example/pay> https://same.example a@example.org[picture "logo": https://pix.example/t.gif] <https://shop.example/>[picture: embedded][picture: embedded]');
});

test("an HTML draft too costly to parse is refused, never shown in part", async () => {
    const parts = [{ contentType: "text/html", body: "<b>".repeat(40_001) }];
    assert.deepEqual(await read_under_test({ parts }).show(), DRAFT_READ_REFUSALS.unreadable);
});

test("a message that changes during the read is read again, and the revision is that of what was read", async () => {
    const later = RAW.replace("noon", "one");
    const { show, calls } = read_under_test({ raws: [RAW, later] });
    assert.equal((await show()).draft["revision"], await revision_of_raw(later));
    assert.equal(calls.filter((call) => call === "getFull").length, 2);
});

test("a message that changes during both reads is refused", async () => {
    const { show, calls } = read_under_test({ raws: ["a", "b", "c", "d"] });
    assert.deepEqual(await show(), DRAFT_READ_REFUSALS.changed);
    assert.equal(calls.filter((call) => call === "getFull").length, 2);
});

test("an attached file or message with a signed block does not make the draft signed", async () => {
    const block = "-----BEGIN PGP SIGNED MESSAGE-----\nhi";
    const attached = [
        { contentType: "text/plain", name: "signed.txt", body: block },
        { contentType: "message/rfc822", parts: [{ contentType: "text/plain", body: block }] },
    ];
    const parts = [{ contentType: "multipart/mixed", parts: [{ contentType: "text/plain", body: "see below" }, ...attached] }];
    assert.equal((await read_under_test({ parts }).show()).draft["blocker"], undefined);
});

test("what a frame would cut or clean away blocks the draft", async () => {
    const blocker_of = async (headers: Draft["headers"]) => (await read_under_test({ headers: headers! }).show()).draft;
    assert.deepEqual([(await blocker_of({ subject: ["x".repeat(512)] }))["blocker"], (await blocker_of({ subject: ["\u200b \u0007"] }))["blocker"]], [undefined, DRAFT_BLOCKERS.no_subject]);
    const long = await blocker_of({ subject: ["x".repeat(513)] });
    assert.deepEqual([long["truncated"], long["blocker"]], [true, DRAFT_BLOCKERS.subject_too_long]);
    assert.equal((await blocker_of({ "reply-to": [many(100)] }))["blocker"], undefined);
    const replies = await blocker_of({ "reply-to": [many(101)] });
    assert.deepEqual([replies["truncated"], replies["blocker"]], [true, DRAFT_BLOCKERS.too_many_reply_to]);
});

const html_body = async (html: string): Promise<string> => (await read_under_test({ parts: [{ contentType: "text/html", body: html }] }).show()).draft["body"] as string;

test("srcset and picture sources are shown, and a picture with no web address shows no path", async () => {
    const cases: [string, string][] = [
        ['<img src="cid:a@b" srcset="https://a.example/1.png 1x, https://a.example/2.png 2x">', "[picture: https://a.example/1.png https://a.example/2.png]"],
        ['<picture><source srcset="https://s.example/w.png"><img src="data:image/png;base64,AA"></picture>', "[picture: https://s.example/w.png]"],
        ['<img src="file:///home/someone/secret.png">', "[picture: file address]"],
        ['<img src="/home/someone/secret.png">', "[picture: relative address]"],
        ['<img src="//cdn.example/x.png">', "[picture: //cdn.example/x.png]"],
    ];
    for (const [html, shown] of cases) assert.equal(await html_body(html), shown, html);
});

test("a link that holds an element shows its target, whatever its text says", async () => {
    const body = await html_body('<a href="https://wrong.example/"><style>https://wrong.example/</style><img src="https://p.example/i.png"></a>');
    assert.ok(body.endsWith("[picture: https://p.example/i.png] <https://wrong.example/>"), body);
});

test("a link ends at its end tag, the next link or its table cell, through formatting tags", async () => {
    assert.equal(await html_body('<p><a href="https://one.example/"><b>one</b></a> and <a href="https://two.example/">two<a href="https://three.example/">three</p>'), "one <https://one.example/> and two <https://two.example/>three <https://three.example/>");
    assert.equal(await html_body('<table><tbody><tr><td><a href="https://cell.example/">in</td><td>out</td></tr></tbody></table>'), "in <https://cell.example/>out");
});

test("formatting tags left open are never copied into later paragraphs, so hostile HTML stays small and quick", async () => {
    const hostile = Array.from({ length: 800 }, (_, index) => `<font a=${index}>`).join("") + "<p>x</p>".repeat(800);
    const given: string[] = [];
    const started = performance.now();
    await read_under_test({ parts: [{ contentType: "text/html", body: hostile }], html: given }).show();
    assert.ok(performance.now() - started < 5_000);
    assert.ok(given[0]!.length < 2 * hostile.length, `${given[0]!.length}`);
});

test("the review tells what the draft asks of Thunderbird and which identity sends it", async () => {
    const options_with = async (info: string | undefined) => (await read_under_test({ headers: { "x-mozilla-draft-info": info === undefined ? undefined : [info] } }).reader.review(ID))!.options;
    assert.deepEqual(await options_with("internal/draft; vcard=1; receipt=2; DSN=1; uuencode=0; attachmentreminder=1; deliveryformat=4"), { return_receipt: true, delivery_status: true, vcard: true, attachment_reminder: true });
    const none = { return_receipt: false, delivery_status: false, vcard: false, attachment_reminder: false };
    assert.deepEqual(await options_with("internal/draft; vcard=0; receipt=0; DSN=0; uuencode=0; attachmentreminder=0; deliveryformat=1"), none);
    assert.deepEqual(await options_with(undefined), none);
    const identity_with = async (headers: Draft["headers"]) => (await read_under_test({ headers: headers! }).reader.review(ID))!.identity_id;
    assert.equal(await identity_with({}), "id1");
    assert.equal(await identity_with({ "x-identity-key": undefined, from: ["ME@example.org"] }), "id1");
    assert.equal(await identity_with({ "x-identity-key": ["id9"], from: ["eve@example.org"] }), undefined);
});
