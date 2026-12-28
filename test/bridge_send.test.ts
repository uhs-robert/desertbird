import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SEND_REFUSALS, START_LIMIT_MS, WINDOW_REFUSALS, create_bridge_send, prompt_lines } from "../src/background/bridge/send.ts";
import type { BridgeSendDeps } from "../src/background/bridge/send.ts";
import { MAX_LEDGER_ENTRIES, SEND_LEDGER_KEY, create_send_ledger } from "../src/background/bridge/send_ledger.ts";
import { DRAFT_BLOCKERS } from "../src/background/bridge/draft_read.ts";
import type { DraftReview } from "../src/background/bridge/draft_read.ts";
import type { ConfirmRequest, ConfirmResult } from "../src/background/bridge/confirm.ts";
import type { SendwinRefusal, SendwinResult } from "../src/shared/protocol.ts";
import { fake_timers, settle } from "./hud_fakes.ts";

const ID = 42;
const REVISION = "a".repeat(32);
const NO_OPTIONS = { return_receipt: false, delivery_status: false, vcard: false, attachment_reminder: false };
const DRAFT: DraftReview = {
    id: ID,
    revision: REVISION,
    message_id: "v1@example.org",
    from: [{ name: "Robin Example", email: "me@example.org" }],
    to: [{ name: "Dana", email: "dana@example.org" }, { name: "", email: "lee@example.org" }],
    cc: [{ name: "", email: "sam@example.org" }],
    bcc: [{ name: "", email: "audit@example.org" }],
    reply_to: [{ name: "", email: "team@example.org" }],
    subject: "Meeting today",
    attachments: [{ name: "agenda.pdf", size: 49152 }],
    body: "See you at noon.",
    truncated: false,
    identity_id: "id1",
    options: NO_OPTIONS,
};
const DETAILS = { identityId: "id1", from: "Robin Example <me@example.org>", to: ["Dana <dana@example.org>", "lee@example.org"], cc: ["sam@example.org"], bcc: ["audit@example.org"], replyTo: ["team@example.org"], newsgroups: [], subject: "Meeting today", returnReceipt: false, deliveryStatusNotification: false, attachVCard: false };

interface Options {
    /** What each read of the draft gives, the last one from then on. `null` throws. */
    reads?: (Partial<DraftReview> | undefined | null | Promise<never>)[];
    answer?: ConfirmResult | (() => ConfirmResult | Promise<ConfirmResult>);
    details?: object;
    in_window?: { name?: string; size?: number }[];
    result?: SendwinResult | Error | (() => Promise<SendwinResult>);
    checks?: (SendwinRefusal | null)[];
    open_fails?: boolean;
    in_front?: boolean;
    stored?: unknown;
    write_fails_at?: number;
    sendwin?: false;
}

