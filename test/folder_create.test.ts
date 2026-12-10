import assert from "node:assert/strict";
import { test } from "node:test";
import { registry } from "../src/background/commands/index.ts";
import type { MailFolder } from "../src/background/handlers/displayed_folder.ts";
import { create_router } from "../src/background/router.ts";
import { fake_api } from "./fake_api.ts";

const root = (account: string): MailFolder => ({ id: `${account}:root`, accountId: account, path: "/", isRoot: true });
const folder = (account: string, path: string): MailFolder => ({ id: `${account}:${path}`, accountId: account, path });
const FOLDERS = [root("a1"), folder("a1", "/Inbox"), root("a2"), root("news")];
const ACCOUNTS = [{ id: "a1", type: "imap", name: "Home" }, { id: "a2", type: "imap", name: "Work" }, { id: "news", type: "nntp", name: "News" }];

function setup(extra: Parameters<typeof fake_api>[0] = {}) {
    const fake = fake_api({ folders: [...FOLDERS], accounts: ACCOUNTS, displayed: folder("a1", "/Inbox"), cannot_create_in: ["news"], ...extra });
    const run = (args: Record<string, string | boolean>) => create_router(registry, fake.api).run({ command: "folder.create", args, count: 1, windowId: 3, messageIds: [] });
    const creates = () => fake.calls.filter((call) => call.startsWith("folders.create"));
    const notices = () => fake.calls.filter((call) => call.startsWith("notify")).map((call) => call.slice(7));
    return { ...fake, run, creates, notices };
}

test("a path with no parent makes the folder under the root of the shown account", async () => {
    const { run, creates } = setup();
    await run({ path: "/Projects" });
    assert.deepEqual(creates(), ["folders.create a1:root Projects"]);
});

test("every missing level of a nested path is made, top down", async () => {
    const { run, creates } = setup();
    await run({ path: "Projects/2026/Q1" });
    assert.deepEqual(creates(), ["folders.create a1:root Projects", "folders.create a1:/Projects 2026", "folders.create a1:/Projects/2026 Q1"]);
});

test("a level that exists is used, and only the missing ones are made", async () => {
    const { run, creates } = setup({ folders: [...FOLDERS, folder("a1", "/Projects")] });
    await run({ path: "/Projects/2026" });
    assert.deepEqual(creates(), ["folders.create a1:/Projects 2026"]);
});

test("a folder that exists is a quiet success: nothing is made and nothing is said", async () => {
    const { run, creates, notices } = setup({ folders: [...FOLDERS, folder("a1", "/Projects")] });
    await run({ path: "/Projects" });
    assert.deepEqual(creates(), []);
    assert.deepEqual(notices(), []);
});

test("a made folder is announced with its path", async () => {
    const { run, notices } = setup();
    await run({ path: "/Projects" });
    assert.deepEqual(notices(), ["Created the folder /Projects."]);
});

test("--account picks the account by name, and the shown account is left alone", async () => {
    const { run, creates } = setup();
    await run({ path: "/Projects", account: "work" });
    assert.deepEqual(creates(), ["folders.create a2:root Projects"]);
});

test("an unknown account and a news account refuse, and make nothing", async () => {
    const { run, creates, notices } = setup();
    await run({ path: "/X", account: "Nowhere" });
    await run({ path: "/X", account: "News" });
    assert.deepEqual(notices(), ["There is no account named Nowhere.", "This account cannot hold folders."]);
    assert.deepEqual(creates(), []);
});

test("a path of only slashes refuses", async () => {
    const { run, creates, notices } = setup();
    await run({ path: "///" });
    assert.deepEqual(notices(), ["Name a folder."]);
    assert.deepEqual(creates(), []);
});

test("a create that lost a race to another create finds the folder and succeeds", async () => {
    const { api, run, creates, notices } = setup({ create_delay_ms: 5 });
    const racing = api.folders.create("a1:root", "Projects");
    await run({ path: "/Projects" });
    await racing;
    assert.equal(creates().length, 2);
    assert.deepEqual(notices(), [], "the run neither failed nor claimed the folder it did not make");
});

