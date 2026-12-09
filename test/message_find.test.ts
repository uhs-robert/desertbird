import assert from "node:assert/strict";
import { test } from "node:test";
import { registry } from "../src/background/commands/index.ts";
import { message_background_commands } from "../src/background/commands/tab_keymaps.ts";
import { create_body_requests } from "../src/background/body_requests.ts";
import type { BodyRequestApi } from "../src/background/body_requests.ts";
import { create_router } from "../src/background/router.ts";
import { check_args } from "../vendor/desertfox/registry/check_args.ts";
import { fake_api } from "./fake_api.ts";
import type { KeysInvocation } from "../src/shared/protocol.ts";
import type { MessageFindApi } from "../src/background/handlers/message_find.ts";

const find = (pattern: unknown) => ({ command: "search.message", args: { pattern } as never, count: 1, windowId: 3, messageIds: [] });
const find_word = (direction?: string) => ({ command: "search.word", args: (direction ? { direction } : {}) as never, count: 1, windowId: 3, messageIds: [] });
const notifications = (calls: string[]) => calls.filter((call) => call.startsWith("notify"));

type ChromeReply = { found: boolean; word?: string; other?: boolean } | null;

/** The router with the find API added to the fake: the tab list, the body script's answer and the answer of `pages.find`, which is null (a tab pages.js does not find in) unless given. */
function find_router(reply: { found: boolean; word?: string; other?: boolean } | "none" | "throws", tabs: { id?: number; url?: string }[] = [{ id: 7 }], chrome_reply: ChromeReply = null) {
    const base = fake_api();
    const sent: string[] = [];
    const pages_api: MessageFindApi["pages"] = { find: async (args) => (sent.push(`pages ${JSON.stringify(args)}`), chrome_reply) };
    const tabs_api: MessageFindApi["tabs"] = {
        query: async (query) => (base.calls.push(`tabs.query ${query.windowId}`), tabs),
        sendMessage: async (tab_id, message) => {
            sent.push(`${tab_id} ${JSON.stringify(message)}`);
            if (reply === "throws") throw new Error("Could not establish connection. Receiving end does not exist.");
            return reply === "none" ? undefined : reply;
        },
    };
    const router = create_router(registry, { ...base.api, tabs: tabs_api, pages: pages_api, runtime: { getURL: (path: string) => `moz-extension://own-id/${path}` } } as never);
    return { router, calls: base.calls, sent };
}

test("search.message is a background command named find with one required text param", () => {
    const command = registry.get("search.message")!;
    assert.equal(command.runs_in, "background");
    assert.equal(command.name, "find");
    assert.equal(check_args(command, {}).ok, false);
    assert.equal(check_args(command, { pattern: "   " }).ok, false, "the one validator refuses blank text");
    assert.equal(check_args(command, { pattern: "invoice 42" }).ok, true);
    assert.equal(check_args(command, { pattern: 4 as never }).ok, false);
});

test("the handler asks pages.js first and sends the pattern to the body script of the front tab when pages.js has no message to search", async () => {
    const { router, sent, calls } = find_router({ found: true });
    await router.run(find("invoice"));
    assert.deepEqual(sent, ['pages {"windowId":3,"pattern":"invoice"}', '7 {"type":"body.find","pattern":"invoice"}']);
    assert.deepEqual(notifications(calls), []);
});

test("a message tab or a message window finds through pages.js alone, and its answer refuses as the body script's does", async () => {
    const found = find_router("throws", [{ id: 7 }], { found: true });
    await found.router.run(find("invoice"));
    await found.router.run(find_word("backward"));
    assert.deepEqual(found.sent, ['pages {"windowId":3,"pattern":"invoice"}', 'pages {"windowId":3,"backwards":true}']);
    for (const [chrome_reply, run, expected] of [
        [{ found: false }, find("zzz"), '"zzz" is not in the message.'],
        [{ found: false, word: "" }, find_word(), "Select a word or find one first."],
        [{ found: true, word: "cat", other: false }, find_word(), '"cat" has no other match.'],
    ] as const) {
        const setup = find_router("throws", [{ id: 7 }], chrome_reply);
        await setup.router.run(run);
        assert.deepEqual(notifications(setup.calls), [`notify ${expected}`]);
        assert.ok(setup.sent.every((line) => line.startsWith("pages ")), "no send to the tab");
    }
});

