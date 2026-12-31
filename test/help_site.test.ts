import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { PAGES, parse_route } from "../src/help/help_route.ts";
import { sections_from_titles, section_anchor, section_hash } from "../src/help/sections.ts";
import type { SectionSource } from "../src/help/sections.ts";
import { DEFAULT_KEYMAP, registry } from "../src/background/commands/index.ts";
import { commands_sections } from "../src/help/commands_view.ts";
import type { HelpGroup } from "../src/help/model.ts";
import { help_groups } from "../src/help/model.ts";
import { mark_current_section, at_page_end } from "../src/help/sidebar.ts";

const root = join(import.meta.dirname, "..");

const GLOBAL_NAMES = ["window", "document", "location", "requestAnimationFrame"] as const;
const original_globals = new Map(GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
afterEach(() => {
    for (const [name, descriptor] of original_globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
    }
});

/** The real `home.html` body, with a root to draw into and the real render code. */
async function draw(route_hash: string, sections_of?: SectionSource, groups?: HelpGroup[]) {
    const html = readFileSync(join(root, "src", "help", "home.html"), "utf8").replace(/<link[^>]*>|<script[^>]*><\/script>/g, "");
    const dom = new JSDOM(html, { url: `moz-extension://x/help/home.html${route_hash}` });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, location: dom.window.location });
    const { render_help } = await import("../src/help/render.ts");
    const target = dom.window.document.getElementById("root") as HTMLElement;
    render_help(target, parse_route(route_hash), sections_of, groups);
    return { document: dom.window.document, target };
}

test("the route parser knows the four pages and sends anything else to Home", () => {
    assert.deepEqual(PAGES.map((page) => page.title), ["Home", "Commands", "Settings", "Quick Start"]);
    for (const page of PAGES) assert.deepEqual(parse_route(page.hash), { page: page.id });
    assert.deepEqual(parse_route(""), { page: "home" });
    assert.deepEqual(parse_route("#/practice"), { page: "home" });
    assert.deepEqual(parse_route("#/%E0%A4%A"), { page: "home" });
});

test("the route parser reads a section and a command", () => {
    assert.deepEqual(parse_route("#section=settings/look"), { page: "settings", section: "look" });
    assert.deepEqual(parse_route("#section=practice/x"), { page: "home" });
    assert.deepEqual(parse_route("#command=msg.reply%20all"), { page: "commands", command: "msg.reply all" });
    assert.equal(parse_route(section_hash("commands", "msg")).section, "msg");
});

test("sections get unique slugs", () => {
    assert.deepEqual(sections_from_titles(["Look", "Look", "!!"]).map((section) => section.slug), ["look", "look-2", "section"]);
    assert.equal(section_anchor("settings", "look"), "settings-look");
});

test("the sidebar lists the four pages and marks the current one", async () => {
    const { document } = await draw("#/commands");
    const links = [...document.querySelectorAll(".desertfox-help-sidebar > a")] as HTMLAnchorElement[];
    assert.deepEqual(links.map((link) => [link.textContent, link.getAttribute("href")]), PAGES.map((page) => [page.title, page.hash]));
    assert.deepEqual(links.filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent), ["Commands"]);
});

test("the topbar and the sidebar show the DesertBird name and icon, with no support card", async () => {
    const { document } = await draw("#/");
    for (const place of [".desertfox-help-topbar", ".desertfox-help-sidebar"]) {
        const brand = document.querySelector(`${place} .desertfox-help-brand`)!;
        assert.equal(brand.textContent, "DesertBird");
        assert.equal(brand.querySelector("img")?.getAttribute("src"), "../icons/desertbird.svg");
    }
    assert.equal(document.querySelector(".desertfox-help-support"), null);
    assert.doesNotMatch(document.body.textContent ?? "", /DesertFox|Sponsors|Ko-fi/);
});

