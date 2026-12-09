// The parent half of the page actor, shipped as `experiment/page_actor_parent.sys.mjs`. The actor system loads it by URL for each page, and `parent_pages.ts` imports the same URL, so both share this one module instance and its state. It registers the actor, answers each child's hello with the keys to take and the insert flag, pushes both again when they change, and hands each key the child took to the page runtime. Besides the page tabs it serves the web page a feed item loads into a message body, with the message keys of that view.

import type { ChildKey, ChildPort } from "./page_runtime.ts";

/** A key tree as the child walks it: each token leads to a branch or to a leaf, and a leaf tells what it does to insert mode. The commands stay in the parent. */
export interface Skeleton {
    [token: string]: Skeleton | "run" | "insert" | "normal";
}

/** What a child holds: whether it takes keys at all, the window's insert flag, and the skeletons of the keys it takes outside a text field (`page`) and inside one or in insert mode (`typing`). */
export interface ActorState {
    on: boolean;
    insert: boolean;
    page: Skeleton;
    typing: Skeleton;
}

export interface ActorHooks {
    /** A key the child of the front tab's page took, or null when the front tab shows a new page. */
    on_key(window: unknown, key: ChildKey | null): void;
    /** The add-on's own id: its pages keep their own key script. */
    own_id: string;
}

interface ActorWindow {
    location?: { href?: string };
    document: { getElementById(id: string): unknown; activeElement?: unknown };
    /** The `about:message` browser of a message window. */
    messageBrowser?: { contentDocument?: { getElementById(id: string): unknown } | null } | null;
}

interface ActorBrowser {
    id?: string;
    closest?(selector: string): unknown;
    browsingContext?: ActorContext | null;
    contentDocument?: { activeElement?: unknown } | null;
}

interface ActorContext {
    top: ActorContext;
    embedderElement: ActorBrowser | null;
    /** The main window or message window that holds the page, through every nested chrome browser (`about:3pane`, `about:message`). */
    topChromeWindow?: ActorWindow | null;
    currentWindowGlobal?: { getExistingActor(name: string): unknown; getActor(name: string): unknown } | null;
}

interface KeyTree {
    root: unknown;
}

interface TabmailLike {
    currentTabInfo?: { browser?: ActorBrowser | null } | null;
    tabInfo?: { browser?: ActorBrowser | null }[];
}

declare const ChromeUtils: { registerWindowActor(name: string, options: object): void; unregisterWindowActor(name: string): void };
declare const Services: {
    focus: { focusedContentBrowsingContext: ActorContext | null };
    wm: { getEnumerator(type: string): Iterable<ActorWindow> };
    io: { getProtocolHandler(scheme: "resource"): { QueryInterface(iface: unknown): { setSubstitution(root: string, uri: null): void } } };
};
declare const Ci: { nsIResProtocolHandler: unknown };
declare class JSWindowActorParent {
    browsingContext: ActorContext;
    manager: { documentPrincipal?: { addonId?: string } | null };
    sendAsyncMessage(name: string, data?: unknown): void;
}

const ACTOR_NAME = "DesertBirdPage";
const MAIN_WINDOW_URL = "chrome://messenger/content/messenger.xhtml";
const MESSAGE_WINDOW_URL = "chrome://messenger/content/messageWindow.xhtml";

/** The trees a child can take, by name: `page` in a page tab, `message` in a message tab or the mail tab's reading pane, `window` in a message window, and `typing` in a text field or insert mode. */
export type KeyTrees = Record<"page" | "message" | "window" | "typing", KeyTree>;

let hooks: ActorHooks | null = null;
let skeletons: Partial<Record<keyof KeyTrees, Skeleton>> = {};
// The windows in insert mode, as the page runtime last pushed them.
const insert_windows = new Set<unknown>();
// The actors whose child said hello or got a push. Each leaves on `didDestroy`, so a push never reaches a page that is gone.
const live = new Set<DesertBirdPageParent>();

