// The parent script of the `hints` API. The build wraps it in an IIFE and a footer defines the ExtensionAPI class `hints`: `getAPI(context)` returns `get_hints_api(context)` and `onShutdown` calls `shutdown()`.

import { focus_chain } from "./focus.ts";
import type { FocusDocument } from "./focus.ts";
import { guard, load_platform } from "./platform.ts";
import type { ExtensionContext } from "./platform.ts";
import { HINTS_DONE_ATTRIBUTE, HINTS_HOLD_ATTRIBUTE, HINTS_LIVE_ATTRIBUTE } from "../shared/protocol.ts";
import type { HintAction, HintsDone, HintsPickArgs, HintsSendEnterArgs } from "../shared/protocol.ts";
import { collect_message_targets, collect_page_targets, collect_targets } from "./hint_targets.ts";
import type { HintMailPane } from "./hint_targets.ts";
import { end_pick, start_pick } from "./hint_pick.ts";
import type { LabelPaint, PickHost, PickKeyEvent } from "./hint_pick.ts";
import { LABEL_FONT_PATH } from "../shared/label_font.ts";
import { OPENABLE } from "../shared/hint_view.ts";
import type { HintWindow } from "../shared/hint_view.ts";
import { front_about_3pane } from "./view.ts";
import type { TabmailLike } from "./view.ts";
import { MESSAGE_TAB_MODE } from "./readable_focus.ts";

declare const Services: { wm: { getEnumerator(type: string | null): Iterable<EnterWindow> } };
declare const Cc: Record<string, { createInstance(iface: unknown): TextInputProcessor; getService(iface: unknown): { copyString(text: string): void } }>;
declare const Ci: Record<string, unknown>;

interface TextInputProcessor {
    beginInputTransaction(window: EnterWindow, callback: { onNotify(): boolean }): boolean;
    keydown(event: unknown): void;
    keyup(event: unknown): void;
}

export interface EnterWindow {
    document: FocusDocument;
    KeyboardEvent: new (type: string, init: { key: string; code: string; keyCode: number }) => unknown;
}

const WINDOW_TYPES = ["mail:3pane", "mail:messageWindow"];

/** Whether the focus sits on a link or a button inside the message document, the one the pick focused. The focus can move between the pick and the Enter (a pane chord, a tab switch), and an Enter then would act on the mail window's own interface. */
function focus_is_picked_target(window: EnterWindow): boolean {
    const chain = focus_chain(window.document);
    return chain.some((node) => node.id === "messagepane") && chain.at(-1)?.matches?.(OPENABLE) === true;
}

/** Presses Enter through the text input processor, so the key is trusted and reaches the focused element, in this process or another. */
function press_enter(window: EnterWindow): void {
    const processor = Cc["@mozilla.org/text-input-processor;1"]!.createInstance(Ci["nsITextInputProcessor"]);
    // The callback answers true to every notification (the processor only reports composition and focus events, and none is wanted).
    if (!processor.beginInputTransaction(window, { onNotify: () => true })) throw new Error("the window takes no key press");
    const enter = new window.KeyboardEvent("", { key: "Enter", code: "Enter", keyCode: 13 });
    processor.keydown(enter);
    processor.keyup(enter);
}

function window_with_id(context: ExtensionContext, window_id: number): EnterWindow | null {
    for (const type of WINDOW_TYPES) {
        for (const window of Services.wm.getEnumerator(type)) if (context.extension.windowManager.getWrapper(window as never)?.id === window_id) return window;
    }
    return null;
}

interface ListenerTarget {
    addEventListener(type: string, listener: (event: never) => void, capture: boolean): void;
    removeEventListener(type: string, listener: (event: never) => void, capture: boolean): void;
}

interface PickMainWindow extends ListenerTarget, HintWindow {
    /** The parent of the window in the event path. A capture listener there sees a key before every listener of the window, the key runtime's among them. */
    windowRoot?: ListenerTarget;
    document: HintWindow["document"] & {
        hasFocus(): boolean;
        getElementById(id: string): unknown;
        documentElement: { getAttribute(name: string): string | null; setAttribute(name: string, value: string): void; removeAttribute(name: string): void };
    };
    matchMedia(query: string): { matches: boolean };
    setTimeout(callback: () => void, ms: number): unknown;
    /** Set in a message window, which has no tabmail: the browser of its `about:message`. */
    messageBrowser?: { contentWindow?: MessageDocument | null };
}

/** `about:message`: the header of a message, and the `#messagepane` browser that holds its body. */
type MessageDocument = HintWindow & ListenerTarget & { document: HintWindow["document"] & { getElementById(id: string): unknown } };

