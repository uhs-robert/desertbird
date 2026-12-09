import assert from "node:assert/strict";
import { afterEach, before, mock, test } from "node:test";
import type { ChildKey } from "../src/chrome/page_runtime.ts";
import type * as PageActor from "../src/chrome/page_actor_parent.ts";
import { compile_tab_keymap, compile_typing_keymap } from "../src/background/commands/tab_keymaps.ts";
import { COMPILED_KEYMAP_VERSION } from "../src/shared/protocol.ts";
import { stub_platform } from "./chrome_stubs.ts";

const MAIN_WINDOW_URL = "chrome://messenger/content/messenger.xhtml";
const MESSAGE_WINDOW_URL = "chrome://messenger/content/messageWindow.xhtml";

// The actor system's stand-ins: the base class records what the parent sends, and the globals record registration, substitution and focus.
class FakeActorParent {
    sent: [string, unknown][] = [];
    send_throws = false;
    browsingContext: FakeContext;
    manager: { documentPrincipal: { addonId: string } };
    constructor(context: FakeContext, addon_id = "") {
        this.browsingContext = context;
        this.manager = { documentPrincipal: { addonId: addon_id } };
    }
    sendAsyncMessage(name: string, data?: unknown) {
        if (this.send_throws) throw new Error("the child is gone");
        this.sent.push([name, data === undefined ? undefined : JSON.parse(JSON.stringify(data))]);
    }
}

interface FakeContext {
    top: FakeContext;
    embedderElement: FakeBrowser | null;
    topChromeWindow: FakeWindow;
    currentWindowGlobal: { getExistingActor(name: string): unknown; getActor(name: string): unknown };
}

interface FakeBrowser {
    id?: string;
    in_tabs: boolean;
    closest(selector: string): unknown;
    browsingContext: FakeContext;
}

interface FakeWindow {
    location: { href: string };
    document: { activeElement: unknown; getElementById(id: string): unknown };
    tabmail: { currentTabInfo: { browser: FakeBrowser | null } | null; tabInfo: { browser: FakeBrowser | null }[] } | null;
    messageBrowser?: { contentDocument: { activeElement: unknown; getElementById(id: string): unknown } };
}

const registry = { registered: [] as [string, Record<string, any>][], unregistered: [] as string[], substitutions: [] as [string, unknown][], focused: null as FakeContext | null };

let Parent: new (context: FakeContext, addon_id?: string) => FakeActorParent & { on: boolean; receiveMessage(message: { name: string; data?: unknown }): unknown; didDestroy(): void };
let actor_module: typeof PageActor;

before(async () => {
    const globals = globalThis as Record<string, unknown>;
    globals["JSWindowActorParent"] = FakeActorParent;
    globals["ChromeUtils"] = {
        registerWindowActor: (name: string, options: Record<string, any>) => void registry.registered.push([name, options]),
        unregisterWindowActor: (name: string) => void registry.unregistered.push(name),
    };
    globals["Ci"] = { nsIResProtocolHandler: "nsIResProtocolHandler" };
    globals["Services"] = {
        focus: { get focusedContentBrowsingContext() { return registry.focused; } },
        wm: { getEnumerator: () => open_windows },
        io: { getProtocolHandler: () => ({ QueryInterface: () => ({ setSubstitution: (root: string, uri: unknown) => void registry.substitutions.push([root, uri]) }) }) },
    };
    actor_module = await import("../src/chrome/page_actor_parent.ts");
    Parent = actor_module.DesertBirdPageParent as unknown as typeof Parent;
});

let open_windows: FakeWindow[] = [];

afterEach(() => {
    actor_module.stop();
    registry.registered = [];
    registry.unregistered = [];
    registry.substitutions = [];
    registry.focused = null;
    open_windows = [];
});

function make_window(url = MAIN_WINDOW_URL): FakeWindow {
    const window: FakeWindow = {
        location: { href: url },
        tabmail: { currentTabInfo: null, tabInfo: [] },
        document: { activeElement: null, getElementById: (id: string) => (id === "tabmail" ? window.tabmail : null) },
    };
    return window;
}

