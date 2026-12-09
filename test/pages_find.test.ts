import assert from "node:assert/strict";
import { test } from "node:test";
import { compile_tab_keymap, compile_typing_keymap, page_message_tree } from "../src/background/commands/tab_keymaps.ts";
import { COMPILED_KEYMAP_VERSION } from "../src/shared/protocol.ts";
import { add_on_load, stub_platform } from "./chrome_stubs.ts";

const tree_of = (result: ReturnType<typeof compile_tab_keymap>) => ({ version: COMPILED_KEYMAP_VERSION, root: JSON.parse(JSON.stringify(result.compiled.modes.normal)) as unknown });
const trees = () => ({ pageTree: tree_of(compile_tab_keymap("page")) as never, messageTree: page_message_tree(tree_of(compile_tab_keymap("message")) as never), windowTree: page_message_tree(tree_of(compile_tab_keymap("window")) as never), typingTree: tree_of(compile_typing_keymap()) as never, holdCommands: [] });

/** A message body as `window.find` sees it: one text node, and a selection that is one range in it or none. */
function fake_body(text: string) {
    const node = { nodeType: 3, textContent: text };
    let range: { start: number; end: number } | null = null;
    let focused = false;
    const window = {
        find(pattern: string, case_sensitive: boolean, backwards: boolean) {
            const [haystack, needle] = case_sensitive ? [text, pattern] : [text.toLowerCase(), pattern.toLowerCase()];
            const from = backwards ? (range?.start ?? text.length) - 1 : (range?.end ?? 0);
            const at = backwards ? (from < 0 ? -1 : haystack.lastIndexOf(needle, from)) : haystack.indexOf(needle, from);
            if (at < 0) return false;
            range = { start: at, end: at + pattern.length };
            return true;
        },
        getSelection: () => ({
            removeAllRanges: () => void (range = null),
            selectAllChildren: () => void (range = { start: 0, end: text.length }),
            collapseToEnd: () => void (range = { start: text.length, end: text.length }),
            get rangeCount() {
                return range ? 1 : 0;
            },
            getRangeAt: () => ({ startContainer: node, startOffset: range!.start, endContainer: node, endOffset: range!.end }),
        }),
        focus: () => void (focused = true),
        document: { body: {} },
    };
    return { window, at: () => range?.start ?? null, focused: () => focused };
}

const MARKED = "top line, marker one, middle, marker two, end";
const FIRST = MARKED.indexOf("marker");
const SECOND = MARKED.lastIndexOf("marker");

/** A main window whose front tab is a message tab, or a message window, each showing `body` in its `about:message`. The focus sits in the header. */
function message_setup(in_window: boolean) {
    const key_listeners: ((event: unknown) => void)[] = [];
    const loaded_listeners: ((event: { target: unknown }) => void)[] = [];
    const header = { localName: "div" };
    let pane: { id: string; contentDocument: unknown; contentWindow: unknown } = { id: "messagepane", contentDocument: {}, contentWindow: null };
    const about_message: { gMessage: unknown; FeedMessageHandler?: { gShowFeedSummary: boolean }; document: { getElementById(id: string): unknown } } = { gMessage: { key: 1 }, document: { getElementById: (id: string) => (id === "messagepane" ? pane : null) } };
    const tab: { mode: { name: string }; chromeBrowser: unknown; message?: unknown } = { mode: { name: "mailMessageTab" }, chromeBrowser: { contentWindow: about_message } };
    const window: Record<string, unknown> = {
        windowRoot: { addEventListener: (_type: string, listener: (event: unknown) => void, capture: boolean) => void (capture && key_listeners.push(listener)), removeEventListener() {} },
        addEventListener: (type: string, listener: (event: { target: unknown }) => void) => void (type === "MsgLoaded" && loaded_listeners.push(listener)),
        removeEventListener() {},
        document: {
            activeElement: header,
            documentElement: { hasAttribute: () => false, getAttribute: (name: string) => (name === "windowtype" ? (in_window ? "mail:messageWindow" : "mail:3pane") : null) },
            querySelectorAll: () => [],
            getElementById: (id: string) => (id === "tabmail" && !in_window ? { currentTabInfo: tab } : null),
            hasFocus: () => true,
        },
    };
    if (in_window) window["messageBrowser"] = { contentWindow: about_message };
    const press = (key: string) => {
        const outcome = { cancelled: false };
        const event = { key, code: "", ctrlKey: false, altKey: false, shiftKey: key !== key.toLowerCase(), metaKey: false, repeat: false, target: header, preventDefault: () => void (outcome.cancelled = true), stopPropagation() {} };
        for (const each of key_listeners) each(event);
        return outcome;
    };
    /** Shows another message: its body replaces the old one in `#messagepane`, and `MsgLoaded` reaches the window. With `loads_web_page` it is a feed item whose web page Thunderbird's feed handler loads next. */
    const show = (body: { window: unknown } | null, message: unknown = { key: Math.random() }, loads_web_page = false) => {
        pane = { id: "messagepane", contentDocument: {}, contentWindow: body?.window ?? null };
        about_message.gMessage = message;
        about_message.FeedMessageHandler = { gShowFeedSummary: !loads_web_page };
        for (const listener of loaded_listeners) listener({ target: about_message });
    };
    return { window, tab, press, show };
}

