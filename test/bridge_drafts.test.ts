import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { DRAFT_REFUSALS, SAVE_TIMEOUT_MS, VERSION_TIMEOUT_MS, create_bridge_drafts } from "../src/background/bridge/drafts.ts";
import type { DraftSettings, DraftVersion, DraftsApi, SavedDraft } from "../src/background/bridge/drafts.ts";
import { create_compose_markdown } from "../src/background/compose_markdown.ts";
import type { MarkdownGlobals } from "../src/background/compose_markdown.ts";
import { SETTING_DEFAULTS } from "../src/background/config/settings.ts";
import type { DraftSaveResult, DraftwinApi } from "../src/shared/protocol.ts";
import { CITE_LINE, CURSOR_LINE, QUOTE, REPLY_ABOVE, SIGNATURE_ABOVE, body_of } from "./compose_bodies.ts";
import { fake_timers } from "./hud_fakes.ts";

// The compose insert parses the HTML body with the page's `DOMParser`.
(globalThis as { DOMParser?: unknown }).DOMParser = new JSDOM("").window.DOMParser;

// The vendored release files run in a DOM window as the manifest runs them in the background page.
function markdown_under_test() {
    const { window } = new JSDOM("", { runScripts: "outside-only" });
    for (const file of ["vendor/turndown/turndown.js", "vendor/marked/marked.umd.js"]) window.eval(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
    return create_compose_markdown(window as unknown as MarkdownGlobals);
}

const SIGNATURE_HTML = '<html><head></head><body><br><div class="moz-signature">-- <br>Sig</div></body></html>';
const REPLY_HTML = '<html><head></head><body><div class="moz-cite-prefix">On x wrote:</div><blockquote type="cite"><p>quoted</p></blockquote><div class="moz-signature">-- <br>Sig</div></body></html>';
const REPLY_PLAIN = "\n\nOn x wrote:\n> quoted\n\n-- \nSig";
const NEW_PLAIN = "\n\n-- \nSig";

const WORK = { id: "id1", email: "me@work.example" };
const HOME = { id: "id2", email: "me@home.example" };
const ORIGINAL = { id: 42, recipients: ["me@home.example"], folder: { accountId: "a2" } };

type Call = [string, ...unknown[]];
type Recipients = Record<"to" | "cc" | "bcc", (string | { type: string; id?: string; nodeId?: string })[]>;

/** A step of the hidden window that a test holds back. */
type Held = Promise<void>;
/** The `draftwin` Experiment. Absent, every draft goes through the visible window. */
interface HiddenWindow {
    /** The answer of each open in turn, `ok` after the last. `unsupported` is a Thunderbird that cannot do it. */
    opens?: ("ok" | "unsupported" | "rejects")[];
    /** The answer of each save in turn, `saved` after the last. `hangs` never settles. */
    saves?: (DraftSaveResult | "rejects" | "hangs")[];
    /** Holds the open, or the insert of the body, until it settles. */
    open_held?: Held;
    body_held?: Held;
}

function drafts_under_test(options: { settings?: Partial<DraftSettings>; save_fails?: boolean; begin_fails?: boolean; tab?: { id?: number; windowId?: number }; remove_fails?: boolean; identities_fail?: boolean; hung_saves?: number; hung_second_save?: boolean; html?: boolean; reply_html?: string; plain_tail?: string; details_fail?: "get" | "set"; focused?: { id?: number; focused?: boolean }; auto?: Partial<Recipients>; reply_recipients?: Partial<Recipients>; on_save?: (recipients: Recipients, save: number) => void; saved_read_fails?: boolean; hidden?: HiddenWindow; saved_version?: (saved: SavedDraft) => Promise<DraftVersion | undefined> } = {}) {
    const calls: Call[] = [];
    // Apart from `calls`, which tests read as the list of window and compose calls.
    const version_lookups: SavedDraft[] = [];
    const timers = fake_timers();
    let hung_saves = options.hung_saves ?? 0;
    // What the address fields of the open window hold, as a read gives it: an identity's own Cc and Bcc from the start, and whatever `on_save` turns into a recipient.
    const recipients: Recipients = { to: [], cc: [], bcc: [], ...options.auto };
    const set_recipients = (change: Partial<Recipients>) => {
        for (const field of ["to", "cc", "bcc"] as const) if (change[field] !== undefined) recipients[field] = [...change[field]];
    };
    let saves = 0;
    const settings: DraftSettings = { bridge: true, bridge_allow_drafts: true, ...options.settings };
    const api = {
        accounts: { getDefault: async () => (calls.push(["accounts.getDefault"]), { id: "a1" }) },
        identities: { list: async (account_id?: string) => (calls.push(["identities.list", account_id]), options.identities_fail ? Promise.reject(new Error("me@work.example")) : account_id === "a1" ? [WORK] : account_id === "a2" ? [HOME] : [WORK, HOME]) },
        messages: { get: async (id: number) => (calls.push(["messages.get", id]), id === ORIGINAL.id ? ORIGINAL : null) },
        compose: {
            beginNew: async (...args: unknown[]) => {
                calls.push(["compose.beginNew", ...args]);
                if (options.begin_fails) throw new Error("beginNew failed: me@work.example");
                set_recipients(args[1] as Partial<Recipients>);
                return options.tab ?? { id: 70, windowId: 9 };
            },
            beginReply: async (...args: unknown[]) => {
                calls.push(["compose.beginReply", ...args]);
                set_recipients(options.reply_recipients ?? { to: ["Sender <sender@example.org>"] });
                set_recipients(args[2] as Partial<Recipients>);
                return { id: 71, windowId: 10 };
            },
            getComposeDetails: async (tab_id: number) => {
                calls.push(["compose.getComposeDetails", tab_id]);
                if (options.details_fail === "get") throw new Error("getComposeDetails failed: me@work.example");
                if (options.saved_read_fails && saves > 0) throw new Error("Invalid compose tab: 70");
                const reply = tab_id === 71;
                return { ...structuredClone(recipients), ...(options.html ? { isPlainText: false, body: reply ? (options.reply_html ?? REPLY_HTML) : SIGNATURE_HTML } : { isPlainText: true, plainTextBody: reply ? REPLY_PLAIN : (options.plain_tail ?? NEW_PLAIN) }) };
            },
            setComposeDetails: async (...args: unknown[]) => {
                calls.push(["compose.setComposeDetails", ...args]);
                if (options.hidden?.body_held && ("body" in (args[1] as object) || "plainTextBody" in (args[1] as object))) await options.hidden.body_held;
                if (options.details_fail === "set") throw new Error("setComposeDetails failed: me@work.example");
                set_recipients(args[1] as Partial<Recipients>);
            },
            saveMessage: async (...args: unknown[]) => {
                calls.push(["compose.saveMessage", ...args]);
                if (options.save_fails) throw new Error("compose.saveMessage failed: me@work.example");
                if (options.hung_second_save && saves === 1) return new Promise(() => {});
                if (hung_saves > 0) {
                    hung_saves--;
                    return new Promise(() => {});
                }
                saves++;
                options.on_save?.(recipients, saves);
                return { mode: "draft", messages: [{ id: 98 + saves, subject: "secret" }] };
            },
            // Present on the stub so a call to it would be seen. The drafts must never reach it.
            sendMessage: async (...args: unknown[]) => (calls.push(["compose.sendMessage", ...args]), {}),
        },
        windows: {
            getLastFocused: async () => (calls.push(["windows.getLastFocused"]), options.focused ?? { id: 1, focused: true }),
            remove: async (window_id: number) => {
                calls.push(["windows.remove", window_id]);
                if (options.remove_fails) throw new Error("Invalid window ID: 9");
            },
            update: async (window_id: number, properties: object) => void calls.push(["windows.update", window_id, properties]),
        },
    };
    const opens = [...(options.hidden?.opens ?? [])];
    const hidden_saves = [...(options.hidden?.saves ?? [])];
    const draftwin: DraftwinApi = {
        open: async (args) => {
            calls.push(["draftwin.open", args]);
            if (options.hidden?.open_held) await options.hidden.open_held;
            const answer = opens.shift() ?? "ok";
            if (answer === "rejects") throw new Error("draftwin.open: the hidden window did not close");
            if (answer === "unsupported") return null;
            set_recipients(args.originalId === undefined ? {} : (options.reply_recipients ?? { to: ["Sender <sender@example.org>"] }));
            return { tabId: args.originalId === undefined ? 70 : 71 };
        },
        save: async () => {
            calls.push(["draftwin.save"]);
            const answer = hidden_saves.shift() ?? "saved";
            if (answer === "rejects") throw new Error("draftwin.save: no hidden draft is ready to save");
            if (answer === "hangs") return new Promise(() => {});
            if (answer === "saved") {
                saves++;
                options.on_save?.(recipients, saves);
            }
            return answer === "saved" ? { result: answer, messageId: `save-${saves}@example.org` } : { result: answer };
        },
        close: async () => void calls.push(["draftwin.close"]),
    };
    const drafts = create_bridge_drafts({ api: api as unknown as DraftsApi, draftwin: options.hidden && draftwin, read_settings: async () => settings, markdown: markdown_under_test(), timers, saved_version: async (saved) => (version_lookups.push(saved), options.saved_version?.(saved)) });
    const compose_calls = () => calls.filter(([name]) => name.startsWith("compose."));
    return { draft: (request: Record<string, unknown>) => drafts.draft({ verb: "draft", request_id: 1, ...request }), in_progress: drafts.in_progress, takes_focus: drafts.takes_focus, calls, compose_calls, version_lookups, settings, timers };
}

const GOOD = { to: ["ann@example.org"], subject: "Bug report", body: "Steps\n1. open" };

test("bridge_allow_drafts defaults to off", () => {
    assert.equal(SETTING_DEFAULTS.bridge_allow_drafts, false);
});

test("with bridge or bridge_allow_drafts off the draft answers off and calls no API", async () => {
    for (const settings of [{ bridge: false }, { bridge_allow_drafts: false }]) {
        const { draft, calls } = drafts_under_test({ settings });
        assert.deepEqual(await draft(GOOD), { ok: false, message: "off" });
        assert.deepEqual(calls, []);
    }
});

test("the settings are read at each request, so a setting turned off refuses the next draft", async () => {
    const { draft, settings } = drafts_under_test();
    assert.deepEqual(await draft(GOOD), { ok: true });
    settings.bridge_allow_drafts = false;
    assert.deepEqual(await draft(GOOD), DRAFT_REFUSALS.off);
});

test("with no hidden window, a good draft opens a compose with no body and no format, inserts the body, saves it, closes that window, gives the focus back and answers only ok", async () => {
    const { draft, calls } = drafts_under_test();
    assert.deepEqual(await draft({ ...GOOD, cc: ["bob@example.org"] }), { ok: true });
    const opened = calls.find(([name]) => name === "compose.beginNew")!;
    assert.deepEqual(opened, ["compose.beginNew", undefined, { to: ["ann@example.org"], cc: ["bob@example.org"], subject: "Bug report", identityId: "id1" }]);
    const tail = calls.slice(calls.indexOf(opened) + 1);
    assert.deepEqual(tail, [
        ["compose.getComposeDetails", 70],
        ["compose.setComposeDetails", 70, { plainTextBody: `Steps\n1. open\n\n${NEW_PLAIN.replace(/^\n+/, "")}` }],
        ["compose.saveMessage", 70, { mode: "draft" }],
        ["compose.getComposeDetails", 70],
        ["windows.remove", 9],
        ["windows.update", 1, { focused: true }],
    ]);
});

const set_details = (calls: Call[]) => calls.find(([name]) => name === "compose.setComposeDetails")![2] as { body?: string; plainTextBody?: string };

test("an HTML new message gets the body above the signature as escaped text", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    assert.deepEqual(await draft({ ...GOOD, body: "a <b>bold</b> & more\n\nlast" }), { ok: true });
    const details = set_details(calls);
    assert.equal(details.plainTextBody, undefined);
    const document = new JSDOM(details.body!).window.document;
    assert.equal(document.querySelector("b"), null, "no live markup");
    const divs = [...document.body.querySelectorAll("div:not(.moz-signature)")];
    assert.equal(divs[0]!.textContent, "a <b>bold</b> & more");
    assert.match(details.body!, /a &lt;b&gt;bold&lt;\/b&gt; &amp; more/);
    assert.ok(details.body!.indexOf("last") < details.body!.indexOf("moz-signature"));
});

