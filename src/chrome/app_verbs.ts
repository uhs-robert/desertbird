// The `app` verbs that move the focus between panes, run a Thunderbird command and open a fixed page. Each table below is the whole set a verb can reach: the schema enum names the keys, and no caller passes a function name or an address.

import { focused_pane, is_start_page } from "./focus.ts";
import type { FocusNode } from "./focus.ts";
import type { MainWindow, ExtensionContext } from "./platform.ts";
import { guard, open_label_windows, open_main_windows, open_windows, tabmail_of } from "./platform.ts";
import { move_border, PANE_IDS, reset_sizes } from "./pane_resize.ts";
import type { ResizePane } from "./pane_resize.ts";
import { mail_pane_of } from "./view.ts";
import type { FolderTreeLike, ThreadVerbPane } from "./view.ts";
import { BODY_SCRIPT_LIVE_ATTRIBUTE } from "../shared/protocol.ts";
import type { AppCloseWindowArgs, AppCommandArgs, AppCommandName, AppOpenPageArgs, AppPaneFocusArgs, AppPaneResizeArgs } from "../shared/protocol.ts";

interface Controller {
    isCommandEnabled(name: string): boolean;
    doCommand(name: string): void;
}

interface AppWindow extends MainWindow {
    openAddonsMgr(view: string): void;
    openContentTab(url: string): void;
    openActivityMgr(): void;
}

/** The tab bar of one main window. `openTab` switches to the open tab of a mode that has one tab at most, or of the same address. */
interface PagesTabmail {
    tabInfo: unknown[];
    openTab(mode: string, args: object): void;
    switchToTab(info: unknown): void;
}

declare const Services: { prefs: { getBoolPref(name: string): boolean }; wm: { getEnumerator(type: null): Iterable<{ location: { href: string } }> } };
declare const ChromeUtils: { importESModule(url: string): { setTimeout(run: () => void, ms: number): unknown } };

/** Betterbird's `requestWindowClose` in `mailCore.js` does the close of `appCloseWindow`, but Thunderbird has no such function, so the verb does it inline. */
interface ClosingWindow extends MainWindow {
    closed: boolean;
    focus(): void;
    close(): void;
    dispatchEvent(event: unknown): boolean;
    CustomEvent: new (type: string, init: { bubbles: boolean; cancelable: boolean }) => unknown;
}

interface MessageBodyBrowser {
    focus(): void;
    contentDocument?: { documentElement?: { hasAttribute(name: string): boolean } | null } | null;
}

/** The members of `about:3pane` these verbs read. Its main window is `browsingContext.topChromeWindow`. */
interface AppPane extends ThreadVerbPane, ResizePane {
    folderTree: FolderTreeLike;
    webBrowser: FocusNode & { focus(): void; hidden?: boolean };
    messageBrowser: { contentWindow?: { getMessagePaneBrowser?(): MessageBodyBrowser } | null };
    paneLayout: ResizePane["paneLayout"] & { folderPaneVisible: boolean; messagePaneVisible: boolean };
    browsingContext: { topChromeWindow: AppWindow };
}

interface StepView {
    viewNavigate(motion: number, result_key: { value: number }, result_index: { value: number }, thread_index: { value: number }, wrap: boolean): void;
}

interface ControllerHolder {
    browsingContext?: { topChromeWindow: { controllers: { getControllerForCommand(name: string): Controller | null } } };
    commandController?: Controller;
    gViewWrapper?: { dbView?: StepView | null } | null;
    gMessage?: { messageKey: number } | null;
}

const MESSAGE_WINDOW_TYPE = "mail:messageWindow";

// Thunderbird answers the step commands as enabled at the ends too (next and previous stay put, next unread wraps), so the view is asked first, with no wrap. The answer is the message key, and the all-ones key means none. The index is no help: previous unread with none left gives index 0 and no key. At the first or last message the view answers the shown message itself, which Thunderbird then ignores, so that is no row to step to either.
const NO_KEY = 0xffffffff;
// The fixed table of the commands `appCommand` runs, as the `APP_COMMANDS` list names them (the type makes the two agree). A step command carries its `nsMsgNavigationType` value for the view check (nextMessage 2, previousMessage 3, nextUnreadMessage 7, previousUnreadMessage 8, read from `viewNavigate` calls on Betterbird and Thunderbird 153.7.0). The two fetch commands carry -1: they run on the top window's controller, which a page controller lacks. From the source, not run live: a message window fetches for its message's account. A name outside the table throws.
const COMMAND_MOTIONS = { cmd_openConversation: 0, cmd_nextMsg: 2, cmd_previousMsg: 3, cmd_nextUnreadMsg: 7, cmd_previousUnreadMsg: 8, cmd_getNewMessages: -1, cmd_getMsgsForAuthAccounts: -1 } as const satisfies Record<AppCommandName, number>;

