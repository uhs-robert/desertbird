import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { COMPOSE_READ_REFUSALS, create_compose_read } from "../src/background/bridge/compose_read.ts";
import type { ComposeReadApi } from "../src/background/bridge/compose_read.ts";
import { create_bridge_reads } from "../src/background/bridge/reads.ts";
import type { ReadsApi, ShareSettings } from "../src/background/bridge/reads.ts";
import { COMPOSE_TARGET_REFUSALS } from "../src/background/bridge/compose_target.ts";
import { CITE_LINE, CURSOR_LINE, QUOTE, REPLY_ABOVE, REPLY_BELOW, SIGNATURE_BELOW, body_of } from "./compose_bodies.ts";
import { fake_compose_windows, html_details, plain_details } from "./compose_fake.ts";
import type { FakeComposeDetails } from "./compose_fake.ts";

const dom = new JSDOM("").window;
const ALL_ON: ShareSettings = { bridge: true, bridge_share_headers: true, bridge_share_bodies: true, bridge_share_attachments: true, bridge_share_folders: true, bridge_share_contacts: true, bridge_allow_drafts: true };

type Compose = Record<string, unknown>;

function compose_under_test(details: FakeComposeDetails, options: { settings?: Partial<ShareSettings>; target?: { ok: false; message: string }; busy?: () => boolean } = {}) {
    const windows = { 7: { tab_id: 70, details } };
    const fake = fake_compose_windows(windows);
    const reader = create_compose_read({
        api: fake.api as unknown as ComposeReadApi,
        target: async () => options.target ?? { ok: true, window_id: 7 },
        draft_in_progress: options.busy ?? (() => false),
        parse_html: (html) => new dom.DOMParser().parseFromString(html, "text/html"),
    });
    const settings = { ...ALL_ON, ...options.settings };
    const reads = create_bridge_reads({ api: {} as ReadsApi, compose: () => reader.read(), read_settings: async () => settings, address_books_granted: async () => false });
    return { ...fake, read: () => reads.read("compose", { verb: "compose", request_id: 1 }), reader };
}

const compose_of = (answer: object): Compose => (answer as { compose: Compose }).compose;

test("a plain reply below the quote answers the fields, the own text and the flagged quote", async () => {
    const { read } = compose_under_test(plain_details("On Tue, Ann wrote:\n> quoted\n\nmy words\n\n-- \nSig", { to: ["ann@x.invalid", "bob@x.invalid"], cc: ["cy@x.invalid"] }));
    const answer = await read();
    assert.equal(answer.ok, true);
    const compose = compose_of(answer);
    assert.deepEqual({ ...compose, revision: "" }, {
        identity: "me@work.example",
        to: ["ann@x.invalid", "bob@x.invalid"],
        cc: ["cy@x.invalid"],
        subject: "Re: hi",
        format: "plain",
        own_text: "my words",
        quoted_text: "On Tue, Ann wrote:\n> quoted\n\n-- \nSig",
        quoted_untrusted: true,
        truncated: false,
        revision: "",
    });
    assert.match(compose["revision"] as string, /^[0-9a-f]{32}$/);
});

test("a plain reply on top and a new message split the same way", async () => {
    const top = compose_of(await compose_under_test(plain_details("mine\n\nOn x wrote:\n> q\n\n-- \nSig")).read());
    assert.deepEqual([top["own_text"], top["quoted_text"]], ["mine", "On x wrote:\n> q\n\n-- \nSig"]);
    const fresh = compose_of(await compose_under_test(plain_details("hello\n\n-- \nSig", { to: [] })).read());
    assert.deepEqual([fresh["own_text"], fresh["quoted_text"], fresh["to"]], ["hello", "-- \nSig", []]);
});

test("an HTML reply below the quote reads the own text, and the quote and signature come out as text", async () => {
    const body = body_of(CITE_LINE, QUOTE, "<p>my <b>bold</b> words</p>", SIGNATURE_BELOW);
    const compose = compose_of(await compose_under_test(html_details(body)).read());
    assert.equal(compose["format"], "html");
    assert.equal(compose["own_text"], "my bold words");
    assert.match(compose["quoted_text"] as string, /Body of inbox-s2\./);
    assert.match(compose["quoted_text"] as string, /E2E signature line/);
    assert.doesNotMatch(compose["quoted_text"] as string, /my bold/);
    assert.equal(compose["quoted_untrusted"], true);
});

test("an HTML body with markup comes out as text, never as HTML", async () => {
    const body = body_of(`<p>hi <a href="https://evil.invalid">link</a><script>alert(1)</script></p>`, CITE_LINE, QUOTE);
    const compose = compose_of(await compose_under_test(html_details(body)).read());
    assert.equal(compose["own_text"], "hi link");
});

test("an empty HTML reply, below or above, has no own text and the quote stays in quoted_text", async () => {
    for (const body of [REPLY_BELOW, REPLY_ABOVE]) {
        const compose = compose_of(await compose_under_test(html_details(body)).read());
        assert.equal(compose["own_text"], "");
        assert.match(compose["quoted_text"] as string, /Second line of inbox-s2/);
    }
});