test("an HTML reply keeps the quote and the signature and puts the body above the quote", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    assert.deepEqual(await draft({ ...GOOD, to: [], reply_to_id: 42, body: "x <i>y</i> & z" }), { ok: true });
    const body = set_details(calls).body!;
    assert.ok(body.indexOf("x &lt;i&gt;y&lt;/i&gt; &amp; z") < body.indexOf("moz-cite-prefix"));
    assert.ok(body.indexOf("quoted") > body.indexOf("moz-cite-prefix") && body.indexOf("moz-signature") > body.indexOf("quoted"));
    assert.ok(!/<i>/.test(body));
});

test("a plain reply puts the body above the quote and the signature, with markup and ampersands as typed", async () => {
    const { draft, calls } = drafts_under_test();
    assert.deepEqual(await draft({ ...GOOD, to: [], reply_to_id: 42, body: "<b>hi</b> & bye" }), { ok: true });
    assert.deepEqual(set_details(calls), { plainTextBody: `<b>hi</b> & bye\n\n${REPLY_PLAIN.replace(/^\n+/, "")}` });
});

test("a bare https address in an HTML draft becomes a link built from the DOM, and nothing else does", async () => {
    const body = ["see https://example.org/a?b=1&c=<2>.", "javascript:alert(1) http://example.org ftp://x.example data:text/html,<b>", 'https://example.org/"onmouseover="x'].join("\n");
    const { draft, calls } = drafts_under_test({ html: true });
    await draft({ ...GOOD, body });
    const document = new JSDOM(set_details(calls).body!).window.document;
    const links = [...document.querySelectorAll("a")];
    assert.deepEqual(
        links.map((link) => [link.getAttribute("href"), link.textContent]),
        [
            ["https://example.org/a?b=1&c=", "https://example.org/a?b=1&c="],
            ["https://example.org/", "https://example.org/"],
        ],
    );
    assert.ok(document.body.textContent!.includes("javascript:alert(1) http://example.org ftp://x.example"), "other schemes stay text");
    assert.ok(document.body.textContent!.includes("onmouseover="), "the rest of a quoted address stays text");
    assert.equal(document.querySelector("[onmouseover]"), null);
});

