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

/** Gecko's `FinderParent` of a feed web page: a find answers through the result listeners a turn later, as the content process does. With `silent` it never answers. The match sits at the text offset, which stands for its rect. */
function fake_remote(text: string, silent = false) {
    const listeners = new Set<{ onFindResult(result: { result: number; rect?: unknown }): void }>();
    let at = -1;
    const calls: string[] = [];
    const answer = (index: number) => silent || void Promise.resolve().then(() => [...listeners].forEach((listener) => listener.onFindResult(index < 0 ? { result: 1 } : { result: 0, rect: { left: index, top: 0 } })));
    const whole = { caseSensitive: false, entireWord: false };
    const index_of = (pattern: string, from: number, backwards: boolean) => {
        const [haystack, needle] = whole.caseSensitive ? [text, pattern] : [text.toLowerCase(), pattern.toLowerCase()];
        const hits = [...haystack.matchAll(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))].map((hit) => hit.index!).filter((hit) => !whole.entireWord || (!/\w/.test(text[hit - 1] ?? "") && !/\w/.test(text[hit + needle.length] ?? "")));
        if (!hits.length) return -1;
        return backwards ? (hits.filter((hit) => hit < from).at(-1) ?? hits.at(-1)!) : (hits.find((hit) => hit > from) ?? hits[0]!);
    };
    const finder = {
        get caseSensitive() {
            return whole.caseSensitive;
        },
        set caseSensitive(value: boolean) {
            whole.caseSensitive = value;
            calls.push(`case ${value}`);
        },
        set entireWord(value: boolean) {
            whole.entireWord = value;
            calls.push(`word ${value}`);
        },
        fastFind(pattern: string) {
            calls.push(`fast ${pattern}`);
            answer((at = index_of(pattern, -1, false)));
        },
        findAgain(pattern: string, backwards: boolean) {
            calls.push(`again ${pattern} ${backwards}`);
            answer((at = index_of(pattern, at, backwards)));
        },
        getInitialSelection: async () => ({ selectedText: at < 0 ? "" : text.slice(at).split(/\W/)[0]! }),
        addResultListener: (listener: never) => void listeners.add(listener),
        removeResultListener: (listener: never) => void listeners.delete(listener),
    };
    /** Answers a find of a `silent` finder with a match, as a slow page does. */
    const release = () => [...listeners].forEach((listener) => listener.onFindResult({ result: 0, rect: { left: 0, top: 0 } }));
    /** The user selects the text at `index` in the page, with no find. */
    const select = (index: number) => void (at = index);
    return { window: null, finder, calls, release, select, listeners: () => listeners.size };
}

/** Each document a browser loads gets an inner window id of its own. */
let window_ids = 0;

const MARKED = "top line, marker one, middle, marker two, end";
const FIRST = MARKED.indexOf("marker");
const SECOND = MARKED.lastIndexOf("marker");

