import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { ATTACHMENT_REFUSALS, MAX_ATTACHMENT_FILE_BYTES, READ_DEADLINE_MS, base64_of, create_attachment_file } from "../src/background/bridge/attachment_file.ts";
import type { AttachmentFileApi } from "../src/background/bridge/attachment_file.ts";
import { REF_SECRET_KEY, create_attachment_refs } from "../src/background/bridge/attachment_ref.ts";
import { create_bridge_reads } from "../src/background/bridge/reads.ts";
import type { ReadsApi, ShareSettings } from "../src/background/bridge/reads.ts";
import { fake_reads_api, parse_html } from "./fake_api.ts";
import { fake_timers, settle } from "./hud_fakes.ts";

const ALL_ON: ShareSettings = { bridge: true, bridge_share_headers: false, bridge_share_bodies: false, bridge_share_attachments: true, bridge_share_attachment_files: true, bridge_share_folders: false, bridge_share_contacts: false, bridge_allow_link_downloads: false, bridge_allow_drafts: false };
const PDF = Buffer.from("%PDF-1.7 some content");
const ENCRYPTED = { ok: false, message: "the message is encrypted, so its body never leaves Thunderbird" };
const BAD_REQUEST = { ok: false, message: "the request has a missing or bad field" };
const refused = (reason: keyof typeof ATTACHMENT_REFUSALS) => ({ ok: false, message: ATTACHMENT_REFUSALS[reason] });

function session_store() {
    const stored: Record<string, unknown> = {};
    let writes = 0;
    return { stored, writes: () => writes, get: async (key: string) => (key in stored ? { [key]: stored[key] } : {}), set: async (items: Record<string, unknown>) => void (writes++, Object.assign(stored, items)) };
}

const header = (id: number, extra: object = {}) => ({ id, folder: "a1://INBOX", headerMessageId: `m${id}@x.invalid`, author: "Ann <ann@x.invalid>", subject: `Subject ${id}`, date: new Date(Date.UTC(2026, 0, id)), ...extra });
const pdf_part = (extra: object = {}) => ({ name: "price.pdf", partName: "1.2", size: PDF.length, contentType: "application/pdf", type: "normal", ...extra });

function bridge_under_test(session = session_store()) {
    // A test changes the mailbox by changing these, between two frames or inside a call.
    const mailbox = {
        headers: [header(1), header(2)] as ReturnType<typeof header>[],
        full: {} as Record<number, object>,
        attachments: { 1: [pdf_part()], 2: [pdf_part()] } as Record<number, ReturnType<typeof pdf_part>[]>,
        files: { 1: { "1.1": new Blob(["the text of the message"]), "1.2": new Blob([PDF]) }, 2: { "1.2": new Blob([PDF]) } } as Record<number, Record<string, Blob>>,
    };
    const { api, calls } = fake_reads_api(mailbox);
    const settings = { ...ALL_ON };
    const timers = fake_timers();
    const refs = create_attachment_refs(session);
    const attachment_file = create_attachment_file({ api: api as unknown as AttachmentFileApi, refs, timers });
    const reads = create_bridge_reads({ api: api as unknown as ReadsApi, parse_html, refs, attachment_file, compose: async () => ({ ok: true }), read_settings: async () => ({ ...settings }), address_books_granted: async () => false });
    const list = async (id = 1) => ((await reads.read("attachments", { id })) as unknown as { attachments: { part: string; ref: string }[] }).attachments;
    const ref_of = async (id = 1, part = "1.2") => (await list(id)).find((row) => row.part === part)?.ref ?? "";
    const save = (ref: unknown, { id = 1, part = "1.2" }: { id?: unknown; part?: unknown } = {}) => reads.read("attachment", { id, part, ref });
    const content_reads = () => calls.filter((call) => call.startsWith("messages.getAttachmentFile"));
    return { mailbox, api, calls, settings, timers, list, ref_of, save, content_reads };
}