test("a tab of the add-on's own pages skips pages.find and keeps the page script's find, and every other URL asks pages.js first", async () => {
    for (const url of ["moz-extension://own-id/help/help.html", "moz-extension://own-id/settings/index.html#keys", "moz-extension://own-id/start/start.html"]) {
        const own = find_router({ found: true }, [{ id: 7, url }], { found: true });
        await own.router.run(find("invoice"));
        await own.router.run(find_word());
        assert.deepEqual(own.sent, ['7 {"type":"body.find","pattern":"invoice"}', '7 {"type":"body.find","source":"word","backwards":false}'], url);
    }
    for (const url of ["https://example.org/", "moz-extension://other-id/page.html", "about:blank"]) {
        const other = find_router({ found: true }, [{ id: 7, url }], { found: true });
        await other.router.run(find("invoice"));
        assert.deepEqual(other.sent, ['pages {"windowId":3,"pattern":"invoice"}'], url);
    }
});

test("a web page tab says page in its refusals, and a message says message", async () => {
    const web = find_router("none", [{ id: 7, url: "https://example.org/" }], { found: false });
    await web.router.run(find("zzz"));
    const chrome_tab = find_router("none", [{ id: 7, url: "https://example.org/" }], null);
    await chrome_tab.router.run(find("zzz"));
    const no_tab = find_router("none", [], null);
    await no_tab.router.run(find("zzz"));
    assert.deepEqual([...notifications(web.calls), ...notifications(chrome_tab.calls), ...notifications(no_tab.calls)], ['notify "zzz" is not in the page.', "notify No page is shown to search.", "notify This window has no message to search."]);
});

test("no match, no message and no tab each end in a notification", async () => {
    for (const [setup, expected] of [
        [find_router({ found: false }), '"zzz" is not in the message.'],
        [find_router("throws"), "No message is shown to search."],
        [find_router("none"), "No message is shown to search."],
        [find_router({ found: true }, []), "This window has no message to search."],
    ] as const) {
        await setup.router.run(find("zzz"));
        assert.deepEqual(notifications(setup.calls), [`notify ${expected}`]);
    }
});

test("search.word sends the direction of the key to the body script and refuses with no word or no other match", async () => {
    const forward = find_router({ found: true, word: "cat", other: true });
    await forward.router.run(find_word());
    const backward = find_router({ found: true, word: "cat", other: true });
    await backward.router.run(find_word("backward"));
    assert.deepEqual([...forward.sent, ...backward.sent], ['pages {"windowId":3,"backwards":false}', '7 {"type":"body.find","source":"word","backwards":false}', 'pages {"windowId":3,"backwards":true}', '7 {"type":"body.find","source":"word","backwards":true}']);
    assert.deepEqual([...notifications(forward.calls), ...notifications(backward.calls)], []);
    for (const [setup, expected] of [
        [find_router({ found: false, word: "" }), "Select a word or find one first."],
        [find_router({ found: true, word: "cat", other: false }), '"cat" has no other match.'],
        [find_router({ found: false, word: "cat", other: false }), '"cat" has no other match.'],
        [find_router("none"), "No message is shown to search."],
        [find_router({ found: true, word: "cat", other: true }, []), "This window has no message to search."],
    ] as const) {
        await setup.router.run(find_word());
        assert.deepEqual(notifications(setup.calls), [`notify ${expected}`]);
    }
});

test("a blank pattern never reaches the handler", async () => {
    const { router, sent, calls } = find_router({ found: true });
    await router.run(find(" "));
    assert.deepEqual(sent, []);
    assert.equal(notifications(calls).length, 1);
});

test("the typed line find invoice runs search.message", async () => {
    const { parse_command_line } = await import("../vendor/desertfox/registry/command_line.ts");
    const parsed = parse_command_line(registry, "find invoice 42");
    assert.equal(parsed.kind, "invocation");
    if (parsed.kind === "invocation") assert.deepEqual([parsed.invocation.id, parsed.invocation.args], ["search.message", { pattern: "invoice 42" }]);
});

function body_requests(window_type: string, displayed = [{ id: 11 }, { id: 12 }]) {
    const calls: string[] = [];
    const ran: KeysInvocation[] = [];
    const api: BodyRequestApi = {
        messageDisplay: { getDisplayedMessages: async (tab_id) => (calls.push(`displayed ${tab_id}`), displayed) },
        windows: { get: async (window_id) => (calls.push(`windows.get ${window_id}`), { type: window_type }) },
        notifications: { create: async (_id, notification) => (calls.push(`notify ${notification.message}`), "n1") },
    };
    const handle = create_body_requests({ api, allowed: async () => message_background_commands(), run: async (invocation) => (ran.push(invocation), true) });
    return { handle, calls, ran };
}