/** A main window whose front tab is a message tab, or a message window, each showing `body` in its `about:message`. The focus sits in the header. */
function message_setup(in_window: boolean) {
    const key_listeners: ((event: unknown) => void)[] = [];
    const loaded_listeners: ((event: { target: unknown }) => void)[] = [];
    const header = { localName: "div" };
    let pane: { id: string; contentDocument: unknown; contentWindow: unknown; browsingContext?: unknown } = { id: "messagepane", contentDocument: {}, contentWindow: null };
    // A feed page's browser stays when its page changes, so a body with the same finder shows in the same pane object.
    const remote_panes = new Map<unknown, typeof pane>();
    const about_message: { gMessage: unknown; FeedMessageHandler?: { gShowFeedSummary: boolean }; document: { getElementById(id: string): unknown } } = { gMessage: { key: 1 }, document: { getElementById: (id: string) => (id === "messagepane" ? pane : null) } };
    const tab: { mode: { name: string }; chromeBrowser: unknown; message?: unknown } = { mode: { name: "mailMessageTab" }, chromeBrowser: { contentWindow: about_message } };
    const window: Record<string, unknown> = {
        setTimeout: (callback: () => void, ms: number) => setTimeout(callback, Math.min(ms, 20)),
        clearTimeout: (timer: Parameters<typeof clearTimeout>[0]) => clearTimeout(timer),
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
    const show = (body: { window: unknown; finder?: unknown } | null, message: unknown = { key: Math.random() }, loads_web_page = false) => {
        pane = (body?.finder ? remote_panes.get(body.finder) : undefined) ?? { id: "messagepane", contentDocument: {}, contentWindow: body?.window ?? null, ...(body?.finder ? { isRemoteBrowser: true, finder: body.finder } : {}) };
        if (body?.finder) remote_panes.set(body.finder, pane);
        // Every document a message or a feed page loads has a window global of its own, in the same browser.
        pane.browsingContext = { currentWindowGlobal: { innerWindowId: ++window_ids } };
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
    return { platform, pages: pages as typeof pages & { find(args: { windowId: number; pattern?: string | null; backwards?: boolean | null }): Promise<unknown>; act(args: { windowId: number; id: string }): unknown }, ran, modes, stop: () => (shutdown(), platform.restore()) };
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

/** The reply as the background gets it: an undefined member is no member. */
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

test("pages.find on a feed web page runs Gecko's finder: / sets the case rule and finds, n and N step with it before the child's turn, * and # find whole words", async () => {
    for (const in_window of [false, true]) {
        const setup = message_setup(in_window);
        const remote = fake_remote(MARKED);
        setup.show(remote);
        const { pages, stop, platform } = await open_pages(setup.window);
        try {
            // The child of a feed page takes the key and the parent hands it the step first: it must not take a find id.
            platform.page_actor.scroll = () => true;
            assert.deepEqual(plain(await pages.find({ windowId: 3, pattern: "Marker" })), { found: false }, "a capital makes the find case sensitive");
            assert.deepEqual(plain(await pages.find({ windowId: 3, pattern: "marker" })), { found: true });
            assert.deepEqual(remote.calls, ["case true", "word false", "fast Marker", "case false", "word false", "fast marker"]);
            remote.calls.length = 0;
            assert.equal(setup.press("n").cancelled, true);
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.equal(setup.press("N").cancelled, true);
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.deepEqual(remote.calls, ["again marker false", "again marker true"], `n and N call findAgain, in_window ${in_window}`);
            assert.equal(remote.listeners(), 0, "every wait removes its listener");
            remote.calls.length = 0;
            assert.deepEqual(plain(await pages.find({ windowId: 3, backwards: true })), { word: "marker", found: true }, "# takes the word of the match");
            assert.deepEqual(remote.calls, ["case false", "word true", "fast marker", "again marker true"], "a word search starts its own search, then steps");
            remote.calls.length = 0;
            setup.press("n");
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.deepEqual(remote.calls, ["again marker true"], "n goes the way # went");
        } finally {
            stop();
        }
    }
});

test("pages.find on a feed web page: a word search keeps the word, an empty selection has no word, and a page that never answers gives not found", async () => {
    const setup = message_setup(true);
    const single = fake_remote("one lonely marker here");
    setup.show(single);
    const { pages, stop } = await open_pages(setup.window);
    try {
        assert.deepEqual(plain(await pages.find({ windowId: 3, backwards: false })), { found: false }, "no selection: no word");
        await pages.find({ windowId: 3, pattern: "marker" });
        assert.deepEqual(plain(await pages.find({ windowId: 3, backwards: false })), { word: "marker", found: true });
        const silent = fake_remote(MARKED, true);
        setup.show(silent);
        assert.deepEqual(plain(await pages.find({ windowId: 3, pattern: "marker" })), { found: false }, "no answer within the wait");
        assert.equal(silent.listeners(), 0, "the timeout removes the listener");
    } finally {
        stop();
    }
});

test("a feed page swap during J j j keeps the finder: n after it searches the next page from the top with the last pattern", async () => {
    const setup = message_setup(true);
    const remote = fake_remote(MARKED);
    setup.show(remote);
    const { pages, stop } = await open_pages(setup.window);
    try {
        await pages.find({ windowId: 3, pattern: "marker" });
        remote.calls.length = 0;
        // Thunderbird loads the next item in the same browser: its finder stays and only the page behind it changes.
        setup.show(remote, { key: 2 }, true);
        setup.press("n");
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.deepEqual(remote.calls, ["fast marker"], "the next page holds no search to go on from, so n starts from its top");
        // A mail message in between has a finder of its own, and the feed finder's pattern does not reach it.
        const message = fake_body(MARKED);
        setup.show(message);
        setup.press("n");
        assert.equal(message.at(), null, "no pattern carries from the feed page to a message");
    } finally {
        stop();
    }
});

test("n or N on a feed page before any feed search sends no find, and two feed browsers keep their own pattern and flags", async () => {
    const setup = message_setup(true);
    const alpha = fake_remote(MARKED);
    const beta = fake_remote("beta here, beta there");
    setup.show(alpha);
    const { pages, stop } = await open_pages(setup.window);
    try {
        assert.equal(setup.press("n").cancelled, true);
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.deepEqual(alpha.calls, [], "no pattern, so no findAgain with an empty string");
        await pages.find({ windowId: 3, backwards: false });
        assert.deepEqual(alpha.calls, [], "no selection, so no word search");
        await pages.find({ windowId: 3, pattern: "marker" });
        await pages.find({ windowId: 3, backwards: false });
        alpha.calls.length = 0;
        setup.show(beta);
        await pages.find({ windowId: 3, pattern: "beta" });
        setup.show(alpha);
        setup.press("n");
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.deepEqual(alpha.calls, ["fast marker"], "the pattern of the other browser does not reach this one");
        assert.deepEqual(beta.calls.filter((call) => call.startsWith("fast")), ["fast beta"]);
    } finally {
        stop();
    }
});

/** A main window whose front tab is a web page tab: a content tab with a remote browser, as `tabInfo.browser`. Its keys reach the runtime through the page actor's child, so `child_press` plays that path. `front` swaps the front tab. */
function page_tab_setup(...remotes: ReturnType<typeof fake_remote>[]) {
    const header = { localName: "div" };
    const tabs = remotes.map((remote) => ({ mode: { name: "contentTab" }, browser: { isRemoteBrowser: true, finder: remote.finder, browsingContext: { currentWindowGlobal: { innerWindowId: ++window_ids } } } }));
    let front_index = 0;
    const window: Record<string, unknown> = {
        setTimeout: (callback: () => void, ms: number) => setTimeout(callback, Math.min(ms, 20)),
        clearTimeout: (timer: Parameters<typeof clearTimeout>[0]) => clearTimeout(timer),
        windowRoot: { addEventListener() {}, removeEventListener() {} },
        addEventListener() {},
        removeEventListener() {},
        document: {
            activeElement: header,
            documentElement: { hasAttribute: () => false, getAttribute: (name: string) => (name === "windowtype" ? "mail:3pane" : null) },
            querySelectorAll: () => [],
            getElementById: (id: string) => (id === "tabmail" ? { get currentTabInfo() { return tabs[front_index]; } } : null),
            hasFocus: () => true,
        },
    };
    return {
        window,
        tabs,
        front: (index: number) => void (front_index = index),
        /** Loads another document in the front tab's browser: a new window global. A hash or pushState jump keeps it, so it calls nothing. */
        navigate: () => void (tabs[front_index]!.browser.browsingContext = { currentWindowGlobal: { innerWindowId: ++window_ids } }),
    };
}

const child_press = (platform: { page_actor: { hooks?: { on_key(window: unknown, key: unknown): void } } }, window: unknown, key: string) =>
    platform.page_actor.hooks!.on_key(window, { key, code: "", ctrlKey: false, altKey: false, metaKey: false, shiftKey: key !== key.toLowerCase(), field: false, message: false, target: null, preventDefault() {}, stopPropagation() {} });
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("pages.find in a web page tab runs Gecko's finder on the tab's browser: / finds, n and N step from the page actor's child, * takes the selected word", async () => {
    const remote = fake_remote(MARKED);
    const setup = page_tab_setup(remote);
    const { pages, stop, platform } = await open_pages(setup.window);
    try {
        assert.deepEqual(plain(await pages.find({ windowId: 3, pattern: "marker" })), { found: true });
        remote.calls.length = 0;
        child_press(platform, setup.window, "n");
        await settle();
        child_press(platform, setup.window, "N");
        await settle();
        assert.deepEqual(remote.calls, ["again marker false", "again marker true"], "the page's own n and N are the finder's steps");
        assert.deepEqual(plain(await pages.find({ windowId: 3, backwards: false })), { word: "marker", found: true }, "* finds the word of the match");
        assert.equal(remote.listeners(), 0);
    } finally {
        stop();
    }
});

test("a step in a web page tab after a new document starts from the top, and after a same-document jump it goes on from the match", async () => {
    const remote = fake_remote(MARKED);
    const setup = page_tab_setup(remote);
    const { pages, stop, platform } = await open_pages(setup.window);
    try {
        await pages.find({ windowId: 3, pattern: "marker" });
        remote.calls.length = 0;
        child_press(platform, setup.window, "n");
        await settle();
        assert.deepEqual(remote.calls, ["again marker false"], "a hash or pushState jump keeps the window global, so the search stays valid");
        remote.calls.length = 0;
        setup.navigate();
        child_press(platform, setup.window, "n");
        await settle();
        assert.deepEqual(remote.calls, ["fast marker"], "a link followed in the tab gives a new window global, and n starts from the top of the new page");
        remote.calls.length = 0;
        child_press(platform, setup.window, "n");
        await settle();
        assert.deepEqual(remote.calls, ["again marker false"], "the step after that goes on again");
    } finally {
        stop();
    }
});

test("a find that answers after a tab switch ends in the tab it began in: the new front tab keeps no pattern, no wait and no call", async () => {
    const slow = fake_remote(MARKED, true);
    const other = fake_remote("other page text");
    const setup = page_tab_setup(slow, other);
    const { pages, stop, platform } = await open_pages(setup.window);
    try {
        const pending = pages.find({ windowId: 3, pattern: "marker" });
        setup.front(1);
        slow.release();
        assert.deepEqual(plain(await pending), { found: true });
        assert.deepEqual(other.calls, [], "the other tab's finder is never touched");
        assert.equal(other.listeners(), 0);
        child_press(platform, setup.window, "n");
        await settle();
        assert.deepEqual(other.calls, [], "n in the other tab has no pattern of its own, so it finds nothing");
        setup.front(0);
        slow.calls.length = 0;
        child_press(platform, setup.window, "n");
        await settle();
        assert.deepEqual(slow.calls, ["again marker false"], "the first tab kept its search");
    } finally {
        stop();
    }
});

test("* on a word selected after a find starts a search of that word, in a feed page and in a web page tab, and # does it backwards", async () => {
    const text = "alpha marker, invoice one, marker, invoice two";
    for (const kind of ["feed", "tab"]) {
        const remote = fake_remote(text);
        const setup = kind === "feed" ? message_setup(true) : page_tab_setup(remote);
        if ("show" in setup) setup.show(remote);
        const { pages, stop } = await open_pages(setup.window);
        try {
            await pages.find({ windowId: 3, pattern: "marker" });
            remote.select(text.indexOf("invoice"));
            remote.calls.length = 0;
            assert.deepEqual(plain(await pages.find({ windowId: 3, backwards: false })), { word: "invoice", found: true }, kind);
            assert.deepEqual(remote.calls, ["case false", "word true", "fast invoice", "again invoice false"], `${kind}: the new word is searched, not the old buffer`);
            remote.select(text.indexOf("invoice"));
            remote.calls.length = 0;
            await pages.find({ windowId: 3, backwards: true });
            assert.deepEqual(remote.calls, ["case false", "word true", "fast invoice", "again invoice true"], `${kind}: backwards`);
        } finally {
            stop();
        }
    }
});

/** A scrollable message body: its document scrolls, and the scrolls it saw are kept. */
function scrolling_body(fake: ReturnType<typeof fake_body>) {
    const scrolls: unknown[] = [];
    const root = { scrollHeight: 2000, clientHeight: 500, scrollBy: (options: unknown) => void scrolls.push(options), scrollTo: (options: unknown) => void scrolls.push(options) };
    return { window: fake.window, contentDocument: { scrollingElement: root }, scrolls };
}

test("pages.act scrolls the message of a message tab and a message window, and steps its find, and answers nothing", async () => {
    for (const in_window of [false, true]) {
        const setup = message_setup(in_window);
        const fake = fake_body(MARKED);
        setup.show(fake);
        const scroller = scrolling_body(fake);
        const { pages, stop } = await open_pages(setup.window);
        try {
            // The body of the pane, with a document that scrolls.
            Object.assign((setup.tab.chromeBrowser as { contentWindow: { document: { getElementById(id: string): object } } }).contentWindow.document.getElementById("messagepane"), { contentDocument: scroller.contentDocument });
            assert.equal(await pages.act({ windowId: 3, id: "message.bottom" }), undefined);
            assert.equal(scroller.scrolls.length, 1, `a scroll reached the body, in_window ${in_window}`);
            await pages.find({ windowId: 3, pattern: "marker" });
            assert.equal(await pages.act({ windowId: 3, id: "message.find_next" }), undefined, "a find step answers nothing");
            assert.equal(fake.at(), SECOND);
        } finally {
            stop();
        }
    }
});

test("pages.act rejects with no scroll where no message is shown: a page tab, an unknown window and a pane that is gone", async () => {
    const setup = message_setup(false);
    const fake = fake_body(MARKED);
    setup.show(fake);
    const scroller = scrolling_body(fake);
    const { pages, stop } = await open_pages(setup.window);
    try {
        setup.tab.mode.name = "contentTab";
        (setup.tab as { browser?: unknown }).browser = { id: "content", contentDocument: scroller.contentDocument };
        await assert.rejects(async () => pages.act({ windowId: 3, id: "message.scroll_down" }), /no tab to act on/);
        delete (setup.tab as { browser?: unknown }).browser;
        setup.tab.mode.name = "mailMessageTab";
        await assert.rejects(async () => pages.act({ windowId: 4, id: "message.scroll_down" }), /no tab to act on/);
        (setup.tab as { chromeBrowser: unknown }).chromeBrowser = null;
        await assert.rejects(async () => pages.act({ windowId: 3, id: "message.scroll_down" }), /no tab to act on/);
        assert.deepEqual(scroller.scrolls, []);
    } finally {
        stop();
    }
});

test("pages.act with a page id scrolls the page of a tab that is not the mail tab, and rejects in the mail tab and for an unknown window", async () => {
    const setup = message_setup(false);
    const fake = fake_body(MARKED);
    setup.show(fake);
    const scroller = scrolling_body(fake);
    const { pages, stop } = await open_pages(setup.window);
    try {
        setup.tab.mode.name = "contentTab";
        (setup.tab as { browser?: unknown }).browser = { id: "content", contentDocument: scroller.contentDocument };
        // The focus sits on the window body, so the scroll acts on the document of the tab's own browser.
        (setup.window["document"] as { activeElement: unknown }).activeElement = { localName: "body" };
        assert.equal(await pages.act({ windowId: 3, id: "page.bottom" }), undefined);
        assert.equal(scroller.scrolls.length, 1, "the page scrolled");
        await assert.rejects(async () => pages.act({ windowId: 4, id: "page.bottom" }), /no tab to act on/);
        setup.tab.mode.name = "mail3PaneTab";
        await assert.rejects(async () => pages.act({ windowId: 3, id: "page.bottom" }), /no tab to act on/);
        assert.equal(scroller.scrolls.length, 1, "the mail tab scrolled nothing");
        // No front tab at all, as during a tab close: nothing falls back to the chrome document.
        (setup.window["document"] as { getElementById: unknown }).getElementById = () => ({ currentTabInfo: null });
        await assert.rejects(async () => pages.act({ windowId: 3, id: "page.bottom" }), /no tab to act on/);
        assert.equal(scroller.scrolls.length, 1, "no front tab scrolled nothing");
    } finally {
        stop();
    }
});

test("pages.act find_next answers the same with a match and with none, so the reply shows nothing of the message", async () => {
    const answers: unknown[] = [];
    for (const text of [MARKED, "no such word here"]) {
        const setup = message_setup(false);
        const fake = fake_body(text);
        setup.show(fake);
        const { pages, stop } = await open_pages(setup.window);
        try {
            await pages.find({ windowId: 3, pattern: "marker" });
            answers.push(await pages.act({ windowId: 3, id: "message.find_next" }));
        } finally {
            stop();
        }
    }
    assert.deepEqual(answers, [undefined, undefined]);
});