test("a page with sections gets a toggle and a link per section, open only on the current page", async () => {
    const sections_of: SectionSource = (page) => (page === "settings" ? sections_from_titles(["Look", "Keys"]) : []);
    const { document } = await draw("#/settings", sections_of);
    const list = document.querySelector<HTMLElement>("#desertfox-help-sections-settings")!;
    assert.deepEqual([...list.querySelectorAll("a")].map((link) => link.getAttribute("href")), ["#section=settings/look", "#section=settings/keys"]);
    assert.equal(list.hidden, false);
    const toggle = document.querySelector<HTMLElement>('[aria-controls="desertfox-help-sections-settings"]')!;
    toggle.click();
    assert.equal(list.hidden, true);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(document.querySelectorAll(".desertfox-help-sections").length, 1);
});

test("Home draws a heading, an intro and links to the other pages", async () => {
    const { document } = await draw("#/");
    assert.equal(document.querySelector("h1")?.textContent, "Home");
    const links = [...document.querySelectorAll(".desertfox-help-page a")].map((link) => link.getAttribute("href"));
    assert.deepEqual(links, ["#/commands", "#/settings", "#/quick-start"]);
});

test("the pages without a piece yet show a placeholder under their title", async () => {
    for (const page of PAGES.filter((candidate) => !["home", "commands"].includes(candidate.id))) {
        const { document } = await draw(page.hash);
        assert.equal(document.querySelector("h1")?.textContent, page.title);
        assert.match(document.querySelector(".desertfox-help-page")?.textContent ?? "", /coming soon/);
    }
});

test("the menu button opens and closes the drawer, and the backdrop closes it", async () => {
    const { document } = await draw("#/");
    const help = document.querySelector(".desertfox-help")!;
    const toggle = document.querySelector<HTMLElement>(".desertfox-help-menu-toggle")!;
    toggle.click();
    assert.ok(help.classList.contains("desertfox-help-drawer-open"));
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    document.querySelector<HTMLElement>(".desertfox-help-backdrop")!.click();
    assert.ok(!help.classList.contains("desertfox-help-drawer-open"));
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
});

test("the current section is the last heading above the line, or the last of all at the end", () => {
    const made = ["a", "b", "c"].map((id) => ({ link: new JSDOM("<a></a>").window.document.querySelector("a")!, heading_id: id }));
    const tops: Record<string, number> = { a: -300, b: 50, c: 900 };
    assert.equal(mark_current_section(made, (id) => tops[id], 200, false), made[1]!.link);
    assert.equal(made[1]!.link.getAttribute("aria-current"), "location");
    assert.equal(mark_current_section(made, (id) => tops[id], 200, true), made[2]!.link);
    assert.equal(made[1]!.link.getAttribute("aria-current"), null);
});

test("a page that does not scroll has no end to reach", () => {
    assert.equal(at_page_end(0, 800, 801), false);
    assert.equal(at_page_end(400, 800, 1200), true);
});

test("home.html carries the layout sheets and the key scripts, like the other pages", () => {
    const html = readFileSync(join(root, "src", "help", "home.html"), "utf8");
    assert.match(html, /href="page_base\.css"[\s\S]*href="page_layout\.css"/);
    const scripts = [...html.matchAll(/<script src="([^"]+)">/g)].map((match) => match[1]);
    assert.deepEqual(scripts, ["../content/key_matcher.js", "../content/page_keys.js", "home.js"]);
});