/** A main window whose front tab is the mail tab, its reading pane showing `body`. The focus sits in the message header inside the pane, or in the thread list. */
function pane_setup() {
    const key_listeners: ((event: unknown) => void)[] = [];
    const loaded_listeners: ((event: { target: unknown }) => void)[] = [];
    const focus_listeners: (() => void)[] = [];
    const header = { localName: "div" };
    const thread_list = { localName: "tbody" };
    const pane: { id: string; contentDocument: unknown; contentWindow: unknown } = { id: "messagepane", contentDocument: {}, contentWindow: null };
    const about_message: { gMessage: unknown } = { gMessage: null };
    let in_pane = true;
    // The mode the key runtime of keys.js marks on the window.
    let keys_mode = "normal";
    const message_browser = { localName: "browser", id: "messageBrowser", contentWindow: about_message, get contentDocument() {
        return { activeElement: header };
    } };
    const about_3pane = { messageBrowser: message_browser };
    const tab: { mode: { name: string }; chromeBrowser: unknown; browser: unknown; message?: unknown } = { mode: { name: "mail3PaneTab" }, chromeBrowser: { contentWindow: about_3pane }, browser: pane };
    const window: Record<string, unknown> = {
        windowRoot: { addEventListener: (_type: string, listener: (event: unknown) => void, capture: boolean) => void (capture && key_listeners.push(listener)), removeEventListener() {} },
        addEventListener: (type: string, listener: never) => void (type === "MsgLoaded" ? loaded_listeners.push(listener) : type === "focusin" && focus_listeners.push(listener)),
        removeEventListener() {},
        document: {
            get activeElement() {
                return { localName: "browser", contentDocument: { activeElement: in_pane ? message_browser : thread_list } };
            },
            documentElement: { hasAttribute: () => false, getAttribute: (name: string) => (name === "windowtype" ? "mail:3pane" : name === "data-desertbird-mode" ? keys_mode : null) },
            querySelectorAll: () => [],
            getElementById: (id: string) => (id === "tabmail" ? { currentTabInfo: tab } : null),
            hasFocus: () => true,
        },
    };
    const press = (key: string) => {
        const outcome = { cancelled: false, stopped: false };
        const event = { key, code: "", ctrlKey: false, altKey: false, shiftKey: key !== key.toLowerCase(), metaKey: false, repeat: false, target: header, preventDefault: () => void (outcome.cancelled = true), stopPropagation: () => void (outcome.stopped = true) };
        for (const each of key_listeners) each(event);
        return outcome;
    };
    /** Selects another message: its body replaces the old one in `#messagepane`, and `MsgLoaded` comes from the pane's about:message. */
    const show = (body: { window: unknown }, message: unknown = { key: Math.random() }) => {
        pane.contentWindow = body.window;
        about_message.gMessage = tab.message = message;
        for (const listener of loaded_listeners) listener({ target: about_message });
    };
    const focus_list = () => ((in_pane = false), focus_listeners.forEach((listener) => listener()));
    return { window, tab, press, show, focus_list, mark_mode: (mode: string) => void (keys_mode = mode) };
}