test("sentence punctuation after an https address stays out of the link, and a balanced parenthesis stays in", async () => {
    const cases: [string, string][] = [
        ["see https://example.org/a, then", "https://example.org/a"],
        ["(see https://example.org/a)", "https://example.org/a"],
        ["really https://example.org/a?", "https://example.org/a"],
        ["https://example.org/a; and", "https://example.org/a"],
        ["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"],
        ["(https://en.wikipedia.org/wiki/Foo_(bar)).", "https://en.wikipedia.org/wiki/Foo_(bar)"],
    ];
    for (const [body, link] of cases) {
        const { draft, calls } = drafts_under_test({ html: true });
        await draft({ ...GOOD, body });
        const links = [...new JSDOM(set_details(calls).body!).window.document.querySelectorAll("a")];
        assert.deepEqual(
            links.map((anchor) => anchor.textContent),
            [link],
            body,
        );
    }
});

test("a plain new draft with no signature saves exactly the body", async () => {
    const { draft, calls } = drafts_under_test({ plain_tail: "" });
    await draft(GOOD);
    assert.deepEqual(set_details(calls), { plainTextBody: GOOD.body });
});

test("a URL in a plain draft stays text", async () => {
    const { draft, calls } = drafts_under_test();
    await draft({ ...GOOD, body: "https://example.org" });
    assert.ok(set_details(calls).plainTextBody!.startsWith("https://example.org\n\n"));
});

test("a failed insert closes the compose window and answers the not-saved refusal, without saving", async () => {
    for (const details_fail of ["get", "set"] as const) {
        const { draft, calls } = drafts_under_test({ details_fail });
        const answer = await draft(GOOD);
        assert.deepEqual(answer, DRAFT_REFUSALS.not_saved);
        assert.ok(!calls.some(([name]) => name === "compose.saveMessage"));
        assert.deepEqual(
            calls.filter(([name]) => name === "windows.remove"),
            [["windows.remove", 9]],
        );
    }
});

test("a failed save still closes the compose window it opened and answers fixed text", async () => {
    const { draft, calls } = drafts_under_test({ save_fails: true });
    const answer = await draft(GOOD);
    assert.deepEqual(answer, { ok: false, message: "the draft could not be saved" });
    assert.deepEqual(
        calls.filter(([name]) => name.startsWith("windows.remove")),
        [["windows.remove", 9]],
    );
});

test("the focus is not raised when no Thunderbird window had it", async () => {
    const { draft, calls } = drafts_under_test({ focused: { id: 1, focused: false } });
    await draft(GOOD);
    assert.ok(!calls.some(([name]) => name === "windows.update"));
});

test("nothing is ever sent: the stub send stays uncalled, the draft path never names it, and the add-on holds no send permission", async () => {
    const { draft, calls } = drafts_under_test();
    await draft(GOOD);
    await draft({ ...GOOD, to: [], reply_to_id: 42 });
    assert.ok(!calls.some(([name]) => name === "compose.sendMessage"));
    for (const file of ["background/bridge/drafts.ts", "background/bridge/draft_read.ts", "chrome/parent_draftwin.ts"]) assert.doesNotMatch(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"), /sendMessage|sendLater|sendNow/, file);
    const manifest = JSON.parse(readFileSync(new URL("../src/manifest.json", import.meta.url), "utf8")) as { permissions: string[] };
    assert.ok(manifest.permissions.includes("compose.save"));
    assert.ok(!manifest.permissions.includes("compose.send"), "compose.send would let the add-on send mail");
});

test("bad fields are refused with fixed text before any compose call, and the text never echoes the request", async () => {
    const eleven = Array.from({ length: 11 }, (_, index) => `p${index}@example.org`);
    const cases: [Record<string, unknown>, object][] = [
        [{ ...GOOD, to: [] }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, to: eleven }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, cc: eleven }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, to: "ann@example.org" }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, bcc: ["eve@example.org"] }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, attachments: ["/etc/passwd"] }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, account: "a2" }, DRAFT_REFUSALS.bad_request],
        [{ to: GOOD.to, body: GOOD.body }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, reply_to_id: 1.5 }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, reply_to_id: "42" }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, from: 7 }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, format: "html" }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, format: "Markdown" }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, format: true }, DRAFT_REFUSALS.bad_request],
        [{ ...GOOD, to: ["Eve <eve@example.org>"] }, DRAFT_REFUSALS.bad_address],
        [{ ...GOOD, to: ["ann@example.org, eve@example.org"] }, DRAFT_REFUSALS.bad_address],
        [{ ...GOOD, to: ["ann@localhost"] }, DRAFT_REFUSALS.bad_address],
        [{ ...GOOD, cc: ["eve@example.org\r\nBcc: x@example.org"] }, DRAFT_REFUSALS.bad_address],
        [{ ...GOOD, subject: "x".repeat(999) }, DRAFT_REFUSALS.bad_subject],
        [{ ...GOOD, subject: "Hi\r\nBcc: eve@example.org" }, DRAFT_REFUSALS.bad_subject],
        [{ ...GOOD, body: "x".repeat(64 * 1024 + 1) }, DRAFT_REFUSALS.body_too_long],
        [{ ...GOOD, body: "é".repeat(32 * 1024 + 1) }, DRAFT_REFUSALS.body_too_long],
    ];
    for (const [request, refusal] of cases) {
        const { draft, compose_calls } = drafts_under_test();
        const answer = await draft(request);
        assert.deepEqual(answer, refusal, JSON.stringify(request).slice(0, 80));
        assert.deepEqual(compose_calls(), []);
        for (const value of Object.values(request).flat()) if (typeof value === "string" && value.length > 3) assert.ok(!(answer as { message: string }).message.includes(value));
    }
});