function send_under_test(options: Options = {}) {
    const log: string[] = [];
    const prompts: ConfirmRequest[] = [];
    const settings = { bridge: true, bridge_allow_send: true };
    const store: Record<string, unknown> = options.stored === undefined ? {} : { [SEND_LEDGER_KEY]: options.stored };
    const timers = fake_timers();
    let now = 1_000_000;
    let writes = 0;
    const storage = {
        local: {
            get: async (key: string) => structuredClone(key in store ? { [key]: store[key] } : {}),
            set: async (items: Record<string, unknown>) => {
                if (++writes === options.write_fails_at) throw new Error("disk full");
                Object.assign(store, structuredClone(items));
                log.push(`stored ${(items[SEND_LEDGER_KEY] as { state: string }[]).map(({ state }) => state).join(",")}`);
            },
        },
        onChanged: { addListener() {} },
    };
    const reads = [...(options.reads ?? [{}])];
    const checks = [...(options.checks ?? [null])];
    const next = <T>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]!);
    const deps: BridgeSendDeps = {
        api: {
            compose: { getComposeDetails: async () => ({ ...DETAILS, ...options.details }), listAttachments: async () => options.in_window ?? [{ name: "agenda.pdf", size: 49152 }] },
            messengerUtilities: { parseMailboxString: async (text) => text.split(",").map((entry) => ({ email: /<(.*)>/.exec(entry)?.[1] ?? entry.trim() })) },
        },
        sendwin:
            options.sendwin === false
                ? undefined
                : {
                      check: async () => (log.push("check"), next(checks)),
                      open: async () => {
                          log.push("open");
                          if (options.open_fails) throw new Error("no window");
                          return { tabId: 7 };
                      },
                      send: async () => {
                          log.push("send");
                          const { result = { outcome: "sent" } } = options;
                          if (result instanceof Error) throw result;
                          return typeof result === "function" ? result() : result;
                      },
                      close: async () => void log.push("close"),
                  },
        review: async () => {
            log.push("review");
            const read = await next(reads);
            if (read === null) throw new Error("Message not found: Meeting today");
            return read && { ...DRAFT, ...read };
        },
        ledger: create_send_ledger({ storage }, () => now),
        read_settings: async () => ({ ...settings }),
        request_confirm: async (request) => {
            log.push("prompt");
            prompts.push(request);
            return typeof options.answer === "function" ? options.answer() : (options.answer ?? "yes");
        },
        main_window_in_front: async () => options.in_front ?? true,
        timers,
        now_ms: () => now,
    };
    const service = create_bridge_send(deps);
    const send = (extra: object = {}) => service.send({ verb: "send", request_id: 1, id: ID, revision: REVISION, ...extra });
    /** The add-on after a restart: the same storage and nothing else. */
    const restart = () => create_bridge_send(deps);
    const states = () => ((store[SEND_LEDGER_KEY] ?? []) as { state: string }[]).map(({ state }) => state);
    return { service, send, restart, log, prompts, settings, states, timers, sends: () => log.filter((entry) => entry === "send").length, advance: (ms: number) => ((now += ms), timers.advance(ms)) };
}

const quiet = async <T>(run: () => Promise<T>): Promise<T> => {
    const { warn } = console;
    console.warn = () => {};
    return run().finally(() => (console.warn = warn));
};

test("a yes sends the draft: checked, asked, checked again, opened, checked again, recorded, sent", async () => {
    const mail = send_under_test();
    assert.deepEqual(await mail.send(), { ok: true, outcome: "sent" });
    assert.deepEqual(mail.log, ["review", "check", "prompt", "review", "check", "open", "review", "stored sending", "send", "stored sent"]);
});

test("the prompt names the sender, every address whole with the address first, the subject and the attachments", async () => {
    const mail = send_under_test();
    await mail.send();
    assert.deepEqual(mail.prompts, [{ action: "send", lines: ["From: me@example.org (Robin Example)", "To: dana@example.org (Dana)", "To: lee@example.org", "Cc: sam@example.org", "Bcc: audit@example.org", "Reply-To: team@example.org", "Subject: Meeting today", "Attachment: agenda.pdf (48 KB)"] }]);
});

test("the prompt shows a receipt request, a delivery notification and a business card, and cuts only the subject", () => {
    const lines = prompt_lines({ ...DRAFT, subject: "x".repeat(300), attachments: [], options: { ...NO_OPTIONS, return_receipt: true, delivery_status: true, vcard: true } });
    assert.deepEqual(lines.slice(-4), [`Subject: ${"x".repeat(200)}\u2026`, "Attachment: your business card (vCard)", "Asks for: a return receipt", "Asks for: a delivery status notification"]);
    const many = Array.from({ length: 20 }, (_, index) => ({ name: "", email: `${"a".repeat(60)}${index}@example.org` }));
    const shown = prompt_lines({ ...DRAFT, to: many });
    for (const { email } of many) assert.ok(shown.includes(`To: ${email}`));
});