/** A browser and the window global of its page, whose actor the actor system makes when the child first talks. `navigate` swaps in a new window global, as a navigation or a process swap does. */
function make_browser(window: FakeWindow, { in_tabs = true, addon_id = "", id = undefined as string | undefined } = {}) {
    let actor: InstanceType<typeof Parent> | null = null;
    const context = { topChromeWindow: window } as unknown as FakeContext;
    const navigate = () => {
        actor = null;
        context.currentWindowGlobal = { getExistingActor: () => actor, getActor: () => (actor ??= new Parent(context, addon_id)) };
        return context.currentWindowGlobal.getActor("DesertBirdPage") as InstanceType<typeof Parent>;
    };
    context.top = context;
    const browser: FakeBrowser = { ...(id ? { id } : {}), in_tabs, closest: (selector) => (selector === "#tabpanelcontainer" && in_tabs ? {} : null), browsingContext: context };
    context.embedderElement = browser;
    return { browser, context, parent: navigate(), navigate };
}

/** A tab browser with its page's actor. `front` makes it the window's front tab. */
function make_tab(window: FakeWindow, { front = true, in_tabs = true, addon_id = "" } = {}) {
    const made = make_browser(window, { in_tabs, addon_id });
    window.tabmail!.tabInfo.push({ browser: made.browser });
    if (front) window.tabmail!.currentTabInfo = { browser: made.browser };
    return made;
}

/** The message body (`#messagepane`) of a message tab or the mail tab's reading pane, as the front tab's browser, showing a feed item's web page. Its chrome browsers (`about:3pane`, `about:message`) hold the focus on the way to it. */
function make_message_body(window: FakeWindow) {
    const made = make_browser(window, { in_tabs: false, id: "messagepane" });
    window.tabmail!.currentTabInfo = { browser: made.browser };
    return made;
}

/** A message window, which has no tabmail: its body sits in the `about:message` of its `messageBrowser`. */
function make_message_window() {
    const window = make_window(MESSAGE_WINDOW_URL);
    window.tabmail = null;
    const made = make_browser(window, { in_tabs: false, id: "messagepane" });
    window.messageBrowser = { contentDocument: { activeElement: null, getElementById: (id: string) => (id === "messagepane" ? made.browser : null) } };
    return { window, ...made };
}

const tree_of = (result: ReturnType<typeof compile_tab_keymap>) => ({ version: COMPILED_KEYMAP_VERSION, root: JSON.parse(JSON.stringify(result.compiled.modes.normal)) as unknown });
const page_tree = () => tree_of(compile_tab_keymap("page"));
const typing_tree = () => tree_of(compile_typing_keymap());
const message_tree = () => tree_of(compile_tab_keymap("message"));
const window_tree = () => tree_of(compile_tab_keymap("window"));
const all_trees = (page: { root: unknown } = page_tree()) => ({ page, message: message_tree(), window: window_tree(), typing: typing_tree() });

function start(own_id = "desertbird@uhs-robert") {
    const keys: [unknown, ChildKey | null][] = [];
    actor_module.start({ own_id, on_key: (window, key) => void keys.push([window, key]) });
    return keys;
}

const states = (parent: FakeActorParent) => parent.sent.filter(([name]) => name === "DesertBird:State").map(([, data]) => data as PageActor.ActorState);

test("start registers the actor from its own URL, for web, file and add-on pages, top-level only, with the key, load and show events", () => {
    start();
    assert.equal(registry.registered.length, 1);
    const [name, options] = registry.registered[0]!;
    assert.equal(name, "DesertBirdPage");
    assert.match(options["parent"].esModuleURI, /page_actor_parent\.ts$/);
    assert.match(options["child"].esModuleURI, /page_actor_child\.sys\.mjs$/);
    assert.deepEqual(options["child"].events, { keydown: { capture: true }, DOMContentLoaded: {}, pageshow: {} });
    assert.equal(options["allFrames"], false);
    assert.deepEqual(options["matches"], ["http://*/*", "https://*/*", "file:///*", "moz-extension://*/*"]);
    assert.ok(!options["remoteTypes"].includes("privilegedabout"), "the about: pages stay the parent's");
});