/** The `#messagepane` browser of the message that holds the focus. Its document is `about:message`, in the reading pane and in a message tab alike. */
interface MessagePane {
    id: "messagepane";
    isRemoteBrowser?: boolean;
    contentDocument?: unknown;
    contentWindow: HintWindow & ListenerTarget;
    ownerDocument: { defaultView: MessageDocument };
}

/** The browser of a tab that is not the mail tab. A remote page has no `contentDocument` the parent can read. */
interface PageBrowser {
    contentDocument?: unknown;
    contentWindow?: HintWindow & ListenerTarget;
    isRemoteBrowser?: boolean;
    browsingContext?: { currentWindowGlobal?: { getExistingActor(name: string): PageActor | undefined } | null } | null;
    focus(): void;
}

/** The parent half of the page actor of `page_actor_parent.ts`, as this bundle reaches it through the browser. `on` is false on a page the actor leaves alone. */
interface PageActor {
    on: boolean;
    sendQuery(name: string, data: unknown): Promise<unknown>;
}

type FrontTab = NonNullable<TabmailLike["currentTabInfo"]> & { browser?: PageBrowser | null; chromeBrowser?: PageBrowser | null };

function listen(target: ListenerTarget, type: string, listener: (event: never) => void): () => void {
    target.addEventListener(type, listener, true);
    return () => target.removeEventListener(type, listener, true);
}

// The clipboard service of the parent. The label is typed later, inside this Experiment, and the background cannot wait for that key. So the pick writes the text here when the label completes.
const copy_to_clipboard = (text: string): void => Cc["@mozilla.org/widget/clipboardhelper;1"]!.getService(Ci["nsIClipboardHelper"]).copyString(text);

const done_listeners = new Set<(done: HintsDone) => void>();

function pick_host(main: PickMainWindow, window_id: number, documents: ListenerTarget[], message?: ListenerTarget): PickHost {
    return {
        copy: copy_to_clipboard,
        on_key(listener) {
            // The page keys listen on the same window root and were there first, so the marker tells them to leave the keys to the labels.
            const root = main.document.documentElement;
            root.setAttribute(HINTS_LIVE_ATTRIBUTE, "");
            const stop = listen(main.windowRoot ?? main, "keydown", listener as (event: PickKeyEvent) => void);
            let live = true;
            // A new pick ends the old one first and draws its labels before its call returns, so the event waits for that and stays quiet when labels are live again.
            const tell_done = () => root.getAttribute(HINTS_LIVE_ATTRIBUTE) === null && done_listeners.forEach((listener) => listener({ windowId: window_id }));
            const labels_gone = () => void (live && ((live = false), root.removeAttribute(HINTS_LIVE_ATTRIBUTE), root.setAttribute(HINTS_DONE_ATTRIBUTE, String(Number(root.getAttribute(HINTS_DONE_ATTRIBUTE)) + 1)), Promise.resolve().then(tell_done)));
            // The page keys see a key before this listener, so they read the end of the hold here and drop what it drops.
            return { hold: (ends_at) => (labels_gone(), root.setAttribute(HINTS_HOLD_ATTRIBUTE, String(ends_at))), stop: () => (stop(), labels_gone(), root.removeAttribute(HINTS_HOLD_ATTRIBUTE)) };
        },
        now: () => Date.now(),
        on_disturb(listener) {
            // The blur lands on the focused element when focus moves inside the window too, so only a window that lost the focus counts.
            const on_blur = () => main.document.hasFocus() || listener();
            const stops = [...documents.map((each) => listen(each, "scroll", listener)), ...documents.map((each) => listen(each, "pointerdown", listener)), listen(main, "blur", on_blur), listen(main, "TabSelect", listener), ...(message ? [listen(message, "MsgLoading", listener)] : [])];
            return () => stops.forEach((stop) => stop());
        },
    };
}

/** The `about:message` in front: a message tab's, or a message window's. Null for any other tab. */
function message_document_of(main: PickMainWindow, tab: FrontTab | null | undefined): MessageDocument | null {
    if (!tab) return main.messageBrowser?.contentWindow ?? null;
    return tab.mode.name === MESSAGE_TAB_MODE ? ((tab.chromeBrowser?.contentWindow as MessageDocument | null | undefined) ?? null) : null;
}

