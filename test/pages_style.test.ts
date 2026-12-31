import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { THEME_STORAGE_KEY } from "../src/shared/theme_css.ts";

const root = join(import.meta.dirname, "..");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

const GLOBAL_NAMES = ["window", "document", "location", "messenger"] as const;
const original_globals = new Map(GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
afterEach(() => {
    for (const [name, descriptor] of original_globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
    }
});

/** Runs the real script of an own page against its real html (links and scripts dropped) with a storage that holds the stored look. `hold_first_read` keeps the first theme reads open until `release_first_read` runs. */
async function open_own_page(page: "settings" | "help", style: string | undefined, hold_first_read = false) {
    // Both pages are routes of the help site: `home.html` and `main.ts`.
    const html = readFileSync(join(root, "src", "help", "home.html"), "utf8").replace(/<link[^>]*>|<script[^>]*><\/script>/g, "");
    const dom = new JSDOM(html, { url: `moz-extension://x/help/home.html#/${page === "help" ? "commands" : "settings"}` });
    const listeners: Listener[] = [];
    let stored: unknown = style === undefined ? undefined : { dark: {}, light: {}, ui_style: style };
    let release_first_read = () => {};
    const first_read = new Promise<void>((resolve) => void (release_first_read = resolve));
    let theme_reads = 0;
    const messenger = {
        storage: {
            local: {
                get: async (keys?: unknown) => {
                    if (keys === THEME_STORAGE_KEY) {
                        const snapshot = stored;
                        // Both watchers of the page make their first read here, and both wait.
                        if (hold_first_read && theme_reads++ < 2) await first_read;
                        return snapshot === undefined ? {} : { [THEME_STORAGE_KEY]: snapshot };
                    }
                    return {};
                },
                set: async () => {},
            },
            onChanged: { addListener: (listener: Listener) => void listeners.push(listener) },
        },
        permissions: { contains: async () => true, request: async () => true, onAdded: { addListener: () => {} }, onRemoved: { addListener: () => {} } },
        runtime: { onMessage: { addListener: () => {} }, sendMessage: async () => ({ ok: true }) },
    };
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, location: dom.window.location, messenger });
    await import(`../src/help/main.ts?run=${Math.random()}`);
    await settle();
    const document = dom.window.document;
    return {
        document,
        listeners,
        release_first_read,
        looks: () => [...document.querySelectorAll("link")].map((link) => link.getAttribute("href")),
        links: () => [...document.querySelectorAll("link")] as HTMLLinkElement[],
        opacity: () => document.documentElement.style.opacity,
        change_style(name: string) {
            stored = { dark: {}, light: {}, ui_style: name };
            for (const listener of listeners) listener({ [THEME_STORAGE_KEY]: { newValue: stored } }, "local");
        },
        loaded: (link: HTMLLinkElement) => link.onload?.(new dom.window.Event("load")),
        failed: (link: HTMLLinkElement) => link.onerror?.(new dom.window.Event("error")),
    };
}