function view_has_row_to_step_to(holder: ControllerHolder, motion: number): boolean {
    const key = { value: NO_KEY };
    holder.gViewWrapper?.dbView?.viewNavigate(motion, key, { value: NO_KEY }, { value: NO_KEY }, false);
    return key.value !== NO_KEY && key.value !== holder.gMessage?.messageKey;
}

// `about:3pane`, `about:message` of a message tab or window: each controller acts on its own page's message.
function controller_holder_of(context: ExtensionContext, window_id: number): ControllerHolder | null | undefined {
    const is_window = (candidate: MainWindow) => context.extension.windowManager.getWrapper(candidate)?.id === window_id;
    const message_window = open_windows(MESSAGE_WINDOW_TYPE).find(is_window) as (MainWindow & { messageBrowser?: { contentWindow?: ControllerHolder | null } }) | undefined;
    if (message_window) return message_window.messageBrowser?.contentWindow;
    const main_window = open_main_windows().find(is_window);
    // A tab with no page (calendar, settings) still has the window controller.
    return main_window && ((tabmail_of(main_window)?.currentTabInfo?.chromeBrowser?.contentWindow as ControllerHolder | null | undefined) ?? { browsingContext: { topChromeWindow: main_window as never } });
}

// Every page opens in the tab bar of the window the key came from, never the most recent window: the global opener functions of the app (toAddressBook, MsgAccountManager, openAboutSupport) pick that one.
const tabmail_in = (window: AppWindow) => tabmail_of(window) as unknown as PagesTabmail;
const space_tab = (mode: string) => (window: AppWindow) => tabmail_in(window).openTab(mode, {});

const PAGES = {
    addons: (window: AppWindow) => window.openAddonsMgr("addons://list/extension"),
    themes: (window: AppWindow) => window.openAddonsMgr("addons://list/theme"),
    config: (window: AppWindow) => window.openContentTab("about:config"),
    // The first tab is always a mail tab, and it is the one the spaces bar switches to.
    mail: (window: AppWindow) => tabmail_in(window).switchToTab(tabmail_in(window).tabInfo[0]),
    addressbook: space_tab("addressBookTab"),
    calendar: space_tab("calendar"),
    tasks: space_tab("tasks"),
    chat: space_tab("chat"),
    settings: space_tab("preferencesTab"),
    accountsettings: (window: AppWindow) => window.openContentTab("about:accountsettings"),
    activity: (window: AppWindow) => window.openActivityMgr(),
    downloads: (window: AppWindow) => window.openContentTab("about:downloads"),
    support: (window: AppWindow) => window.openContentTab("about:support"),
};

// The panes in their order on screen, which `focused_pane` counts by, each giving the element to focus. A pane gives none where keys would reach nothing: a collapsed pane hides its focus, and a message pane with no body script (no message, a thread summary) swallows every plain key.
const PANES = [
    (pane: AppPane) => pane.paneLayout.folderPaneVisible && pane.folderTree,
    (pane: AppPane) => pane.threadTree.table?.body,
    (pane: AppPane) => {
        const body = pane.messageBrowser.contentWindow?.getMessagePaneBrowser?.();
        return pane.paneLayout.messagePaneVisible && (is_start_page(pane.webBrowser) && !pane.webBrowser.hidden ? pane.webBrowser : body?.contentDocument?.documentElement?.hasAttribute(BODY_SCRIPT_LIVE_ATTRIBUTE) && body);
    },
];

const PANE_NAMES = ["folders", "threads", "message"];

// The splitter between two panes lies in their gap, as in `pane_resize.ts`.
const SPLITTER_SLACK_PX = 6;

// Up and down go by the boxes on screen, since Betterbird's six layouts put the panes in no one order: the pane nearest past the focused pane's edge that overlaps it on the cross axis. Panes whose edges lie within the slack of each other tie, and the longer overlap wins.
function pane_toward(about_3pane: AppPane, focused: number, direction: "up" | "down") {
    const down = direction === "down";
    const [lo, hi, across_lo, across_hi] = down ? (["top", "bottom", "left", "right"] as const) : (["bottom", "top", "left", "right"] as const);
    const box_of = (index: number) => about_3pane.document.getElementById(PANE_IDS[index]!)?.getBoundingClientRect();
    const from = box_of(focused);
    if (!from) return false;
    const candidates = PANES.flatMap((element_of, index) => {
        const box = box_of(index);
        const element = index !== focused && box && element_of(about_3pane);
        if (!element) return [];
        const gap = down ? box[lo] - from[hi] : from[hi] - box[lo];
        const overlap = Math.min(box[across_hi], from[across_hi]) - Math.max(box[across_lo], from[across_lo]);
        return gap >= -SPLITTER_SLACK_PX && overlap > 0 ? [{ element, gap, overlap }] : [];
    });
    const nearest = Math.min(...candidates.map((each) => each.gap));
    return candidates.filter((each) => each.gap - nearest < SPLITTER_SLACK_PX).sort((a, b) => b.overlap - a.overlap)[0]?.element ?? false;
}