test("a listed attachment comes back whole, with its cleaned name", async () => {
    const { mailbox, ref_of, save } = bridge_under_test();
    mailbox.attachments[1] = [pdf_part({ name: "../inv\u202eoice.pdf" })];
    assert.deepEqual(await save(await ref_of()), { ok: true, name: "_inv_oice.pdf", size: PDF.length, content_type: "application/pdf", data: PDF.toString("base64") });
});

test("bad fields are refused before the settings and the mail are read", async () => {
    const good = "0".repeat(32);
    for (const [ref, target] of [[good, { id: "1" }], [good, { id: 0 }], [good, { part: "" }], [good, { part: 2 }], [undefined, {}], ["", {}], [good.slice(1), {}], ["G".repeat(32), {}], [`${good}\n`, {}]] as const) {
        const { save, calls, settings } = bridge_under_test();
        settings.bridge = false;
        assert.deepEqual(await save(ref, target), BAD_REQUEST, JSON.stringify([ref, target]));
        assert.deepEqual(calls, []);
    }
});

test("each of the three settings refuses the file on its own and no mail is read", async () => {
    for (const name of ["bridge", "bridge_share_attachments", "bridge_share_attachment_files"] as const) {
        const { ref_of, save, settings, calls } = bridge_under_test();
        const ref = await ref_of();
        calls.length = 0;
        settings[name] = false;
        const answer = await save(ref);
        assert.equal(answer.ok, false, name);
        assert.match((answer as { message: string }).message, new RegExp(name));
        assert.deepEqual(calls, []);
    }
});

test("a setting turned off during the read keeps the file in", async () => {
    for (const name of ["bridge", "bridge_share_attachments", "bridge_share_attachment_files"] as const) {
        const { api, ref_of, save, settings, content_reads } = bridge_under_test();
        const ref = await ref_of();
        const read_file = api.messages.getAttachmentFile;
        api.messages.getAttachmentFile = async (...args) => ((settings[name] = false), read_file(...args));
        const answer = await save(ref);
        assert.equal(content_reads().length, 1);
        assert.equal(answer.ok, false, name);
        assert.equal("data" in answer, false);
    }
});

test("the text of the message is no attachment, whatever ref comes with it", async () => {
    const { ref_of, save, content_reads } = bridge_under_test();
    assert.deepEqual(await save(await ref_of(), { part: "1.1" }), refused("no_such_part"));
    assert.deepEqual(content_reads(), []);
});

test("an encrypted message never reaches a call that decrypts", async () => {
    for (const full of [{ contentType: "message/rfc822", decryptionStatus: "skipped", parts: [] }, { contentType: "message/rfc822", parts: [{ contentType: "application/pkcs7-mime" }] }, { contentType: "message/rfc822", parts: [{ contentType: "text/plain", body: "-----BEGIN PGP MESSAGE-----" }] }]) {
        const { mailbox, save, calls } = bridge_under_test();
        mailbox.full[1] = full;
        assert.deepEqual(await save("0".repeat(32)), ENCRYPTED);
        assert.deepEqual(calls, ["messages.get 1", 'messages.getFull 1 {"decrypt":false}']);
    }
});

test("a message that looks plain until Thunderbird decrypts it gives no file", async () => {
    for (const status of ["success", "fail", "skipped", undefined]) {
        const { api, ref_of, save, content_reads } = bridge_under_test();
        const ref = await ref_of();
        api.messages.getFull = async (_id: number, options: object) => ({ contentType: "message/rfc822", decryptionStatus: (options as { decrypt: boolean }).decrypt ? status : "none", parts: [{ contentType: "text/plain", body: "the decrypted text" }] });
        assert.deepEqual(await save(ref), ENCRYPTED, String(status));
        assert.deepEqual(content_reads(), []);
    }
});

test("a message with only its headers is refused before its made-up body is read", async () => {
    const { mailbox, save, calls } = bridge_under_test();
    mailbox.headers[0] = header(1, { headersOnly: true });
    assert.deepEqual(await save("0".repeat(32)), refused("headers_only"));
    assert.deepEqual(calls, ["messages.get 1"]);
});