test("a hello from the front tab's page turns the child on, ends insert mode there and answers the keys to take", () => {
    const keys = start();
    actor_module.set_keys(all_trees());
    const window = make_window();
    const { parent } = make_tab(window);
    const state = parent.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState;
    assert.equal(state.on, true);
    assert.equal(state.insert, false);
    // The skeleton keeps the tree's shape: `m` and `?` only follow a prefix, so they are no first keys.
    for (const token of ["j", "G", "<C-d>"]) assert.equal(state.page[token], "run", token);
    assert.equal(state.page["i"], "insert");
    assert.deepEqual(state.page["g"], { "$": "run", "0": "run", "?": "run", T: "run", g: "run", l: "run", m: "run", M: "run", p: { a: "run", t: "run", c: "run", m: "run", b: "run", l: "run", k: "run", h: "run", s: "run", n: "run", d: "run", y: "run", i: "run" } });
    for (const token of ["x", "m", "?"]) assert.equal(state.page[token], undefined, token);
    for (const token of ["0", "^", "$"]) assert.equal(state.page[token], "run", token);
    assert.equal((state.page["t"] as PageActor.Skeleton)["0"], "run");
    assert.deepEqual(state.typing, { "<A-j>": "run", "<A-k>": "run", "<Escape>": "normal", "<C-[>": "normal" });
    assert.deepEqual(keys, [[window, null]]);
});

test("a hello from a background tab answers on but ends no insert mode", () => {
    const keys = start();
    const window = make_window();
    const { parent } = make_tab(window, { front: false });
    make_tab(window);
    assert.equal((parent.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState).on, true);
    assert.deepEqual(keys, []);
});

test("the add-on's own pages, a browser outside the tab panels and another window's browser get an off answer", () => {
    start("own@id");
    for (const [label, parent] of [
        ["own page", make_tab(make_window(), { addon_id: "own@id" }).parent],
        ["popup browser", make_tab(make_window(), { in_tabs: false }).parent],
        ["other window", make_tab(make_window("chrome://messenger/content/messageWindow.xhtml")).parent],
    ] as const) {
        assert.equal((parent.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState).on, false, label);
    }
});

test("a key reaches the runtime only from the front tab's page, rebuilt with nothing but the key fields", () => {
    const keys = start();
    const window = make_window();
    const background = make_tab(window, { front: false }).parent;
    const front = make_tab(window).parent;
    for (const parent of [background, front]) parent.receiveMessage({ name: "DesertBird:Hello" });
    keys.length = 0;
    background.receiveMessage({ name: "DesertBird:Key", data: { key: "j" } });
    front.receiveMessage({ name: "DesertBird:Key", data: { key: "j", code: "KeyJ", shiftKey: "yes", field: true, prevented: true, extra: "page text" } });
    assert.equal(keys.length, 1);
    const [seen_window, key] = keys[0]!;
    assert.equal(seen_window, window);
    const { preventDefault: _p, stopPropagation: _s, ...fields } = key!;
    assert.deepEqual(fields, { key: "j", code: "KeyJ", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, field: true, message: false, defaultPrevented: true, target: null });
});

test("a key from a child the parent never answered on is dropped", () => {
    const keys = start();
    const { parent } = make_tab(make_window());
    parent.receiveMessage({ name: "DesertBird:Key", data: { key: "j" } });
    assert.deepEqual(keys, []);
});

test("a keymap change pushes the new keys to every live child", () => {
    start();
    const window = make_window();
    const tabs = [make_tab(window, { front: false }), make_tab(window)];
    for (const { parent } of tabs) parent.receiveMessage({ name: "DesertBird:Hello" });
    actor_module.set_keys(all_trees());
    for (const { parent } of tabs) assert.equal(states(parent).at(-1)!.page["j"], "run");
    actor_module.set_keys(all_trees({ root: { kind: "branch", children: { x: { kind: "leaf" }, m: { kind: "branch", children: { "": { kind: "leaf" } } } } } }));
    for (const { parent } of tabs) assert.deepEqual(states(parent).at(-1)!.page, { x: "run", m: { "": "run" } });
});