test("the limits themselves pass: 10 recipients, 998 characters of subject and 64 KiB of body", async () => {
    const ten = Array.from({ length: 10 }, (_, index) => `p${index}@example.org`);
    const { draft } = drafts_under_test();
    assert.deepEqual(await draft({ to: ten, cc: ten, subject: "x".repeat(998), body: "x".repeat(64 * 1024) }), { ok: true });
});

test("format characters leave the subject and controls leave the body, but line breaks and tabs stay", async () => {
    const { draft, calls } = drafts_under_test();
    await draft({ ...GOOD, subject: "Re\u202eport", body: "a\r\nb\tc\u0007\u200b" });
    const details = calls.find(([name]) => name === "compose.beginNew")![2] as { subject: string };
    assert.equal(details.subject, "Report");
    assert.ok(set_details(calls).plainTextBody!.startsWith("a\nb\tc\n\n"));
});

test("from picks the identity with exactly that address, and an unknown one is refused before any compose call", async () => {
    const chosen = drafts_under_test();
    await chosen.draft({ ...GOOD, from: "me@home.example" });
    assert.equal((chosen.calls.find(([name]) => name === "compose.beginNew")![2] as { identityId: string }).identityId, "id2");
    const unknown = drafts_under_test();
    assert.deepEqual(await unknown.draft({ ...GOOD, from: "boss@work.example" }), { ok: false, message: "no such identity" });
    assert.deepEqual(unknown.compose_calls(), []);
    const near = drafts_under_test();
    assert.deepEqual(await near.draft({ ...GOOD, from: "ME@home.example" }), DRAFT_REFUSALS.no_such_identity);
});

test("a reply draft resolves the original, takes the identity it was addressed to, and keeps Thunderbird's recipients when to is empty", async () => {
    const { draft, calls } = drafts_under_test();
    assert.deepEqual(await draft({ ...GOOD, to: [], reply_to_id: 42 }), { ok: true });
    assert.deepEqual(calls.find(([name]) => name === "compose.beginReply"), ["compose.beginReply", 42, "replyToSender", { subject: "Bug report", identityId: "id2" }]);
    assert.deepEqual(set_details(calls), { plainTextBody: `Steps\n1. open\n\n${REPLY_PLAIN.replace(/^\n+/, "")}` });
    assert.ok(calls.some(([name, id]) => name === "windows.remove" && id === 10));
});

test("a reply to a message that does not resolve is refused before any compose call", async () => {
    const { draft, compose_calls } = drafts_under_test();
    assert.deepEqual(await draft({ ...GOOD, reply_to_id: 7 }), { ok: false, message: "no such message" });
    assert.deepEqual(compose_calls(), []);
});

test("two drafts at once run one after the other, so each closes its own window before the next opens", async () => {
    const { draft, calls } = drafts_under_test();
    await Promise.all([draft(GOOD), draft(GOOD)]);
    const order = calls.filter(([name]) => name === "compose.beginNew" || name === "windows.remove").map(([name]) => name);
    assert.deepEqual(order, ["compose.beginNew", "windows.remove", "compose.beginNew", "windows.remove"]);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a visible save that never ends answers timed out after 30 s, leaves its window open and frees the next draft", async () => {
    const { draft, calls, timers } = drafts_under_test({ hung_saves: 1 });
    const first = draft(GOOD);
    const second = draft(GOOD);
    await settle();
    timers.advance(SAVE_TIMEOUT_MS - 1);
    await settle();
    assert.equal(calls.filter(([name]) => name === "compose.beginNew").length, 1, "the second waits for the first");
    timers.advance(1);
    assert.deepEqual(await first, { ok: false, message: "timed out" });
    assert.deepEqual(await second, { ok: true });
    assert.deepEqual(
        calls.filter(([name]) => name === "windows.remove"),
        [["windows.remove", 9]],
        "only the second draft's window closes",
    );
    assert.equal(calls.filter(([name]) => name === "windows.update").length, 1);
    assert.equal(timers.pending(), 0);
});

test("a draft counts as in progress from the frame until its window closed, a queued one too, and a refusal or a timeout ends it", async () => {
    const { draft, in_progress, calls, timers } = drafts_under_test({ hung_saves: 1 });
    assert.equal(in_progress(), false);
    const first = draft(GOOD);
    const second = draft(GOOD);
    assert.equal(in_progress(), true, "set before the first compose call");
    await settle();
    timers.advance(SAVE_TIMEOUT_MS);
    assert.deepEqual(await first, DRAFT_REFUSALS.timed_out);
    assert.equal(in_progress(), true, "the queued second still runs");
    assert.deepEqual(await second, { ok: true });
    assert.ok(calls.some(([name, id]) => name === "windows.remove" && id === 9));
    assert.equal(in_progress(), false);
    assert.deepEqual(await draft({ ...GOOD, to: ["not an address"] }), DRAFT_REFUSALS.bad_address);
    assert.equal(in_progress(), false);
});

test("a beginNew that throws answers fixed text, closes nothing and frees the next draft", async () => {
    const { draft, calls } = drafts_under_test({ begin_fails: true });
    assert.deepEqual(await draft(GOOD), DRAFT_REFUSALS.not_saved);
    assert.ok(!calls.some(([name]) => name === "windows.remove" || name === "compose.saveMessage"));
    assert.deepEqual(await draft(GOOD), DRAFT_REFUSALS.not_saved, "the queue still runs the next draft");
    assert.equal(calls.filter(([name]) => name === "compose.beginNew").length, 2);
});

