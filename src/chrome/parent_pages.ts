// The parent script of the `pages` API. It hooks the main windows and the message windows. The build wraps it in an IIFE and a footer defines the ExtensionAPI class `pages`: `getAPI(context)` returns `get_pages_api(context)` and `onShutdown` calls `shutdown()`.

import { create_finder } from "../shared/find.ts";
import type { FindWindow, Finder } from "../shared/find.ts";
import { blur_text_field, focus_chain, hints_done, overlay_is_loading } from "./focus.ts";
import { run_scroll, scroll_axis_of, scroll_focus, scroll_target } from "./page_actions.ts";
import type { ScrollDocument, ScrollNode } from "./page_actions.ts";
import { create_page_runtime } from "./page_runtime.ts";
import { key_position, run_pane_key } from "./pane_focus.ts";
import { load_shared_key_matcher } from "./shared_key_matcher.ts";
import { load_shared_pane_focus } from "./shared_pane_focus.ts";
import type { PageRuntime } from "./page_runtime.ts";
import { MAIN_WINDOW_TYPE, MESSAGE_WINDOW_TYPE, guard, load_platform, open_label_windows, open_windows, tabmail_of, window_kind_of } from "./platform.ts";
import type { ExtensionContext, MainWindow } from "./platform.ts";
import { MESSAGE_TAB_MODE, situation_of } from "./readable_focus.ts";
import { MAIL_TAB_MODE } from "./view.ts";
import type { KeyTarget, WindowListener } from "./runtime.ts";
import { HINTS_HOLD_ATTRIBUTE, HINTS_LIVE_ATTRIBUTE, KEYS_MODE_ATTRIBUTE } from "../shared/protocol.ts";
import type { BodyFindReply, KeysEvent, PagesActArgs, PagesFindArgs, PagesInstallArgs, PagesWaitForLoadArgs } from "../shared/protocol.ts";
import type * as PageActor from "./page_actor_parent.ts";

declare const ChromeUtils: { importESModule(url: string): typeof PageActor };
declare const Services: { io: { getProtocolHandler(scheme: "resource"): { QueryInterface(iface: unknown): { setSubstitution(root: string, uri: unknown): void } } } };
declare const Ci: { nsIResProtocolHandler: unknown };

const MAIN_WINDOW_URL = "chrome://messenger/content/messenger.xhtml";
const MESSAGE_WINDOW_URL = "chrome://messenger/content/messageWindow.xhtml";
const WINDOW_LISTENER_ID = "desertbird@uhs-robert/pages";
const NO_WINDOW_ID = -1;

interface PagesWindow extends MainWindow {
    /** The parent of the window in the event path. A capture listener there sees a key before every listener of the window, the key runtime's among them. */
    windowRoot?: KeyTarget;
    /** The `about:message` browser of a message window. */
    messageBrowser?: FrontTabInfo["chromeBrowser"];
}

/** The `about:message` window of a shown message, with Thunderbird's feed handler: `gShowFeedSummary` false means it loads the feed item's web page in place of its summary. */
interface FeedWindow {
    FeedMessageHandler?: { gShowFeedSummary?: boolean };
}

/** Gecko's finder of a body of another process (`FinderParent`). A find answers through the result listeners and not through a return value. */
interface RemoteFinder {
    caseSensitive: boolean;
    entireWord: boolean;
    fastFind(pattern: string): void;
    findAgain(pattern: string, backwards: boolean): void;
    getInitialSelection(): Promise<{ selectedText?: string } | undefined>;
    addResultListener(listener: { onFindResult(result: RemoteFindResult): void }): void;
    removeResultListener(listener: object): void;
}

/** `result` is 1 for not found. */
interface RemoteFindResult {
    result: number;
}

