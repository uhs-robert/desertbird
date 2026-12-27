// The thread list verbs of the `app` API: read rows, open or close a thread, scroll a row into view. They live apart from `view.ts` so the key script, which loads at startup, carries none of them.

import { guard } from "./platform.ts";
import type { ExtensionContext } from "./platform.ts";
import { mail_pane_of } from "./view.ts";
import type { MessageIdOf, ThreadVerbPane, RowsThreadTree } from "./view.ts";
import type { AppListReadyArgs, AppViewAllThreadsArgs, AppViewRowsArgs, AppViewRowsResult, AppViewScrollArgs, AppViewThreadArgs } from "../shared/protocol.ts";

export function read_rows(about_3pane: ThreadVerbPane, first: number, last: number, message_id_of: MessageIdOf): AppViewRowsResult {
    const view = about_3pane.gDBView;
    const rows: AppViewRowsResult["rows"] = [];
    for (let index = first; view && index <= Math.min(last, view.rowCount - 1, first + 499); index++) {
        const header = view.getMsgHdrAt(index);
        rows.push({ index, id: header && message_id_of(header), depth: view.getLevel(index), collapsed: view.isContainer(index) && !view.isContainerOpen(index), unread: header?.isRead === false, flags: header?.flags ?? 0 });
    }
    return { current: about_3pane.threadTree.currentIndex ?? -1, rows };
}

const SCROLL_BLOCK = { top: "start", center: "center", bottom: "end" } as const;
// The sticky column header covers the top of the list, which scrollIntoView ignores. Top moves back by its height and center by half.
const HEADER_SHARE = { top: 1, center: 0.5, bottom: 0 } as const;

// scrollToIndex first, because only rows near the view have an element.
export function scroll_row(tree: RowsThreadTree, row: number, position: AppViewScrollArgs["position"]): void {
    tree.scrollToIndex?.(row, true);
    tree.getRowAtIndex(row)?.scrollIntoView({ block: SCROLL_BLOCK[position], behavior: "instant" });
    tree.scrollBy({ top: -(tree.table?.header?.clientHeight ?? 0) * HEADER_SHARE[position], behavior: "instant" });
}

const LIST_WAIT_MS = 2000;

/** The members of `about:3pane` that tell whether the list has loaded. */
export interface ListLoadPane {
    gDBView: { rowCount: number } | null;
    /** The shown folder. An account row (`isServer`) shows no list. */
    gFolder?: { isServer?: boolean } | null;
    /** `searching` while a search still fills the list: a virtual or unified folder, or any folder under a quick filter. Null on an account row. */
    gViewWrapper?: { searching: boolean } | null;
    /** `currentIndex` is -1 with no row selected. A new view starts with none, so the old folder's row never shows here. */
    threadTree: { currentIndex: number };
    dbViewWrapperListener: { allMessagesLoaded: boolean };
    addEventListener(type: "allMessagesLoaded", listener: () => void): void;
    removeEventListener(type: "allMessagesLoaded", listener: () => void): void;
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(timer: unknown): void;
}

/** Resolves once a key can act on the list: it has rows, or it is empty and done loading. The first display of a folder and a virtual folder fill the list later. While a search fills it, rows are not enough: Thunderbird selects the saved message only when it is among the first rows, or else at the end of the search, and `j` before that would start from the top. */
export function list_ready(about_3pane: ListLoadPane): Promise<boolean> {
    const { gFolder: folder } = about_3pane;
    const takes_keys = about_3pane.gViewWrapper?.searching ? about_3pane.threadTree.currentIndex >= 0 : about_3pane.gDBView?.rowCount;
    // Thunderbird never reports a load for an account row or with no folder shown.
    if (!folder || folder.isServer || takes_keys || about_3pane.dbViewWrapperListener.allMessagesLoaded) return Promise.resolve(true);
    return new Promise((resolve) => {
        const end = (ready: boolean) => {
            about_3pane.removeEventListener("allMessagesLoaded", on_loaded);
            about_3pane.clearTimeout(timer);
            resolve(ready);
        };
        const on_loaded = () => end(true);
        const timer = about_3pane.setTimeout(() => end(false), LIST_WAIT_MS);
        about_3pane.addEventListener("allMessagesLoaded", on_loaded);
    });
}

/** The thread verbs: each names a window by id and acts on its front mail tab. */
export function view_verbs(context: ExtensionContext) {
    const about_3pane_of = (window_id: number) => mail_pane_of(context, window_id);
    return {
        viewRows: guard("app.viewRows", ({ windowId, first, last }: AppViewRowsArgs) => read_rows(about_3pane_of(windowId), first, last, (header) => context.extension.messageManager.convert(header, { skipFolder: true })?.id ?? null)),
        viewThread: guard("app.viewThread", ({ windowId, row, open }: AppViewThreadArgs): void => about_3pane_of(windowId).threadTree[open ? "expandRowAtIndex" : "collapseRowAtIndex"](row)),
        viewAllThreads: guard("app.viewAllThreads", ({ windowId, open }: AppViewAllThreadsArgs): void => about_3pane_of(windowId).commandController.doCommand(open ? "cmd_expandAllThreads" : "cmd_collapseAllThreads")),
        listReady: guard("app.listReady", ({ windowId }: AppListReadyArgs) => list_ready(about_3pane_of(windowId) as unknown as ListLoadPane)),
        viewScroll: guard("app.viewScroll", ({ windowId, row, position }: AppViewScrollArgs): void => scroll_row(about_3pane_of(windowId).threadTree, row, position)),
    };
}