test("a window the user closed first still answers ok and gives the focus back", async () => {
    const { draft, calls } = drafts_under_test({ remove_fails: true });
    assert.deepEqual(await draft(GOOD), { ok: true });
    assert.ok(calls.some(([name]) => name === "windows.update"));
});

test("a compose tab with no id is not saved, and its window still closes", async () => {
    const { draft, calls } = drafts_under_test({ tab: { windowId: 12 } });
    assert.deepEqual(await draft(GOOD), DRAFT_REFUSALS.not_saved);
    assert.ok(!calls.some(([name]) => name === "compose.saveMessage"));
    assert.ok(calls.some(([name, id]) => name === "windows.remove" && id === 12));
});

test("an identity lookup that fails answers fixed text, not a missing identity", async () => {
    for (const from of [undefined, "me@work.example"]) {
        const { draft, compose_calls } = drafts_under_test({ identities_fail: true });
        assert.deepEqual(await draft({ ...GOOD, ...(from && { from }) }), { ok: false, message: "the identities could not be read" });
        assert.deepEqual(compose_calls(), []);
    }
});

test("a Markdown reply above the quote starts with its text, then the signature, then the quote", async () => {
    const { draft, calls } = drafts_under_test({ html: true, reply_html: REPLY_ABOVE });
    await draft({ ...GOOD, to: [], reply_to_id: 42, body: "**hi**", format: "markdown" });
    const inner_body = (html: string): string => new JSDOM(html).window.document.body.innerHTML;
    assert.equal(inner_body(set_details(calls).body!), inner_body(body_of("<p><strong>hi</strong></p>", CURSOR_LINE, SIGNATURE_ABOVE, CITE_LINE, QUOTE)));
});

const MARKDOWN_BODY = "# Title\n\nsome **bold** and *italic* text\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nsee https://example.org/x. and [lnk](https://example.org/y)";

test("format markdown in an HTML draft renders tables, emphasis, lists, headings and links above the signature", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    assert.deepEqual(await draft({ ...GOOD, body: MARKDOWN_BODY, format: "markdown" }), { ok: true });
    const body = set_details(calls).body!;
    const document = new JSDOM(body).window.document;
    for (const selector of ["h1", "strong", "em", "ul li", "table th", "table td"]) assert.ok(document.querySelector(selector), selector);
    assert.deepEqual([...document.querySelectorAll("a")].map((link) => link.getAttribute("href")), ["https://example.org/x", "https://example.org/y"]);
    assert.ok(body.indexOf("<table") < body.indexOf("moz-signature"));
    for (const selector of ["table", "th", "td"]) assert.match(document.querySelector(selector)!.getAttribute("style")!, /border/, selector);
    assert.ok(/<p><br><\/p>/.test(body), "the blank line stays");
});

test("a Markdown quote in an HTML draft is styled as a quote and the quoted mail is not touched", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    await draft({ ...GOOD, to: [], reply_to_id: 42, body: "> said\n\nok", format: "markdown" });
    const document = new JSDOM(set_details(calls).body!).window.document;
    assert.match(document.querySelector("blockquote:not([type=cite])")!.getAttribute("style")!, /border-left/);
    assert.equal(document.querySelector("blockquote[type=cite]")!.getAttribute("style"), null);
});

test("format markdown above the quote of an HTML reply", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    await draft({ ...GOOD, to: [], reply_to_id: 42, body: "**hi**", format: "markdown" });
    const body = set_details(calls).body!;
    assert.ok(body.indexOf("<strong>hi</strong>") < body.indexOf("moz-cite-prefix"));
});

test("format markdown strips script, handlers, styles and unsafe links but keeps the elements and text", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    const body = [
        "<script>alert(1)</script>x",
        '<img src="https://e.example/a.png" onerror="alert(1)">',
        "[bad](javascript:alert(1)) [data](data:text/html,<b>x</b>)",
        '<a href="java\tscript:alert(2)" onclick="y">k</a>',
        '<a href="https://e.example/ok" onclick="y">kept</a>',
        '<iframe src="https://e.example"></iframe> <b style="x:y">z</b>',
        '<form action="https://e.example"><input name="n"><button>go</button></form>',
        "<style>p{color:red}</style><svg><text>svgleak</text></svg><math><mi>mathleak</mi></math>",
    ].join("\n\n");
    await draft({ ...GOOD, body, format: "markdown" });
    const html = set_details(calls).body!;
    const document = new JSDOM(html).window.document;
    for (const selector of ["script", "iframe", "form", "input", "button", "style", "svg", "math", "[onerror]", "[onclick]", "[style]"]) assert.equal(document.querySelector(selector), null, selector);
    assert.equal(document.querySelector("img")!.getAttribute("src"), "https://e.example/a.png", "the image stays and its handler goes");
    assert.equal(document.querySelector('a[href="https://e.example/ok"]')!.textContent, "kept");
    assert.ok(![...document.querySelectorAll("a")].some((link) => /script|data:/i.test(link.getAttribute("href") ?? "")));
    assert.ok(!/svgleak|mathleak/.test(html), "no svg or math content");
    assert.ok(!html.includes("alert(1)</script>") && !html.includes("p{color"));
    for (const text of ["bad", "data", "k", "z"]) assert.ok(document.body.textContent!.includes(text), text);
});

test("format markdown drops an image whose source is javascript:, file: or svg data, and keeps the https one", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    await draft({ ...GOOD, body: "![a](javascript:alert(1)) ![b](file:///etc/passwd) ![c](data:image/svg+xml,%3Csvg%3E%3C/svg%3E) ![d](https://example.org/ok.png)", format: "markdown" });
    const sources = [...new JSDOM(set_details(calls).body!).window.document.querySelectorAll("img")].map((image) => image.getAttribute("src"));
    assert.deepEqual(sources, ["https://example.org/ok.png"]);
});

test("format markdown keeps a remote https image, as the external editor does", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    await draft({ ...GOOD, body: "![logo](https://example.org/p.png)", format: "markdown" });
    const image = new JSDOM(set_details(calls).body!).window.document.querySelector("img");
    assert.equal(image?.getAttribute("src"), "https://example.org/p.png");
    assert.equal(image?.getAttribute("alt"), "logo");
});

test("format markdown does not link a link twice", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    await draft({ ...GOOD, body: "[https://example.org/a](https://example.org/a) and <https://example.org/b>", format: "markdown" });
    const document = new JSDOM(set_details(calls).body!).window.document;
    assert.deepEqual([...document.querySelectorAll("a")].map((link) => link.getAttribute("href")), ["https://example.org/a", "https://example.org/b"]);
    assert.equal(document.querySelector("a a"), null);
});