async function open_pages(window: unknown) {
    const platform = stub_platform([window]);
    const { get_pages_api, shutdown } = await import("../src/chrome/parent_pages.ts");
    const ids = new Map<unknown, number>();
    const context = { extension: { ...add_on_load(), windowManager: { getWrapper: (candidate: unknown) => (candidate === window ? { id: 3 } : null) }, messageManager: { convert: (header: unknown) => (header ? { id: ids.get(header) ?? (ids.set(header, ids.size + 1), ids.size) } : null) } } };
    const pages = get_pages_api(context as never).pages;
    const ran: string[] = [];
    const modes: string[] = [];
    (pages.onInvocation as { subscribe(listener: (event: { command: string; mode?: string }) => void): void }).subscribe((event) => (event.command === "mode" ? modes.push(event.mode!) : event.command === "pending" || ran.push(event.command)));
    await pages.install(trees());
    return { pages: pages as typeof pages & { find(args: { windowId: number; pattern?: string | null; backwards?: boolean | null }): Promise<unknown> }, ran, modes, stop: () => (shutdown(), platform.restore()) };
}

test("pages.find finds in the body of a message tab and of a message window, and n and N from the header step the match with wrap", async () => {
    for (const in_window of [false, true]) {
        const setup = message_setup(in_window);
        const body = fake_body(MARKED);
        setup.show(body);
        const { pages, stop } = await open_pages(setup.window);
        try {
            assert.equal(setup.press("n").cancelled, true, "n before any find is taken and finds nothing");
            assert.equal(body.at(), null);
            assert.deepEqual(await pages.find({ windowId: 3, pattern: "Marker" }), { found: false }, "a capital makes the find case sensitive");
            assert.deepEqual(await pages.find({ windowId: 3, pattern: "marker" }), { found: true });
            assert.equal(body.at(), FIRST);
            assert.ok(body.focused(), "the find puts the focus in the body");
            const steps = ["n", "n", "N"].map((key) => (assert.equal(setup.press(key).cancelled, true, key), body.at()));
            assert.deepEqual(steps, [SECOND, FIRST, SECOND], `n, n wraps, N wraps back, in_window ${in_window}`);
            assert.deepEqual(await pages.find({ windowId: 3, backwards: true }), { word: "marker", found: true, other: true }, "# takes the word of the match");
            assert.equal(body.at(), FIRST);
            // The schema passes an optional argument left out as null.
            assert.deepEqual(await pages.find({ windowId: 3, pattern: null, backwards: null }), { word: "marker", found: true, other: true }, "* from the schema takes the word too");
            assert.equal(body.at(), SECOND);
            assert.equal(setup.press("n").cancelled, true);
            assert.equal(body.at(), FIRST, "n still steps the word after it");
        } finally {
            stop();
        }
    }
});

test("pages.find answers null where pages.js finds nothing, so the background asks the tab: another tab, a body of another process and an unknown window", async () => {
    const setup = message_setup(false);
    setup.show(fake_body(MARKED));
    const { pages, stop } = await open_pages(setup.window);
    try {
        setup.tab.mode.name = "contentTab";
        (setup.tab as { browser?: unknown }).browser = { id: "content" };
        assert.equal(await pages.find({ windowId: 3, pattern: "marker" }), null, "a page tab");
        delete (setup.tab as { browser?: unknown }).browser;
        setup.tab.mode.name = "mailMessageTab";
        assert.equal(await pages.find({ windowId: 4, pattern: "marker" }), null, "unknown window");
        setup.show(null);
        assert.equal(await pages.find({ windowId: 3, pattern: "marker" }), null, "remote body");
        assert.equal(setup.press("n").cancelled, true, "n with no readable body is taken and throws nothing");
    } finally {
        stop();
    }
});

test("the last pattern carries over to the next message of the window: n finds in the new body from its top, and leaves the old one alone", async () => {
    const setup = message_setup(true);
    const first = fake_body(MARKED);
    setup.show(first);
    const { pages, stop } = await open_pages(setup.window);
    try {
        await pages.find({ windowId: 3, pattern: "marker" });
        const next = fake_body("another message with a marker in it");
        setup.show(next);
        setup.press("n");
        assert.equal(next.at(), "another message with a ".length);
        assert.equal(first.at(), FIRST, "the old body is not searched");
    } finally {
        stop();
    }
});

