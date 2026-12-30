import assert from "node:assert/strict";
import { test } from "node:test";
import { create_body_requests } from "../src/background/body_requests.ts";
import type { BodyRequestApi } from "../src/background/body_requests.ts";
import { hint_labels } from "../src/shared/hint_labels.ts";
import { add_on_load, stub_platform, StubExtensionError } from "./chrome_stubs.ts";

const api: BodyRequestApi = {
    messageDisplay: { getDisplayedMessages: async () => [] },
    windows: { get: async () => ({ type: "normal" }) },
    notifications: { create: async () => "n1" },
};

test("the body yank request writes its text through the clipboard writer, and an empty one or another shape writes nothing", async () => {
    const written: string[] = [];
    const handle = create_body_requests({ api, allowed: async () => new Set(), run: async () => true, write_text: async (text) => void written.push(text) });
    await handle({ type: "body.yank", text: "https://example.org/x" }, { tab: { id: 5, windowId: 9 } });
    await handle({ type: "body.yank", text: "  " }, { tab: { id: 5, windowId: 9 } });
    assert.equal(handle({ type: "body.yank", text: 5 }, {}), undefined);
    assert.deepEqual(written, ["https://example.org/x"]);
});

test("the page script's open_link, hints and tree requests are no requests: nothing answers them", () => {
    const handle = create_body_requests({ api, allowed: async () => new Set(), run: async () => true });
    for (const type of ["body.open_link", "body.hints", "body.tree"]) assert.equal(handle({ type }, { tab: { id: 5, windowId: 9 } }), undefined, type);
});

test("hints.pick labels a mail tab, takes the keys on the window root ahead of the window, and ends with shutdown", async () => {
    const added: string[] = [];
    const listeners = (name: string) => ({ addEventListener: (type: string) => void added.push(`${name} ${type}`), removeEventListener: (type: string) => void added.push(`${name} -${type}`) });
    const label_host: unknown[] = [];
    const shown = { top: 10, left: 10, width: 20, height: 10 };
    const button = { getBoundingClientRect: () => shown, getClientRects: () => [shown], contains: () => true, focus() {}, click() {}, matches: () => false, closest: () => null };
    const make_document = (matching: unknown[]) => ({ querySelectorAll: (selector: string) => (selector.startsWith("button") ? matching : []), elementFromPoint: () => null, fonts: { add() {} }, createElement: () => ({ style: {}, remove: () => label_host.push("removed"), append() {}, attachShadow: () => ({ append() {} }) }), documentElement: { append: (child: unknown) => label_host.push(child), getAttribute: () => null, setAttribute() {}, removeAttribute() {} } });
    const window_like = (matching: unknown[]) => ({ FontFace: class {}, innerHeight: 600, innerWidth: 800, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }), document: make_document(matching) });
    const pane = { ...window_like([button]), ...listeners("pane"), messageBrowser: { contentWindow: null } };
    const main = { ...window_like([]), ...listeners("main"), windowRoot: listeners("root"), matchMedia: () => ({ matches: true }), document: { ...make_document([]), hasFocus: () => true, getElementById: () => ({ currentTabInfo: { mode: { name: "mail3PaneTab" }, chromeBrowser: { contentWindow: pane } } }) } };
    (pane as Record<string, unknown>)["browsingContext"] = { topChromeWindow: main };
    const platform = stub_platform([main]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === main ? { id: 7 } : null) }, messageManager: { convert: () => null }, tabManager: { getWrapper: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        assert.equal(await get_hints_api(context).hints.pick({ windowId: 7, colors }), 1);
        assert.ok(added.includes("root keydown"), "the keys go to the window root");
        assert.ok(!added.includes("main keydown"), "the window's own listeners, the key runtime's among them, never see them");
        assert.equal(label_host.length, 1, "one container in the document with the button");
        await assert.rejects(get_hints_api(context).hints.pick({ windowId: 8, colors }), StubExtensionError);
        shutdown();
        assert.ok(added.includes("root -keydown"), "a shutdown ends the labels and removes the listener");
    } finally {
        platform.restore();
    }
});

test("hints.pick labels a mail tab with the hint letters it is given", async () => {
    const added: string[] = [];
    const listeners = (name: string) => ({ addEventListener: (type: string) => void added.push(`${name} ${type}`), removeEventListener: (type: string) => void added.push(`${name} -${type}`) });
    const label_host: unknown[] = [];
    const label_texts: unknown[] = [];
    const shown = { top: 10, left: 10, width: 20, height: 10 };
    const button = { getBoundingClientRect: () => shown, getClientRects: () => [shown], contains: () => true, focus() {}, click() {}, matches: () => false, closest: () => null };
    const make_document = (matching: unknown[]) => ({ querySelectorAll: (selector: string) => (selector.startsWith("button") ? matching : []), elementFromPoint: () => null, fonts: { add() {} }, createElement: () => ({ style: {}, remove: () => label_host.push("removed"), append() {}, attachShadow: () => ({ append: (span: { textContent?: string }) => void label_texts.push(span.textContent) }) }), documentElement: { append: (child: unknown) => label_host.push(child), getAttribute: () => null, setAttribute() {}, removeAttribute() {} } });
    const window_like = (matching: unknown[]) => ({ FontFace: class {}, innerHeight: 600, innerWidth: 800, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }), document: make_document(matching) });
    const pane = { ...window_like([button]), ...listeners("pane"), messageBrowser: { contentWindow: null } };
    const main = { ...window_like([]), ...listeners("main"), windowRoot: listeners("root"), matchMedia: () => ({ matches: true }), document: { ...make_document([]), hasFocus: () => true, getElementById: () => ({ currentTabInfo: { mode: { name: "mail3PaneTab" }, chromeBrowser: { contentWindow: pane } } }) } };
    (pane as Record<string, unknown>)["browsingContext"] = { topChromeWindow: main };
    const platform = stub_platform([main]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === main ? { id: 7 } : null) }, messageManager: { convert: () => null }, tabManager: { getWrapper: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        assert.equal(await get_hints_api(context).hints.pick({ windowId: 7, colors, hintLetters: "jk" }), 1);
        assert.deepEqual(label_texts, ["J"], "the label comes from the alphabet of the setting");
        shutdown();
    } finally {
        platform.restore();
    }
});