test("format markdown keeps a bare address inside code as text", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    await draft({ ...GOOD, body: "`https://example.org/c` and https://example.org/d", format: "markdown" });
    const document = new JSDOM(set_details(calls).body!).window.document;
    assert.deepEqual([...document.querySelectorAll("a")].map((link) => link.getAttribute("href")), ["https://example.org/d"]);
    assert.equal(document.querySelector("code")!.textContent, "https://example.org/c");
});

test("format markdown in a plain-text identity keeps the Markdown source as text", async () => {
    const { draft, calls } = drafts_under_test();
    await draft({ ...GOOD, body: "**bold** | a\n- x", format: "markdown" });
    assert.ok((set_details(calls).plainTextBody as string).startsWith("**bold** | a\n- x"));
});

test("without format an HTML draft keeps its Markdown characters as lines of text", async () => {
    const { draft, calls } = drafts_under_test({ html: true });
    await draft({ ...GOOD, body: "**bold**\n- x" });
    const document = new JSDOM(set_details(calls).body!).window.document;
    assert.equal(document.querySelector("strong, ul, li"), null);
    assert.equal(document.querySelector("div")!.textContent, "**bold**");
});

const saves_of = (calls: Call[]) => calls.filter(([name]) => name === "compose.saveMessage").length;
const corrections_of = (calls: Call[]) => calls.filter(([name]) => name === "compose.setComposeDetails").slice(1).map((call) => call[2]);
const STRAY = "Carl Contact <carl@example.org>";

test("a recipient that typing added at the save is taken off in the same window and the draft is saved again", async () => {
    for (const field of ["to", "cc", "bcc"] as const) {
        const { draft, calls } = drafts_under_test({ on_save: (recipients, save) => void (save === 1 && recipients[field].push(STRAY)) });
        assert.deepEqual(await draft({ ...GOOD, cc: ["bob@example.org"] }), { ok: true }, field);
        const asked = { to: GOOD.to, cc: ["bob@example.org"], bcc: [] };
        assert.deepEqual(corrections_of(calls), [{ [field]: asked[field] }], "only the wrong field is set, and never the body");
        assert.equal(saves_of(calls), 2);
        assert.equal(calls.filter(([name]) => name === "compose.beginNew").length, 1);
        const order = calls.map(([name]) => name);
        assert.ok(order.lastIndexOf("compose.getComposeDetails") > order.lastIndexOf("compose.saveMessage"), "the second check reads after the second save");
    }
});

test("letters left as a recipient and a requested address swapped for a contact are corrected too", async () => {
    for (const saved of [["ann@example.org", "ali"], [STRAY], []]) {
        const { draft, calls } = drafts_under_test({ on_save: (recipients, save) => void (save === 1 && (recipients.to = saved)) });
        assert.deepEqual(await draft(GOOD), { ok: true });
        assert.deepEqual(corrections_of(calls), [{ to: GOOD.to }]);
    }
});

test("a recipient that is still wrong after one correction is refused, and the window closes", async () => {
    const { draft, calls } = drafts_under_test({ on_save: (recipients) => void recipients.to.push(STRAY) });
    assert.deepEqual(await draft(GOOD), DRAFT_REFUSALS.recipients_unconfirmed);
    assert.equal(saves_of(calls), 2);
    assert.ok(calls.some(([name, id]) => name === "windows.remove" && id === 9));
});

test("a window that closes before the check, or a second save that fails, never answers ok or that nothing was saved", async () => {
    const closed = drafts_under_test({ saved_read_fails: true });
    assert.deepEqual(await closed.draft(GOOD), DRAFT_REFUSALS.recipients_unconfirmed);
    const failed = drafts_under_test({
        on_save: (recipients, save) => {
            if (save === 2) throw new Error("compose.saveMessage failed");
            recipients.to.push(STRAY);
        },
    });
    assert.deepEqual(await failed.draft(GOOD), DRAFT_REFUSALS.recipients_unconfirmed);
});

test("a second save that never ends answers timed out", async () => {
    const { draft, timers } = drafts_under_test({ hung_second_save: true, on_save: (recipients) => void recipients.to.push(STRAY) });
    const answer = draft(GOOD);
    await settle();
    timers.advance(SAVE_TIMEOUT_MS);
    assert.deepEqual(await answer, DRAFT_REFUSALS.timed_out);
});

test("a reply keeps the recipients Thunderbird picked, and a stray one is taken off without touching them", async () => {
    const picked = { to: ["List Owner <reply-to@example.org>", "two@example.org"], cc: ["Team <team@example.org>"] };
    const clean = drafts_under_test({ reply_recipients: picked });
    assert.deepEqual(await clean.draft({ ...GOOD, to: [], reply_to_id: 42 }), { ok: true });
    assert.equal(saves_of(clean.calls), 1);
    const stray = drafts_under_test({ reply_recipients: picked, on_save: (recipients, save) => void (save === 1 && recipients.to.push(STRAY)) });
    assert.deepEqual(await stray.draft({ ...GOOD, to: [], reply_to_id: 42 }), { ok: true });
    assert.deepEqual(corrections_of(stray.calls), [{ to: picked.to }]);
});

test("a name, letter case, order or mailing list entry Thunderbird writes its own way is no mismatch", async () => {
    const named = drafts_under_test({ on_save: (recipients) => void (recipients.to = ['"Bee, Bob" <BOB@example.org>', "Ann <ann@example.org>"]) });
    assert.deepEqual(await named.draft({ ...GOOD, to: ["ann@example.org", "bob@example.org"] }), { ok: true });
    assert.equal(saves_of(named.calls), 1);
    const list = drafts_under_test({ reply_recipients: { to: ["Friends <Friends>"] } });
    assert.deepEqual(await list.draft({ ...GOOD, to: [], reply_to_id: 42 }), { ok: true });
    assert.equal(saves_of(list.calls), 1);
});