interface TreeNode {
    kind?: string;
    children?: Record<string, TreeNode>;
    steps?: { invocation?: { id?: string } }[];
}

const leaf_effect = (leaf: TreeNode): "run" | "insert" | "normal" => {
    const ids = (leaf.steps ?? []).map((step) => step.invocation?.id);
    return ids.includes("mode.insert") ? "insert" : ids.includes("mode.escape") ? "normal" : "run";
};

export function skeleton_of(node: unknown): Skeleton {
    const children = (node as TreeNode | null)?.children ?? {};
    return Object.fromEntries(Object.entries(children).map(([token, child]) => [token, child.kind === "branch" ? skeleton_of(child) : leaf_effect(child)]));
}

// The child's message is rebuilt field by field: a page process is not trusted with more than a key and two flags. `message` comes from the parent's own admission, never from the child. The event cancels nothing, since the child already did.
function untrusted_key(data: Record<string, unknown>, message: boolean): ChildKey {
    return { key: String(data.key), code: String(data.code), ctrlKey: data.ctrlKey === true, altKey: data.altKey === true, metaKey: data.metaKey === true, shiftKey: data.shiftKey === true, field: data.field === true, message, defaultPrevented: data.prevented === true, target: null, preventDefault() {}, stopPropagation() {} };
}

const tabmail_of = (window: ActorWindow | null | undefined) => window?.document.getElementById("tabmail") as TabmailLike | null | undefined;

// The front tab's browser is its message body in a message tab and in the mail tab while the reading pane shows a message. A message window has no tabmail, and its body sits in its `about:message`.
const front_browser_of = (window: unknown) => {
    const tabmail = tabmail_of(window as ActorWindow);
    return tabmail ? (tabmail.currentTabInfo?.browser ?? null) : (((window as ActorWindow | null)?.messageBrowser?.contentDocument?.getElementById("messagepane") as ActorBrowser | null | undefined) ?? null);
};

export class DesertBirdPageParent extends JSWindowActorParent {
    on = false;
    /** The tree whose keys the child takes, set on each hello. */
    tree: Exclude<keyof KeyTrees, "typing"> = "page";

    get browser(): ActorBrowser | null {
        return this.browsingContext.embedderElement;
    }

    // A message body sits in `about:message`, itself inside `about:3pane` in the mail tab, so the window that holds the browser is not the one the runtime hooks.
    get window(): ActorWindow | null | undefined {
        return this.browsingContext.topChromeWindow;
    }

    // A child takes keys in a tab of a main window and in the message body (`#messagepane`) of a main window or a message window, where a feed item can load its web page. Never on the add-on's own pages. A browser outside the tab panels (an add-on's popup) or in another window keeps every key.
    attach(): void {
        const href = this.window?.location?.href;
        const in_main = href === MAIN_WINDOW_URL;
        const in_message_body = this.browser?.id === "messagepane";
        this.tree = in_message_body ? (in_main ? "message" : "window") : "page";
        this.on = hooks !== null && (in_message_body ? in_main || href === MESSAGE_WINDOW_URL : in_main && !!this.browser?.closest?.("#tabpanelcontainer")) && this.manager.documentPrincipal?.addonId !== hooks.own_id;
        live.add(this);
    }

    state(): ActorState {
        return { on: this.on, insert: insert_windows.has(this.window), page: skeletons[this.tree] ?? {}, typing: skeletons.typing ?? {} };
    }

    push(): void {
        try {
            this.sendAsyncMessage("DesertBird:State", this.state());
        } catch {
            live.delete(this);
        }
    }

    // Only the front tab's page runs keys, and only a new page there ends insert mode.
    receiveMessage({ name, data }: { name: string; data: unknown }): ActorState | undefined {
        if (name === "DesertBird:Hello") this.attach();
        const window = this.window;
        if (this.on && front_browser_of(window) === this.browser) {
            if (name === "DesertBird:Hello") hooks?.on_key(window, null);
            else if (name === "DesertBird:Key" && data) hooks?.on_key(window, untrusted_key(data as Record<string, unknown>, this.tree !== "page"));
        }
        return name === "DesertBird:Hello" ? this.state() : undefined;
    }