test("hints.pick in a page tab labels the window and the tab's own page, and marks the window root while the labels show", async () => {
    const added: string[] = [];
    const listeners = (name: string) => ({ addEventListener: (type: string) => void added.push(`${name} ${type}`), removeEventListener: (type: string) => void added.push(`${name} -${type}`) });
    const drawn_in: string[] = [];
    const marks = new Set<string>();
    const shown = { top: 10, left: 10, width: 20, height: 10 };
    // The page scan walks every element and keeps the ones that match, so this control matches the page selector and no field one.
    const control = { getBoundingClientRect: () => shown, getClientRects: () => [shown], contains: () => true, focus() {}, click() {}, matches: (selector: string) => selector.startsWith("button"), closest: () => null };
    const make_document = (name: string, matching: unknown[]) => ({ querySelectorAll: () => matching, elementFromPoint: () => null, fonts: { add() {} }, createElement: () => ({ style: {}, remove() {}, append() {}, attachShadow: () => ({ append() {} }) }), documentElement: { append: () => void drawn_in.push(name), getAttribute: () => null, setAttribute: (attribute: string) => void marks.add(attribute), removeAttribute: (attribute: string) => void marks.delete(attribute) } });
    const window_like = (name: string, matching: unknown[]) => ({ FontFace: class {}, innerHeight: 600, innerWidth: 800, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }), document: make_document(name, matching), ...listeners(name) });
    const page = window_like("page", [control, control]);
    const tab: Record<string, unknown> = { mode: { name: "preferencesTab" }, browser: { contentDocument: page.document, contentWindow: page } };
    const main = { ...window_like("main", [control]), windowRoot: listeners("root"), matchMedia: () => ({ matches: false }), document: { ...make_document("main", [control]), hasFocus: () => true, getElementById: () => ({ currentTabInfo: tab }) } };
    const message_window = { ...window_like("message window", []), matchMedia: () => ({ matches: false }), document: { ...make_document("message window", []), hasFocus: () => true, getElementById: () => null } };
    const platform = stub_platform([main, message_window]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === main ? { id: 7 } : candidate === message_window ? { id: 9 } : null) }, messageManager: { convert: () => null }, tabManager: { getWrapper: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const { pick } = get_hints_api(context).hints;
        assert.equal(await pick({ windowId: 7, colors }), 3);
        assert.deepEqual(drawn_in, ["main", "page"]);
        assert.ok(added.includes("root keydown") && added.includes("page scroll"), "the keys come from the window root and a scroll of the page ends the labels");
        assert.deepEqual([...marks], ["data-desertbird-hints"], "the page keys see the marker and leave the keys to the labels");
        shutdown();
        assert.deepEqual([...marks], ["data-desertbird-hints-done"], "the end of the labels removes the live marker and leaves the labels-done mark");
        // A remote page: the parent cannot read its document, so only the window is labelled.
        tab["browser"] = { isRemoteBrowser: true, contentDocument: null, contentWindow: page };
        drawn_in.length = 0;
        assert.equal(await pick({ windowId: 7, colors }), 1);
        assert.deepEqual(drawn_in, ["main"]);
        shutdown();
        // A remote page with the page actor on: its child labels the page, and the parent draws nothing and holds no key.
        const queries: [string, unknown][] = [];
        let answer: Promise<unknown> = Promise.resolve(4);
        const actor = { on: true, sendQuery: (name: string, data: unknown) => (queries.push([name, data]), answer) };
        let focused = 0;
        tab["browser"] = { isRemoteBrowser: true, contentDocument: null, focus: () => void focused++, browsingContext: { currentWindowGlobal: { getExistingActor: (name: string) => (name === "DesertBirdPage" ? actor : undefined) } } };
        drawn_in.length = 0;
        added.length = 0;
        assert.equal(await pick({ windowId: 7, colors, action: "yank", hintLetters: "jk" }), 4);
        assert.deepEqual(queries, [["DesertBird:Hints", { scheme: { ...colors.dark, fontUrl: "moz-extension://x/overlay/ui_style/reticle/fonts/ShareTechMono-Regular.ttf" }, action: "yank", letters: "jk" }]], "only the colors with the font address, the action and the alphabet cross");
        assert.equal(focused, 1, "the page gets the focus, so its child reads the label keys");
        assert.deepEqual(drawn_in, []);
        assert.deepEqual(added, []);
        // The tab closed or its page went before the child answered.
        answer = Promise.reject(new Error("Actor 'DesertBirdPage' destroyed before query 'DesertBird:Hints' was resolved"));
        assert.equal(await pick({ windowId: 7, colors }), 0);
        // An actor that is off (the add-on's own page, a stopped actor) leaves the old path: the window's own controls.
        actor.on = false;
        assert.equal(await pick({ windowId: 7, colors }), 1);
        assert.deepEqual(drawn_in, ["main"]);
        shutdown();
        await assert.rejects(pick({ windowId: 9, colors }), /no tab in window 9/, "a message window with no about:message has nothing to label");
    } finally {
        platform.restore();
    }
});