/** Labels the header of `message` and its body, or the header alone when the body is remote (a feed shown as a web page) or not loaded. */
function pick_in_message(main: PickMainWindow, window_id: number, message: MessageDocument, scheme: LabelPaint, action: HintAction | undefined, hint_keys: string[][], hint_letters?: string): number {
    const pane = message.document.getElementById("messagepane") as MessagePane | null;
    const body = pane && !pane.isRemoteBrowser && pane.contentDocument ? pane.contentWindow : null;
    // The Enter waits for the end of the key that picked, and goes only to the picked element while it holds the focus.
    const open = (picked: unknown) => void main.setTimeout(() => focus_chain(main.document as unknown as FocusDocument).at(-1) === picked && focus_is_picked_target(main as unknown as EnterWindow) && press_enter(main as unknown as EnterWindow), 0);
    return start_pick(pick_host(main, window_id, [main, message, ...(body ? [body] : [])], message), collect_message_targets(message, body, open), scheme, action, hint_keys, hint_letters);
}

/** The tab manager maps a tab of `tabmail` to its MailExtension tab id. */
type HintsContext = ExtensionContext & { extension: { baseURI: { resolve(path: string): string }; tabManager: { getWrapper(tab: unknown): { id: number } | null } } };

export function get_hints_api(context: HintsContext) {
    return {
        hints: {
            sendEnter: guard("hints.sendEnter", ({ windowId }: HintsSendEnterArgs): void => {
                const window = window_with_id(context, windowId);
                if (window === null) throw new Error(`no window ${windowId}`);
                if (!focus_is_picked_target(window)) throw new Error("the focus is not on a link or button of the message");
                press_enter(window);
            }),
            pick: guard("hints.pick", async ({ windowId, tabId, colors, action, place, hintKeys = [], hintLetters }: HintsPickArgs): Promise<number> => {
                const main = window_with_id(context, windowId) as unknown as PickMainWindow | null;
                const tabmail = (main?.document.getElementById("tabmail") ?? null) as TabmailLike | null;
                const tab = tabmail?.currentTabInfo as FrontTab | null | undefined;
                if (!main) throw new Error(`no window ${windowId}`);
                const scheme: LabelPaint = { ...(main.matchMedia("(prefers-color-scheme: light)").matches ? colors.light : colors.dark), fontUrl: context.extension.baseURI.resolve(LABEL_FONT_PATH) };
                if (place) {
                    const pane = focus_chain(main.document as unknown as FocusDocument).find((node) => node.id === "messagepane") as MessagePane | undefined;
                    // The focus left the body during the trip from the body script, or the body that asked lost the front to another tab on the way (a message window has one message and no tabs), so the key is stale.
                    if (!pane || (tabmail && context.extension.tabManager.getWrapper(tab)?.id !== tabId)) return 0;
                    // The body script labels a body the parent cannot read itself.
                    return pane.isRemoteBrowser || !pane.contentDocument ? -1 : pick_in_message(main, windowId, pane.ownerDocument.defaultView, scheme, action, hintKeys, hintLetters);
                }
                const message = message_document_of(main, tab);
                if (message) return pick_in_message(main, windowId, message, scheme, action, hintKeys, hintLetters);
                if (!tab) throw new Error(`no tab in window ${windowId}`);
                const pane = front_about_3pane(tabmail) as (HintMailPane & ListenerTarget) | null;
                if (pane) {
                    const reading = pane.messageBrowser.contentWindow as ListenerTarget | null | undefined;
                    return start_pick(pick_host(main, windowId, [main, pane, ...(reading ? [reading] : [])]), collect_targets(main, pane), scheme, action, hintKeys, hintLetters);
                }
                const browser = tab.browser ?? tab.chromeBrowser;
                const actor = browser?.isRemoteBrowser ? browser.browsingContext?.currentWindowGlobal?.getExistingActor("DesertBirdPage") : undefined;
                if (actor?.on) {
                    // The page's own child labels a remote page and answers with the count alone. The child ends the labels on a pick, a key, a scroll, a click and a page change, and on the state push that a tab change, a window blur or a shutdown sends it.
                    end_pick();
                    // The child reads the keys of its page only while the page has the focus. After the command line, say, the focus is in the window.
                    browser!.focus();
                    try {
                        return (await actor.sendQuery("DesertBird:Hints", { scheme, action, letters: hintLetters })) as number;
                    } catch {
                        // The tab closed or its page went before the child answered.
                        return 0;
                    }
                }
                const page = (browser?.contentDocument ? browser.contentWindow : null) ?? null;
                return start_pick(pick_host(main, windowId, [main, ...(page ? [page] : [])]), collect_page_targets(main, page), scheme, action, hintKeys, hintLetters);
            }),
            onDone: new (load_platform().ExtensionCommon.EventManager)({
                context,
                name: "hints.onDone",
                register: (fire) => {
                    const listener = (done: HintsDone) => fire.async(done);
                    done_listeners.add(listener);
                    return () => done_listeners.delete(listener);
                },
            }).api(),
        },
    };
}

export function shutdown(): void {
    end_pick();
    done_listeners.clear();
}