test("an attachment with no file in the message, and an attached message, are refused by reason", async () => {
    const cases: [object, keyof typeof ATTACHMENT_REFUSALS][] = [
        [{ type: "deleted" }, "deleted"],
        [{ type: "detached" }, "detached"],
        [{ type: "linked" }, "linked"],
        [{ type: "cloudFile" }, "linked"],
        // What Thunderbird 153 reports for the headers it writes itself: the type stays normal.
        [{ headers: { "x-mozilla-altered": ['AttachmentDeleted; date="Sun Feb 01 00:00:00 2026"'] } }, "deleted"],
        [{ contentType: "text/x-moz-deleted" }, "deleted"],
        [{ headers: { "x-mozilla-altered": ['AttachmentDetached; date="Sun Feb 01 00:00:00 2026"'], "x-mozilla-external-attachment-url": ["file:///tmp/price.pdf"] } }, "detached"],
        [{ headers: { "x-mozilla-external-attachment-url": ["https://x.invalid/price.pdf"] } }, "linked"],
        [{ headers: { "x-mozilla-cloud-part": ["cloudFile; url=file:///x"] } }, "linked"],
        [{ type: "some_new_type" }, "not_a_file"],
        [{ type: undefined }, "not_a_file"],
        [{ contentType: "message/rfc822" }, "attached_message"],
        [{ contentType: "Message/Global" }, "attached_message"],
    ];
    for (const [extra, reason] of cases) {
        const { mailbox, ref_of, save, content_reads } = bridge_under_test();
        mailbox.attachments[1] = [pdf_part(extra)];
        assert.deepEqual(await save(await ref_of()), refused(reason), JSON.stringify(extra));
        assert.deepEqual(content_reads(), []);
    }
});

test("the declared size is refused before the read and the real size after it", async () => {
    const { mailbox, ref_of, save, content_reads } = bridge_under_test();
    mailbox.attachments[1] = [pdf_part({ size: MAX_ATTACHMENT_FILE_BYTES + 1 })];
    assert.deepEqual(await save(await ref_of()), refused("too_large"));
    assert.deepEqual(content_reads(), []);

    mailbox.attachments[1] = [pdf_part({ size: MAX_ATTACHMENT_FILE_BYTES })];
    mailbox.files[1] = { "1.2": new Blob([new Uint8Array(MAX_ATTACHMENT_FILE_BYTES + 1)]) };
    assert.deepEqual(await save(await ref_of()), refused("too_large"));
    mailbox.files[1] = { "1.2": new Blob([new Uint8Array(MAX_ATTACHMENT_FILE_BYTES)]) };
    const answer = await save(await ref_of());
    assert.equal((answer as { size?: number }).size, MAX_ATTACHMENT_FILE_BYTES);
});

test("a file Thunderbird cannot read is a fixed refusal", async () => {
    const { mailbox, ref_of, save } = bridge_under_test();
    mailbox.files[1] = {};
    assert.deepEqual(await save(await ref_of()), refused("unreadable"));
});

test("every ref of a list is its own, and stays the same while nothing changes", async () => {
    const { mailbox, list } = bridge_under_test();
    mailbox.attachments[1] = [pdf_part(), pdf_part({ partName: "1.3" })];
    const refs = [...(await list(1)), ...(await list(2))].map((row) => row.ref);
    assert.equal(new Set(refs).size, 3);
    assert.deepEqual((await list(1)).map((row) => row.ref), refs.slice(0, 2));
});