// The reading pane with the focus in the body: the main window holds the about:message browser, which holds `#messagepane`, which holds the mail.
function message_setup() {
    const heard = new Map<string, (event?: unknown) => void>();
    // Every listener of each target and type in the order added, capture first, as a key reaches them on the window root.
    const chains = new Map<string, { listener: (event?: unknown) => void; capture: boolean }[]>();
    const added: string[] = [];
    const listeners = (name: string) => ({
        addEventListener: (type: string, listener: (event?: unknown) => void, capture = false) => (added.push(`${name} ${type}`), heard.set(`${name} ${type}`, listener), chains.set(`${name} ${type}`, [...(chains.get(`${name} ${type}`) ?? []), { listener, capture }])),
        removeEventListener: (type: string, listener: (event?: unknown) => void) => (added.push(`${name} -${type}`), heard.delete(`${name} ${type}`), chains.set(`${name} ${type}`, (chains.get(`${name} ${type}`) ?? []).filter((each) => each.listener !== listener))),
    });
    const dispatch = (name: string, event: { stopped?: boolean }) => {
        const chain = chains.get(name) ?? [];
        for (const { listener } of chain.filter((each) => each.capture)) listener(event);
        if (!event.stopped) for (const { listener } of chain.filter((each) => !each.capture)) listener(event);
    };
    const drawn_in: string[] = [];
    const removed: string[] = [];
    const shown = { top: 10, left: 10, width: 20, height: 10 };
    const log: string[] = [];
    const element = (name: string, openable: boolean) => ({ name, isConnected: true, getBoundingClientRect: () => shown, getClientRects: () => [shown], contains: () => true, focus: () => void log.push(`focus ${name}`), click: () => void log.push(`click ${name}`), matches: (selector: string) => openable && selector === "a[href], button", closest: () => null });
    // The root element attributes of each document by its name: the markers of a pick sit on its window's.
    const attribute_maps = new Map<string, Map<string, string>>();
    const attributes_of = (document_name: string) => attribute_maps.get(document_name) ?? attribute_maps.set(document_name, new Map()).get(document_name)!;
    const attributes = attributes_of("main");
    const make_document = (document_name: string, matching: unknown[]) => {
        const own = attributes_of(document_name);
        return { querySelectorAll: () => matching, elementFromPoint: () => null, fonts: { add() {} }, createElement: () => ({ style: {}, remove: () => void removed.push(document_name), append() {}, attachShadow: () => ({ append() {} }) }), documentElement: { append: () => void drawn_in.push(document_name), hasAttribute: (name: string) => own.has(name), getAttribute: (name: string) => own.get(name) ?? null, setAttribute: (name: string, value: string) => void own.set(name, value), removeAttribute: (name: string) => void own.delete(name) } };
    };
    const window_like = (name: string, matching: unknown[]) => ({ FontFace: class {}, innerHeight: 600, innerWidth: 800, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }), document: make_document(name, matching), ...listeners(name) });
    const reply = element("reply", false);
    const link = element("link", true);
    const messagepane: Record<string, unknown> = { id: "messagepane", contentDocument: { activeElement: link } };
    const message_like = window_like("message", [reply]);
    const message = { ...message_like, document: { ...message_like.document, getElementById: (id: string) => (id === "messagepane" ? messagepane : null) } };
    const body = window_like("body", [link]);
    Object.assign(messagepane, { contentWindow: body });
    const message_browser = { id: "messageBrowser", contentWindow: message, contentDocument: { activeElement: messagepane } };
    const queued: (() => void)[] = [];
    let has_focus = true;
    const tab: { mode: { name: string }; chromeBrowser?: unknown } = { mode: { name: "mail3PaneTab" } };
    const main = { ...window_like("main", []), windowRoot: listeners("root"), matchMedia: () => ({ matches: true }), setTimeout: (callback: () => void) => void queued.push(callback), KeyboardEvent: class { key: string; constructor(_type: string, init: { key: string }) { this.key = init.key; } }, document: { ...make_document("main", []), activeElement: message_browser as unknown, hasFocus: () => has_focus, getElementById: () => ({ currentTabInfo: tab }) } };
    // A message window has no tabmail. Its about:message sits in `messageBrowser`, and the focus goes down through it to the body.
    const message_window = { ...window_like("message window", []), windowRoot: listeners("window root"), matchMedia: () => ({ matches: true }), setTimeout: (callback: () => void) => void queued.push(callback), KeyboardEvent: main.KeyboardEvent, messageBrowser: { contentWindow: message }, document: { ...make_document("message window", []), activeElement: message_browser as unknown, hasFocus: () => true, getElementById: () => null } };
    return { attributes, attributes_of, heard, dispatch, added, drawn_in, removed, log, reply, link, message, messagepane, main, message_window, queued, tab, set_focus: (value: boolean) => void (has_focus = value) };
}

