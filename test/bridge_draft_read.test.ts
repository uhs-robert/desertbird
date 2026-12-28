import assert from "node:assert/strict";
import { test } from "node:test";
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
    found?: number[];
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
    const api: DraftReadApi = {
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
            getRaw: async () => draft.raw ?? RAW,
            listAttachments: async () => (calls.push("listAttachments"), draft.attachments ?? [{ name: "agenda.pdf", size: 49152 }]),
            query: async () => ({ messages: (draft.found ?? []).map(header) }),
        },
        messengerUtilities: { convertToPlainText: async (html) => html.replace(/<[^>]*>/g, ""), parseMailboxString: parse },
        identities: { list: async () => [{ id: "id1", email: "me@example.org" }] },
    };
    const reader = create_draft_read({ api, read_settings: async () => settings });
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
    const at_limit = (await read_under_test({ parts: body_of(64 * 1024) }).show()).draft;
    assert.deepEqual([at_limit["truncated"], at_limit["blocker"]], [false, undefined]);
    const over = (await read_under_test({ parts: body_of(64 * 1024 + 1) }).show()).draft;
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
    assert.equal(await read_under_test({ found: [ID], folder: { specialUse: ["sent"] } }).reader.version_of({ message_id: "v1@example.org" }), undefined);
});