// A save prompt is a window of its own, since Thunderbird's chrome code asks with no parent tab.
const PROMPT_URLS = ["chrome://global/content/commonDialog.xhtml", "chrome://global/content/selectDialog.xhtml"];
const prompt_open = () => Array.from(Services.wm.getEnumerator(null)).some((window) => PROMPT_URLS.includes(window.location.href));
const CLOSE_POLL_MS = 100;
// A close guard hands the question from tab to tab by message before the first prompt shows, and a window with nothing to save closes within that time too.
const CLOSE_SETTLE_MS = 1500;

// The window closes, or its close ends with it open: a prompt answered Cancel, or Betterbird's close to tray. No signal says which, so the window counts as open once no prompt has shown for the settle time. The timer comes from `Timer.sys.mjs`, because a timer of the closing window dies with it.
async function closed_after_prompts(window: ClosingWindow): Promise<boolean> {
    const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    let quiet_since = Date.now();
    while (!window.closed) {
        await new Promise<void>((resolve) => setTimeout(resolve, CLOSE_POLL_MS));
        if (prompt_open()) quiet_since = Date.now();
        else if (Date.now() - quiet_since > CLOSE_SETTLE_MS) return false;
    }
    return true;
}

export function app_verbs(context: ExtensionContext) {
    const pane_of = (window_id: number) => mail_pane_of(context, window_id) as AppPane;
    return {
        paneFocus: guard("app.paneFocus", ({ windowId, pane }: AppPaneFocusArgs): boolean => {
            const about_3pane = pane_of(windowId);
            const focused = focused_pane(about_3pane.browsingContext.topChromeWindow.document);
            // Past either end the index finds no pane, so the focus stays.
            const element = pane === "up" || pane === "down" ? pane_toward(about_3pane, focused, pane) : PANES[pane === "left" ? focused - 1 : pane === "right" ? focused + 1 : PANE_NAMES.indexOf(pane)]?.(about_3pane);
            element && element.focus?.();
            return !!element;
        }),
        paneResize: guard("app.paneResize", ({ windowId, direction, steps }: AppPaneResizeArgs): boolean => {
            const about_3pane = pane_of(windowId);
            const pane = focused_pane(about_3pane.browsingContext.topChromeWindow.document);
            return direction === "reset" ? reset_sizes(about_3pane) : move_border(about_3pane, pane, direction, steps);
        }),
        appCommand: guard("app.appCommand", ({ windowId, name }: AppCommandArgs): boolean => {
            const motion = COMMAND_MOTIONS[name];
            if (typeof motion != "number") throw new Error("bad name");
            const holder = controller_holder_of(context, windowId);
            // -1 marks the fetch names that run on the window controller. The `motion < 1` check below is a different test: it skips the view check for every command without a step motion.
            const on_window = motion < 0;
            const controller = holder && (on_window ? holder.browsingContext?.topChromeWindow.controllers.getControllerForCommand(name) : holder.commandController);
            if (!holder || (!controller && !on_window)) throw new Error("the window shows no message");
            if (!controller) return false;
            const enabled = controller.isCommandEnabled(name) && (motion < 1 || view_has_row_to_step_to(holder, motion));
            if (enabled) controller.doCommand(name);
            return enabled;
        }),
        // False means the page is not offered: with chat turned off Thunderbird has no chat button, so the chat tab would open with no way in.
        appOpenPage: guard("app.appOpenPage", ({ windowId, page }: AppOpenPageArgs): boolean => {
            if (page === "chat" && !Services.prefs.getBoolPref("mail.chat.enabled")) return false;
            // The window is found by id and not through the mail pane: the key may come from a page tab, which has no `about:3pane` in front.
            const window = open_main_windows().find((candidate) => context.extension.windowManager.getWrapper(candidate)?.id === windowId) as AppWindow | undefined;
            if (!window) throw new Error("no such window");
            return Object.hasOwn(PAGES, page) && (PAGES[page](window), true);
        }),
        // The close of the window's own close button, so the close guards of its tabs ask about unsaved changes, such as an edited event in a tab. A compose window is not in the lookup, so no call closes one here. The window takes the focus first, as a click on its button gives it, so the prompt shows over the window it asks about.
        appCloseWindow: guard("app.appCloseWindow", async ({ windowId }: AppCloseWindowArgs): Promise<boolean> => {
            const window = open_label_windows().find((candidate) => context.extension.windowManager.getWrapper(candidate)?.id === windowId) as ClosingWindow | undefined;
            if (!window) throw new Error("no such window");
            window.focus();
            // `dispatchEvent` answers false when a listener cancelled the event, and then the window stays open.
            if (window.dispatchEvent(new window.CustomEvent("close", { bubbles: true, cancelable: true }))) window.close();
            return closed_after_prompts(window);
        }),
    };
}