test("hints.pick in the reading pane labels the header and the body in one set, and the Enter of a body link waits for the end of the key and for the focus", async () => {
    const setup = message_setup();
    const events: string[] = [];
    const platform = stub_platform([setup.main, setup.message_window]);
    const globals = globalThis as Record<string, unknown>;
    globals["Cc"] = { "@mozilla.org/text-input-processor;1": { createInstance: () => ({ beginInputTransaction: () => true, keydown: (event: { key: string }) => events.push(`down ${event.key}`), keyup() {} }) } };
    globals["Ci"] = { nsITextInputProcessor: {} };
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === setup.main ? { id: 7 } : candidate === setup.message_window ? { id: 9 } : null) }, messageManager: { convert: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const { pick } = get_hints_api(context).hints;
        assert.equal(await pick({ windowId: 7, colors }), 2);
        assert.deepEqual(setup.drawn_in, ["message", "body"], "the header labels sit in about:message and the link label in the mail");
        for (const heard of ["root keydown", "message MsgLoading", "body scroll", "body pointerdown", "message scroll", "main TabSelect"]) assert.ok(setup.added.includes(heard), heard);
        // The link has the second label. The pick focuses it at once and queues the Enter out of the key's own handling.
        const press = (key: string) => setup.heard.get("root keydown")!({ key, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} } as never);
        press("s");
        assert.deepEqual(setup.log, ["focus link"]);
        assert.deepEqual(events, [], "no Enter inside the key");
        setup.queued.shift()!();
        assert.deepEqual(events, ["down Enter"]);
        // The focus left the link before the queued Enter ran: no key.
        await pick({ windowId: 7, colors });
        press("s");
        setup.messagepane["contentDocument"] = { activeElement: { matches: () => false } };
        setup.queued.shift()!();
        assert.deepEqual(events, ["down Enter"], "the Enter goes only where the pick put the focus");
        // The focus moved to another link of the mail: no key either, the Enter belongs to the picked link.
        await pick({ windowId: 7, colors });
        press("s");
        setup.messagepane["contentDocument"] = { activeElement: { matches: (selector: string) => selector === "a[href], button" } };
        setup.queued.shift()!();
        assert.deepEqual(events, ["down Enter"], "the Enter goes only to the picked link");
        setup.messagepane["contentDocument"] = { activeElement: setup.link };
        // A header control is clicked.
        await pick({ windowId: 7, colors });
        press("a");
        assert.deepEqual(setup.log.at(-1), "click reply");
        shutdown();
    } finally {
        delete globals["Cc"];
        delete globals["Ci"];
        platform.restore();
    }
});

test("hints.pick in the reading pane removes every listener it added on each way it ends, and a window blur ends it only when the window lost the focus", async () => {
    const setup = message_setup();
    const platform = stub_platform([setup.main]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === setup.main ? { id: 7 } : null) }, messageManager: { convert: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const { pick } = get_hints_api(context).hints;
        // Counts each listener's adds against its removes, so a listener added twice or left behind shows.
        const live = () => {
            const balance = new Map<string, number>();
            for (const entry of setup.added) balance.set(entry.replace(" -", " "), (balance.get(entry.replace(" -", " ")) ?? 0) + (entry.includes(" -") ? -1 : 1));
            return [...balance].filter(([, count]) => count !== 0).map(([key, count]) => `${key} ${count}`).sort();
        };
        const one_set = ["root keydown", "main scroll", "message scroll", "body scroll", "main pointerdown", "message pointerdown", "body pointerdown", "main blur", "main TabSelect", "message MsgLoading"].map((key) => `${key} 1`).sort();
        const press = (key: string) => setup.heard.get("root keydown")!({ key, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} } as never);
        const ends: [string, () => void][] = [
            ["another message loading", () => setup.heard.get("message MsgLoading")!()],
            ["a tab switch", () => setup.heard.get("main TabSelect")!()],
            ["a scroll of the body", () => setup.heard.get("body scroll")!()],
            ["a click in the header", () => setup.heard.get("message pointerdown")!()],
            ["a typed label", () => press("a")],
            ["Escape", () => press("Escape")],
            ["a window that lost the focus", () => (setup.set_focus(false), setup.heard.get("main blur")!(), setup.set_focus(true))],
        ];
        for (const [name, end] of ends) {
            await pick({ windowId: 7, colors });
            assert.deepEqual(live(), one_set, name);
            end();
            assert.deepEqual([...new Set(setup.removed)].sort(), ["body", "message"], name);
            assert.deepEqual(live(), [], name);
            setup.removed.length = 0;
        }
        // The key runtimes drop their f hold when this mark moves, so a cancel must move it as a pick does.
        const done = () => Number(setup.attributes.get("data-desertbird-hints-done") ?? 0);
        const done_before = done();
        await pick({ windowId: 7, colors });
        press("Escape");
        assert.equal(done(), done_before + 1, "a cancel bumps the labels-done mark");
        await pick({ windowId: 7, colors });
        press("a");
        assert.equal(done(), done_before + 2, "a pick bumps it again");
        // f c c from the message body at a human pace: the body's own hold ended with the parent's answer, so only the pick can drop the second c.
        const held = (key: string) => {
            let prevented = false;
            setup.heard.get("root keydown")!({ key, ctrlKey: false, altKey: false, metaKey: false, preventDefault: () => void (prevented = true), stopPropagation() {} } as never);
            return prevented;
        };
        await pick({ windowId: 7, colors, hintKeys: [["f"], [";", "f"]] });
        held("c");
        assert.equal(done(), done_before + 3, "a typo moves the mark, so the key runtimes end their hold and a second f labels again");
        assert.ok(live().includes("root keydown 1"), "the pick keeps its key listener after the typo");
        assert.equal(held("c"), true, "the second c runs nothing");
        assert.equal(held("f"), false, "f reaches the key runtime, which starts a new pick");
        assert.ok(setup.attributes.has("data-desertbird-hints-hold"), "the page keys read the end of the hold from the window root");
        setup.heard.get("message MsgLoading")!();
        assert.deepEqual(live(), [], "a disturb ends the hold after a typo");
        assert.ok(!setup.attributes.has("data-desertbird-hints-hold"), "and its marker");
        setup.removed.length = 0;
        await pick({ windowId: 7, colors });
        setup.heard.get("main blur")!();
        assert.deepEqual(setup.removed, [], "a blur inside the window (the chrome took the focus) keeps the labels");
        // Two tabs: the second pick ends the first one's labels and listeners.
        await pick({ windowId: 7, colors });
        assert.deepEqual(setup.removed, ["message", "body"]);
        assert.deepEqual(live(), one_set, "a second pick");
        shutdown();
        assert.deepEqual(live(), [], "shutdown");
    } finally {
        platform.restore();
    }
});

