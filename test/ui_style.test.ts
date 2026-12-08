import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { SETTING_DEFAULTS, SETTING_KINDS } from "../src/background/config/settings.ts";
import { follow_theme } from "../src/shared/follow_theme.ts";
import { follow_ui_style_file } from "../src/shared/follow_ui_style.ts";
import { follow_ui_style_pages } from "../src/shared/follow_ui_style_pages.ts";
import { THEME_STORAGE_KEY } from "../src/shared/theme_css.ts";
import { DEFAULT_UI_STYLE, UI_STYLE_NAMES, ui_style_folder } from "../src/shared/ui_style_names.ts";
import { which_key_panel } from "../src/background/hud/which_key.ts";
import { sample_root, settings_with } from "./hud_fakes.ts";
import { UI_STYLE_FONTS } from "../src/shared/ui_style_fonts.ts";
import { load_style_fonts } from "../src/overlay/panel_fonts.ts";

const root = join(import.meta.dirname, "..");
const styles_dir = join(root, "vendor", "desertfox", "ui_styles");
const sheet_text = (name: string, file: string) => readFileSync(join(styles_dir, name, file), "utf8");

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

/** One page: a fresh document and a storage that records its listeners. */
function open_page(initial_style?: string) {
    const dom = new JSDOM("<!doctype html><head></head><body></body>");
    const listeners: Listener[] = [];
    let stored: unknown = initial_style === undefined ? undefined : { dark: {}, light: {}, ui_style: initial_style };
    const messenger = {
        storage: {
            local: { get: async (key: string) => (stored === undefined ? {} : { [key]: stored }) },
            onChanged: { addListener: (listener: Listener) => void listeners.push(listener) },
        },
    };
    Object.assign(globalThis, { document: dom.window.document, messenger });
    return {
        document: dom.window.document,
        listeners,
        links: () => [...dom.window.document.querySelectorAll("link")],
        hrefs: () => [...dom.window.document.querySelectorAll("link")].map((link) => link.getAttribute("href")),
        change_style(name: string) {
            stored = { dark: {}, light: {}, ui_style: name };
            for (const listener of listeners) listener({ [THEME_STORAGE_KEY]: { newValue: stored } }, "local");
        },
        loaded: (link: HTMLLinkElement) => link.onload?.(new dom.window.Event("load")),
        failed: (link: HTMLLinkElement) => link.onerror?.(new dom.window.Event("error")),
        opacity: () => dom.window.document.documentElement.style.opacity,
    };
}
// The tests assign page globals. Each test starts from the original values and puts them back.
const GLOBAL_NAMES = ["window", "document", "location", "messenger", "FontFace", "ResizeObserver"] as const;
const original_globals = new Map(GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
afterEach(() => {
    for (const [name, descriptor] of original_globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
    }
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the ui_style setting is a choice of the vendored looks and defaults to reticle", () => {
    assert.equal(SETTING_DEFAULTS.ui_style, "reticle");
    assert.equal(DEFAULT_UI_STYLE, "reticle");
    assert.deepEqual(SETTING_KINDS.ui_style, { kind: "choice", choices: UI_STYLE_NAMES });
    assert.equal(ui_style_folder("no_such_look"), "reticle");
    assert.equal(ui_style_folder("__proto__"), "reticle");
    assert.equal(ui_style_folder(undefined), "reticle");
});

test("the look list is the folders of the vendored copy, each with a command line sheet and a panel sheet", () => {
    assert.deepEqual([...UI_STYLE_NAMES].sort(), readdirSync(styles_dir).sort());
    for (const name of UI_STYLE_NAMES) for (const file of ["cmdline.css", "panels.css"]) assert.ok(existsSync(join(styles_dir, name, file)), `${name}/${file}`);
});

test("every font a look lists is a vendored file under a private family that the look's panel sheet names first", () => {
    const families = new Set<string>();
    for (const name of UI_STYLE_NAMES) {
        for (const font of UI_STYLE_FONTS[name]) {
            assert.ok(font.file.startsWith(`ui_style/${name}/fonts/`), font.file);
            assert.ok(existsSync(join(styles_dir, name, font.file.slice(`ui_style/${name}/`.length))), `${font.file} is not vendored`);
            assert.match(font.family, /^desertfox-[a-z-]+$/);
            assert.ok(!families.has(font.family), `${font.family} is listed twice`);
            families.add(font.family);
            assert.ok(sheet_text(name, "panels.css").includes(font.family), `${name} panels.css never names ${font.family}`);
        }
    }
    assert.deepEqual(UI_STYLE_FONTS.neovim, []);
    assert.doesNotMatch(sheet_text("neovim", "panels.css"), /desertfox-reticle/);
});

test("the terminal look is selectable, ships both overlay sheets and draws with system fonts", () => {
    assert.ok((UI_STYLE_NAMES as readonly string[]).includes("terminal"));
    assert.equal(ui_style_folder("terminal"), "terminal");
    assert.deepEqual(SETTING_KINDS.ui_style, { kind: "choice", choices: UI_STYLE_NAMES });
    assert.deepEqual(UI_STYLE_FONTS.terminal, []);
    assert.ok(sheet_text("terminal", "cmdline.css").length > 0 && sheet_text("terminal", "panels.css").length > 0);
});

test("the modern look is selectable and ships its font beside its command line sheet", () => {
    assert.equal(ui_style_folder("modern"), "modern");
    assert.deepEqual(UI_STYLE_FONTS.modern, []);
    const url = /url\("([^"]+)"\)/.exec(sheet_text("modern", "cmdline.css"));
    assert.ok(url && existsSync(join(styles_dir, "modern", url[1]!)), "the Geist file is vendored beside cmdline.css");
});

