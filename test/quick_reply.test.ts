import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { check_args } from "../vendor/desertfox/registry/check_args.ts";
import { create_body_requests } from "../src/background/body_requests.ts";
import type { BodyRequestApi } from "../src/background/body_requests.ts";
import { DEFAULT_KEYMAP, registry } from "../src/background/commands/index.ts";
import { message_background_commands } from "../src/background/commands/tab_keymaps.ts";
import { insert_into_html, insert_into_plain } from "../src/background/compose_insert.ts";
import { create_quick_reply_store, migrate_quick_reply_record, QUICK_REPLY_STORAGE_KEY } from "../src/background/quick_reply_store.ts";
import { create_router } from "../src/background/router.ts";
import { CITE_LINE, CURSOR_LINE, QUOTE, REPLY_ABOVE, REPLY_ABOVE_BREAKS, REPLY_ABOVE_SIGNATURE_BELOW, REPLY_ABOVE_UNSIGNED, REPLY_BELOW, SIGNATURE_ABOVE, SIGNATURE_BELOW, body_of } from "./compose_bodies.ts";
import { fake_api, fake_storage } from "./fake_api.ts";

// The compose insert parses the HTML body with the page's `DOMParser`.
(globalThis as { DOMParser?: unknown }).DOMParser = new JSDOM("").window.DOMParser;

const inner_body = (html: string): string => new JSDOM(html).window.document.body.innerHTML;
const inserted_into = (html: string): string => inner_body(insert_into_html(html, "Hi"));
const parts = (...nodes: string[]): string => inner_body(body_of(...nodes));
const TEXT = "<div>Hi</div>";

const invocation = (slot: number) => ({ command: "msg.reply_with", args: { slot }, windowId: 1, messageIds: [5], count: 1 });
const MESSAGES = [{ id: 5, headerMessageId: "m5", folder: { accountId: "a1" } }];

test("g r 1 to g r 9 bind msg.reply_with with the slot", () => {
    const normal = DEFAULT_KEYMAP.normal ?? {};
    for (let slot = 1; slot <= 9; slot++) assert.deepEqual(normal[`gr${slot}`], { id: "msg.reply_with", args: { slot }, label: `Slot ${slot}` });
});

test("the slot is checked by the param schema", () => {
    const command = registry.get("msg.reply_with")!;
    assert.equal(check_args(command, { slot: 9 }).ok, true);
    assert.equal(check_args(command, { slot: 0 }).ok, false);
    assert.equal(check_args(command, { slot: 10 }).ok, false);
    assert.equal(check_args(command, {}).ok, false);
});

test("a filled slot opens a reply and puts the text above the quote in plain compose", async () => {
    const { api, calls } = fake_api({ messages: MESSAGES, quick_replies: ["", "Thanks.\nI will look."] });
    await create_router(registry, api).run(invocation(2));
    assert.deepEqual(calls.filter((call) => call.startsWith("compose.")), [
        "compose.beginReply 5 replyToSender i1",
        "compose.getComposeDetails 7",
        `compose.setComposeDetails 7 ${JSON.stringify({ plainTextBody: "Thanks.\nI will look.\n\nOn x wrote:\n> quoted" })}`,
    ]);
    assert.equal(calls.some((call) => call.startsWith("notify")), false);
});

test("an empty slot refuses with a message and opens nothing", async () => {
    const { api, calls } = fake_api({ messages: MESSAGES, quick_replies: ["", "  \n"] });
    await create_router(registry, api).run(invocation(2));
    await create_router(registry, api).run(invocation(5));
    assert.deepEqual(calls.filter((call) => call.startsWith("notify")), ["notify Quick reply 2 is empty. Write it on the Settings page.", "notify Quick reply 5 is empty. Write it on the Settings page."]);
    assert.equal(calls.some((call) => call.startsWith("compose.")), false);
});

test("plain insert keeps the quote and drops the leading blank lines of the draft", () => {
    assert.equal(insert_into_plain("\n\nOn x wrote:\n> q\n\n-- \nsig", "Hi"), "Hi\n\nOn x wrote:\n> q\n\n-- \nsig");
});