test("a contact or mailing list object that the reply opened with is no mismatch, and one nobody asked for is", async () => {
    const list = { type: "mailingList", id: "list-1" };
    const contact = { type: "contact", nodeId: "contact-1" };
    const reply = { ...GOOD, to: [], reply_to_id: 42 };
    const expected = drafts_under_test({ reply_recipients: { to: [list, "ann@example.org"], cc: [contact] } });
    assert.deepEqual(await expected.draft(reply), { ok: true });
    assert.equal(saves_of(expected.calls), 1);
    for (const stray of [contact, { type: "mailingList", id: "list-2" }, { type: "contact", id: "list-1" }]) {
        const corrected = drafts_under_test({ reply_recipients: { to: [list] }, on_save: (recipients, save) => void (save === 1 && (recipients.to = [stray])) });
        assert.deepEqual(await corrected.draft(reply), { ok: true });
        assert.deepEqual(corrections_of(corrected.calls), [{ to: [list] }]);
        const refused = drafts_under_test({ on_save: (recipients) => void recipients.to.push(stray) });
        assert.deepEqual(await refused.draft(GOOD), DRAFT_REFUSALS.recipients_unconfirmed);
        assert.equal(saves_of(refused.calls), 2, "the stray object was seen and a correction tried");
    }
});

test("a name that holds another address in angle brackets does not hide the real one", async () => {
    const { draft, calls } = drafts_under_test({ on_save: (recipients, save) => void (save === 1 && (recipients.to = ['"<ann@example.org>" <carl@example.org>'])) });
    assert.deepEqual(await draft(GOOD), { ok: true });
    assert.deepEqual(corrections_of(calls), [{ to: GOOD.to }]);
});

test("the Cc and Bcc an identity adds by itself stay", async () => {
    const { draft, calls } = drafts_under_test({ auto: { cc: ["boss@work.example"], bcc: ["archive@work.example"] } });
    assert.deepEqual(await draft(GOOD), { ok: true });
    assert.equal(saves_of(calls), 1);
});

const names_of = (calls: Call[]) => calls.map(([name]) => name);
const count_of = (calls: Call[], wanted: string) => names_of(calls).filter((name) => name === wanted).length;
const opens_visible = (calls: Call[]) => names_of(calls).some((name) => name === "compose.beginNew" || name === "compose.beginReply" || name === "compose.saveMessage");
const UNCONFIRMED = "a draft was saved but its recipients could not be confirmed, so check it in Drafts and delete it if they are wrong";
const UNFINISHED = "the save did not finish in time, so a draft may exist: check Drafts before trying again";
/** A step held back until the test lets it go. */
function held(): { wait: Held; release: () => void } {
    let release = () => {};
    const wait = new Promise<void>((resolve) => (release = resolve));
    return { wait, release };
}

test("a good draft fills, saves and closes the hidden window, opens no other and never touches the focus", async () => {
    const { draft, calls } = drafts_under_test({ hidden: {} });
    assert.deepEqual(await draft({ ...GOOD, cc: ["bob@example.org"] }), { ok: true });
    assert.deepEqual(calls.slice(names_of(calls).indexOf("draftwin.open")), [
        ["draftwin.open", { identityId: "id1" }],
        ["compose.setComposeDetails", 70, { to: ["ann@example.org"], cc: ["bob@example.org"], subject: "Bug report" }],
        ["compose.getComposeDetails", 70],
        ["compose.setComposeDetails", 70, { plainTextBody: `Steps\n1. open\n\n${NEW_PLAIN.replace(/^\n+/, "")}` }],
        ["draftwin.save"],
        ["compose.getComposeDetails", 70],
        ["draftwin.close"],
    ]);
    assert.ok(!names_of(calls).some((name) => name.startsWith("windows.")));
});

test("a hidden reply names the original and keeps the recipients Thunderbird picked", async () => {
    const { draft, calls } = drafts_under_test({ hidden: {} });
    assert.deepEqual(await draft({ ...GOOD, to: [], reply_to_id: 42 }), { ok: true });
    assert.deepEqual(calls.find(([name]) => name === "draftwin.open"), ["draftwin.open", { identityId: "id2", originalId: 42 }]);
    assert.deepEqual(calls.find(([name]) => name === "compose.setComposeDetails"), ["compose.setComposeDetails", 71, { subject: "Bug report" }]);
    assert.equal(count_of(calls, "draftwin.save"), 1);
});

const wrong_once = (recipients: Recipients, save: number) => void (save === 1 && recipients.to.push(STRAY));
const wrong_always = (recipients: Recipients) => void recipients.to.push(STRAY);
const HIDDEN_ENDS: [string, Parameters<typeof drafts_under_test>[0] & object, object][] = [
    ["a save that failed", { hidden: { saves: ["failed"] } }, { ok: false, message: "the draft could not be saved" }],
    ["a save that never started", { hidden: { saves: ["rejects"] } }, { ok: false, message: "the draft could not be saved" }],
    ["a window that closed during the save", { hidden: { saves: ["unknown"] } }, { ok: false, message: UNFINISHED }],
    ["a body that could not be set", { hidden: {}, details_fail: "set" }, { ok: false, message: "the draft could not be saved" }],
    ["a window that would not close after a failed open", { hidden: { opens: ["rejects"] } }, { ok: false, message: "the draft could not be saved" }],
    ["recipients put right by a second save", { hidden: {}, on_save: wrong_once }, { ok: true }],
    ["recipients still wrong after it", { hidden: {}, on_save: wrong_always }, { ok: false, message: UNCONFIRMED }],
    ["a second save that failed", { hidden: { saves: ["saved", "failed"] }, on_save: wrong_once }, { ok: false, message: UNCONFIRMED }],
    ["a second save that ended unknown", { hidden: { saves: ["saved", "unknown"] }, on_save: wrong_once }, { ok: false, message: UNCONFIRMED }],
    ["a check that failed", { hidden: {}, saved_read_fails: true }, { ok: false, message: UNCONFIRMED }],
];
for (const [name, options, answer] of HIDDEN_ENDS) {
    test(`hidden: ${name} closes the window once, opens no visible one and answers with its own text`, async () => {
        const { draft, calls, timers } = drafts_under_test(options);
        assert.deepEqual(await draft(GOOD), answer);
        assert.equal(count_of(calls, "draftwin.close"), 1);
        assert.equal(names_of(calls).at(-1), "draftwin.close", "nothing runs after the close");
        assert.equal(opens_visible(calls), false);
        assert.equal(timers.pending(), 0);
    });
}

test("the visible window takes over only after the hidden one said it cannot, and then saves once", async () => {
    const { draft, calls } = drafts_under_test({ hidden: { opens: ["unsupported"] } });
    assert.deepEqual(await draft(GOOD), { ok: true });
    assert.equal(count_of(calls, "draftwin.save"), 0);
    assert.equal(count_of(calls, "compose.beginNew"), 1);
    assert.equal(count_of(calls, "compose.saveMessage"), 1);
    assert.ok(names_of(calls).indexOf("draftwin.close") < names_of(calls).indexOf("compose.beginNew"), "the hidden window is gone first");
    assert.ok(calls.some(([name]) => name === "windows.update"), "the focus goes back, as it always did");
});