test("the insert flag reaches only the children of its window, and a later hello there answers it", () => {
    start();
    const first = make_window();
    const second = make_window();
    const in_first = make_tab(first).parent;
    const in_second = make_tab(second).parent;
    for (const parent of [in_first, in_second]) parent.receiveMessage({ name: "DesertBird:Hello" });
    actor_module.set_insert(first, true);
    assert.equal(states(in_first).at(-1)!.insert, true);
    assert.deepEqual(states(in_second), []);
    const late = make_tab(first, { front: false }).parent;
    assert.equal((late.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState).insert, true);
    actor_module.set_insert(first, false);
    assert.equal(states(in_first).at(-1)!.insert, false);
});

test("start reaches the pages already open: their children get the state with no first key", () => {
    const window = make_window();
    const { parent } = make_tab(window);
    open_windows = [window];
    start();
    assert.equal(states(parent).at(-1)?.on, true);
});

test("takes_keys holds only while the focus sits in the front tab's own top-level page and its child is on", () => {
    start();
    const window = make_window();
    const { context, parent } = make_tab(window);
    assert.equal(actor_module.takes_keys(window), false, "no hello yet");
    parent.receiveMessage({ name: "DesertBird:Hello" });
    assert.equal(actor_module.takes_keys(window), false, "the focus is in the chrome");
    registry.focused = context;
    assert.equal(actor_module.takes_keys(window), true);
    registry.focused = { top: context, embedderElement: null } as unknown as FakeContext;
    assert.equal(actor_module.takes_keys(window), false, "a frame has the focus");
});

test("scroll and blur go to the front tab's child, and answer false when it has none", () => {
    start();
    const window = make_window();
    const { browser, parent } = make_tab(window);
    assert.equal(actor_module.scroll(window, "page.scroll_down", 2), false);
    parent.receiveMessage({ name: "DesertBird:Hello" });
    assert.equal(actor_module.scroll(window, "page.scroll_down", 2), true);
    assert.equal(actor_module.blur(window), false, "the chrome has the focus, so its own field is blurred");
    window.document.activeElement = browser;
    assert.equal(actor_module.blur(window), true);
    assert.deepEqual(parent.sent.filter(([name]) => name !== "DesertBird:State"), [["DesertBird:Scroll", { id: "page.scroll_down", count: 2 }], ["DesertBird:Blur", undefined]]);
});

test("a child whose page went (didDestroy) or whose send throws gets no more pushes", () => {
    start();
    const window = make_window();
    const gone = make_tab(window, { front: false }).parent;
    const broken = make_tab(window, { front: false }).parent;
    for (const parent of [gone, broken]) parent.receiveMessage({ name: "DesertBird:Hello" });
    gone.didDestroy();
    broken.send_throws = true;
    actor_module.set_insert(window, true);
    broken.send_throws = false;
    actor_module.set_insert(window, false);
    assert.deepEqual(states(gone), []);
    assert.deepEqual(states(broken), []);
});

test("stop turns every child off, unregisters, drops its resource root and the hooks, so a late key calls nothing", () => {
    const keys = start();
    const window = make_window();
    const { parent } = make_tab(window);
    parent.receiveMessage({ name: "DesertBird:Hello" });
    keys.length = 0;
    actor_module.stop();
    assert.equal(states(parent).at(-1)?.on, false);
    assert.deepEqual(registry.unregistered, ["DesertBirdPage"]);
    assert.equal(registry.substitutions.at(-1)?.[1], null);
    parent.receiveMessage({ name: "DesertBird:Key", data: { key: "j" } });
    assert.equal((parent.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState).on, false);
    assert.deepEqual(keys, [], "the hooks of the old add-on scope are never called");
});

test("a second start after stop registers again", () => {
    start();
    actor_module.stop();
    start();
    assert.equal(registry.registered.length, 2);
});