test("hints.pick in the reading pane and in a message window labels only the header of a body the parent cannot read", async () => {
    const setup = message_setup();
    const platform = stub_platform([setup.main, setup.message_window]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === setup.main ? { id: 7 } : candidate === setup.message_window ? { id: 9 } : null) }, messageManager: { convert: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const { pick } = get_hints_api(context).hints;
        for (const unreadable of [{ isRemoteBrowser: true }, { isRemoteBrowser: false, contentDocument: null }]) {
            Object.assign(setup.messagepane, unreadable);
            for (const window_id of [7, 9]) {
                setup.drawn_in.length = 0;
                assert.equal(await pick({ windowId: window_id, colors }), 1, `${JSON.stringify(unreadable)} in window ${window_id}`);
                assert.deepEqual(setup.drawn_in, ["message"], "the header alone");
                shutdown();
            }
        }
    } finally {
        platform.restore();
    }
});

test("hints.pick in the reading pane and in a message window sends a feed web page's actor the pick and draws nothing, and an actor that is off leaves the header alone", async () => {
    const setup = message_setup();
    const platform = stub_platform([setup.main, setup.message_window]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === setup.main ? { id: 7 } : candidate === setup.message_window ? { id: 9 } : null) }, messageManager: { convert: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const { pick } = get_hints_api(context).hints;
        const queries: [string, unknown][] = [];
        const actor = { on: true, sendQuery: (name: string, data: unknown) => (queries.push([name, data]), Promise.resolve(3)) };
        let focused = 0;
        Object.assign(setup.messagepane, { isRemoteBrowser: true, contentDocument: null, focus: () => void focused++, browsingContext: { currentWindowGlobal: { getExistingActor: (name: string) => (name === "DesertBirdPage" ? actor : undefined) } } });
        for (const window_id of [7, 9]) {
            queries.length = 0;
            setup.drawn_in.length = 0;
            setup.added.length = 0;
            assert.equal(await pick({ windowId: window_id, colors, action: "yank" }), 3, `window ${window_id}`);
            assert.deepEqual(queries.map(([name, data]) => [name, (data as { action: string }).action]), [["DesertBird:Hints", "yank"]]);
            assert.deepEqual(setup.drawn_in, [], "the page links get labels, the header gets none");
            assert.deepEqual(setup.added, [], "the parent holds no key");
        }
        assert.equal(focused, 2, "each pick gives the page the focus");
        // The page went before its child answered.
        actor.sendQuery = () => Promise.reject(new Error("Actor destroyed"));
        assert.equal(await pick({ windowId: 7, colors }), 0);
        actor.on = false;
        setup.drawn_in.length = 0;
        assert.equal(await pick({ windowId: 7, colors }), 1);
        assert.deepEqual(setup.drawn_in, ["message"], "an actor that is off leaves the header alone");
        shutdown();
    } finally {
        platform.restore();
    }
});

const message_context = (setup: ReturnType<typeof message_setup>) => ({ extension: { ...add_on_load(), windowManager: { getWrapper: (candidate: unknown) => (candidate === setup.main ? { id: 7 } : candidate === setup.message_window ? { id: 9 } : null) }, messageManager: { convert: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } });
const message_colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };

test("hints.pick in a message tab labels its header and body in one set, and only the header of a body the parent cannot read", async () => {
    const setup = message_setup();
    // The focus sits in the header, outside the body.
    setup.main.document.activeElement = { id: "messageBrowser", contentDocument: { activeElement: setup.reply } };
    Object.assign(setup.tab, { mode: { name: "mailMessageTab" }, chromeBrowser: { contentWindow: setup.message } });
    const platform = stub_platform([setup.main]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const { pick } = get_hints_api(message_context(setup)).hints;
        assert.equal(await pick({ windowId: 7, colors: message_colors, action: "focus" }), 2);
        assert.deepEqual(setup.drawn_in, ["message", "body"]);
        for (const heard of ["root keydown", "message MsgLoading", "body scroll", "main TabSelect"]) assert.ok(setup.added.includes(heard), heard);
        shutdown();
        for (const unreadable of [{ isRemoteBrowser: true }, { isRemoteBrowser: false, contentDocument: null }]) {
            Object.assign(setup.messagepane, unreadable);
            setup.drawn_in.length = 0;
            setup.added.length = 0;
            assert.equal(await pick({ windowId: 7, colors: message_colors }), 1, JSON.stringify(unreadable));
            assert.deepEqual(setup.drawn_in, ["message"], "the header alone");
            assert.ok(!setup.added.includes("body scroll"));
            shutdown();
        }
    } finally {
        platform.restore();
    }
});

test("hints.pick in a message window labels the header and the body, and the Enter of a body link goes to that window", async () => {
    const setup = message_setup();
    const events: string[] = [];
    const platform = stub_platform([setup.main, setup.message_window]);
    const globals = globalThis as Record<string, unknown>;
    globals["Cc"] = { "@mozilla.org/text-input-processor;1": { createInstance: () => ({ beginInputTransaction: (window: unknown) => window === setup.message_window, keydown: (event: { key: string }) => events.push(`down ${event.key}`), keyup() {} }) } };
    globals["Ci"] = { nsITextInputProcessor: {} };
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const { pick } = get_hints_api(message_context(setup)).hints;
        assert.equal(await pick({ windowId: 9, colors: message_colors }), 2);
        assert.deepEqual(setup.drawn_in, ["message", "body"]);
        for (const heard of ["window root keydown", "message MsgLoading", "body scroll", "message window blur"]) assert.ok(setup.added.includes(heard), heard);
        assert.ok(!setup.added.includes("root keydown"), "the main window keeps its keys");
        setup.heard.get("window root keydown")!({ key: "s", ctrlKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} } as never);
        assert.deepEqual(setup.log, ["focus link"]);
        setup.queued.shift()!();
        assert.deepEqual(events, ["down Enter"], "the Enter goes to the message window");
        // A pick in the main window ends the labels left up in the message window.
        await pick({ windowId: 9, colors: message_colors });
        setup.removed.length = 0;
        await pick({ windowId: 7, colors: message_colors });
        assert.deepEqual(setup.removed, ["message", "body"]);
        assert.ok(setup.added.includes("window root -keydown"));
        shutdown();
    } finally {
        delete globals["Cc"];
        delete globals["Ci"];
        platform.restore();
    }
});

// The page keys of `pages.js` listen on the window root ahead of the pick. f c c in one burst from a message header: the first c ends the labels as a typo, and the second must reach neither bundle as a command.
test("f c c in one burst from a message tab header and from a message window header opens no compose, f labels again, and the hold marker goes when the pick ends", async () => {
    const { compile_tab_keymap, compile_typing_keymap, page_message_tree } = await import("../src/background/commands/tab_keymaps.ts");
    const { COMPILED_KEYMAP_VERSION, HINTS_HOLD_ATTRIBUTE } = await import("../src/shared/protocol.ts");
    const { hint_key_sequences } = await import("../src/shared/hint_hold.ts");
    const tree_of = (result: ReturnType<typeof compile_tab_keymap>) => ({ version: COMPILED_KEYMAP_VERSION, root: JSON.parse(JSON.stringify(result.compiled.modes.normal)) as unknown });
    for (const in_window of [false, true]) {
        const setup = message_setup();
        const header_focus = { id: "messageBrowser", contentDocument: { activeElement: setup.reply } };
        Object.assign(setup.tab, { mode: { name: "mailMessageTab" }, chromeBrowser: { contentWindow: setup.message } });
        setup.main.document.activeElement = header_focus;
        setup.message_window.document.activeElement = header_focus;
        setup.attributes_of("message window").set("windowtype", "mail:messageWindow");
        const [window_id, root, marks] = in_window ? [9, "window root keydown", setup.attributes_of("message window")] : [7, "root keydown", setup.attributes];
        const platform = stub_platform([setup.main, setup.message_window]);
        const real_now = Date.now;
        try {
            const { get_pages_api, shutdown: stop_pages } = await import("../src/chrome/parent_pages.ts");
            const { get_hints_api, shutdown: stop_hints } = await import("../src/chrome/parent_hints.ts");
            const pages = get_pages_api(message_context(setup) as never).pages;
            const { pick } = get_hints_api(message_context(setup)).hints;
            const ran: string[] = [];
            (pages.onInvocation as { subscribe(listener: (event: { command: string }) => void): void }).subscribe((event) => event.command === "pending" || ran.push(event.command));
            const trees = { pageTree: tree_of(compile_tab_keymap("page")), messageTree: page_message_tree(tree_of(compile_tab_keymap("message")) as never), windowTree: page_message_tree(tree_of(compile_tab_keymap("window")) as never), typingTree: tree_of(compile_typing_keymap()) };
            await pages.install({ ...trees, holdCommands: ["hint.window"] } as never);
            const hint_keys = hint_key_sequences(trees.windowTree.root as object);
            const press = (key: string) => {
                const event = { key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: setup.reply, stopped: false, preventDefault() {}, stopPropagation: () => void (event.stopped = true) };
                setup.dispatch(root, event);
            };
            // The background answers hint.window with a pick, which lands between f and the first c.
            const answer = async () => assert.ok((await pick({ windowId: window_id, colors: message_colors, hintKeys: hint_keys })) > 0);
            press("f");
            assert.deepEqual(ran, ["hint.window"]);
            await answer();
            press("c");
            assert.ok(marks.has(HINTS_HOLD_ATTRIBUTE), "the typo starts the hold and marks the window");
            press("c");
            assert.deepEqual(ran, ["hint.window"], `the second c opens no compose, in_window ${in_window}`);
            press("f");
            assert.deepEqual(ran, ["hint.window", "hint.window"], "f labels again at once");
            await answer();
            assert.ok(!marks.has(HINTS_HOLD_ATTRIBUTE), "a new pick ends the old hold and its marker");
            press("c");
            assert.ok(marks.has(HINTS_HOLD_ATTRIBUTE));
            // Past the hold: the next key ends the pick and runs.
            Date.now = () => real_now() + 2000;
            press("c");
            assert.ok(!marks.has(HINTS_HOLD_ATTRIBUTE), "the first key after the hold ends the pick and its marker");
            assert.deepEqual(ran, ["hint.window", "hint.window", "msg.new"], "and runs");
            stop_hints();
            stop_pages();
        } finally {
            Date.now = real_now;
            platform.restore();
        }
    }
});