test("a change of any field the ref covers refuses the old ref", async () => {
    const changes: [string, (mailbox: ReturnType<typeof bridge_under_test>["mailbox"]) => void][] = [
        ...["headerMessageId", "author", "subject"].map((name): [string, (mailbox: ReturnType<typeof bridge_under_test>["mailbox"]) => void] => [name, (mailbox) => (mailbox.headers[0] = header(1, { [name]: "other" }))]),
        ["date", (mailbox) => (mailbox.headers[0] = header(1, { date: new Date(0) }))],
        ...Object.entries({ name: "other.pdf", size: PDF.length + 1, contentType: "text/csv" }).map(([name, value]): [string, (mailbox: ReturnType<typeof bridge_under_test>["mailbox"]) => void] => [name, (mailbox) => (mailbox.attachments[1] = [pdf_part({ [name]: value })])]),
    ];
    for (const [name, change] of changes) {
        const { mailbox, ref_of, save, content_reads } = bridge_under_test();
        const ref = await ref_of();
        change(mailbox);
        assert.deepEqual(await save(ref), refused("changed"), name);
        assert.deepEqual(content_reads(), [], name);
    }
});

test("text that moves from one field to the next changes the ref", async () => {
    const refs = create_attachment_refs(undefined);
    const attachment = pdf_part();
    assert.notEqual(await refs.ref_of(header(1, { author: "ab", subject: "c" }), attachment), await refs.ref_of(header(1, { author: "a", subject: "bc" }), attachment));
    assert.notEqual(await refs.ref_of(header(1, { author: 'a","b', subject: "c" }), attachment), await refs.ref_of(header(1, { author: "a", subject: 'b","c' }), attachment));
});

test("the ref of one message does not open the same attachment of another", async () => {
    const { ref_of, save } = bridge_under_test();
    assert.deepEqual(await save(await ref_of(1), { id: 2 }), refused("changed"));
});

test("the ref tells apart two messages that differ only in their id", async () => {
    const refs = create_attachment_refs(undefined);
    assert.notEqual(await refs.ref_of(header(1), pdf_part()), await refs.ref_of({ ...header(1), id: 2 }, pdf_part()));
});

test("a moved message has no such id, so its ref opens nothing", async () => {
    const { mailbox, ref_of, save } = bridge_under_test();
    const ref = await ref_of();
    mailbox.headers.splice(0, 1);
    assert.deepEqual(await save(ref), { ok: false, message: "no such message" });
});

test("an id that names another message by the end of the read gives no file", async () => {
    const changes: [string, (mailbox: ReturnType<typeof bridge_under_test>["mailbox"]) => void][] = [
        ["another message", (mailbox) => (mailbox.headers[0] = header(1, { subject: "other" }))],
        ["another part", (mailbox) => (mailbox.attachments[1] = [pdf_part({ name: "other.pdf" })])],
        ["moved", (mailbox) => mailbox.headers.splice(0, 1)],
        ["encrypted", (mailbox) => (mailbox.full[1] = { contentType: "message/rfc822", decryptionStatus: "skipped" })],
    ];
    for (const [name, change] of changes) {
        const { mailbox, api, ref_of, save } = bridge_under_test();
        const ref = await ref_of();
        const read_file = api.messages.getAttachmentFile;
        api.messages.getAttachmentFile = async (...args) => {
            const file = await read_file(...args);
            change(mailbox);
            return file;
        };
        assert.deepEqual(await save(ref), refused("changed"), name);
    }
});

test("a new run of the application refuses the refs of the last one, and a restart of the background page keeps them", async () => {
    const session = session_store();
    const ref = await bridge_under_test(session).ref_of();
    assert.equal((await bridge_under_test(session).save(ref)).ok, true);
    assert.deepEqual(await bridge_under_test(session_store()).save(ref), refused("changed"));
});

test("two first uses at once agree on one secret, and a failed store is tried again", async () => {
    const session = session_store();
    const refs = create_attachment_refs(session);
    const [first, second] = await Promise.all([refs.ref_of(header(1), pdf_part()), refs.ref_of(header(1), pdf_part())]);
    assert.equal(first, second);
    assert.equal(session.writes(), 1);
    assert.match(String(session.stored[REF_SECRET_KEY]), /^[0-9a-f]{64}$/);

    let broken = true;
    const flaky = create_attachment_refs({ ...session, get: async (key) => (broken ? Promise.reject(new Error("no storage")) : session.get(key)) });
    await assert.rejects(flaky.ref_of(header(1), pdf_part()));
    broken = false;
    assert.equal(await flaky.ref_of(header(1), pdf_part()), first);
});