test("a lost race at a deeper level is rechecked at that level too", async () => {
    const { api, run, creates, notices } = setup({ create_delay_ms: 5 });
    const outer = api.folders.create("a1:root", "Projects");
    await outer;
    // The inner folder is made by another create while this run is between its lookup and its own create.
    const racing = api.folders.create("a1:/Projects", "2026");
    await run({ path: "/Projects/2026" });
    await racing;
    assert.equal(creates().filter((call) => call.endsWith("2026")).length, 2);
    assert.deepEqual(notices(), []);
});

test("two runs at once for one new path make each level once", async () => {
    const { run, creates } = setup({ create_delay_ms: 5 });
    await Promise.all([run({ path: "/Projects/2026" }), run({ path: "/Projects/2026" })]);
    assert.deepEqual(creates(), ["folders.create a1:root Projects", "folders.create a1:/Projects 2026"]);
});

test("a create that fails and left no folder behind passes its error on", async () => {
    const { api, run, notices } = setup();
    api.folders.create = async () => {
        throw new Error("The server refused the folder.");
    };
    await run({ path: "/Projects" });
    assert.equal(notices().length, 1);
    assert.match(notices()[0] ?? "", /The server refused the folder/);
});

test("on a server that holds new folders under /INBOX, a repeat and a deeper level follow the returned path", async () => {
    const { run, creates, notices } = setup({ inbox_namespace_in: ["a1"] });
    await run({ path: "/Projects/2026" });
    await run({ path: "/Projects/2026" });
    // The rerun costs one failed create per root child, and says nothing.
    assert.deepEqual(creates(), ["folders.create a1:root Projects", "folders.create a1:/INBOX/Projects 2026", "folders.create a1:root Projects"]);
    assert.deepEqual(notices(), ["Created the folder /INBOX/Projects/2026."]);
});

test("a lost race on a server with the /INBOX namespace finds the folder under /INBOX", async () => {
    const { api, run, notices } = setup({ inbox_namespace_in: ["a1"], create_delay_ms: 5 });
    const racing = api.folders.create("a1:root", "Projects");
    await run({ path: "/Projects" });
    await racing;
    assert.deepEqual(notices(), []);
});

test("a level another call made after the first lookup is used, and no create is sent", async () => {
    let made = false;
    const rows: MailFolder[] = [...FOLDERS];
    const { run, creates, notices } = setup({
        folders: rows,
        after_folder_query: (query, found) => {
            if (made || query.path !== "/Projects" || found.length > 0) return;
            made = true;
            rows.push(folder("a1", "/Projects"));
        },
    });
    await run({ path: "/Projects" });
    assert.deepEqual(creates(), []);
    assert.deepEqual(notices(), []);
});

test("a create that gets no answer in time refuses and names the folder", async () => {
    const { run, notices } = setup({ create_delay_ms: 200 });
    await run({ path: "/Projects" });
    assert.deepEqual(notices(), ["folder.create failed: Creating the folder /Projects timed out."]);
});

test("a parent that cannot hold subfolders fails and leaves no folder behind", async () => {
    const { run, creates, notices } = setup({ refuse_create_under: ["a1:/Inbox"] });
    await run({ path: "/Inbox/Child" });
    assert.deepEqual(notices(), ["folder.create failed: /Inbox cannot have subfolders."]);
    assert.equal(creates().length, 1);
});

test("a . or .. segment refuses", async () => {
    const { run, creates, notices } = setup();
    await run({ path: "/Projects/../X" });
    await run({ path: "./X" });
    assert.deepEqual(notices(), ["A folder name cannot be . or ..", "A folder name cannot be . or .."]);
    assert.deepEqual(creates(), []);
});

test("where INBOX is a normal folder, a child of it does not stand for the top-level folder of that name", async () => {
    const { run, creates, notices } = setup({ folders: [...FOLDERS, folder("a1", "/INBOX"), folder("a1", "/INBOX/Archive")] });
    await run({ path: "/Archive" });
    assert.deepEqual(creates(), ["folders.create a1:root Archive"]);
    assert.deepEqual(notices(), ["Created the folder /Archive."]);
});