const NOT_SENT_BEFORE_PROMPT: [string, Options, object][] = [
    ["a missing draft", { reads: [null] }, SEND_REFUSALS.unreadable],
    ["a draft that keeps changing", { reads: [undefined] }, SEND_REFUSALS.changed],
    ["another revision", { reads: [{ revision: "b".repeat(32) }] }, SEND_REFUSALS.changed],
    ["a blocker", { reads: [{ blocker: DRAFT_BLOCKERS.too_many_recipients }] }, { ok: false, outcome: "not_sent", message: DRAFT_BLOCKERS.too_many_recipients }],
    ["an attachment reminder", { reads: [{ options: { ...NO_OPTIONS, attachment_reminder: true } }] }, SEND_REFUSALS.attachment_reminder],
    ["Thunderbird offline", { checks: ["offline"] }, WINDOW_REFUSALS.offline],
    ["an open compose window", { checks: ["open_elsewhere"] }, WINDOW_REFUSALS.open_elsewhere],
    ["an identity that signs or encrypts", { checks: ["sign_or_encrypt"] }, WINDOW_REFUSALS.sign_or_encrypt],
    ["the mail window behind another", { in_front: false }, SEND_REFUSALS.not_in_front],
    ["no Experiment", { sendwin: false }, SEND_REFUSALS.unsupported],
    ["a record that cannot be read", { stored: { broken: true } }, SEND_REFUSALS.no_record],
];
for (const [name, options, refusal] of NOT_SENT_BEFORE_PROMPT) {
    test(`${name} is refused before the prompt`, async () => {
        const mail = send_under_test(options);
        assert.deepEqual(await mail.send(), refusal);
        assert.equal(mail.prompts.length, 0);
        assert.equal(mail.sends(), 0);
    });
}

test("a bad field, an unknown field and the settings off are refused with not_sent", async () => {
    const mail = send_under_test();
    for (const bad of [{ id: 0 }, { id: "42" }, { revision: "A".repeat(32) }, { revision: undefined }, { to: ["eve@example.org"] }]) assert.deepEqual(await mail.send(bad), SEND_REFUSALS.bad_request);
    for (const name of ["bridge", "bridge_allow_send"] as const) {
        mail.settings[name] = false;
        assert.deepEqual(await mail.send(), SEND_REFUSALS.off);
        mail.settings[name] = true;
    }
    assert.deepEqual(mail.log, []);
});

test("every refusal says not_sent, and only an unclear end says unknown", () => {
    for (const [name, reply] of Object.entries({ ...SEND_REFUSALS, ...WINDOW_REFUSALS })) assert.equal((reply as { outcome: string }).outcome, name === "unknown" ? "unknown" : "not_sent", name);
});

for (const [answer, refusal] of [["no", SEND_REFUSALS.denied], ["timeout", SEND_REFUSALS.timed_out], ["busy", SEND_REFUSALS.prompt_busy]] as const) {
    test(`${answer} on the prompt sends nothing and opens nothing`, async () => {
        const mail = send_under_test({ answer });
        assert.deepEqual(await mail.send(), refusal);
        assert.deepEqual(mail.log, ["review", "check", "prompt"]);
    });
}

const changed = { revision: "b".repeat(32) };
const NOT_SENT_AFTER_YES: [string, Options, object, boolean][] = [
    ["changed during the prompt", { reads: [{}, changed] }, SEND_REFUSALS.changed, false],
    ["deleted during the prompt", { reads: [{}, null] }, SEND_REFUSALS.unreadable, false],
    ["opened by the user during the prompt", { checks: [null, "open_elsewhere"] }, WINDOW_REFUSALS.open_elsewhere, false],
    ["changed while the window loads", { reads: [{}, {}, changed] }, SEND_REFUSALS.changed, true],
    ["a window that does not open", { open_fails: true }, SEND_REFUSALS.not_opened, true],
    ["another identity in the window", { details: { identityId: "id2" } }, SEND_REFUSALS.differs, true],
    ["another sender in the window", { details: { from: "eve@example.org" } }, SEND_REFUSALS.differs, true],
    ["a recipient more in the window", { details: { to: [...DETAILS.to, "eve@example.org"] } }, SEND_REFUSALS.differs, true],
    ["a mailing list in the window", { details: { cc: [{ type: "mailingList", id: "1" }] } }, SEND_REFUSALS.differs, true],
    ["a Bcc the identity adds", { details: { bcc: [...DETAILS.bcc, "me@example.org"] } }, SEND_REFUSALS.differs, true],
    ["another Reply-To", { details: { replyTo: [] } }, SEND_REFUSALS.differs, true],
    ["another subject", { details: { subject: "Meeting" } }, SEND_REFUSALS.differs, true],
    ["a newsgroup", { details: { newsgroups: ["comp.test"] } }, SEND_REFUSALS.differs, true],
    ["a receipt nobody was shown", { details: { returnReceipt: true } }, SEND_REFUSALS.differs, true],
    ["a business card nobody was shown", { details: { attachVCard: true } }, SEND_REFUSALS.differs, true],
    ["an attachment missing in the window", { in_window: [] }, SEND_REFUSALS.differs, true],
    ["an attachment of another size", { in_window: [{ name: "agenda.pdf", size: 1 }] }, SEND_REFUSALS.differs, true],
];
for (const [name, options, refusal, opened] of NOT_SENT_AFTER_YES) {
    test(`after the yes, ${name} sends nothing, closes the window and leaves no record`, async () => {
        const mail = send_under_test(options);
        assert.deepEqual(await mail.send(), refusal);
        assert.equal(mail.sends(), 0);
        assert.equal(mail.log.includes("close"), opened);
        assert.deepEqual(mail.states(), []);
        assert.equal(mail.service.in_progress(), false);
    });
}