test("a timeout while the hidden window opens or fills closes it, and the late step starts no save and no visible window", async () => {
    for (const step of ["open_held", "body_held"] as const) {
        for (const opens of [["ok"], ["unsupported"]] as const) {
            const gate = held();
            const { draft, calls, timers } = drafts_under_test({ hidden: { opens: [...opens], [step]: gate.wait } });
            if (step === "body_held" && opens[0] === "unsupported") continue;
            const answer = draft(GOOD);
            await settle();
            timers.advance(SAVE_TIMEOUT_MS);
            assert.deepEqual(await answer, { ok: false, message: "timed out" }, step);
            assert.equal(count_of(calls, "draftwin.close"), 1);
            gate.release();
            await settle();
            assert.equal(count_of(calls, "draftwin.save"), 0, "no save after the timeout");
            assert.equal(opens_visible(calls), false);
            assert.equal(count_of(calls, "draftwin.close"), 1, "a late step never closes the window of the next draft");
        }
    }
});

test("a step that ends in the same turn as the timeout still starts no save", async () => {
    const gate = held();
    const { draft, calls, timers } = drafts_under_test({ hidden: { body_held: gate.wait } });
    const answer = draft(GOOD);
    await settle();
    gate.release();
    timers.advance(SAVE_TIMEOUT_MS);
    assert.deepEqual(await answer, DRAFT_REFUSALS.timed_out);
    await settle();
    assert.equal(count_of(calls, "draftwin.save"), 0);
});

test("a timeout during the first save never says that nothing was saved", async () => {
    const { draft, calls, timers } = drafts_under_test({ hidden: { saves: ["hangs"] } });
    const answer = draft(GOOD);
    await settle();
    timers.advance(SAVE_TIMEOUT_MS);
    assert.deepEqual(await answer, { ok: false, message: UNFINISHED });
    assert.equal(count_of(calls, "draftwin.close"), 1);
    assert.equal(opens_visible(calls), false);
});

test("a timeout during the correction says that a draft was saved", async () => {
    const { draft, calls, timers } = drafts_under_test({ hidden: { saves: ["saved", "hangs"] }, on_save: wrong_once });
    const answer = draft(GOOD);
    await settle();
    timers.advance(SAVE_TIMEOUT_MS);
    assert.deepEqual(await answer, { ok: false, message: UNCONFIRMED });
    assert.equal(count_of(calls, "draftwin.close"), 1);
});

test("the next draft opens its hidden window only after the one that timed out is closed", async () => {
    const { draft, calls, timers } = drafts_under_test({ hidden: { saves: ["hangs"] } });
    const [first, second] = [draft(GOOD), draft(GOOD)];
    await settle();
    assert.equal(count_of(calls, "draftwin.open"), 1);
    timers.advance(SAVE_TIMEOUT_MS);
    assert.deepEqual([await first, await second], [DRAFT_REFUSALS.save_unfinished, { ok: true }]);
    assert.deepEqual(names_of(calls).filter((name) => name === "draftwin.open" || name === "draftwin.close"), ["draftwin.open", "draftwin.close", "draftwin.open", "draftwin.close"]);
});

test("the two windows share one 30 s, and only the visible one counts as taking the focus", async () => {
    const gate = held();
    const { draft, calls, timers, takes_focus, in_progress } = drafts_under_test({ hidden: { opens: ["unsupported"], open_held: gate.wait }, hung_saves: 1 });
    const answer = draft(GOOD);
    await settle();
    assert.deepEqual([in_progress(), takes_focus()], [true, false]);
    timers.advance(SAVE_TIMEOUT_MS - 1);
    gate.release();
    await settle();
    assert.equal(count_of(calls, "compose.saveMessage"), 1);
    assert.deepEqual([in_progress(), takes_focus()], [true, true]);
    timers.advance(1);
    assert.deepEqual(await answer, DRAFT_REFUSALS.timed_out);
    assert.equal(count_of(calls, "windows.remove"), 0, "the visible window stays for the user");
    assert.deepEqual([in_progress(), takes_focus()], [false, false]);
});

const VERSION = { id: 500, revision: "0".repeat(32) };

test("a saved draft is answered with its id and revision, from the Message-ID of a hidden save and the id of a visible one", async () => {
    for (const [hidden, saved] of [[{}, { message_id: "save-1@example.org" }], [undefined, { id: 99 }]] as const) {
        const { draft, version_lookups } = drafts_under_test({ ...(hidden && { hidden }), saved_version: async () => VERSION });
        assert.deepEqual(await draft(GOOD), { ok: true, ...VERSION });
        assert.deepEqual(version_lookups, [saved]);
    }
});

test("after a recipient correction the version is that of the second save", async () => {
    for (const [hidden, saved] of [[{}, { message_id: "save-2@example.org" }], [undefined, { id: 100 }]] as const) {
        const { draft, version_lookups } = drafts_under_test({ ...(hidden && { hidden }), on_save: (recipients, save) => void (save === 1 && recipients.to.push("typed@example.org")), saved_version: async () => VERSION });
        assert.deepEqual(await draft(GOOD), { ok: true, ...VERSION });
        assert.deepEqual(version_lookups, [saved]);
    }
});

test("a draft that cannot be found yet, or whose lookup fails, is still ok with no id and no revision", async () => {
    for (const saved_version of [async () => undefined, async () => Promise.reject(new Error("me@work.example"))]) {
        const { draft } = drafts_under_test({ hidden: {}, saved_version });
        assert.deepEqual(await draft(GOOD), { ok: true });
    }
});

test("a lookup that never ends is given up, and the draft is still ok", async () => {
    const { draft, timers } = drafts_under_test({ hidden: {}, saved_version: () => new Promise(() => {}) });
    const answer = draft(GOOD);
    await settle();
    timers.advance(VERSION_TIMEOUT_MS);
    assert.deepEqual(await answer, { ok: true });
});

test("a refused save asks for no version", async () => {
    const { draft, version_lookups } = drafts_under_test({ hidden: { saves: ["failed"] } });
    assert.deepEqual(await draft(GOOD), DRAFT_REFUSALS.not_saved);
    assert.deepEqual(version_lookups, []);
});
