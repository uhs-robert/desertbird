// What a hint can point at in the front tab, and what picking it does. In a mail tab it reads the main window and the `about:3pane` and `about:message` documents inside it, and names Thunderbird members only through the interfaces below. Any other tab offers the controls of the window and of its own page.

import { CLICKABLE, OPENABLE, shown_box } from "../shared/hint_view.ts";
import type { HintElement, HintWindow } from "../shared/hint_view.ts";
import type { PickTarget } from "./hint_pick.ts";

interface TargetElement extends HintElement {
    closest(selector: string): TargetElement | null;
    parentElement: TargetElement | null;
    /** Set on a row of the thread list. */
    index?: number;
    /** Set on a tab: the `tabs` element holds the selection. */
    selectedItem?: unknown;
    /** Set on a link: the absolute address. */
    href?: string;
    textContent: string | null;
    querySelector(selector: string): TargetElement | null;
    /** Chrome code sees closed roots through this one. */
    openOrClosedShadowRoot?: ShadowSide | null;
    /** Set on an address pill of the message header. Its text holds the name, the address and the address book button's text run together. */
    emailAddress?: string;
    /** Set on an item of a list box: the box, which holds the selection. */
    control?: { selectItem(item: TargetElement): void; focus(): void };
}

interface TargetNode {
    flattenedTreeParentNode?: TargetNode | null;
}

interface ShadowSide {
    querySelectorAll(selector: string): Iterable<TargetElement>;
    elementFromPoint(x: number, y: number): TargetElement | null;
}

type TargetWindow = HintWindow;

/** The members of `about:3pane` a pick acts through. The window object is the global scope the tree variables live in. */
export interface HintMailPane extends TargetWindow {
    folderTree: { rowCount: number; selectedIndex: number; getRowAtIndex(index: number): unknown; focus(): void };
    threadTree: { selectedIndex: number; scrollToIndex?(index: number): void; table?: { body?: { focus?(): void } } };
    messageBrowser: { contentWindow?: TargetWindow | null };
}

// Buttons and tabs of any document. A field is a target too, and a pick focuses it. Rows and their inner buttons are separate rules, so a row gets one label.
const CONTROLS = "button:not([disabled]), toolbarbutton:not([disabled]), tab, [role=button], input:not([type=hidden]):not([disabled])";
const INSIDE_A_ROW = "#folderTree, tbody";
const FOLDER_ROWS = "#folderTree li:not(.unselectable) > .container";
const THREAD_ROWS = "#threadTree tbody tr";

// A page tab has no rows this file knows, so each control is a target. The list is DesertFox's clickable selector with the XUL controls of Thunderbird's pages added. Left out: `[tabindex]`, which in a chrome document marks whole panes and lists; `[onclick]` and `label[for]`, which sit on wrappers and labels whose own control already gets a label; `[role=menuitemcheckbox]` and `[role=menuitemradio]`, which live in closed menus.
// Any `contenteditable` but `false` makes an editor: the bare attribute, `true` and `plaintext-only`. A web page writes all three.
const EDITABLE = "[contenteditable]:not([contenteditable=false])";
const PAGE_CONTROLS = `${CONTROLS}, a[href], select:not([disabled]), textarea:not([disabled]), search-textbox, ${EDITABLE}, summary, checkbox:not([disabled]), radio:not([disabled]), menulist:not([disabled]), richlistitem, [role=link], [role=tab], [role=checkbox], [role=switch], [role=radio], [role=option], [role=treeitem], [role=menuitem]`;
// A checkbox or a radio is no field: a pick clicks it, as for the day/night switch of the message header.
const FIELDS = `input:not([type=checkbox], [type=radio]), select, textarea, search-textbox, ${EDITABLE}`;

const pick_control = (element: TargetElement): void => {
    if (element.matches(FIELDS)) element.focus();
    else if (element.matches("tab")) element.closest("tabs")!.selectedItem = element;
    else element.click();
};

// The name and the subject sit in their own elements of a row (`.subject` in a card view row), so a yank copies those and not the unread count or the date.
const FOLDER_NAME = ".name";
const THREAD_SUBJECT = ".subject-line, .subject";

/** A yank copies the address of a link, else the text. */
const yank_text = (element: TargetElement | null): string => (element?.href ?? element?.textContent ?? "").trim();

// A `moz-*` control keeps its real button or field in a shadow root, which one `querySelectorAll` does not enter. A host whose shadow gave a visible target is replaced by it, so `search-textbox` and its inner field get one label, and the host's text stays as the yank text when the replacement has none (it comes through a slot). A host that is a field stays: a date input's own root holds a calendar button, and the field is what a pick focuses. A host whose shadow targets are all hidden stays too.
const deep_find = (root: ShadowSide | null | undefined, css: string, shown: (element: TargetElement) => unknown, hosts: Map<TargetElement, TargetElement>): TargetElement[] =>
    [...(root?.querySelectorAll("*") ?? [])].flatMap((node) => {
        const inner = deep_find(node.openOrClosedShadowRoot, css, shown, hosts);
        if (!inner.some(shown) || (node.matches(FIELDS) && !node.matches("search-textbox"))) return [...(node.matches(css) ? [node] : []), ...inner];
        for (const each of inner) hosts.set(each, node);
        return inner;
    });