test("a setting turned off during the prompt or while the window loads stops the send", async () => {
    const during = send_under_test({ answer: () => ((during.settings.bridge_allow_send = false), "yes") });
    assert.deepEqual(await during.send(), SEND_REFUSALS.off);
    assert.ok(!during.log.includes("open"));
    const loading = send_under_test({ reads: [{}, {}, Promise.resolve().then(() => ({})) as Promise<never>] });
    const sent = loading.send();
    while (!loading.log.includes("open")) await Promise.resolve();
    loading.settings.bridge = false;
    assert.deepEqual(await sent, SEND_REFUSALS.off);
    assert.deepEqual([loading.sends(), loading.log.at(-1)], [0, "close"]);
});

test("a repeat while the prompt shows or the mail is sent is refused, also once the caller is gone", async () => {
    let answer: (result: ConfirmResult) => void = () => {};
    let end: (result: SendwinResult) => void = () => {};
    const mail = send_under_test({ answer: () => new Promise((resolve) => (answer = resolve)), result: () => new Promise((resolve) => (end = resolve)) });
    const first = mail.send();
    await settle();
    assert.deepEqual(await mail.send(), SEND_REFUSALS.busy);
    assert.equal(mail.service.in_progress(), false, "no window is open while the prompt shows");
    answer("yes");
    await settle();
    assert.equal(mail.service.in_progress(), true);
    assert.deepEqual(await mail.send(), SEND_REFUSALS.busy);
    assert.deepEqual(await mail.send({ id: 43, revision: "c".repeat(32) }), SEND_REFUSALS.busy, "another draft waits too");
    end({ outcome: "sent" });
    assert.deepEqual(await first, { ok: true, outcome: "sent" });
    assert.deepEqual([mail.sends(), mail.prompts.length], [1, 1]);
    assert.equal(mail.service.in_progress(), false);
});

for (const [name, result, reply, repeat, state] of [
    ["sent", { outcome: "sent" }, { ok: true, outcome: "sent" }, SEND_REFUSALS.already_sent, "sent"],
    ["sent with no copy", { outcome: "sent_no_copy" }, { ok: true, outcome: "sent_no_copy" }, SEND_REFUSALS.already_sent, "sent"],
    ["an unclear end", { outcome: "unknown" }, SEND_REFUSALS.unknown, SEND_REFUSALS.maybe_sent, "unknown"],
    ["an error of the call", new Error("gone"), SEND_REFUSALS.unknown, SEND_REFUSALS.maybe_sent, "unknown"],
] as const) {
    test(`after ${name}, a repeat never sends, also after a restart and by the Message-ID alone`, async () => {
        const mail = send_under_test({ result });
        assert.deepEqual(await quiet(() => mail.send()), reply);
        assert.deepEqual(mail.states(), [state]);
        assert.deepEqual(await mail.send(), repeat);
        assert.deepEqual(await mail.restart().send({ verb: "send", request_id: 2, id: ID, revision: REVISION }), repeat);
        assert.deepEqual([mail.sends(), mail.prompts.length], [1, 1]);
    });
}