test("the pages API loads the actor from a new resource root on each load, after the runtime, and stops it on shutdown, apart from the root of the shared key matcher", async () => {
    const platform = stub_platform();
    const globals = globalThis as Record<string, any>;
    const roots: string[] = [];
    const calls: string[] = [];
    const fake_actor = { start: () => void calls.push("start"), stop: () => void calls.push("stop"), set_keys: () => void calls.push("set_keys") };
    globals["Services"] = { ...globals["Services"], io: { getProtocolHandler: () => ({ QueryInterface: () => ({ setSubstitution: (root: string) => void roots.push(root) }) }) } };
    const import_platform = globals["ChromeUtils"].importESModule;
    globals["ChromeUtils"] = { importESModule: (url: string) => (url.startsWith("resource://desertbird-actor-") ? (calls.push(url), fake_actor) : import_platform(url)) };
    const now = mock.method(Date, "now", () => 1000);
    try {
        const pages = await import("../src/chrome/parent_pages.ts");
        const closers: unknown[] = [];
        const context = { extension: { rootURI: "jar:file:///x.xpi!/", callOnClose: (closer: unknown) => void closers.push(closer), id: "desertbird@uhs-robert", windowManager: { getWrapper: () => null }, messageManager: { convert: () => null } } };
        const install = (api: ReturnType<typeof pages.get_pages_api>) => api.pages.install({ pageTree: page_tree(), messageTree: page_tree(), windowTree: page_tree(), typingTree: typing_tree(), holdCommands: [] } as never);
        await install(pages.get_pages_api(context as never));
        await install(pages.get_pages_api(context as never));
        pages.shutdown();
        now.mock.mockImplementation(() => 2000);
        await install(pages.get_pages_api(context as never));
        pages.shutdown();
        const actor_roots = roots.filter((root) => root.startsWith("desertbird-actor-"));
        assert.equal(actor_roots.length, 2, "one root per load, not per install");
        assert.notEqual(actor_roots[0], actor_roots[1]);
        assert.deepEqual(calls.filter((call) => !call.startsWith("resource://")), ["start", "set_keys", "set_keys", "stop", "start", "set_keys", "stop"]);
        assert.deepEqual(calls.filter((call) => call.startsWith("resource://")), actor_roots.map((root) => `resource://${root}/experiment/page_actor_parent.sys.mjs`));
        // The fake context stands for one add-on load throughout, so the matcher keeps the one root it named, and only the close of that load drops it.
        assert.deepEqual(roots.filter((root) => !actor_roots.includes(root)), ["desertbird-keys-1000"]);
        assert.equal(closers.length, 1);
    } finally {
        now.mock.restore();
        platform.restore();
    }
});

const page_of = (state: PageActor.ActorState) => state.page;

test("a feed page in the message body of a message tab or the reading pane turns its child on with the message keys, and its keys reach the runtime tagged as message keys", () => {
    const keys = start();
    actor_module.set_keys(all_trees());
    const window = make_window();
    const { parent } = make_message_body(window);
    const state = parent.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState;
    assert.equal(state.on, true);
    assert.deepEqual(page_of(state), actor_module.skeleton_of(message_tree().root));
    assert.notDeepEqual(page_of(state), actor_module.skeleton_of(page_tree().root));
    assert.deepEqual(state.typing, actor_module.skeleton_of(typing_tree().root));
    keys.length = 0;
    // The child cannot claim a tag of its own: the parent sets it from its admission.
    parent.receiveMessage({ name: "DesertBird:Key", data: { key: "j", message: false } });
    assert.equal(keys.length, 1);
    assert.equal(keys[0]![0], window, "the key names the main window, not the about:message window that holds the browser");
    assert.equal(keys[0]![1]!.message, true);
});

test("a page tab's key is never tagged as a message key, whatever the child sends", () => {
    const keys = start();
    const { parent } = make_tab(make_window());
    parent.receiveMessage({ name: "DesertBird:Hello" });
    parent.receiveMessage({ name: "DesertBird:Key", data: { key: "d", message: true } });
    assert.equal(keys.at(-1)![1]!.message, false);
});