/** The `#messagepane` browser of `about:message`, which holds the message body. Its window is null for a body of another process, and its `finder` is then the remote one. */
interface MessagePane {
    id?: string;
    isRemoteBrowser?: boolean;
    finder?: RemoteFinder;
    contentDocument?: { scrollingElement?: ScrollNode | null } | null;
    contentWindow?: FindWindow | null;
    browsingContext?: { currentWindowGlobal?: { innerWindowId?: number } | null } | null;
}

interface FrontTabInfo {
    mode: { name: string };
    /** The message body in a message tab and in the mail tab while the reading pane shows a message, else the tab's page or null. */
    browser?: (MessagePane & { isRemoteBrowser?: boolean }) | null;
    /** `about:message` in a message tab and a message window, `about:3pane` in the mail tab. */
    chromeBrowser?: { contentDocument?: { scrollingElement?: ScrollNode | null } | null; contentWindow?: { gMessage?: unknown; document?: { getElementById(id: string): MessagePane | null }; messageBrowser?: { contentWindow?: unknown } } | null } | null;
    /** The element that holds the tab's own part of the window document. */
    panel?: Pick<ScrollDocument, "querySelectorAll"> | null;
    /** The header of the message a message tab shows, or of the first message selected in the mail tab. */
    message?: unknown;
}

const invocation_listeners = new Set<(invocation: KeysEvent) => void>();
let runtime: PageRuntime | null = null;
let actor: typeof PageActor | null = null;

// The page actor gives web pages and other add-ons' pages their keys. It starts after the runtime installs, so a failed start leaves the other tabs their keys and fails the install with its reason. The `resource://` root takes a new name each load: the module cache keys on the URL, so a reloaded add-on under the old name would keep running the old child. The module's `stop` drops the name.
function start_actor(context: ExtensionContext): typeof PageActor {
    const { rootURI, id } = context.extension as unknown as { rootURI: unknown; id: string };
    const root = `desertbird-actor-${Date.now()}`;
    Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler).setSubstitution(root, rootURI);
    const module = ChromeUtils.importESModule(`resource://${root}/experiment/page_actor_parent.sys.mjs`);
    // The hooks die with this scope: the module's `stop` drops them.
    module.start({ own_id: id, on_key: (runtime as PageRuntime).on_child_key });
    return module;
}

// A message window has no tabmail. It shows its message as a message tab does, in `about:message`, so it passes for one. Its browser is read at key time, since `about:message` may load after the window hook.
const front_tab_of = (window: PagesWindow): FrontTabInfo | null => {
    const tabmail = tabmail_of(window);
    return tabmail ? ((tabmail.currentTabInfo as FrontTabInfo | null | undefined) ?? null) : { mode: { name: MESSAGE_TAB_MODE }, chromeBrowser: window.messageBrowser ?? null };
};

const shows_message = (window: PagesWindow): boolean => [MESSAGE_TAB_MODE, MAIL_TAB_MODE].includes(front_tab_of(window)?.mode.name as string);

// The `message_scroll_step_px` setting, from the last install. Undefined takes the page step.
let message_line_px: number | undefined;

// The message body of the front message tab, message window or mail tab. A message window's stand-in tab has no `browser`. The mail tab's `browser` is the body only while the reading pane shows a message, and any other tab has none.
const message_pane_of = (window: PagesWindow): MessagePane | null | undefined => {
    const tab = front_tab_of(window);
    const pane = tab?.browser ?? tab?.chromeBrowser?.contentWindow?.document?.getElementById("messagepane");
    return pane?.id === "messagepane" ? pane : null;
};

// One finder per window, so the last pattern carries over to the next message the window shows. Memory only: it dies with the window or the runtime. Its getter assumes a readable body, so each caller checks `contentWindow` first.
let finders = new WeakMap<PagesWindow, Finder>();
const finder_of = (window: PagesWindow): Finder => finders.get(window) ?? (finders.set(window, create_finder(() => message_pane_of(window)!.contentWindow!)), finders.get(window)!);