test("a draft recorded under its Message-ID is refused at another revision", async () => {
    const mail = send_under_test({ stored: [{ message_id: "v1@example.org", revision: "f".repeat(32), state: "sent", at_ms: 1 }] });
    assert.deepEqual(await mail.send(), SEND_REFUSALS.already_sent);
    const no_id = send_under_test({ reads: [{ message_id: "" }], stored: [{ message_id: "", revision: "f".repeat(32), state: "sent", at_ms: 1 }] });
    assert.deepEqual(await no_id.send(), { ok: true, outcome: "sent" }, "two drafts with no Message-ID are not the same draft");
});

test("the record is stored before the send starts, so a stop in the middle counts as maybe sent", async () => {
    const mail = send_under_test({ result: () => new Promise(() => {}) });
    void mail.send();
    await settle();
    assert.deepEqual(mail.log.slice(-2), ["stored sending", "send"]);
    assert.deepEqual(await mail.restart().send({ verb: "send", request_id: 2, id: ID, revision: REVISION }), SEND_REFUSALS.maybe_sent);
    assert.equal(mail.sends(), 1);
});

test("a record that cannot be written before the send stops it, and one that cannot be updated keeps the draft refused", async () => {
    const before = send_under_test({ write_fails_at: 1 });
    assert.deepEqual(await before.send(), SEND_REFUSALS.no_record);
    assert.equal(before.sends(), 0);
    const after = send_under_test({ write_fails_at: 2 });
    assert.deepEqual(await quiet(() => after.send()), { ok: true, outcome: "sent" });
    assert.deepEqual(await after.send(), SEND_REFUSALS.maybe_sent);
});

test("a send that surely failed names the reason, drops its record and can be tried again", async () => {
    const mail = send_under_test({ result: { outcome: "not_sent", refusal: "server" } });
    assert.deepEqual(await mail.send(), WINDOW_REFUSALS.server);
    assert.deepEqual(mail.states(), []);
    assert.deepEqual(await mail.send(), WINDOW_REFUSALS.server);
    assert.equal(mail.sends(), 2);
});

test("a read that stalls gives up in time for the host, frees the slot and never sends later", async () => {
    let finish: (read: never) => void = () => {};
    const mail = send_under_test({ reads: [{}, new Promise<never>((resolve) => (finish = resolve)), {}] });
    const first = mail.send();
    await settle();
    mail.advance(START_LIMIT_MS);
    assert.deepEqual(await first, SEND_REFUSALS.too_slow);
    finish({} as never);
    await settle();
    assert.equal(mail.sends(), 0);
    assert.deepEqual(await mail.send(), { ok: true, outcome: "sent" });
    assert.equal(mail.timers.pending(), 0);
});

test("the record holds ids, a state and a time of the newest drafts, and nothing of the mail", async () => {
    const store: Record<string, unknown> = {};
    const ledger = create_send_ledger({ storage: { local: { get: async () => structuredClone(store), set: async (items) => void Object.assign(store, items) }, onChanged: { addListener() {} } } }, () => 5);
    for (let index = 0; index <= MAX_LEDGER_ENTRIES; index++) await ledger.mark({ ...DRAFT, message_id: `m${index}`, revision: String(index) }, "sent");
    const entries = store[SEND_LEDGER_KEY] as object[];
    assert.equal(entries.length, MAX_LEDGER_ENTRIES);
    assert.deepEqual(entries[0], { message_id: `m${MAX_LEDGER_ENTRIES}`, revision: String(MAX_LEDGER_ENTRIES), state: "sent", at_ms: 5 });
});

test("the add-on still asks for no permission to send", () => {
    const manifest = JSON.parse(readFileSync(new URL("../src/manifest.json", import.meta.url), "utf8")) as { permissions: string[]; optional_permissions: string[] };
    assert.ok(![...manifest.permissions, ...manifest.optional_permissions].includes("compose.send"));
});