// A page tab whose window root takes the label keys, with a real attribute store, so the live marker a new pick sets is there when the end of the old one is told.
function done_setup(count = 1, focus_works = true, old_focus: { id: string; localName?: string } = { id: "old" }) {
    const focused: number[] = [];
    // The element the window reports as focused: the old focus, until a control takes it.
    let active: unknown = old_focus;
    const attributes = new Map<string, string>();
    let key_listener: ((event: unknown) => void) | null = null;
    const root = { addEventListener: (type: string, listener: (event: unknown) => void) => void (type === "keydown" && (key_listener = listener)), removeEventListener: (_type: string, listener: unknown) => void (key_listener === listener && (key_listener = null)) };
    const quiet = { addEventListener() {}, removeEventListener() {} };
    const shown = { top: 10, left: 10, width: 20, height: 10 };
    const controls = Array.from({ length: count }, (_, index) => {
        const control: Record<string, unknown> = { getBoundingClientRect: () => shown, getClientRects: () => [shown], contains: (other: unknown) => other !== old_focus, focus: () => (focused.push(index), focus_works && (active = control)), click() {}, matches: (selector: string) => selector.startsWith("button"), closest: () => null };
        return control;
    });
    const element = { getAttribute: (name: string) => attributes.get(name) ?? null, setAttribute: (name: string, value: string) => void attributes.set(name, value), removeAttribute: (name: string) => void attributes.delete(name), append() {} };
    const make_document = (matching: unknown[], document_element: unknown) => ({ querySelectorAll: () => matching, elementFromPoint: () => null, fonts: { add() {} }, createElement: () => ({ style: {}, remove() {}, append() {}, attachShadow: () => ({ append() {} }) }), documentElement: document_element });
    const window_like = (matching: unknown[], document_element: unknown) => ({ FontFace: class {}, innerHeight: 600, innerWidth: 800, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }), document: make_document(matching, document_element), ...quiet });
    const page = window_like(controls, { ...element, getAttribute: () => null, setAttribute() {}, removeAttribute() {} });
    const tab = { mode: { name: "preferencesTab" }, browser: { contentDocument: page.document, contentWindow: page } };
    const main = { ...window_like([], element), windowRoot: root, matchMedia: () => ({ matches: false }), document: { ...make_document([], element), get activeElement() { return active; }, hasFocus: () => true, getElementById: () => ({ currentTabInfo: tab }) } };
    const press = (key: string) => key_listener?.({ key, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} });
    return { main, press, focused };
}

test("hints.onDone tells the window once when the labels end, a turn later, and never for a pick that a new pick replaced", async () => {
    const { main, press } = done_setup();
    const platform = stub_platform([main]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === main ? { id: 7 } : null) }, messageManager: { convert: () => null }, tabManager: { getWrapper: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const api = get_hints_api(context).hints;
        const done: unknown[] = [];
        const stop = (api.onDone as unknown as { subscribe(listener: (value: unknown) => void): () => void }).subscribe((value) => void done.push(value));
        const turn = () => new Promise((resolve) => setImmediate(resolve));

        assert.equal(await api.pick({ windowId: 7, colors }), 1);
        press("Escape");
        assert.deepEqual(done, [], "the event waits a turn");
        await turn();
        assert.deepEqual(done, [{ windowId: 7 }]);

        // Two picks back to back: the second ends the first and draws its labels at once.
        done.length = 0;
        await api.pick({ windowId: 7, colors });
        await api.pick({ windowId: 7, colors });
        await turn();
        assert.deepEqual(done, [], "the replaced pick tells nothing, since labels are live again");
        press("Escape");
        await turn();
        assert.deepEqual(done, [{ windowId: 7 }]);

        // A typo ends the labels and keeps the key listener: the labels end once, and the later stop tells nothing more.
        done.length = 0;
        await api.pick({ windowId: 7, colors });
        press("!");
        await turn();
        assert.deepEqual(done, [{ windowId: 7 }]);
        shutdown();
        await turn();
        assert.deepEqual(done, [{ windowId: 7 }]);
        stop();
    } finally {
        platform.restore();
    }
});