test("a feed page in a message window turns its child on with the window keys, and takes keys, scrolls and blurs through the window's about:message", () => {
    const keys = start();
    actor_module.set_keys(all_trees());
    const { window, browser, context, parent } = make_message_window();
    const state = parent.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState;
    assert.equal(state.on, true);
    assert.deepEqual(page_of(state), actor_module.skeleton_of(window_tree().root));
    parent.receiveMessage({ name: "DesertBird:Key", data: { key: "J" } });
    assert.deepEqual(keys.map(([seen, key]) => [seen === window, key?.message ?? null]), [[true, null], [true, true]]);
    registry.focused = context;
    assert.equal(actor_module.takes_keys(window), true);
    assert.equal(actor_module.scroll(window, "message.scroll_down", undefined), true);
    // The window's focus sits on its about:message browser, and that document's on the body.
    const message_browser = { contentDocument: { activeElement: browser } };
    window.document.activeElement = message_browser;
    assert.equal(actor_module.blur(window), true);
    window.document.activeElement = { contentDocument: { activeElement: { localName: "input" } } };
    assert.equal(actor_module.blur(window), false, "a field of the window's own chrome is the chrome's to blur");
    assert.deepEqual(parent.sent.filter(([name]) => name !== "DesertBird:State").map(([name]) => name), ["DesertBird:Scroll", "DesertBird:Blur"]);
});

test("the insert flag of a message window reaches its feed page's child", () => {
    start();
    const { window, parent } = make_message_window();
    parent.receiveMessage({ name: "DesertBird:Hello" });
    actor_module.set_insert(window, true);
    assert.equal(states(parent).at(-1)!.insert, true);
});

test("a message body in any other window, the add-on's own page in a message body, and a background message body stay off or silent", () => {
    const keys = start("own@id");
    const other = make_window("chrome://messenger/content/messengercompose/messengercompose.xhtml");
    other.tabmail = null;
    const stray = make_browser(other, { in_tabs: false, id: "messagepane" }).parent;
    assert.equal((stray.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState).on, false, "other window");
    const own = make_browser(make_window(), { in_tabs: false, id: "messagepane", addon_id: "own@id" }).parent;
    assert.equal((own.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState).on, false, "own page");
    // A message body that is not the front tab's (a message tab behind another tab) is on but sends no key.
    const window = make_window();
    const behind = make_browser(window, { in_tabs: false, id: "messagepane" }).parent;
    make_tab(window);
    keys.length = 0;
    assert.equal((behind.receiveMessage({ name: "DesertBird:Hello" }) as PageActor.ActorState).on, true);
    behind.receiveMessage({ name: "DesertBird:Key", data: { key: "j" } });
    assert.deepEqual(keys, []);
});

test("a message body that leaves its feed page (a mail message, a new page or a process swap) drops the old child, and the new page's child takes over on its hello", () => {
    const keys = start();
    const window = make_window();
    const { context, parent, navigate } = make_message_body(window);
    registry.focused = context;
    parent.receiveMessage({ name: "DesertBird:Hello" });
    assert.equal(actor_module.takes_keys(window), true);
    // A mail message matches no actor: the old page's actor is destroyed and the body has none.
    parent.didDestroy();
    const fresh = navigate();
    assert.equal(actor_module.takes_keys(window), false, "no hello yet from the new page");
    assert.equal(actor_module.scroll(window, "message.scroll_down", undefined), false, "the chrome scrolls a mail message itself");
    actor_module.set_insert(window, true);
    assert.deepEqual(states(parent), [], "the gone child gets no push");
    keys.length = 0;
    fresh.receiveMessage({ name: "DesertBird:Hello" });
    assert.equal(actor_module.takes_keys(window), true);
    assert.deepEqual(keys, [[window, null]], "the new page ends insert mode and the sequence");
});

test("a message window that closes takes its feed page's child out of every push", () => {
    start();
    const { window, parent } = make_message_window();
    parent.receiveMessage({ name: "DesertBird:Hello" });
    parent.didDestroy();
    actor_module.set_insert(window, false);
    actor_module.set_keys(all_trees());
    assert.deepEqual(states(parent), []);
});
