// Moves the focus between the panes of the mail tab, at once and with no state. The key runtimes call it inside a key's own handler, so the next key meets the new pane, and the `app` API calls it for the command line, the bridge and the handlers of the background. Built as the ES module `experiment/pane_focus.sys.mjs`, one copy for the three bundles (`shared_pane_focus.ts`).

import { PANE_IDS, focused_pane, is_start_page } from "./focus.ts";
import type { FocusNode } from "./focus.ts";
import type { ResizePane } from "./pane_resize.ts";
import { tabmail_of } from "./platform.ts";
import type { ExtensionContext, MainWindow } from "./platform.ts";
import { front_about_3pane } from "./view.ts";
import type { About3PaneLike, FolderTreeLike } from "./view.ts";
import type { AppPaneFocusArgs, KeyPosition } from "../shared/protocol.ts";

/** The members of `about:3pane` a pane move reads. Its main window is `browsingContext.topChromeWindow`. */
export interface FocusPane extends About3PaneLike {
    folderTree: FolderTreeLike;
    webBrowser: FocusNode & { focus(): void; hidden?: boolean };
    messageBrowser: { hidden?: boolean; contentWindow?: { gMessage?: object | null; getMessagePaneBrowser?(): { focus(): void } } | null };
    paneLayout: { folderPaneVisible: boolean; messagePaneVisible: boolean };
    document: ResizePane["document"];
    browsingContext: { topChromeWindow: MainWindow };
    /** The shown folder, null when none or several are selected. */
    gFolder?: object | null;
}

// The panes in their order on screen, which `focused_pane` counts by, each giving the element to focus. A pane gives none where keys would reach nothing: a collapsed pane hides its focus, and a message pane that shows no message (none selected, a thread summary) has nothing for the reading keys.
const PANES = [
    (pane: FocusPane) => pane.paneLayout.folderPaneVisible && pane.folderTree,
    (pane: FocusPane) => pane.threadTree.table?.body,
    (pane: FocusPane) => {
        const about_message = pane.messageBrowser.contentWindow;
        return pane.paneLayout.messagePaneVisible && (is_start_page(pane.webBrowser) && !pane.webBrowser.hidden ? pane.webBrowser : !pane.messageBrowser.hidden && about_message?.gMessage && about_message.getMessagePaneBrowser?.());
    },
];

const PANE_NAMES = ["folders", "threads", "message"];

// The splitter between two panes lies in their gap, as in `pane_resize.ts`.
const SPLITTER_SLACK_PX = 6;

// Up and down go by the boxes on screen, since Betterbird's six layouts put the panes in no one order: the pane nearest past the focused pane's edge that overlaps it on the cross axis. Panes whose edges lie within the slack of each other tie, and the longer overlap wins.
function pane_toward(about_3pane: FocusPane, focused: number, direction: "up" | "down") {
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

/** Focuses the pane, or answers false and leaves the focus where it is: the pane is hidden or has nothing to focus, or no pane lies on that side. */
export function move_pane_focus(about_3pane: FocusPane, pane: AppPaneFocusArgs["pane"]): boolean {
    const focused = focused_pane(about_3pane.browsingContext.topChromeWindow.document);
    // Past either end the index finds no pane, so the focus stays.
    const element = pane === "up" || pane === "down" ? pane_toward(about_3pane, focused, pane) : PANES[pane === "left" ? focused - 1 : pane === "right" ? focused + 1 : PANE_NAMES.indexOf(pane)]?.(about_3pane);
    element && element.focus?.();
    return !!element;
}

/** Runs a pane command for a key and answers whether a pane took the focus. Null means there was nothing to try: the command is no pane move, its args are not the ones it takes (the background's check reports those), or the front tab is not the mail tab. */
export function run_pane_key(window: MainWindow, id: string, args: { pane?: unknown } = {}): boolean | null {
    const side = /^pane\.(left|right|up|down)$/.exec(id)?.[1];
    const valid = Object.keys(args).length === (side ? 0 : 1) && (side || (id === "pane.focus" && PANE_NAMES.includes(args.pane as string)));
    const about_3pane = valid && front_about_3pane<FocusPane>(tabmail_of(window));
    return about_3pane ? move_pane_focus(about_3pane, (side ?? args.pane) as AppPaneFocusArgs["pane"]) : null;
}

/** The focused pane and the shown folder of the mail tab in front, for the event of a key. Empty when another tab or a message window has the key. */
export function key_position(window: MainWindow, extension: ExtensionContext["extension"]): KeyPosition {
    const about_3pane = front_about_3pane<FocusPane>(tabmail_of(window));
    if (!about_3pane) return {};
    const keyPane = focused_pane(window.document);
    try {
        // The same conversion as in `mailTabs.query`, so the ids compare equal for unified folders and saved searches too.
        return { keyPane, keyFolderId: extension.folderManager!.convert(about_3pane.gFolder)?.id ?? "" };
    } catch {
        // A folder whose account is gone has no id. Every key reads this, so it must not throw.
        return { keyPane };
    }
}