test("a second caller is refused at once, and the slot frees after a file and after a refusal", async () => {
    const { mailbox, api, ref_of, save, content_reads, timers } = bridge_under_test();
    const ref = await ref_of();
    let finish_read = (_file: Blob) => {};
    const file = new Promise<Blob>((resolve) => (finish_read = resolve));
    const read_file = api.messages.getAttachmentFile;
    api.messages.getAttachmentFile = async (...args) => (void read_file(...args), file);
    const first = save(ref);
    while (content_reads().length === 0) await settle();
    assert.deepEqual(await save(ref), refused("busy"));
    assert.equal(content_reads().length, 1);
    finish_read(new Blob([PDF]));
    assert.equal((await first).ok, true);

    mailbox.attachments[1] = [];
    assert.deepEqual(await save(ref), refused("no_such_part"));
    assert.deepEqual(await save(ref), refused("no_such_part"));
    assert.equal(timers.pending(), 0);
});

test("a read that hangs is refused at its deadline and frees the slot", async () => {
    const { api, ref_of, save, timers } = bridge_under_test();
    const ref = await ref_of();
    const read_file = api.messages.getAttachmentFile;
    api.messages.getAttachmentFile = () => new Promise(() => {});
    const hung = save(ref);
    await settle();
    timers.advance(READ_DEADLINE_MS);
    assert.deepEqual(await hung, refused("timed_out"));
    api.messages.getAttachmentFile = read_file;
    assert.equal((await save(ref)).ok, true);
});

test("an abandoned read stops at its next step and never touches a newer one", async () => {
    // Each call that a slow server can hold up, at its first use in a save.
    for (const slow of ["get", "getFull", "listAttachments", "getAttachmentFile"] as const) {
        const { api, calls, ref_of, save, timers } = bridge_under_test();
        const ref = await ref_of();
        const messages = api.messages as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
        const answer = messages[slow] as (...args: unknown[]) => Promise<unknown>;
        let encoded = 0;
        const file = new Blob([PDF]);
        file.slice = (...args) => (encoded++, Blob.prototype.slice.apply(file, args));
        const releases: (() => void)[] = [];
        messages[slow] = async (...args) => {
            const value = slow === "getAttachmentFile" ? (await answer(...args), file) : await answer(...args);
            await new Promise<void>((resolve) => releases.push(resolve));
            return value;
        };
        const old = save(ref);
        while (releases.length === 0) await settle();
        timers.advance(READ_DEADLINE_MS);
        assert.deepEqual(await old, refused("timed_out"), slow);

        // A newer read holds the slot while the old one comes back.
        const newer = save(ref);
        while (releases.length === 1) await settle();
        const before = calls.length;
        releases[0]?.();
        for (let turn = 0; turn < 20; turn++) await settle();
        assert.equal(calls.length, before, `${slow}: the old read made another call`);
        assert.equal(encoded, 0, slow);
        assert.deepEqual(await save(ref), refused("busy"), slow);

        messages[slow] = answer;
        releases[1]?.();
        assert.equal((await newer).ok, true, slow);
    }
});

test("a deadline during the encoding stops it at the next slice", async () => {
    const abandoned = new AbortController();
    const file = new Blob([new Uint8Array(3 * 768 * 1024)]);
    let slices = 0;
    file.slice = (...args) => {
        if (++slices === 2) abandoned.abort();
        return Blob.prototype.slice.apply(file, args);
    };
    await assert.rejects(base64_of(file, abandoned.signal));
    assert.equal(slices, 2);
});

test("base64 matches the bytes at every slice edge", async () => {
    const slice = 768 * 1024;
    for (const size of [0, 1, 2, 3, slice - 1, slice, slice + 1, 2 * slice + 2]) {
        const bytes = randomBytes(size);
        assert.ok((await base64_of(new Blob([bytes]))) === bytes.toString("base64"), `${size} bytes`);
    }
});