test("the which-key border `style` takes the look's shape and an explicit shape wins", () => {
    assert.equal(SETTING_DEFAULTS.which_key_border, "style");
    for (const name of UI_STYLE_NAMES) assert.equal(which_key_panel(sample_root(), ["d"], settings_with({ ui_style: name }))?.border, name === "modern" ? "round" : "square", name);
    assert.equal(which_key_panel(sample_root(), ["d"], settings_with({ ui_style: "modern", which_key_border: "square" }))?.border, "square");
    assert.equal(which_key_panel(sample_root(), ["d"], settings_with({ ui_style: "reticle", which_key_border: "chamfer" }))?.border, "chamfer");
});

test("panels.css loads no font itself, and the Reticle command line sheet loads its one font from its own folder", () => {
    for (const name of UI_STYLE_NAMES) assert.doesNotMatch(sheet_text(name, "panels.css").replace(/\/\*[^]*?\*\//g, ""), /@font-face|url\(/, name);
    const url = /url\("([^"]+)"\)/.exec(sheet_text("reticle", "cmdline.css"));
    assert.ok(url && existsSync(join(styles_dir, "reticle", url[1]!)), "the cmdline.css font file is vendored beside it");
});

test("every panel selector of every look is scoped with :where", () => {
    for (const name of UI_STYLE_NAMES) {
        const css = sheet_text(name, "panels.css").replace(/\/\*[^]*?\*\//g, "").replace(/@media[^{]*\{/g, "");
        for (const match of css.matchAll(/(?:^|\})\s*([^{}@]+)\{/g)) {
            assert.match(match[1]!.trim(), /^:where\(/, `${name}: ${match[1]!.trim()}`);
        }
    }
});

test("the page links the look the stored record names, and the first load frees the page", async () => {
    const page = open_page("neovim");
    follow_ui_style_file("panels.css", true, follow_theme());
    assert.equal(page.opacity(), "0");
    await settle();
    assert.deepEqual(page.hrefs(), ["ui_style/neovim/panels.css"]);
    assert.equal(page.opacity(), "0", "the page waits for the sheet");
    page.loaded(page.links()[0]!);
    assert.equal(page.opacity(), "");
});

test("no stored record and an unknown name link the Reticle sheet", async () => {
    const bare = open_page();
    follow_ui_style_file("cmdline.css", false, follow_theme());
    await settle();
    assert.deepEqual(bare.hrefs(), ["ui_style/reticle/cmdline.css"]);
    bare.loaded(bare.links()[0]!);
    const odd = open_page("../../x");
    follow_ui_style_file("cmdline.css", false, follow_theme());
    await settle();
    assert.deepEqual(odd.hrefs(), ["ui_style/reticle/cmdline.css"]);
    odd.loaded(odd.links()[0]!);
});

test("a live page loads the new sheet first, drops the old one on load, and never holds two settled links", async () => {
    const page = open_page("reticle");
    follow_ui_style_file("panels.css", true, follow_theme());
    await settle();
    page.loaded(page.links()[0]!);
    page.change_style("neovim");
    assert.deepEqual(page.hrefs(), ["ui_style/reticle/panels.css", "ui_style/neovim/panels.css"], "both while the new one loads");
    page.loaded(page.links()[1]!);
    assert.deepEqual(page.hrefs(), ["ui_style/neovim/panels.css"]);
    page.change_style("neovim");
    page.change_style("neovim");
    assert.equal(page.links().length, 1, "the same name adds nothing");
    for (let round = 0; round < 10; round++) {
        page.change_style(round % 2 === 0 ? "reticle" : "neovim");
        page.loaded(page.links().at(-1)!);
        assert.equal(page.links().length, 1, `round ${round}`);
    }
});

test("a change during a load replaces the pending link, and a failed load keeps the old look", async () => {
    const page = open_page("reticle");
    follow_ui_style_file("panels.css", true, follow_theme());
    await settle();
    page.loaded(page.links()[0]!);
    page.change_style("neovim");
    page.change_style("reticle");
    assert.deepEqual(page.hrefs(), ["ui_style/reticle/panels.css"], "back to the active look: the pending link is gone");
    page.change_style("neovim");
    page.failed(page.links()[1]!);
    assert.deepEqual(page.hrefs(), ["ui_style/reticle/panels.css"]);
    assert.equal(page.opacity(), "");
});

test("a failed first load still shows the page", async () => {
    const page = open_page("reticle");
    follow_ui_style_file("panels.css", true, follow_theme());
    await settle();
    page.failed(page.links()[0]!);
    assert.deepEqual(page.hrefs(), []);
    assert.equal(page.opacity(), "");
});

test("an open command line keeps its look until the next open", async () => {
    const page = open_page("reticle");
    follow_ui_style_file("cmdline.css", false, follow_theme());
    await settle();
    page.loaded(page.links()[0]!);
    page.change_style("neovim");
    assert.deepEqual(page.hrefs(), ["ui_style/reticle/cmdline.css"]);
    const next_open = open_page("neovim");
    follow_ui_style_file("cmdline.css", false, follow_theme());
    await settle();
    assert.deepEqual(next_open.hrefs(), ["ui_style/neovim/cmdline.css"]);
    next_open.loaded(next_open.links()[0]!);
});

test("opening and closing the page many times adds two listeners a page, none on a change, and one link a page", async () => {
    for (let open = 0; open < 25; open++) {
        const page = open_page(open % 2 === 0 ? "reticle" : "neovim");
        follow_ui_style_file("panels.css", true, follow_theme());
        await settle();
        const listeners_after_open = page.listeners.length;
        assert.equal(listeners_after_open, 2, "one for the theme sheet and one for the look link");
        page.loaded(page.links()[0]!);
        page.change_style("neovim");
        page.change_style("reticle");
        for (const link of page.links()) page.loaded(link);
        assert.equal(page.listeners.length, listeners_after_open);
        assert.equal(page.links().length, 1);
        assert.equal(page.opacity(), "");
    }
});

/** Runs a real overlay page script against its own html in jsdom, with the stored look `style`. */
async function run_overlay_page(html_file: string, script: string, style: string, which_key: unknown = null) {
    const html = readFileSync(join(root, "src", "overlay", html_file), "utf8").replace(/<link[^>]*>|<script[^>]*><\/script>/g, "");
    const page = open_page(style);
    const dom = new JSDOM(html, { url: "moz-extension://x/overlay/page.html?window=1" });
    const listeners = page.listeners;
    const messenger = {
        storage: { local: { get: async (key: string) => ({ [key]: { dark: {}, light: {}, ui_style: style } }) }, onChanged: { addListener: (listener: Listener) => void listeners.push(listener) } },
        runtime: { sendMessage: async () => ({ which_key, toasts: [], lift_px: 0, rows: [], start: 0, end: 0, prompt: "caret" }), onMessage: { addListener: () => {} } },
    };
    Object.assign(dom.window.document, { fonts: new Set() });
    Object.assign(globalThis, { FontFace: class { family = ""; async load() {} }, ResizeObserver: class { observe() {} }, window: dom.window, document: dom.window.document, location: dom.window.location, messenger });
    await import(`../src/overlay/${script}?run=${Math.random()}`);
    await settle();
    const document = dom.window.document;
    const head = [...document.head.children].filter((node) => !["META", "TITLE"].includes(node.tagName)).map((node) => (node.tagName === "LINK" ? `link:${node.getAttribute("href")}` : node.tagName.toLowerCase()));
    return { head, document, change_style: page.change_style, links: () => [...document.querySelectorAll("link")] as HTMLLinkElement[] };
}

test("the command line page links its look after the structure sheet and before the theme sheet", async () => {
    const page = await run_overlay_page("cmdline.html", "cmdline.ts", "neovim");
    assert.deepEqual(page.head, ["style", "link:ui_style/neovim/cmdline.css", "style"]);
    page.links()[0]!.onload?.(new Event("load"));
});

test("the hud page links its look after the structure sheet and before the theme sheet, and follows a change", async () => {
    const page = await run_overlay_page("hud.html", "hud.ts", "reticle");
    assert.deepEqual(page.head, ["style", "link:ui_style/reticle/panels.css", "style"]);
    page.links()[0]!.onload?.(new Event("load"));
    page.change_style("neovim");
    assert.deepEqual(page.links().map((link) => link.getAttribute("href")), ["ui_style/reticle/panels.css", "ui_style/neovim/panels.css"]);
    page.links()[1]!.onload?.(new Event("load"));
    assert.deepEqual(page.links().map((link) => link.getAttribute("href")), ["ui_style/neovim/panels.css"]);
});

test("the hud panel of a held group says how to leave the hold, and any other panel keeps the plain footer", async () => {
    const panel = { title: ["+Zoom and scroll"], rows: [{ key: "i", label: "Zoom in", is_group: false }], border: "round" };
    const footer_of = async (which_key: unknown) => {
        const page = await run_overlay_page("hud.html", "hud.ts", "neovim", which_key);
        // The look's sheet loads, which frees the page for the next test.
        page.links()[0]!.onload?.(new Event("load"));
        return page.document.querySelector(".footer")?.textContent;
    };
    assert.equal(await footer_of({ ...panel, held: true }), "ESCleave hold\u2423end hold\u2190back");
    assert.equal(await footer_of(panel), "ESCclose");
});

test("the pages call on_switch once a new look has replaced a loaded one, and not for the first look", async () => {
    const page = open_page("reticle");
    let switches = 0;
    follow_ui_style_pages(follow_theme(), () => switches++);
    await settle();
    page.loaded(page.links()[0]!);
    assert.equal(switches, 0, "the first sheet is no switch");
    page.change_style("neovim");
    assert.equal(switches, 0, "the new sheet has not loaded");
    page.loaded(page.links()[1]!);
    assert.equal(switches, 1);
    page.change_style("neovim");
    assert.equal(switches, 1, "the same look is no switch");
});

test("a failed first read of the theme record still links the default look and frees the page", async () => {
    const page = open_page();
    (globalThis as unknown as { messenger: { storage: { local: { get: () => Promise<never> } } } }).messenger.storage.local.get = async () => {
        throw new Error("storage is gone");
    };
    const quiet = console.error;
    console.error = () => {};
    try {
        follow_ui_style_file("panels.css", true, follow_theme());
        await settle();
    } finally {
        console.error = quiet;
    }
    assert.deepEqual(page.hrefs(), ["ui_style/reticle/panels.css"]);
    page.loaded(page.links()[0]!);
    assert.equal(page.opacity(), "");
});

test("the page shows when the one second deadline passes with a hold still open", async () => {
    const page = open_page("reticle");
    follow_ui_style_file("panels.css", true, follow_theme());
    await settle();
    assert.equal(page.opacity(), "0", "the sheet has not loaded");
    await new Promise((resolve) => setTimeout(resolve, 1050));
    assert.equal(page.opacity(), "", "the deadline released the hold");
    page.loaded(page.links()[0]!);
    assert.equal(page.opacity(), "", "a late release changes nothing");
});

/** A font set and a FontFace whose load result the test picks. */
function stub_fonts(fails: (family: string) => boolean) {
    const added = new Set<{ family: string }>();
    const dom = new JSDOM("<!doctype html><body></body>");
    Object.assign(dom.window.document, { fonts: added });
    class StubFace {
        family: string;
        constructor(family: string) {
            this.family = family;
        }
        async load() {
            if (fails(this.family)) throw new Error("no such font file");
        }
    }
    Object.assign(globalThis, { document: dom.window.document, FontFace: StubFace });
    return added;
}

test("the hud loads both Reticle faces, loads each once, and loads none for neovim", async () => {
    const added = stub_fonts(() => false);
    await load_style_fonts("neovim");
    assert.equal(added.size, 0);
    await Promise.all([load_style_fonts("reticle"), load_style_fonts("reticle")]);
    await load_style_fonts("reticle");
    assert.deepEqual([...added].map((face) => face.family).sort(), ["desertfox-reticle-mono", "desertfox-reticle-sans"]);
});

test("a font that fails to load resolves, adds no face, and loads again on the next call", async () => {
    let broken = true;
    const added = stub_fonts((family) => broken && family === "desertfox-reticle-sans");
    const quiet = console.warn;
    const warnings: unknown[][] = [];
    console.warn = (...args: unknown[]) => void warnings.push(args);
    try {
        await load_style_fonts("reticle");
        assert.deepEqual([...added].map((face) => face.family), ["desertfox-reticle-mono"]);
        assert.equal(warnings.length, 1);
        broken = false;
        await load_style_fonts("reticle");
        assert.equal(added.size, 2);
    } finally {
        console.warn = quiet;
    }
});