    didDestroy(): void {
        live.delete(this);
    }
}

function actor_of(browser: ActorBrowser | null | undefined): DesertBirdPageParent | null {
    const actor = browser?.browsingContext?.currentWindowGlobal?.getExistingActor(ACTOR_NAME) as DesertBirdPageParent | undefined;
    return actor && live.has(actor) && actor.on ? actor : null;
}

function push_all(window?: unknown): void {
    for (const actor of live) if (window === undefined || actor.window === window) actor.push();
}

/** Registers the actor and reaches the pages already open, whose children would otherwise wait for a first key to say hello. */
export function start(new_hooks: ActorHooks): void {
    hooks = new_hooks;
    ChromeUtils.registerWindowActor(ACTOR_NAME, {
        parent: { esModuleURI: import.meta.url },
        child: { esModuleURI: new URL("page_actor_child.sys.mjs", import.meta.url).href, events: { keydown: { capture: true }, DOMContentLoaded: {}, pageshow: {} } },
        matches: ["http://*/*", "https://*/*", "file:///*", "moz-extension://*/*"],
        remoteTypes: ["web", "webIsolated", "webCOOP+COEP", "file", "extension"],
        allFrames: false,
    });
    for (const window of Services.wm.getEnumerator("mail:3pane")) {
        for (const tab of tabmail_of(window)?.tabInfo ?? []) {
            try {
                const actor = tab.browser?.browsingContext?.currentWindowGlobal?.getActor(ACTOR_NAME) as DesertBirdPageParent | undefined;
                actor?.attach();
                actor?.push();
            } catch {
                // A page the actor does not match (about:, chrome:) has no actor to get.
            }
        }
    }
}

/** Turns every child off, unregisters the actor and drops the hooks and the `resource://` root this module loaded from. The hooks belong to the add-on scope that shuts down, so a late call would hit a dead object. */
export function stop(): void {
    hooks = null;
    for (const actor of live) actor.on = false;
    push_all();
    live.clear();
    insert_windows.clear();
    skeletons = {};
    try {
        ChromeUtils.unregisterWindowActor(ACTOR_NAME);
    } catch {
        // Not registered: the start failed.
    }
    Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler).setSubstitution(new URL(import.meta.url).host, null);
}

/** Takes the skeletons of the trees and pushes them to every child. */
export function set_keys(trees: KeyTrees): void {
    skeletons = Object.fromEntries(Object.entries(trees).map(([name, tree]) => [name, skeleton_of(tree.root)]));
    push_all();
}

export const set_insert: ChildPort["set_insert"] = (window, on) => {
    insert_windows[on ? "add" : "delete"](window);
    push_all(window);
};

// The focus must sit in the top-level page itself: a key in a frame never reaches the child, which runs in the top page only.
export const takes_keys: ChildPort["takes_keys"] = (window) => {
    const focused = Services.focus.focusedContentBrowsingContext;
    const browser = front_browser_of(window);
    return !!focused && focused.top === focused && focused.embedderElement === browser && actor_of(browser) !== null;
};

export const scroll: ChildPort["scroll"] = (window, id, count) => {
    const actor = actor_of(front_browser_of(window));
    actor?.sendAsyncMessage("DesertBird:Scroll", { id, count });
    return actor !== null;
};

// Only when the page has the focus: an Escape in a field of the window itself is the chrome's to blur. A message body has it through the chrome browsers it sits in.
export const blur: ChildPort["blur"] = (window) => {
    const browser = front_browser_of(window);
    let focused = (window as ActorWindow).document.activeElement as ActorBrowser | null | undefined;
    while (focused !== browser && focused?.contentDocument) focused = focused.contentDocument.activeElement as ActorBrowser | null | undefined;
    const actor = focused === browser ? actor_of(browser) : null;
    actor?.sendAsyncMessage("DesertBird:Blur");
    return actor !== null;
};
