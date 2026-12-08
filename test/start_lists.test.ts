import assert from "node:assert/strict";
import { test } from "node:test";
import { folder_rows, open_tab_rows, read_sections, recent_one_by_one } from "../src/start/lists.ts";
import type { ListSettings, PageReaders, ReadFolder, ReadTab } from "../src/start/lists.ts";
import { command_line_key } from "../src/start/command_key.ts";

const folder = (id: string, extra: Partial<ReadFolder> = {}): ReadFolder => ({ id, accountId: "a1", path: `/${id}`, name: id, ...extra });
const tab = (id: number, extra: Partial<ReadTab> = {}): ReadTab => ({ id, windowId: 1, index: id, title: `t${id}`, url: `about:blank#${id}`, type: "content", ...extra });

const settings = (extra: Partial<ListSettings> = {}): ListSettings => ({
    newtab_favorite_folders: false,
    newtab_favorite_folders_max: 8,
    newtab_recent_folders: false,
    newtab_recent_folders_max: 8,
    newtab_recent_tabs: false,
    newtab_recent_tabs_max: 8,
    ...extra,
});

const readers = (extra: Partial<PageReaders> = {}): PageReaders => ({
    favorite_folders: async () => [folder("Inbox")],
    recent_folders: async () => [folder("Sent")],
    tabs: async () => [tab(1)],
    account_names: async () => new Map([["a1", "Work"]]),
    ...extra,
});

test("a folder row shows the account on its second line and keeps the folder for the click", () => {
    const [row] = folder_rows([folder("Inbox")], 8, new Map([["a1", "Work"]]));
    assert.equal(row?.label, "Inbox");
    assert.equal(row?.host, "Work");
    assert.deepEqual(row?.target, { kind: "folder", folder: folder("Inbox") });
});

test("a folder row falls back to the account id and the path", () => {
    const [row] = folder_rows([{ id: "x", accountId: "a9", path: "/Deep/Box" }], 8);
    assert.equal(row?.label, "/Deep/Box");
    assert.equal(row?.host, "a9");
});

test("roots and search folders drop out, and the cap applies after that", () => {
    const rows = folder_rows([folder("root", { isRoot: true }), folder("search", { isVirtual: true }), folder("A"), folder("B"), folder("C")], 2);
    assert.deepEqual(rows.map((row) => row.label), ["A", "B"]);
    assert.deepEqual(folder_rows([folder("A")], 0), []);
});

test("open tabs list in window and tab order, name their kind and keep the tab for the click", () => {
    const rows = open_tab_rows([tab(3, { windowId: 2, index: 0 }), tab(2, { index: 1, type: "mail" }), tab(1, { index: 0, type: "messageDisplay" })], 8);
    assert.deepEqual(rows.map((row) => row.label), ["t1", "t2", "t3"]);
    assert.deepEqual(rows.map((row) => row.host), ["Message", "Mail", "Page"]);
    assert.deepEqual(rows[2]?.target, { kind: "tab", tab_id: 3, window_id: 2 });
});

test("a tab without an id or window is left out, and an unknown type names itself", () => {
    const rows = open_tab_rows([{ index: 0 }, tab(2, { type: "weird" })], 8);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.host, "weird");
});

test("every list is off by default and nothing is read", async () => {
    const read: string[] = [];
    const spy = readers({ favorite_folders: async () => (read.push("fav"), []), recent_folders: async () => (read.push("recent"), []), tabs: async () => (read.push("tabs"), []), account_names: async () => (read.push("names"), new Map()) });
    assert.deepEqual(await read_sections(settings(), spy), []);
    assert.deepEqual(read, []);
});

test("the lists come in a fixed order with their titles", async () => {
    const sections = await read_sections(settings({ newtab_favorite_folders: true, newtab_recent_folders: true, newtab_recent_tabs: true }), readers());
    assert.deepEqual(sections.map((section) => section.title), ["Favorite folders", "Recent folders", "Open tabs"]);
    assert.equal(sections[0]?.rows[0]?.host, "Work");
});

test("a max of 0 leaves the list out", async () => {
    const sections = await read_sections(settings({ newtab_recent_tabs: true, newtab_recent_tabs_max: 0 }), readers());
    assert.deepEqual(sections, []);
});

test("recent folders ask for more than the cap, so dropped roots do not shorten the list", async () => {
    let asked = 0;
    await read_sections(settings({ newtab_recent_folders: true, newtab_recent_folders_max: 3 }), readers({ recent_folders: async (limit) => ((asked = limit), []) }));
    assert.equal(asked, 6);
});

test("a reader that fails leaves only its list out", async () => {
    const sections = await read_sections(settings({ newtab_favorite_folders: true, newtab_recent_tabs: true }), readers({ favorite_folders: async () => Promise.reject(new Error("no permission")) }));
    assert.deepEqual(sections.map((section) => section.title), ["Open tabs"]);
});

test("a failed account read still lists the folders", async () => {
    const [section] = await read_sections(settings({ newtab_favorite_folders: true }), readers({ account_names: async () => Promise.reject(new Error("no")) }));
    assert.equal(section?.rows[0]?.host, "a1");
});

test("the command hint names the first key that opens the command line with no text", () => {
    const key = command_line_key({ normal: {} });
    assert.equal(key, ":");
});

test("a user binding that opens the command line with text is not the key to name", () => {
    assert.equal(command_line_key({ normal: { ":": null } }), ",,");
    assert.equal(command_line_key({ normal: { ":": null, ",,": null, ";": { id: "cmdline.open", args: { text: "open " } } } }), undefined);
    assert.equal(command_line_key({ normal: { ":": null, ",,": null, ";": { id: "cmdline.open" } } }), ";");
});

test("one folder that fails to answer drops out of the recent list and the rest list newest first", async () => {
    const times: Record<string, Date | undefined | "fail"> = { A: new Date(1000), B: "fail", C: new Date(3000), D: undefined, E: new Date(2000), F: new Date(4000) };
    const asked = async (item: ReadFolder) => {
        const time = times[item.id];
        if (time === "fail") throw new Error("no summary file");
        return time;
    };
    const found = await recent_one_by_one([folder("A"), folder("B"), folder("C"), folder("D"), folder("E"), folder("F"), folder("root", { isRoot: true })], asked, 3);
    assert.deepEqual(found.map((item) => item.id), ["F", "C", "E"]);
});