test("the body pending request carries the held flag to the hud, and a message load tells the hud its window", async () => {
    const heard: unknown[] = [];
    let displayed: ((tab: { id?: number; windowId?: number }) => void) | undefined;
    const loading_api: BodyRequestApi = { ...api, messageDisplay: { getDisplayedMessages: async () => [], onMessageDisplayed: { addListener: (listener) => void (displayed = listener) } } };
    const which_key = { on_body_pending: async (...args: unknown[]) => void heard.push(["pending", ...args]), message_loaded: (window_id: number) => void heard.push(["loaded", window_id]) };
    const handle = create_body_requests({ api: loading_api, allowed: async () => new Set(), run: async () => true, which_key });
    await handle({ type: "body.pending", keys: [";"], held: true }, { tab: { id: 5, windowId: 9 } });
    await handle({ type: "body.pending", keys: [";"], held: "yes" }, { tab: { id: 5, windowId: 9 } });
    displayed?.({ id: 5, windowId: 9 });
    displayed?.({ id: 5 });
    assert.deepEqual(heard, [["pending", 9, [";"], "message", true], ["pending", 9, [";"], "message", undefined], ["loaded", 9]]);
});

test("a context menu pick ends with context set, after the picked target took the focus and not the one before, and no other pick sets it", async () => {
    const { main, press, focused } = done_setup(2);
    const platform = stub_platform([main]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === main ? { id: 7 } : null) }, messageManager: { convert: () => null }, tabManager: { getWrapper: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const api = get_hints_api(context).hints;
        const log: string[] = [];
        const stop = (api.onDone as unknown as { subscribe(listener: (value: unknown) => void): () => void }).subscribe((value) => void log.push(`done ${JSON.stringify(value)}`));
        const turn = () => new Promise((resolve) => setImmediate(resolve));
        const labels = hint_labels(2);

        // Picking the second target: the first never takes the focus, and the focus lands before the event.
        assert.equal(await api.pick({ windowId: 7, colors, action: "context_menu" }), 2);
        press(labels[1]!);
        log.push(`focused ${focused.join(",")}`);
        await turn();
        assert.deepEqual(log, ["focused 1", 'done {"windowId":7,"context":true}']);

        // A focus pick, an Escape on a context pick and a typo carry no flag.
        for (const [action, keys] of [["focus", [labels[0]!]], ["context_menu", ["Escape"]], ["context_menu", ["!"]]] as const) {
            log.length = 0;
            await api.pick({ windowId: 7, colors, action });
            for (const key of keys) press(key);
            await turn();
            assert.deepEqual(log, ['done {"windowId":7}'], `${action} ${keys.join()}`);
        }

        // A context pick the next pick replaced leaves no flag behind for the next pick's end.
        log.length = 0;
        await api.pick({ windowId: 7, colors, action: "context_menu" });
        await api.pick({ windowId: 7, colors, action: "activate" });
        press("Escape");
        await turn();
        assert.deepEqual(log, ['done {"windowId":7}']);
        shutdown();
        stop();
    } finally {
        platform.restore();
    }
});

test("a context menu pick of a target whose focus() does nothing sends no context flag, so the menu of the old focus never opens", async () => {
    const { main, press, focused } = done_setup(1, false);
    const platform = stub_platform([main]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === main ? { id: 7 } : null) }, messageManager: { convert: () => null }, tabManager: { getWrapper: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const api = get_hints_api(context).hints;
        const done: unknown[] = [];
        const stop = (api.onDone as unknown as { subscribe(listener: (value: unknown) => void): () => void }).subscribe((value) => void done.push(value));
        await api.pick({ windowId: 7, colors, action: "context_menu" });
        press(hint_labels(1)[0]!);
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(focused, [0], "the pick did call focus()");
        assert.deepEqual(done, [{ windowId: 7 }], "the event carries no context flag");
        shutdown();
        stop();
    } finally {
        platform.restore();
    }
});

test("a context menu pick whose focus chain ends at the document body, which contains every target, sends no context flag", async () => {
    // The body contains the control, as a real body contains every element of its page, so only the body check can refuse it.
    const body = { id: "body", localName: "body", contains: () => true };
    const { main, press } = done_setup(1, false, body);
    const platform = stub_platform([main]);
    try {
        const { get_hints_api, shutdown } = await import("../src/chrome/parent_hints.ts");
        const context = { extension: { windowManager: { getWrapper: (candidate: unknown) => (candidate === main ? { id: 7 } : null) }, messageManager: { convert: () => null }, tabManager: { getWrapper: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
        const colors = { dark: { fill: "#000001", text: "#000002", shape: "" }, light: { fill: "#000003", text: "#000004", shape: "" } };
        const api = get_hints_api(context).hints;
        const done: unknown[] = [];
        const stop = (api.onDone as unknown as { subscribe(listener: (value: unknown) => void): () => void }).subscribe((value) => void done.push(value));
        await api.pick({ windowId: 7, colors, action: "context_menu" });
        press(hint_labels(1)[0]!);
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(done, [{ windowId: 7 }]);
        shutdown();
        stop();
    } finally {
        platform.restore();
    }
});