/** The window's listener methods with any event type, which the shared window type narrows to the events it knows. */
interface AnyEventTarget {
    addEventListener(type: string, listener: (event: never) => void, capture: boolean): void;
    removeEventListener(type: string, listener: (event: never) => void, capture: boolean): void;
}

const listen = (window: PagesWindow, type: string, listener: (event: never) => void): (() => void) => (
    (window as unknown as AnyEventTarget).addEventListener(type, listener, true), () => (window as unknown as AnyEventTarget).removeEventListener(type, listener, true)
);

// The one scroll of the front tab, for a key and for `pages.act`.
function scroll_in(window: PagesWindow, id: string, count: number | undefined): void {
    const tab = front_tab_of(window);
    const pane = message_pane_of(window);
    // Before the child's turn: its scroll table has no find ids, so a find step handed to it would be lost.
    if (id.startsWith("message.find_")) {
        const remote = remote_pane_of(window);
        if (remote) return void find_remote(window, remote, null, id === "message.find_prev", true);
        return void (pane?.contentWindow && finder_of(window).step(id === "message.find_prev"));
    }
    if (actor?.scroll(window, id, count)) return;
    // The focus may sit in the header of the message, so the body is scrolled, whatever the header holds.
    if (pane) return void run_scroll(id, scroll_target(undefined, (pane?.contentDocument ?? {}) as ScrollDocument, undefined, scroll_axis_of(id)), count, message_line_px);
    const { focused, document } = scroll_focus(focus_chain(window.document), (tab?.browser ?? tab?.chromeBrowser)?.contentDocument as ScrollDocument | null | undefined, window.document as unknown as ScrollDocument);
    // The window document holds every tab, so a search for the largest scrollable element stays in the panel of the front tab.
    const target_document = (focused as ScrollNode | undefined)?.ownerDocument ?? document;
    run_scroll(id, scroll_target(focused, document, target_document === (window.document as unknown) ? (tab?.panel ?? undefined) : undefined, scroll_axis_of(id)), count);
}