test("n typed while the next message loads waits for it and then finds in the new body", async () => {
    const setup = message_setup(true);
    setup.show(fake_body(MARKED));
    const { pages, ran, stop } = await open_pages(setup.window);
    try {
        await pages.find({ windowId: 3, pattern: "marker" });
        setup.press("J");
        assert.deepEqual(ran, ["step.message"]);
        assert.equal(setup.press("n").cancelled, true);
        const next = fake_body("line, line, marker");
        setup.show(next);
        assert.equal(next.at(), "line, line, ".length, "the waiting n ran on the message the step loaded");
    } finally {
        stop();
    }
});

test("the reading pane takes the message keys: pages.find finds in its body, n steps from the header, and the last pattern carries over to the next message selected", async () => {
    const setup = pane_setup();
    const body = fake_body(MARKED);
    setup.show(body);
    const { pages, stop } = await open_pages(setup.window);
    try {
        assert.deepEqual(await pages.find({ windowId: 3, pattern: "marker" }), { found: true });
        assert.equal(body.at(), FIRST);
        assert.deepEqual(setup.press("n"), { cancelled: true, stopped: true });
        assert.equal(body.at(), SECOND);
        const next = fake_body("another message with a marker in it");
        setup.show(next);
        setup.press("n");
        assert.equal(next.at(), "another message with a ".length, "n finds in the message the list selected next");
        (setup.tab as { browser: unknown }).browser = { id: "webBrowser" };
        assert.equal(await pages.find({ windowId: 3, pattern: "marker" }), null, "the start page in the pane is no message");
    } finally {
        stop();
    }
});

test("keys typed in the reading pane after a delete wait for the next message, and a key from the thread list is not this runtime's", async () => {
    const setup = pane_setup();
    setup.show(fake_body(MARKED), { key: 1 });
    const { ran, stop } = await open_pages(setup.window);
    try {
        for (const key of ["d", "d"]) setup.press(key);
        assert.deepEqual(ran, ["msg.delete"]);
        assert.equal(setup.press("u").cancelled, true);
        assert.deepEqual(ran, ["msg.delete"], "the u waits for the load");
        setup.show(fake_body("next"), { key: 2 });
        assert.deepEqual(ran, ["msg.delete", "msg.undo"]);
        setup.focus_list();
        assert.deepEqual(setup.press("u"), { cancelled: false, stopped: false }, "the thread list keys belong to keys.js");
        assert.deepEqual(ran, ["msg.delete", "msg.undo"]);
    } finally {
        stop();
    }
});

test("in resize mode, which the key runtime of keys.js marks on the window, the reading pane's keys go on to that runtime", async () => {
    const setup = pane_setup();
    const body = fake_body(MARKED);
    setup.show(body);
    const { pages, stop } = await open_pages(setup.window);
    try {
        await pages.find({ windowId: 3, pattern: "marker" });
        setup.mark_mode("resize");
        assert.deepEqual(setup.press("n"), { cancelled: false, stopped: false });
        assert.equal(body.at(), FIRST, "n finds nothing");
        setup.mark_mode("normal");
        setup.press("n");
        assert.equal(body.at(), SECOND, "after resize mode n is this runtime's again");
    } finally {
        stop();
    }
});

test("insert mode in the reading pane ends when the focus moves to the thread list", async () => {
    const setup = pane_setup();
    setup.show(fake_body(MARKED));
    const { modes, stop } = await open_pages(setup.window);
    try {
        setup.press("i");
        assert.deepEqual(setup.press("j"), { cancelled: false, stopped: true }, "the key goes to Thunderbird but not to keys.js, which swallows plain keys in the reading pane");
        setup.focus_list();
        assert.deepEqual(modes, ["insert", "normal"]);
    } finally {
        stop();
    }
});

test("keys typed after J keep waiting when the next message is a feed item that loads its web page, and a mail message replays them at its load", async () => {
    const setup = message_setup(true);
    setup.show(fake_body(MARKED), { key: 1 });
    const { ran, stop } = await open_pages(setup.window);
    try {
        setup.press("J");
        setup.press("u");
        setup.show(null, { key: 2 }, true);
        assert.deepEqual(ran, ["step.message"], "the u waits for the web page's child");
    } finally {
        stop();
    }
    const mail = message_setup(true);
    mail.show(fake_body(MARKED), { key: 1 });
    const opened = await open_pages(mail.window);
    try {
        mail.press("J");
        mail.press("u");
        mail.show(fake_body("next"), { key: 2 });
        assert.deepEqual(opened.ran, ["step.message", "msg.undo"]);
    } finally {
        opened.stop();
    }
});