const sender = { tab: { id: 5, windowId: 9 } };
const open_line = { type: "body.invoke", command: "cmdline.open", args: { text: "find " }, count: 1 };

test("only the commands a message key binds are allowed", () => {
    const allowed = message_background_commands();
    for (const id of ["cmdline.open", "pane.focus", "msg.archive", "msg.delete", "msg.reply", "msg.yank", "tab.close", "tab.next", "tab.prev", "app.open_page"]) assert.ok(allowed.has(id), id);
    for (const id of ["motion.down", "folder.read_all", "thread.expand", "sort.set", "step.unread"]) assert.equal(allowed.has(id), false, id);
});

test("body.invoke runs the command on the window and the messages of the sender, not on ones the message names", async () => {
    const { handle, ran } = body_requests("normal");
    await handle({ ...open_line, windowId: 1, messageIds: [99] }, sender);
    assert.deepEqual(ran, [{ command: "cmdline.open", args: { text: "find " }, count: 1, windowId: 9, messageIds: [11, 12] }]);
});

test("body.invoke runs a mail command on the displayed message of the sender's window", async () => {
    const { handle, ran } = body_requests("messageDisplay");
    await handle({ type: "body.invoke", command: "msg.delete", args: {}, count: 1 }, sender);
    await handle({ type: "body.invoke", command: "tab.close", args: {}, count: 1 }, sender);
    assert.deepEqual(ran, [
        { command: "msg.delete", args: {}, count: 1, windowId: 9, messageIds: [11, 12] },
        { command: "tab.close", args: {}, count: 1, windowId: 9, messageIds: [11, 12] },
    ]);
});

test("a mail key with no displayed message refuses with a notification and acts on nothing", async () => {
    const base = fake_api();
    const router = create_router(registry, base.api);
    const refusing = create_body_requests({ api: { messageDisplay: { getDisplayedMessages: async () => [] }, windows: { get: async () => ({ type: "normal" }) }, notifications: { create: async (_id, notification) => (base.calls.push(`notify ${notification.message}`), "n1") } }, allowed: async () => message_background_commands(), run: (invocation) => router.run(invocation) });
    for (const command of ["msg.delete", "msg.archive"]) await refusing({ type: "body.invoke", command, args: {}, count: 1 }, sender);
    assert.equal(notifications(base.calls).length, 2);
    assert.equal(base.calls.some((call) => /messages\.(delete|archive)/.test(call)), false);
});

test("body.invoke from a page of the add-on runs the key with no messages when the tab shows none", async () => {
    const ran: KeysInvocation[] = [];
    const api: BodyRequestApi = { messageDisplay: { getDisplayedMessages: async () => Promise.reject(new Error("not a message tab")) }, windows: { get: async () => ({ type: "normal" }) }, notifications: { create: async () => "n1" } };
    const handle = create_body_requests({ api, allowed: async () => message_background_commands(), run: async (invocation) => (ran.push(invocation), true) });
    await handle({ type: "body.invoke", command: "tab.close", args: {}, count: 1 }, sender);
    assert.deepEqual(ran, [{ command: "tab.close", args: {}, count: 1, windowId: 9, messageIds: [] }]);
});

test("body.invoke in a message window opens the command line on the window and its displayed messages, with no refusal", async () => {
    const { handle, ran, calls } = body_requests("messageDisplay");
    await handle({ ...open_line, args: { text: "tag " } }, sender);
    assert.deepEqual(ran, [{ command: "cmdline.open", args: { text: "tag " }, count: 1, windowId: 9, messageIds: [11, 12] }]);
    assert.deepEqual(notifications(calls), []);
});

test("body.invoke drops a command no message key binds, a request with no tab and a malformed request", async () => {
    const { handle, ran } = body_requests("normal");
    await handle({ ...open_line, command: "folder.read_all" }, sender);
    await handle({ ...open_line, command: "motion.down" }, sender);
    await handle(open_line, {});
    assert.deepEqual(ran, []);
    for (const bad of [{ ...open_line, count: 0 }, { ...open_line, args: [] }, { ...open_line, command: 4 }, { type: "cmdline.hello", windowId: 1 }, null, "x"]) assert.equal(handle(bad, sender), undefined);
});

test("a body.invoke command with a bad arg is refused by the one validator in the router", async () => {
    const base = fake_api();
    const router = create_router(registry, base.api);
    await router.run({ command: "cmdline.open", args: { text: 5 } as never, count: 1, windowId: 3, messageIds: [] });
    assert.equal(notifications(base.calls).length, 1);
    assert.equal(base.calls.some((call) => call.startsWith("cmdline.begin")), false);
});