for (const page of ["settings", "help"] as const) {
    test(`the ${page} page links the pages.css of the stored look, beside the theme sheet`, async () => {
        const opened = await open_own_page(page, "neovim");
        assert.deepEqual(opened.looks(), ["../overlay/ui_style/neovim/pages.css"]);
        const head = [...opened.document.head.children].map((node) => node.tagName);
        assert.deepEqual(head.filter((tag) => tag === "LINK" || tag === "STYLE"), ["LINK", "STYLE"], "the look link goes before the theme sheet");
        assert.equal(opened.opacity(), "0", "the page waits for the sheet");
        opened.loaded(opened.links()[0]!);
        assert.equal(opened.opacity(), "");
    });

    test(`the ${page} page links the default look when none is stored`, async () => {
        const opened = await open_own_page(page, undefined);
        assert.deepEqual(opened.looks(), ["../overlay/ui_style/reticle/pages.css"]);
        opened.loaded(opened.links()[0]!);
    });

    test(`a look change swaps the sheet of the open ${page} page and leaves one link and adds no listener`, async () => {
        const opened = await open_own_page(page, "reticle");
        opened.loaded(opened.links()[0]!);
        const listeners_at_start = opened.listeners.length;
        for (const name of ["modern", "terminal", "neovim", "reticle"]) {
            opened.change_style(name);
            assert.equal(opened.links().length, 2, "the old look stays until the new one loads");
            opened.loaded(opened.links().at(-1)!);
            assert.deepEqual(opened.looks(), [`../overlay/ui_style/${name}/pages.css`]);
        }
        assert.equal(opened.listeners.length, listeners_at_start, "a change adds no listener");
    });

    test(`on the ${page} page a change before the first link loads keeps one pending link, the newest`, async () => {
        const opened = await open_own_page(page, "reticle");
        opened.change_style("modern");
        opened.change_style("terminal");
        assert.deepEqual(opened.looks(), ["../overlay/ui_style/terminal/pages.css"], "one pending link, the newest");
        assert.equal(opened.opacity(), "0");
        opened.loaded(opened.links()[0]!);
        assert.equal(opened.opacity(), "");
        assert.equal(opened.links().length, 1);
    });

    test(`on the ${page} page a change that arrives before the first theme read returns wins over that read`, async () => {
        const opened = await open_own_page(page, "reticle", true);
        assert.deepEqual(opened.looks(), [], "nothing is linked while the first read is open");
        opened.change_style("modern");
        opened.release_first_read();
        await settle();
        assert.deepEqual(opened.looks(), ["../overlay/ui_style/modern/pages.css"], "the stale first read does not relink the old look");
        opened.loaded(opened.links()[0]!);
        assert.equal(opened.opacity(), "");
    });

    test(`a failed look sheet keeps the open ${page} page readable and its old look`, async () => {
        const opened = await open_own_page(page, "reticle");
        opened.loaded(opened.links()[0]!);
        opened.change_style("modern");
        opened.failed(opened.links()[1]!);
        assert.deepEqual(opened.looks(), ["../overlay/ui_style/reticle/pages.css"]);
        assert.equal(opened.opacity(), "");
    });
}

test("the own pages are built on the classes the look sheets select", async () => {
    const help = await open_own_page("help", "reticle");
    assert.ok(help.document.querySelector(".desertfox-help > .desertfox-help-page"));
    await settle();
    const card = help.document.querySelector(".desertfox-help-command");
    assert.ok(card, "a command card");
    assert.match(help.document.querySelector(".desertfox-help-page h2")!.textContent!, /^[A-Z]/, "group headings are capitalized, as the deleted help.css did");
    assert.ok(card.querySelector(".desertfox-help-command-head kbd.desertfox-keycap, .desertfox-help-command-head .desertfox-help-muted"));
    assert.ok(help.document.querySelector(".desertfox-help-usage"));
    const options = await open_own_page("settings", "reticle");
    await settle();
    assert.ok(options.document.querySelector(".desertfox-help > .desertfox-help-page"));
    assert.ok(options.document.querySelector("#settings_form .desertfox-settings-row .desertfox-settings-input"));
    const row = options.document.querySelector("#settings_form > section > .desertfox-settings-row")!;
    assert.equal(row.tagName, "DIV", "a row is a div, so the fold is valid markup");
    const label = row.querySelector(".desertfox-settings-head > label") as HTMLLabelElement;
    assert.equal(label.htmlFor, (row.querySelector(".desertfox-settings-input") as HTMLElement).id, "the head's label points at the input");
    assert.ok(row.querySelector(".desertfox-settings-head > span.desertfox-help-badge"), "the changed badge sits beside the label");
    assert.ok(row.querySelector("small code"), "the setting name sits in code");
    assert.ok(row.querySelector("p.desertfox-settings-doc"), "the summary");
    const fold = row.querySelector("details.desertfox-settings-more")!;
    assert.equal(fold.querySelector("summary")!.textContent, "More");
    assert.ok(fold.querySelector("p")!.textContent !== "", "the long text");
    assert.equal(options.document.querySelectorAll("#settings_form label label, #settings_form label details").length, 0);
    (options.document.getElementById("add_binding") as HTMLButtonElement).click();
    assert.ok(options.document.querySelector("#bindings_table.desertfox-help-params input.desertfox-settings-input"), "a binding row holds look-styled fields");
    assert.ok(options.document.querySelector("#quick_replies_form textarea.desertfox-settings-input"));
    assert.ok(options.document.querySelector(".desertfox-card #bindings_table"));
    await settle();
    // Free the pages, so no deadline timer fires after the test.
    for (const page of [help, options]) for (const link of page.links()) page.loaded(link);
});