// The window's own hit test stops at the outer host of a shadow root, and a slotted child is no DOM descendant of the button it sits in. This one starts at the outermost hit, so an overlay outside the host still covers the target, then goes down through the roots and counts the flat tree. A hit inside the target is reported as the target itself.
const shadow_hit = (window: TargetWindow, target: TargetElement) => (x: number, y: number) => {
    let hit = window.document.elementFromPoint(x, y) as TargetElement | null;
    for (let inner; (inner = hit?.openOrClosedShadowRoot?.elementFromPoint(x, y)) && inner !== hit; ) hit = inner;
    for (let at = hit as TargetNode | null; at; at = at.flattenedTreeParentNode as TargetNode) if (at === target) return at;
    return hit;
};

// A row has no focus of its own to take, so the focus action on a row is its pick: the row is selected and the list keeps the focus.
function on_screen(window: TargetWindow, selector: string, keep: (element: TargetElement) => boolean, act: (element: TargetElement) => void, text_of: (element: TargetElement) => string, focus: (element: TargetElement) => void = act, deep?: boolean): PickTarget[] {
    const hosts = new Map<TargetElement, TargetElement>();
    const shown = (element: TargetElement) => shown_box(window, element, shadow_hit(window, element));
    return (deep ? deep_find(window.document as unknown as ShadowSide, selector, shown, hosts) : [...(window.document.querySelectorAll(selector) as Iterable<TargetElement>)]).flatMap((element) => {
        const box = keep(element) && shown(element);
        return box ? [{ window, element, box, act: () => act(element), focus: () => focus(element), text: text_of(element) || yank_text(hosts.get(element) ?? null) }] : [];
    });
}

const controls_outside_rows = (window: TargetWindow): PickTarget[] => on_screen(window, CONTROLS, (element) => element.closest(INSIDE_A_ROW) === null, pick_control, yank_text, (element) => element.focus());

/** The targets in the order they sit on screen from the top: the window's own toolbars and tabs, the folder rows, the thread rows and the header buttons, then the message header. A pick selects a row and leaves the focus in its list, so the motion keys go on from there. */
export function collect_targets(main: TargetWindow, pane: HintMailPane): PickTarget[] {
    const message = pane.messageBrowser.contentWindow;
    return [
        ...controls_outside_rows(main),
        ...on_screen(pane, FOLDER_ROWS, () => true, (element) => {
            const tree = pane.folderTree;
            // The index setter selects the row and opens the folder. Setting the row alone selects it and shows no folder.
            for (let index = 0; index < tree.rowCount; index++) if (tree.getRowAtIndex(index) === element.parentElement) tree.selectedIndex = index;
            tree.focus();
        }, (element) => yank_text(element.querySelector(FOLDER_NAME) ?? element)),
        ...on_screen(pane, THREAD_ROWS, () => true, (element) => {
            pane.threadTree.selectedIndex = element.index!;
            pane.threadTree.table?.body?.focus?.();
        }, (element) => yank_text(element.querySelector(THREAD_SUBJECT))),
        ...controls_outside_rows(pane),
        ...(message ? controls_outside_rows(message) : []),
    ];
}

// The message header of `about:message`: its controls, one label per address pill and tag, and the attachment items. A pill holds an address book button and a split button holds its main button and a menu marker, so the inner button of a pill and the outer split button are left out. A split button pick then runs the main action, and a pill pick opens its address menu.
const NOT_IN_HEADER = ".header-recipient button, [is=toolbarbutton-menu-button]";

const pick_header = (element: TargetElement): void => {
    if (element.matches("li.tag")) element.focus();
    else if (element.matches("richlistitem")) (element.control!.selectItem(element), element.control!.focus());
    else pick_control(element);
};

/** The targets of a message: the header of `message` (`about:message`) first, then the links and fields of the mail in `body`, which is null when the parent cannot read it. A link or button of the mail is focused and then `open` presses a trusted Enter, so Thunderbird's check for a link that lies about its address still runs. */
export const collect_message_targets = (message: TargetWindow, body: TargetWindow | null, open: (element: TargetElement) => void): PickTarget[] => [
    // The selector is built here, since a template at the top would stay in the page actor's bundle, which shares this file and never labels a message.
    ...on_screen(message, `${CONTROLS}, li.header-recipient, li.tag, #attachmentList richlistitem`, (element) => !element.matches(NOT_IN_HEADER), pick_header, (element) => element.emailAddress ?? yank_text(element), (element) => (element.matches("richlistitem") ? pick_header(element) : element.focus())),
    ...(body ? on_screen(body, CLICKABLE, () => true, (element) => (element.focus(), element.matches(OPENABLE) && open(element)), yank_text, (element) => element.focus()) : []),
];

/** The controls on screen in one document, shadow roots included (the mail tab's scan leaves them out: its documents are large). The page actor's hint module labels a web page with these alone. */
export const collect_window_targets = (window: TargetWindow): PickTarget[] => on_screen(window, PAGE_CONTROLS, () => true, pick_control, yank_text, (element) => element.focus(), true);

/** The targets of a tab that is not the mail tab: the controls of the window, which holds a calendar or tasks tab itself, then those of the tab's own page (settings, the address book, an `about:` page). `page` is null when the tab has no page the parent can read. */
export const collect_page_targets = (main: TargetWindow, page: TargetWindow | null): PickTarget[] => [main, ...(page ? [page] : [])].flatMap(collect_window_targets);