test("Escape closes an open drawer and goes no further, but a hidden menu button leaves Escape alone", async () => {
    const { document } = await draw("#/");
    const { close_drawer_on_escape } = await import("../src/help/sidebar.ts");
    const help = document.querySelector(".desertfox-help")!;
    const toggle = document.querySelector<HTMLElement>(".desertfox-help-menu-toggle")!;
    toggle.click();
    assert.ok(help.classList.contains("desertfox-help-drawer-open"));
    // jsdom lays nothing out, so the button counts as shown only when it reports a box.
    (toggle as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [{}];
    const event = new (document.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    close_drawer_on_escape(event);
    assert.ok(!help.classList.contains("desertfox-help-drawer-open"));
    assert.equal(event.defaultPrevented, true);
    assert.equal(document.activeElement, toggle);
    toggle.click();
    (toggle as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
    const wide = new (document.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    close_drawer_on_escape(wide);
    assert.equal(wide.defaultPrevented, false);
});

/** Runs the real `main.ts` against `home.html` and returns the window, so a test can change the hash. */
async function run_main(hash: string, during_read: () => Promise<void> = async () => {}) {
    const html = readFileSync(join(root, "src", "help", "home.html"), "utf8").replace(/<link[^>]*>|<script[^>]*><\/script>/g, "");
    const dom = new JSDOM(html, { url: `moz-extension://x/help/home.html${hash}` });
    const stored: Record<string, unknown> = {};
    const change_listeners: ((changes: object, area: string) => void)[] = [];
    const messenger = { permissions: { onAdded: { addListener: () => {} }, onRemoved: { addListener: () => {} } }, storage: { local: { get: async () => { const snapshot = { ...stored }; await during_read(); return snapshot; }, set: async () => {} }, onChanged: { addListener: (listener: (changes: object, area: string) => void) => void change_listeners.push(listener) } } };
    const scrolled: unknown[][] = [];
    dom.window.scrollTo = ((...args: unknown[]) => void scrolled.push(args)) as typeof dom.window.scrollTo;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, location: dom.window.location, messenger });
    // follow_theme arms a one-second deadline that would fire after the test, when the globals are gone.
    const real_set_timeout = globalThis.setTimeout;
    globalThis.setTimeout = ((handler: () => void, ms?: number) => (ms !== undefined && ms >= 1000 ? 0 : real_set_timeout(handler, ms))) as typeof setTimeout;
    try {
        await import(`../src/help/main.ts?run=${Math.random()}`);
    } finally {
        globalThis.setTimeout = real_set_timeout;
    }
    // The first draw waits for the config read.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const store_keymap = (user_keymap: object) => {
        stored.desertbird_user_keymap = user_keymap;
        for (const listener of change_listeners) listener({ desertbird_user_keymap: { newValue: user_keymap } }, "local");
    };
    return { window: dom.window, document: dom.window.document, scrolled, store_keymap };
}

test("the first load keeps the browser's focus and scroll, and a move to another page lands on its title", async () => {
    const { window, document, scrolled } = await run_main("#/");
    assert.equal(document.querySelector("h1")?.textContent, "Home");
    assert.deepEqual(scrolled, []);
    assert.notEqual(document.activeElement, document.querySelector("h1"));
    window.location.hash = "#/commands";
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(document.querySelector("h1")?.textContent, "Commands");
    assert.deepEqual(scrolled, [[0, 0]]);
    assert.equal(document.activeElement, document.querySelector("h1"));
});

test("a section route scrolls to and focuses its heading, and a window blur closes the drawer", async () => {
    const { window, document, scrolled } = await run_main("#/");
    const heading = document.createElement("h2");
    heading.id = "settings-look";
    heading.tabIndex = -1;
    let scrolled_into_view = false;
    heading.scrollIntoView = () => void (scrolled_into_view = true);
    const original_replace = document.getElementById("root")!.replaceChildren.bind(document.getElementById("root"));
    document.getElementById("root")!.replaceChildren = (...nodes: (Node | string)[]) => {
        original_replace(...nodes);
        document.querySelector(".desertfox-help-page")!.append(heading);
    };
    window.location.hash = "#section=settings/look";
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(scrolled_into_view);
    assert.equal(document.activeElement, heading);
    assert.deepEqual(scrolled, []);
    document.querySelector<HTMLElement>(".desertfox-help-menu-toggle")!.click();
    assert.ok(document.querySelector(".desertfox-help-drawer-open"));
    window.dispatchEvent(new window.Event("blur"));
    assert.equal(document.querySelector(".desertfox-help-drawer-open"), null);
});

const GROUPS = help_groups(registry, DEFAULT_KEYMAP);

test("the Commands page has a heading per group and a card per command, with the keys, the usage and no placeholder", async () => {
    const { document } = await draw("#/commands", (page) => (page === "commands" ? commands_sections(GROUPS) : []), GROUPS);
    assert.deepEqual([...document.querySelectorAll(".desertfox-help-page h2")].map((heading) => heading.id), commands_sections(GROUPS).map((section) => `commands-${section.slug}`));
    assert.equal(document.querySelectorAll(".desertfox-help-command").length, registry.list().length);
    const archive = document.getElementById("command-msg.archive")!;
    assert.equal(archive.querySelector("h3")?.textContent, `${registry.get("msg.archive")!.label} msg.archive`);
    assert.deepEqual([...archive.querySelectorAll(".desertfox-help-keys .desertfox-keycap")].map((cap) => cap.textContent), ["a"]);
    assert.ok(archive.querySelector("pre.desertfox-help-usage"));
    assert.doesNotMatch(document.body.textContent ?? "", /coming soon|DesertFox/);
    const sidebar_links = [...document.querySelectorAll("#desertfox-help-sections-commands a")].map((link) => link.getAttribute("href"));
    assert.deepEqual(sidebar_links, commands_sections(GROUPS).map((section) => section_hash("commands", section.slug)));
});

/** Waits until `condition` holds, so a test does not depend on a fixed delay. */
async function until(condition: () => boolean): Promise<void> {
    for (let tries = 0; tries < 200 && !condition(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(condition(), "the condition never held");
}

test("a saved binding redraws the Commands page with its key", async () => {
    const { document, store_keymap } = await run_main("#/commands");
    const keys_of = () => [...document.querySelectorAll("#command-msg\\.archive .desertfox-help-keys .desertfox-keycap")].map((cap) => cap.textContent);
    await until(() => keys_of().includes("a"));
    assert.ok(!keys_of().includes("Z"));
    store_keymap({ normal: { Z: { id: "msg.archive" } } });
    await until(() => keys_of().includes("Z"));
});

test("a saved binding redraws the Quick Start page, and a binding saved while Home shows is read when Quick Start opens", async () => {
    const { document, store_keymap } = await run_main("#/quick-start");
    const keys_of = () => [...document.querySelectorAll(".desertfox-help-page kbd.desertfox-keycap")].map((cap) => cap.textContent);
    await until(() => keys_of().includes("j"));
    assert.ok(!keys_of().includes("Z"));
    store_keymap({ normal: { gg: null, Z: { id: "motion.top" } } });
    await until(() => keys_of().includes("Z"));
    document.defaultView!.location.hash = "#/";
    await until(() => document.querySelector("h1")?.textContent === "Home");
    store_keymap({ normal: { gg: null, Z: null, Y: { id: "motion.top" } } });
    document.defaultView!.location.hash = "#/quick-start";
    await until(() => keys_of().includes("Y") && !keys_of().includes("Z"));
});

test("an older read that ends after a newer one does not replace its keys", async () => {
    let hold_first: (() => void) | undefined;
    let holds = 0;
    const { document, store_keymap } = await run_main("#/quick-start", async () => {
        if (holds === 0 || hold_first === undefined) return;
        holds -= 1;
        await new Promise<void>((resolve) => void (hold_first = resolve));
    });
    const keys_of = () => [...document.querySelectorAll(".desertfox-help-page kbd.desertfox-keycap")].map((cap) => cap.textContent);
    await until(() => keys_of().includes("j"));
    hold_first = () => {};
    holds = 1;
    store_keymap({ normal: { j: null, Y: { id: "motion.down" } } });
    await until(() => holds === 0);
    const release_older = hold_first;
    store_keymap({ normal: { j: null, Z: { id: "motion.down" } } });
    await until(() => keys_of().includes("Z"));
    release_older();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(keys_of().includes("Z"));
    assert.ok(!keys_of().includes("Y"));
});

test("a command route scrolls to and focuses that command's card", async () => {
    const { document } = await run_main("#/");
    const card_of = () => document.getElementById("command-msg.archive")!;
    let scrolled_to: unknown;
    const root = document.getElementById("root")!;
    const original_replace = root.replaceChildren.bind(root);
    root.replaceChildren = (...nodes: (Node | string)[]) => {
        original_replace(...nodes);
        const card = card_of();
        if (card) card.scrollIntoView = () => void (scrolled_to = card);
    };
    document.defaultView!.location.hash = "#command=msg.archive";
    await until(() => scrolled_to !== undefined);
    assert.equal(scrolled_to, card_of());
    assert.equal(document.activeElement, card_of());
});
