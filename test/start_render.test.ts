import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { PageReaders } from "../src/start/lists.ts";
import type { PageSettings, RowActions } from "../src/start/render.ts";

const GLOBAL_NAMES = ["window", "document"] as const;
const original_globals = new Map(GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
// The page ticks every second for as long as it lives. The test stops every timer so the run can end.
const real_set_interval = globalThis.setInterval;
const timers: ReturnType<typeof setInterval>[] = [];
globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    const timer = real_set_interval(...args);
    timers.push(timer);
    return timer;
}) as typeof setInterval;
afterEach(() => {
    for (const timer of timers.splice(0)) clearInterval(timer);
    for (const [name, descriptor] of original_globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
    }
});

let module_copies = 0;
/** A copy of the render module per test, because the module keeps the page on screen. */
async function open_page() {
    const dom = new JSDOM("<!doctype html><body></body>", { url: "moz-extension://x/start/start.html", pretendToBeVisual: true });
    Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true });
    Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
    const render = (await import(`../src/start/render.ts?copy=${module_copies++}`)) as typeof import("../src/start/render.ts");
    return { dom, render };
}

const SETTINGS: PageSettings = {
    newtab_clock: true,
    newtab_clock_format: 12,
    newtab_date: true,
    newtab_command_hint: true,
    newtab_favorite_folders: true,
    newtab_favorite_folders_max: 8,
    newtab_recent_folders: false,
    newtab_recent_folders_max: 8,
    newtab_recent_tabs: true,
    newtab_recent_tabs_max: 8,
};

const READERS: PageReaders = {
    favorite_folders: async () => [{ id: "f1", accountId: "a1", path: "/Inbox", name: "Inbox" }],
    recent_folders: async () => [],
    tabs: async () => [{ id: 4, windowId: 2, index: 0, title: "Calendar", url: "about:blank", type: "calendar" }],
    account_names: async () => new Map([["a1", "Work"]]),
};

function actions() {
    const calls: string[] = [];
    const value: RowActions = {
        show_folder: async (folder) => void calls.push(`folder ${folder.id}`),
        show_tab: async (tab_id, window_id) => void calls.push(`tab ${tab_id} ${window_id}`),
    };
    return { calls, value };
}

const key = async () => ":";

test("enabled_widgets treats only false as off and picks the clock style", async () => {
    const { render } = await open_page();
    assert.deepEqual(render.enabled_widgets({ newtab_clock: false, newtab_date: false }), { clock: false, clock_style: "analog", date: false });
    assert.deepEqual(render.enabled_widgets({ newtab_clock: "digital", newtab_date: true }), { clock: true, clock_style: "digital", date: true });
    assert.equal(render.enabled_widgets({ newtab_clock: "analog", newtab_date: true }).clock_style, "analog");
});

test("the page draws the clock, the date, the lists and the command hint", async () => {
    const { dom, render } = await open_page();
    const stop = actions();
    await render.render_start_page(dom.window.document.body, SETTINGS, READERS, key, stop.value);
    const page = dom.window.document.querySelector(".desertfox-newtab");
    assert.ok(page?.querySelector("svg.clock"));
    assert.notEqual(page?.querySelector(".date")?.textContent, "");
    assert.deepEqual([...page!.querySelectorAll(".lists h4")].map((heading) => heading.textContent), ["Favorite folders", "Open tabs"]);
    assert.equal(page?.querySelectorAll("a.desertfox-card").length, 2);
    assert.equal(page?.querySelector(".command-hint kbd")?.textContent, ":");
    assert.equal((page?.querySelector(".command-hint") as HTMLElement).style.visibility, "");
});

test("a click on a folder card shows the folder and a click on a tab card switches to the tab", async () => {
    const { dom, render } = await open_page();
    const stop = actions();
    await render.render_start_page(dom.window.document.body, SETTINGS, READERS, key, stop.value);
    const [folder_card, tab_card] = [...dom.window.document.querySelectorAll<HTMLAnchorElement>("a.desertfox-card")];
    const folder_click = new dom.window.MouseEvent("click", { cancelable: true, bubbles: true });
    folder_card?.dispatchEvent(folder_click);
    tab_card?.click();
    assert.equal(folder_click.defaultPrevented, true);
    assert.deepEqual(stop.calls, ["folder f1", "tab 4 2"]);
});

test("the digital clock shows when asked, and the clock and date can both be off", async () => {
    const { dom, render } = await open_page();
    await render.render_start_page(dom.window.document.body, { ...SETTINGS, newtab_clock: "digital", newtab_clock_format: 24 }, READERS, key, actions().value);
    assert.ok(dom.window.document.querySelector(".digital-clock .digits"));
    await render.render_start_page(dom.window.document.body, { ...SETTINGS, newtab_clock: false, newtab_date: false, newtab_command_hint: false }, READERS, key, actions().value);
    const pages = dom.window.document.querySelectorAll(".desertfox-newtab");
    assert.equal(pages.length, 1);
    assert.equal(pages[0]?.querySelector(".time"), null);
    assert.equal(pages[0]?.querySelector(".command-hint"), null);
    assert.equal(pages[0]?.querySelectorAll("a.desertfox-card").length, 2);
});

test("a redraw swaps in the new page and leaves one page behind", async () => {
    const { dom, render } = await open_page();
    await render.render_start_page(dom.window.document.body, SETTINGS, READERS, key, actions().value);
    await render.render_start_page(dom.window.document.body, { ...SETTINGS, newtab_recent_tabs: false }, READERS, key, actions().value);
    assert.equal(dom.window.document.querySelectorAll(".desertfox-newtab").length, 1);
    assert.equal(dom.window.document.querySelectorAll("a.desertfox-card").length, 1);
});

test("the hint names the bound key, or says there is none", async () => {
    const { dom, render } = await open_page();
    await render.render_start_page(dom.window.document.body, SETTINGS, READERS, async () => ";", actions().value);
    assert.equal(dom.window.document.querySelector(".command-hint kbd")?.textContent, ";");
    await render.render_start_page(dom.window.document.body, SETTINGS, READERS, async () => undefined, actions().value);
    assert.equal(dom.window.document.querySelector(".command-hint")?.textContent, "the command line has no key");
});

test("a failed key read leaves the default key on the hint", async () => {
    const { dom, render } = await open_page();
    const warn = console.warn;
    console.warn = () => {};
    try {
        await render.render_start_page(dom.window.document.body, SETTINGS, READERS, async () => Promise.reject(new Error("storage")), actions().value);
    } finally {
        console.warn = warn;
    }
    assert.equal(dom.window.document.querySelector(".command-hint kbd")?.textContent, ":");
});
