// Decides from the focus chain what the keys of the front tab meet. Thunderbird draws its tabs in chrome documents and parent-process pages that no content script reaches, so the bundle reads them from here. A page of another process is out of reach: only chords are safe there.

import { focus_chain, is_text_field, is_typing, menu_is_open, typed_into } from "./focus.ts";
import type { FocusDocument, KeyEventTargets } from "./focus.ts";
import { MAIL_TAB_MODE } from "./view.ts";

export const MESSAGE_TAB_MODE = "mailMessageTab";

/**
 * What a key meets in the front tab:
 * - `pass`: the mail tab outside a text field and the reading pane, or an open menu. The key is not this bundle's.
 * - `typing`: the overlay's browser, or a page of the add-on that runs the page script. Both take their own keys.
 * - `field`: a text field, in the mail tab too. Only the typing keys run.
 * - `remote`: a page of another process. Only chords are safe.
 * - `page`: a chrome or parent-process document.
 * - `message`: a message tab or window whose focus is in the header, the body or the tab strip.
 * - `pane`: the mail tab's reading pane, header or body. Its keys are `message` keys, but a key this bundle leaves alone there reaches the key bundle, which swallows plain keys in the reading pane.
 */
export type Situation = "pass" | "typing" | "field" | "remote" | "page" | "message" | "pane";

export interface FrontTab {
    mode: string;
    browser_is_remote: boolean;
}

// With the focus on nothing or on the tab strip, no element of the tab has it.
export const NOT_IN_THE_TAB = new Set(["body", "tab", "tabs"]);

function page_is_remote(document: FocusDocument, tab: FrontTab): boolean {
    const end = focus_chain(document).at(-1);
    if (end === undefined || NOT_IN_THE_TAB.has(end.localName ?? "")) return tab.browser_is_remote;
    // The walk enters every browser it can read, so a browser at the end of the chain holds a document it could not enter.
    return end.localName === "browser" && !end.contentDocument;
}

export function situation_of(document: FocusDocument, tab: FrontTab | null, event: KeyEventTargets): Situation {
    if (tab === null || menu_is_open(document)) return "pass";
    // The mail tab's list keys belong to the key bundle, but a text field there (the quick filter, the search box) takes the typing keys of this one.
    if (is_text_field(event, document)) return "field";
    // The reading pane holds the message's `about:message` in `messageBrowser`, its header and its body, and takes the keys of a message tab. The thread list, the folder pane and the start page stay the key bundle's.
    if (tab.mode === MAIL_TAB_MODE && !focus_chain(document).some((node) => node.id === "messageBrowser")) return "pass";
    const message = tab.mode === MAIL_TAB_MODE ? "pane" : tab.mode === MESSAGE_TAB_MODE ? "message" : "";
    // A mail can set the page script's marker on its root, so in a message only the overlay's browser is typing. No own page shows there.
    if (message ? typed_into(event, document) : is_typing(event, document)) return "typing";
    if (page_is_remote(document, tab)) return "remote";
    return message || "page";
}