function ensure_runtime(context: ExtensionContext): PageRuntime {
    load_shared_key_matcher(context);
    load_shared_pane_focus(context);
    runtime ??= create_page_runtime<PagesWindow>({
        register_window_listener(listener: WindowListener<PagesWindow>) {
            load_platform().ExtensionSupport.registerWindowListener(WINDOW_LISTENER_ID, {
                chromeURLs: [MAIN_WINDOW_URL, MESSAGE_WINDOW_URL],
                onLoadWindow: listener.on_load_window,
                onUnloadWindow: listener.on_unload_window,
            });
        },
        unregister_window_listener: () => load_platform().ExtensionSupport.unregisterWindowListener(WINDOW_LISTENER_ID),
        open_windows: () => [MAIN_WINDOW_TYPE, MESSAGE_WINDOW_TYPE].flatMap(open_windows),
        key_target_of: (window) => window.windowRoot ?? window,
        situation_of(window, event) {
            const root = window.document.documentElement;
            if (root?.hasAttribute(HINTS_LIVE_ATTRIBUTE) || root?.getAttribute?.(KEYS_MODE_ATTRIBUTE) === "resize") return "pass";
            const tab = front_tab_of(window);
            return situation_of(window.document, tab && { mode: tab.mode.name, browser_is_remote: tab.browser?.isRemoteBrowser === true }, event);
        },
        is_message_window: (window) => window_kind_of(window) === "message",
        overlay_is_loading: (window) => overlay_is_loading(window.document),
        blur_focused: (window) => actor?.blur(window) || blur_text_field(window.document),
        child: () => actor,
        message_ids_of(window) {
            const tab = front_tab_of(window);
            const header = tab?.message ?? tab?.chromeBrowser?.contentWindow?.gMessage;
            const id = header ? context.extension.messageManager.convert(header, { skipFolder: true })?.id : undefined;
            return id === undefined ? [] : [id];
        },
        shows_message,
        scroll: scroll_in,
        // On the window and not on the tab strip, as the key runtime does: the strip does not exist yet when the window is hooked at startup.
        on_tab_select: (window, listener) => listen(window, "TabSelect", listener),
        on_window_blur(window, listener) {
            // The blur lands on the focused element when the whole window deactivates, so only the focus tells a window blur from a focus move inside it.
            const on_blur = () => {
                if (!window.document.hasFocus()) listener();
            };
            return listen(window, "blur", on_blur);
        },
        on_focus_in: (window, listener) => listen(window, "focusin", listener),
        on_message_loaded(window, listener) {
            // `MsgLoaded` bubbles from the `about:message` window of each message the window shows, in every tab. Only the front tab's counts: a message tab's or a message window's own, or the one in the mail tab's reading pane. Thunderbird's feed handler there has already chosen between the item's summary and its web page, which it loads after this event.
            const on_loaded = (event: { target: unknown }) => {
                const about_message = front_tab_of(window)?.chromeBrowser?.contentWindow;
                if (event.target !== about_message && event.target !== about_message?.messageBrowser?.contentWindow) return;
                listener((event.target as FeedWindow).FeedMessageHandler?.gShowFeedSummary === false);
            };
            return listen(window, "MsgLoaded", on_loaded as never);
        },
        hints_done_of: (window) => hints_done(window.document),
        hint_hold_ends_at: (window) => Number(window.document.documentElement?.getAttribute?.(HINTS_HOLD_ATTRIBUTE)),
        now: () => Date.now(),
        run_pane_key,
        key_position: (window) => key_position(window, context.extension),
        window_id_of: (window) => context.extension.windowManager.getWrapper(window)?.id ?? NO_WINDOW_ID,
        emit: (invocation) => {
            for (const listener of invocation_listeners) listener(invocation);
        },
    });
    return runtime;
}

const REMOTE_NOT_FOUND = 1;

/** What a browser keeps between find keys: the last pattern, the direction of a word search and the window global it searched. It hangs on the browser, which stays when a feed item's page or a tab's page changes. A step on a new window global (any new document, but not a hash or pushState jump) starts from the top. */
interface RemoteSearch {
    pattern: string;
    reversed: boolean;
    page?: unknown;
}
let remote_searches = new WeakMap<object, RemoteSearch>();

const remote_pane_of = (window: PagesWindow): (MessagePane & { finder: RemoteFinder }) | undefined => {
    const pane = shows_message(window) ? message_pane_of(window) : front_tab_of(window)?.browser;
    return pane?.isRemoteBrowser ? (pane as MessagePane & { finder: RemoteFinder }) : undefined;
};

/** One find of the remote finder, which answers through its result listener. `/` (`pattern`) searches from the top, `*` and `#` (no pattern) search the word of the selection, and `n` and `N` (`step`) repeat the last search. The wait has a cap, since a page that never answers would withhold the reply. */
async function find_remote(window: PagesWindow, pane: MessagePane & { finder: RemoteFinder }, pattern: string | null | undefined, backwards: boolean, step = false): Promise<BodyFindReply> {
    const { finder } = pane;
    const state = remote_searches.get(pane) ?? remote_searches.set(pane, { pattern: "", reversed: false }).get(pane)!;
    const text = typeof pattern === "string";
    const word = step || text ? undefined : (await finder.getInitialSelection())?.selectedText?.match(/[\p{L}\p{N}_]+/u)?.[0] ?? "";
    // The reply has no word, so the background asks for a selection. A step with no search before it reports the same way as the mail path does.
    if (word === "" || (step && !state.pattern)) return { found: false };
    if (!step) {
        state.pattern = (word ?? pattern)!;
        state.reversed = !!word && backwards;
        finder.caseSensitive = state.pattern !== state.pattern.toLowerCase();
        finder.entireWord = !!word;
    }
    const page = pane.browsingContext?.currentWindowGlobal?.innerWindowId;
    const from_top = text || step && state.page !== page;
    state.page = page;
    const ask = (run: () => void) =>
        new Promise<RemoteFindResult | null>((resolve) => {
            const end = (found: RemoteFindResult | null) => (window.clearTimeout(timer), finder.removeResultListener(listener), resolve(found));
            const listener = { onFindResult: end };
            const timer = window.setTimeout(() => end(null), 2000 /* ms: a page that never answers would withhold the reply */);
            finder.addResultListener(listener);
            run();
        });
    // A word of the selection starts a search of its own first: `findAgain` alone repeats the buffer of the last search, which may be another word.
    if (word) await ask(() => finder.fastFind(word));
    const result = await ask(() => (from_top ? finder.fastFind(text ? pattern : state.pattern) : finder.findAgain(state.pattern, backwards !== (step && state.reversed))));
    const found = !!result && result.result !== REMOTE_NOT_FOUND;
    return { word, found } as BodyFindReply;
}