test("in a reply above the quote the text replaces the cursor line, ahead of the signature and the quote", () => {
    assert.equal(inserted_into(REPLY_ABOVE), parts(TEXT, CURSOR_LINE, SIGNATURE_ABOVE, CITE_LINE, QUOTE));
    assert.equal(inserted_into(REPLY_ABOVE_SIGNATURE_BELOW), parts(TEXT, CURSOR_LINE, CITE_LINE, QUOTE, SIGNATURE_BELOW));
    assert.equal(inserted_into(REPLY_ABOVE_UNSIGNED), parts(TEXT, CURSOR_LINE, CITE_LINE, QUOTE));
    assert.equal(inserted_into(REPLY_ABOVE_BREAKS), parts(TEXT, CURSOR_LINE, SIGNATURE_ABOVE, "<br>", CITE_LINE, QUOTE, "<br>"));
});

test("typed text above a reply's quote is no cursor line and stays", () => {
    assert.equal(inserted_into(body_of("typed", "<br>", CITE_LINE, QUOTE)), parts("typed", "<br>", TEXT, CURSOR_LINE, CITE_LINE, QUOTE));
});

test("a paragraph with content at the top of a reply is no cursor line and stays", () => {
    for (const typed of ["<p>typed</p>", "<p>typed<br></p>"]) assert.equal(inserted_into(body_of(typed, CITE_LINE, QUOTE)), parts(typed, TEXT, CURSOR_LINE, CITE_LINE, QUOTE));
});

test("a reply below the quote and a new message keep their blank lines", () => {
    assert.equal(inserted_into(REPLY_BELOW), parts(TEXT, CURSOR_LINE, CITE_LINE, QUOTE, CURSOR_LINE, SIGNATURE_BELOW));
    assert.equal(inserted_into(body_of(CURSOR_LINE, SIGNATURE_BELOW)), parts(TEXT, CURSOR_LINE, CURSOR_LINE, SIGNATURE_BELOW));
});

test("the store keeps nine slots, pads short lists and drops bad entries", async () => {
    const storage = fake_storage();
    const store = create_quick_reply_store({ storage: storage.api });
    assert.deepEqual(await store.read_all(), Array(9).fill(""));
    await store.write_all(["one", "two"]);
    assert.equal(await store.read_slot(2), "two");
    assert.equal(await store.read_slot(9), "");
    assert.equal((storage.data[QUICK_REPLY_STORAGE_KEY] as { slots: string[] }).slots.length, 9);
    assert.deepEqual(migrate_quick_reply_record({ record_version: 1, slots: ["a", 3] })?.slots.slice(0, 3), ["a", "", ""]);
    assert.equal(migrate_quick_reply_record({ record_version: 2, slots: [] }), undefined);
    assert.equal(migrate_quick_reply_record(undefined), undefined);
});

test("write_slot changes its one slot, and two quick writes both land", async () => {
    const storage = fake_storage();
    const store = create_quick_reply_store({ storage: storage.api });
    await store.write_all(["a", "b", "c"]);
    await Promise.all([store.write_slot(1, "first"), store.write_slot(3, "third"), store.write_slot(1, "first again")]);
    assert.deepEqual((storage.data[QUICK_REPLY_STORAGE_KEY] as { slots: string[] }).slots.slice(0, 4), ["first again", "b", "third", ""]);
});

test("g r 1 pressed in a message tab replies to the displayed message and not to the mail tab selection", async () => {
    const { api, calls } = fake_api({ messages: [...MESSAGES, { id: 9, headerMessageId: "m9", folder: { accountId: "a1" } }], quick_replies: ["Thanks."] });
    const router = create_router(registry, api);
    // The mail tab selects message 5. The message tab shows message 9, and the body request reads its own tab.
    const handle = create_body_requests({
        api: { messageDisplay: { getDisplayedMessages: async (tab_id: number) => (tab_id === 40 ? [{ id: 9 }] : [{ id: 5 }]) }, windows: { get: async () => ({ type: "normal" }) }, notifications: api.notifications } as unknown as BodyRequestApi,
        allowed: async () => message_background_commands(),
        run: (request) => router.run(request),
    });
    await handle({ type: "body.invoke", command: "msg.reply_with", args: { slot: 1 }, count: 1 }, { tab: { id: 40, windowId: 1 } });
    assert.deepEqual(calls.filter((call) => call.startsWith("compose.beginReply")), ["compose.beginReply 9 replyToSender i1"]);
});
