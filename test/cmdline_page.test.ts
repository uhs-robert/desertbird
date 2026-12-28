import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { ConfirmPrompt } from "../src/shared/protocol.ts";
import { CONFIRM_KEY_GRACE_MS } from "../src/shared/protocol.ts";

// Runs the real command line page in jsdom and watches the heights it reports to the background. jsdom has no layout, so the test sets the height each card has and fires the resize observer by hand.

const html = readFileSync(join(import.meta.dirname, "..", "src", "overlay", "cmdline.html"), "utf8").replace(/<link[^>]*>|<script[^>]*><\/script>/g, "");
const GLOBAL_NAMES = ["window", "document", "location", "messenger", "FontFace", "ResizeObserver"] as const;
const original_globals = new Map(GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
afterEach(() => {
    for (const [name, descriptor] of original_globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
    }
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const PROMPT: ConfirmPrompt = { token: "t", action: "trash", count: 2, items: [{ subject: "s", from: "f" }], more: 1 };

async function open_page(options: { address?: string; confirm?: boolean; prompt?: ConfirmPrompt; hold_completion?: boolean; hang_first_completion?: boolean } = {}) {
    const dom = new JSDOM(html, { url: `moz-extension://x/overlay/cmdline.html?${options.address ?? "window=1&mount=7"}` });
    const heights = { panel: 100, confirm: 240 };
    // The hidden card has no height, as in a browser: the page shows one card at a time.
    Object.defineProperty(dom.window.HTMLElement.prototype, "offsetHeight", {
        get(this: HTMLElement) {
            const confirming = this.ownerDocument.body.classList.contains("confirming");
            if (this.classList.contains("confirm")) return heights.confirm;
            return confirming ? 0 : heights.panel;
        },
    });
    const sent: { type: string; [key: string]: unknown }[] = [];
    const observers: (() => void)[] = [];
    let release_completion = () => {};
    let completions = 0;
    const messenger = {
        storage: { local: { get: async () => ({}) }, onChanged: { addListener: () => {} } },
        runtime: {
            sendMessage: async (message: { type: string }) => {
                sent.push(message as never);
                if (message.type === "cmdline.hello") return options.confirm ? { open: false, confirm: options.prompt ?? PROMPT } : { open: true, text: "", prompt: "caret" };
                if (message.type === "cmdline.complete") {
                    if (options.hang_first_completion && ++completions === 1) return new Promise(() => {});
                    if (options.hold_completion) await new Promise<void>((resolve) => (release_completion = resolve));
                    return { rows: [], start: 0, end: 0 };
                }
                if (message.type === "cmdline.widgets") return { widgets: [] };
                if (message.type === "cmdline.run") return { ok: true };
                return {};
            },
        },
    };
    Object.assign(dom.window.document, { fonts: new Set() });
    Object.assign(globalThis, {
        FontFace: class { family = ""; async load() {} },
        ResizeObserver: class { constructor(callback: () => void) { observers.push(callback); } observe() {} },
        window: dom.window, document: dom.window.document, location: dom.window.location, messenger,
    });
    await import(`../src/overlay/cmdline.ts?run=${Math.random()}`);
    // The look's sheet loads, which frees the page and clears the deadline timer of the theme follower.
    await settle();
    for (const link of dom.window.document.querySelectorAll("link")) link.onload?.(new dom.window.Event("load"));
    return {
        heights,
        answers: () => sent.filter((message) => message.type === "confirm.answer").map((message) => message["answer"]),
        window: dom.window,
        resizes: () => sent.filter((message) => message.type === "cmdline.resize").map((message) => message["height"]),
        resize_messages: () => sent.filter((message) => message.type === "cmdline.resize"),
        card_changed: async () => (observers.forEach((callback) => callback()), settle()),
        release_completion: () => release_completion(),
    };
}

test("the page reports nothing until its first draw is done, then its card height with its window and mount", async () => {
    const page = await open_page({ hold_completion: true });
    await settle();
    assert.deepEqual(page.resizes(), [], "the completion has not answered yet, so the box stays hidden");
    page.release_completion();
    await settle();
    assert.deepEqual(page.resize_messages(), [{ type: "cmdline.resize", windowId: 1, mount: 7, height: 100 }]);
});

test("a card that changes after the first report is reported again, in order: rows, a note, a font scale", async () => {
    const page = await open_page();
    await settle();
    for (const height of [441, 380, 573]) {
        page.heights.panel = height;
        await page.card_changed();
    }
    assert.deepEqual(page.resizes(), [100, 441, 380, 573]);
});

test("a burst of heights while typing ends on the last one and repeats none", async () => {
    const page = await open_page();
    await settle();
    for (const height of [120, 140, 160, 160, 180]) {
        page.heights.panel = height;
        page.window.document.title = "";
        void page.card_changed();
    }
    await settle();
    assert.equal(page.resizes().at(-1), 180);
    assert.deepEqual(page.resizes(), [...new Set(page.resizes())], "no height twice in a row");
});

test("a confirm prompt reports the height of its own card, not the hidden panel's", async () => {
    const page = await open_page({ confirm: true });
    await settle();
    assert.deepEqual(page.resizes(), [240]);
    page.heights.confirm = 412;
    await page.card_changed();
    assert.deepEqual(page.resizes(), [240, 412]);
});

test("a send prompt taller than the window says so and takes no y until there is room", async () => {
    const page = await open_page({ confirm: true, prompt: { token: "t", action: "send", lines: ["From: me@example.org", "To: dana@example.org"] } });
    await settle();
    const keys_line = () => page.window.document.querySelector(".confirm .keys")!.textContent;
    const press_y = async () => {
        page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
        await settle();
    };
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_KEY_GRACE_MS + 20));
    page.heights.confirm = page.window.innerHeight + 1;
    page.window.dispatchEvent(new page.window.Event("resize"));
    assert.match(keys_line()!, /too small/);
    await press_y();
    assert.deepEqual(page.answers(), []);
    page.heights.confirm = page.window.innerHeight;
    page.window.dispatchEvent(new page.window.Event("resize"));
    await press_y();
    assert.deepEqual(page.answers(), ["yes"]);
});

test("a line that ended reports no more heights", async () => {
    const page = await open_page();
    await settle();
    page.window.document.getElementById("input")!.dispatchEvent(new page.window.Event("input"));
    page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    const before = page.resizes().length;
    page.heights.panel = 300;
    await page.card_changed();
    assert.equal(page.resizes().length, before);
});

test("a page loaded without a mount number reports nothing", async () => {
    const page = await open_page({ address: "window=1" });
    await settle();
    assert.deepEqual(page.resizes(), []);
});

test("a later completion that draws turns reporting on while the opening one is still pending, with its taller card", async () => {
    const page = await open_page({ hang_first_completion: true });
    await settle();
    assert.deepEqual(page.resizes(), [], "the opening completion has not answered");
    page.heights.panel = 441;
    page.window.document.getElementById("input")!.dispatchEvent(new page.window.Event("input"));
    await settle();
    assert.deepEqual(page.resizes(), [441]);
});

test("a window resize makes the page send its height again, so the answer carries the reclamped height", async () => {
    const page = await open_page();
    await settle();
    page.window.dispatchEvent(new page.window.Event("resize"));
    await settle();
    assert.deepEqual(page.resizes(), [100, 100]);
});

test("the page gives the list the name share the style reads", async () => {
    const page = await open_page();
    await settle();
    assert.equal(page.window.document.getElementById("list")!.style.getPropertyValue("--desertfox-name-share"), "60%");
});