export function get_pages_api(context: ExtensionContext) {
    return {
        pages: {
            install: guard("pages.install", ({ pageTree, messageTree, windowTree, typingTree, holdCommands, messageScrollStepPx }: PagesInstallArgs): void => {
                const trees = { page: pageTree, message: messageTree, window: windowTree, typing: typingTree };
                message_line_px = messageScrollStepPx;
                ensure_runtime(context).install(trees, holdCommands);
                (actor ??= start_actor(context)).set_keys(trees);
            }),
            waitForLoad: guard("pages.waitForLoad", ({ windowId, command }: PagesWaitForLoadArgs): void => runtime?.wait_for_load(windowId, command)),
            find: guard("pages.find", ({ windowId, pattern, backwards }: PagesFindArgs): BodyFindReply | null | Promise<BodyFindReply> => {
                const window = open_label_windows().find((each) => context.extension.windowManager.getWrapper(each)?.id === windowId) as PagesWindow | undefined;
                const remote = window && remote_pane_of(window);
                if (remote) return find_remote(window, remote, pattern, backwards === true);
                if (!window || !message_pane_of(window)?.contentWindow) return null;
                const finder = finder_of(window);
                // The schema hands an optional argument the caller left out in as null, not undefined.
                return typeof pattern === "string" ? { found: finder.start(pattern) } : finder.start_word(backwards === true);
            }),
            act: guard("pages.act", ({ windowId, id }: PagesActArgs): void => {
                const window = open_label_windows().find((each) => context.extension.windowManager.getWrapper(each)?.id === windowId) as PagesWindow | undefined;
                // A message id acts on a shown message only: a page tab has no message pane, and a scroll there would move that page. A page id takes any tab but the mail tab, whose keys are the list's. The verb returns nothing: a find step would otherwise tell whether text exists.
                const page_id = id.startsWith("page.");
                if (!window || (page_id ? !front_tab_of(window) || front_tab_of(window)?.mode.name === MAIL_TAB_MODE : !shows_message(window) || !message_pane_of(window))) throw new Error("no tab to act on in that window");
                scroll_in(window, id, 1);
            }),
            onInvocation: new (load_platform().ExtensionCommon.EventManager)({
                context,
                name: "pages.onInvocation",
                register: (fire) => {
                    const listener = (invocation: KeysEvent) => fire.async(invocation);
                    invocation_listeners.add(listener);
                    return () => invocation_listeners.delete(listener);
                },
            }).api(),
        },
    };
}

/** Removes every key listener and the window listener, drops the tree and the half-typed sequence, and forgets the event subscribers. */
export function shutdown(): void {
    runtime?.shutdown();
    runtime = null;
    actor?.stop();
    actor = null;
    finders = new WeakMap();
    remote_searches = new WeakMap();
    invocation_listeners.clear();
}