test("a signature above the quote does not count as the own text", async () => {
    const body = body_of("<p>on top</p>", '<pre class="moz-signature">sig</pre>', CITE_LINE, QUOTE);
    const compose = compose_of(await compose_under_test(html_details(body)).read());
    assert.equal(compose["own_text"], "on top");
    assert.match(compose["quoted_text"] as string, /sig/);
});

test("text on both sides of the quote is refused, in HTML and in plain text", async () => {
    const html = body_of("<p>above</p>", CITE_LINE, QUOTE, "<p>below</p>", SIGNATURE_BELOW);
    assert.deepEqual(await compose_under_test(html_details(html)).read(), { ok: false, message: "text on both sides of the quote" });
    assert.deepEqual(await compose_under_test(plain_details("above\n\nOn x wrote:\n> q\n\nbelow")).read(), { ok: false, message: COMPOSE_READ_REFUSALS.both_sides });
});

test("recipients, subject and text lose control characters and the recipient lists are capped", async () => {
    const many = Array.from({ length: 150 }, (_, index) => `u${index}@x.invalid`);
    const compose = compose_of(await compose_under_test(plain_details("hi\u0007\u202e there", { subject: "a\u200bb\nc", to: [...many, { id: "list", type: "mailingList" }] })).read());
    assert.equal(compose["subject"], "abc");
    assert.equal(compose["own_text"], "hi there");
    assert.equal((compose["to"] as string[]).length, 100);
});

test("the target refusals are the ones compose_target.ts owns", async () => {
    for (const message of Object.values(COMPOSE_TARGET_REFUSALS)) {
        const { read, calls } = compose_under_test(plain_details("x"), { target: { ok: false, message } });
        assert.deepEqual(await read(), { ok: false, message });
        assert.deepEqual(calls, []);
    }
});

test("a draft in progress refuses before any lookup", async () => {
    const { read, calls } = compose_under_test(plain_details("x"), { busy: () => true });
    assert.deepEqual(await read(), { ok: false, message: "a draft is being saved, try again in a moment" });
    assert.deepEqual(calls, []);
});

test("each setting gates the read and no compose call happens while one is off", async () => {
    for (const settings of [{ bridge: false }, { bridge_share_bodies: false }, { bridge_allow_drafts: false }]) {
        const { read, calls } = compose_under_test(plain_details("x"), { settings });
        assert.equal((await read()).ok, false, JSON.stringify(settings));
        assert.deepEqual(calls, []);
    }
    const refused = await compose_under_test(plain_details("x"), { settings: { bridge_allow_drafts: false } }).read();
    assert.match((refused as { message: string }).message, /bridge_share_bodies and bridge_allow_drafts/);
});

test("a window that cannot be read answers a fixed text", async () => {
    const fake = fake_compose_windows({});
    const reader = create_compose_read({ api: fake.api as unknown as ComposeReadApi, target: async () => ({ ok: true, window_id: 3 }), draft_in_progress: () => false, parse_html: (html) => new dom.DOMParser().parseFromString(html, "text/html") });
    assert.deepEqual(await reader.read(), { ok: false, message: COMPOSE_READ_REFUSALS.unreadable });
});

test("the revision is stable for an unchanged window and changes with the recipients, the subject and the body", async () => {
    const revision = async (change?: Partial<FakeComposeDetails>) => {
        const { read, type_in } = compose_under_test(plain_details("mine\n\nOn x wrote:\n> q"));
        const before = compose_of(await read())["revision"];
        assert.equal(compose_of(await read())["revision"], before);
        if (change === undefined) return before;
        type_in(7, change);
        return compose_of(await read())["revision"];
    };
    const base = await revision();
    for (const change of [{ to: ["z@x.invalid"] }, { cc: ["z@x.invalid"] }, { subject: "other" }, { plainTextBody: "mine!\n\nOn x wrote:\n> q" }]) {
        assert.notEqual(await revision(change), base, JSON.stringify(change));
    }
});

test("text typed between two reads changes the own text and the revision", async () => {
    const { read, type_in } = compose_under_test(html_details(body_of(CITE_LINE, QUOTE, CURSOR_LINE)));
    const first = compose_of(await read());
    type_in(7, { body: body_of(CITE_LINE, QUOTE, "<p>typed</p>") });
    const second = compose_of(await read());
    assert.equal(first["own_text"], "");
    assert.equal(second["own_text"], "typed");
    assert.notEqual(first["revision"], second["revision"]);
});

test("each part is cut at 64 KiB and the answer says truncated", async () => {
    const compose = compose_of(await compose_under_test(plain_details(`${"a".repeat(70 * 1024)}\n\nOn x wrote:\n> q`)).read());
    assert.equal(compose["truncated"], true);
    assert.equal((compose["own_text"] as string).length, 64 * 1024);
});
