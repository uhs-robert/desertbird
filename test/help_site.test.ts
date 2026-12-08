import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { PAGES, parse_route } from "../src/help/help_route.ts";
import { sections_from_titles, section_anchor, section_hash } from "../src/help/sections.ts";
import type { SectionSource } from "../src/help/sections.ts";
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
async function draw(route_hash: string, sections_of?: SectionSource) {
    const html = readFileSync(join(root, "src", "help", "home.html"), "utf8").replace(/<link[^>]*>|<script[^>]*><\/script>/g, "");
    const dom = new JSDOM(html, { url: `moz-extension://x/help/home.html${route_hash}` });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, location: dom.window.location });
    const { render_help } = await import("../src/help/render.ts");
    const target = dom.window.document.getElementById("root") as HTMLElement;
    render_help(target, parse_route(route_hash), sections_of);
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
    for (const page of PAGES.filter((candidate) => candidate.id !== "home")) {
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

test("home.html carries the layout sheets and the key scripts, with home.js first", () => {
    const html = readFileSync(join(root, "src", "help", "home.html"), "utf8");
    assert.match(html, /href="page_base\.css"[\s\S]*href="page_layout\.css"/);
    const scripts = [...html.matchAll(/<script src="([^"]+)">/g)].map((match) => match[1]);
    assert.deepEqual(scripts, ["home.js", "../content/key_matcher.js", "../content/page_keys.js"]);
});
