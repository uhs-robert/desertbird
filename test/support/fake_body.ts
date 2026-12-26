// A message body for the tests of the body adapter: a jsdom document with the editing commands the vim host uses, written the way Gecko's editor acts on the cases the tests cover. jsdom has no `execCommand`. Each command is one undo step, as measured on Thunderbird, and an undo leaves a caret.

import { JSDOM } from "jsdom";
import * as field_vim_block from "../../src/chrome/field_vim_block.ts";
import * as field_vim_macro from "../../src/chrome/field_vim_macro.ts";

export interface FakeBody {
    /** The `editor#messageEditor` element the focus sits on, with the document of the body. */
    editor: { id: string; localName: string; contentDocument: Document; focus(): void };
    window: Window & typeof globalThis;
    document: Document;
    /** Every editing command the document ran, in order. */
    ran: string[];
    /** The text that each `insertText` was typed over, in order. */
    ran_over: string[];
    /** How many times the editor was focused. */
    focused: () => number;
    /** Replaces the document, as a format switch does: the editor element stays, its document and body are new. */
    replace(html: string): void;
    select(node: Node, start: number, end?: number): void;
    /** What the window says about the layout, which jsdom has none of: the height of the view, the rectangle of a range (none by default) and the scrolls asked for, as the vertical distance of each. */
    layout: { view: number; rect: ((range: Range) => { top: number; bottom: number; height: number; left?: number; width?: number }) | undefined; scrolls: number[] };
    /** The highlights drawn over the document by name, and the style sheets added to its window. */
    highlights: Map<string, { ranges: StaticRange[] }>;
    sheets: string[];
    /** Runs after each editing command that changed the document, to stand for an editor that lands an edit its own way. */
    after_edit: ((command: string) => void) | undefined;
    /** Stands in for the editor's paste of a held copy. Without it the paste puts the copy in, as one undo step. */
    paste: ((paste_copy: () => void) => void) | undefined;
    /** Makes the editor a plain-text one, whose windows hold no markup. */
    plain_text: boolean;
    /** Whether the window lets remote images load. Its own paste handler turns that on, as in Thunderbird. */
    compose: { allowRemoteContent: boolean };
    /** The docShell of the body. Without `allowImages` no image loads, whatever `compose` says. */
    shell: { allowImages: boolean };
    /** Whether images could load while each paste put its copy in. */
    images_in_paste: boolean[];
}

/** The system clipboard: the string of each flavor on it. `on_read` runs inside each read, where Gecko runs other events while it waits for the program that owns the clipboard. */
export interface FakeClipboard {
    flavors: Map<string, string>;
    on_read: ((flavor: string) => void) | undefined;
    /** The flavors read, in order. */
    reads: string[];
    /** How often the module wrote, and whether a write is refused. */
    writes: number;
    refuses: boolean;
}

/** What the globals of a system module give the vim mode: its on-demand modules, the copy encoder, the transferable, the string object and the clipboard. The copy is the markup of the range, with the inline elements around it. Answers how many copies were made, and the undo of the stubs. */
export function stub_copy_encoder(): { copies: () => number; ranges: Set<Range>; broken: boolean; clipboard: FakeClipboard; restore(): void } {
    const names = ["Cu", "Cc", "Ci", "Services", "ChromeUtils"] as const;
    const clipboard: FakeClipboard = { flavors: new Map(), on_read: undefined, reads: [], writes: 0, refuses: false };
    const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
    let copies = 0;
    const stub = {
        copies: () => copies,
        /** The range objects the copies were made of. */
        ranges: new Set<Range>(),
        broken: false,
        clipboard,
        restore: () => names.forEach((name, nth) => (before[nth] ? Object.defineProperty(globalThis, name, before[nth]) : delete (globalThis as Record<string, unknown>)[name])),
    };
    const create_encoder = () => {
        let range: Range;
        return {
            init: () => {},
            setRange: (given: Range) => void stub.ranges.add((range = given)),
            encodeToStringWithContext(context: { value?: string }, info: { value?: string }): string {
                if (stub.broken) throw new Error("no encoder");
                copies++;
                const holder = range.startContainer.ownerDocument!.createElement("div");
                holder.append(range.cloneContents());
                const common = range.commonAncestorContainer;
                for (let up = common.nodeType === 3 ? common.parentElement : (common as Element); up && /^(A|B|I|SPAN)$/.test(up.tagName); up = up.parentElement) {
                    const outer = up.cloneNode(false) as Element;
                    outer.append(...holder.childNodes);
                    holder.append(outer);
                }
                context.value = "";
                info.value = "0,0";
                return holder.innerHTML;
            },
        };
    };
    const create_transferable = () => {
        const data = new Map<string, unknown>();
        const wanted: string[] = [];
        const getTransferData = (flavor: string, into: { value?: unknown }) => {
            if (!data.has(flavor)) throw new Error("no such flavor");
            into.value = data.get(flavor);
        };
        return { init: () => {}, addDataFlavor: (flavor: string) => void wanted.push(flavor), setTransferData: (flavor: string, value: unknown) => void data.set(flavor, value), getTransferData, wanted, data };
    };
    const create_string = (data = "") => ({ data, QueryInterface() { return this; } });
    // As in Gecko, a read fills the first flavor it finds and no other.
    const service = {
        getData(into: ReturnType<typeof create_transferable>) {
            for (const flavor of into.wanted) clipboard.reads.push(flavor), clipboard.on_read?.(flavor);
            const found = into.wanted.find((flavor) => clipboard.flavors.has(flavor));
            if (found) into.data.set(found, create_string(clipboard.flavors.get(found)));
        },
        setData(from: ReturnType<typeof create_transferable>) {
            if (clipboard.refuses) throw new Error("refused");
            clipboard.writes++;
            clipboard.flavors = new Map([...from.data].map(([flavor, value]) => [flavor, (value as { data: string }).data]));
        },
        hasDataMatchingFlavors: (flavors: string[]) => flavors.some((flavor) => clipboard.flavors.has(flavor)),
    };
    Object.assign(globalThis, { ChromeUtils: { importESModule: (url: string) => (url.endsWith("/fieldvim_macro.sys.mjs") ? field_vim_macro : field_vim_block) }, Cu: { createHTMLCopyEncoder: create_encoder }, Ci: {}, Cc: { "@mozilla.org/widget/transferable;1": { createInstance: create_transferable }, "@mozilla.org/supports-string;1": { createInstance: () => create_string() } }, Services: { clipboard: service } });
    return stub;
}

export const ROW_HEIGHT = 20;
export const CHAR_WIDTH = 8;

/** Lays the body out as a narrow window would: each block starts a screen row and wraps after `columns` characters. `shifted` is how far the view is scrolled sideways, which moves every rectangle. */
export function wrap_rows(body: FakeBody, columns: number, shifted: () => number = () => 0): void {
    const rows_of = (block: Element) => Math.max(1, Math.ceil(block.textContent!.length / columns));
    body.layout.rect = (range) => {
        const blocks = [...body.document.body.children];
        const nth = blocks.findIndex((block) => block.contains(range.startContainer));
        if (nth < 0) return { left: -shifted(), top: 0, bottom: ROW_HEIGHT, height: ROW_HEIGHT };
        const before = body.document.createRange();
        before.setStart(blocks[nth]!, 0);
        before.setEnd(range.startContainer, range.startOffset);
        const offset = before.toString().length;
        const top = (blocks.slice(0, nth).reduce((sum, block) => sum + rows_of(block), 0) + Math.floor(offset / columns)) * ROW_HEIGHT;
        return { left: (offset % columns) * CHAR_WIDTH - shifted(), width: CHAR_WIDTH, top, bottom: top + ROW_HEIGHT, height: ROW_HEIGHT };
    };
}

export function fake_body(html: string): FakeBody {
    let dom = new JSDOM(`<!doctype html><body>${html}</body>`);
    const ran: string[] = [];
    const ran_over: string[] = [];
    let focuses = 0;
    const past: string[] = [];
    const future: string[] = [];
    let after_edit: FakeBody["after_edit"];
    let paste: FakeBody["paste"];
    let plain_text = false;
    const compose = { allowRemoteContent: false };
    const shell = { allowImages: true };
    const images_in_paste: boolean[] = [];
    const highlights: FakeBody["highlights"] = new Map();
    const sheets: string[] = [];
    const layout: FakeBody["layout"] = { view: 100, rect: undefined, scrolls: [] };
    const BLOCKS = new Set(["DIV", "P", "LI", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "TD"]);
    const install = (): void => {
        const doc = dom.window.document;
        const win = dom.window as unknown as { Range: { prototype: { getBoundingClientRect(this: Range): unknown } }; scrollBy(x: number | { top: number }, y?: number): void };
        win.Range.prototype.getBoundingClientRect = function (this: Range) {
            return layout.rect?.(this) ?? { top: 0, bottom: 0, height: 0 };
        };
        Object.assign(dom.window, {
            Highlight: class { ranges: StaticRange[]; constructor(...ranges: StaticRange[]) { this.ranges = ranges; } },
            CSS: { highlights },
            windowUtils: { USER_SHEET: 1, loadSheetUsingURIString: (uri: string) => void sheets.push(decodeURIComponent(uri)) },
        });
        // A scroll that only goes sideways is not noted.
        win.scrollBy = (x, y) => {
            const down = typeof x === "object" ? x.top : y!;
            if (down) layout.scrolls.push(down);
        };
        const rect_of = (range: Range) => ({ left: 0, right: 0, width: 1, ...(layout.rect?.(range) ?? { top: 0, bottom: 0, height: 0 }) });
        Object.assign(win.Range.prototype, { getClientRects(this: Range) { return [rect_of(this)]; } });
        dom.window.Element.prototype.getBoundingClientRect = function () {
            const range = doc.createRange();
            range.selectNode(this);
            return rect_of(range) as unknown as DOMRect;
        };
        Object.defineProperty(doc.documentElement, "clientHeight", { get: () => layout.view, configurable: true });
        Object.defineProperty(doc.documentElement, "clientWidth", { get: () => 1000, configurable: true });
        Object.defineProperty(dom.window, "innerHeight", { get: () => layout.view, configurable: true });
        const selection = () => dom.window.getSelection()!;
        // The caret moves of the layout, where each block is one row: a page is the whole text.
        const texts_of = (block: Element): Text[] => {
            const walker = doc.createTreeWalker(block, 4);
            const texts: Text[] = [];
            while (walker.nextNode()) texts.push(walker.currentNode as Text);
            return texts;
        };
        const move_to = (row: number, at: (row_length: number) => number, extend: boolean) => {
            const block = doc.body.children[Math.max(0, Math.min(row, doc.body.children.length - 1))]!;
            const texts = texts_of(block);
            let offset = at(block.textContent!.length);
            const text = texts.find((each) => offset <= each.length || ((offset -= each.length), false)) ?? block;
            if (extend) selection().extend(text, offset);
            else selection().collapse(text, offset);
        };
        const row_of_caret = () => [...doc.body.children].findIndex((block) => block.contains(selection().focusNode));
        const selectionController = {
            lineMove: (forward: boolean, extend: boolean) => {
                const { focusNode, focusOffset } = selection();
                const texts = texts_of(doc.body.children[row_of_caret()]!);
                const column = focusOffset + texts.slice(0, Math.max(0, texts.indexOf(focusNode as Text))).reduce((sum, text) => sum + text.length, 0);
                move_to(row_of_caret() + (forward ? 1 : -1), (length) => Math.min(column, length), extend);
            },
            intraLineMove: (forward: boolean, extend: boolean) => move_to(row_of_caret(), (length) => (forward ? length : 0), extend),
            pageMove: (forward: boolean, extend: boolean) => move_to(forward ? Infinity : 0, (length) => (forward ? length : 0), extend),
        };
        // The paste of the editor answers nothing, and is one undo step over the selection.
        const pasteTransferable = (held: { data: Map<string, { data: string }> }): void => {
            const paste_copy = () => {
                const at = selection().getRangeAt(0);
                snapshot();
                at.deleteContents();
                const pasted = at.createContextualFragment(held.data.get("text/html")!.data);
                const last = pasted.lastChild!;
                at.insertNode(pasted);
                const holder = last.parentElement!;
                if (holder.lastChild?.nodeName === "BR" && holder.childNodes.length > 1) holder.lastChild.remove();
                selection().collapse(last.nodeType === 3 ? last : holder, last.nodeType === 3 ? (last as Text).length : Array.from(holder.childNodes).indexOf(last as ChildNode) + 1);
            };
            ran.push("paste");
            compose.allowRemoteContent = true;
            images_in_paste.push(shell.allowImages);
            if (paste) paste(paste_copy);
            else paste_copy();
        };
        Object.defineProperty(dom.window, "docShell", { value: Object.assign(shell, { editor: { get flags() { return plain_text ? 1 : 0; }, getModificationCount: () => past.length, pasteTransferable, selectionController } }), configurable: true });
        const snapshot = () => (past.push(doc.body.innerHTML), (future.length = 0));
        const block_of = (node: Node): Element | undefined => {
            for (let up: Node | null = node; up && up !== doc.body; up = up.parentNode) if (up.nodeType === 1 && BLOCKS.has((up as Element).tagName)) return up as Element;
            return undefined;
        };
        // A delete over a block border joins the two blocks as Gecko does for blocks of one kind: what is left of the second goes to the end of the first, and the second goes.
        const delete_range = (at: Range, join = true): void => {
            const [first, last] = [block_of(at.startContainer), block_of(at.endContainer)];
            const [start_node, start_offset] = [at.startContainer, at.startOffset];
            at.deleteContents();
            // A range over a border collapses to the common parent by the DOM rules; the editor leaves the caret where the range began.
            if (start_node.isConnected) at.setStart(start_node, start_offset), at.collapse(true);
            if (join && first && last && first !== last) {
                first.append(...Array.from(last.childNodes).filter((child) => !(child.nodeName === "BR" && last.childNodes.length === 1 && first.textContent !== "")));
                for (let gone: Element | null = last; gone && gone !== doc.body && !gone.textContent && !gone.querySelector("img"); ) {
                    const parent: Element | null = gone.parentElement;
                    gone.remove();
                    gone = parent;
                }
            }
        };
        const range = () => (selection().rangeCount ? selection().getRangeAt(0) : undefined);
        Object.assign(doc, {
            execCommand(command: string, _show_ui?: boolean, value?: string): boolean {
                ran.push(command);
                const at = range();
                if (command === "undo" || command === "redo") {
                    const [from, to] = command === "undo" ? [past, future] : [future, past];
                    const was = from.pop();
                    // The history of a new plain text message starts with a step of Thunderbird's setup. Its undo changes nothing, comes back at once and drops every redo step.
                    if (was === undefined && command === "undo" && plain_text && !doc.body.textContent) return (future.length = 0), true;
                    if (was === undefined) return false;
                    to.push(doc.body.innerHTML);
                    doc.body.innerHTML = was;
                    selection().collapse(doc.body, 0);
                    return true;
                }
                if (!at) return false;
                snapshot();
                const text_before = doc.body.innerHTML;
                if (command === "insertText") {
                    ran_over.push(at.toString());
                    delete_range(at);
                    const text = doc.createTextNode(value ?? "");
                    at.insertNode(text);
                    // The placeholder break of an empty block goes when text comes in.
                    const holder = text.parentElement;
                    if (holder && holder !== doc.body && holder.childNodes.length === 2) holder.querySelector(":scope > br")?.remove();
                    selection().collapse(text, text.length);
                } else if (command === "delete") {
                    delete_range(at);
                    selection().collapse(at.startContainer, at.startOffset);
                    // An item that lost its last character keeps its row through a break.
                    const item = block_of(at.startContainer);
                    if (item?.tagName === "LI" && !item.hasChildNodes()) item.append(doc.createElement("br"));
                    else if (item?.tagName === "LI" && !item.textContent && !item.querySelector("br,img")) item.replaceChildren(doc.createElement("br")), selection().collapse(item, 0);
                    // So does a paragraph that had a guard character only.
                    else if (item?.tagName === "P" && !item.textContent && !item.children.length) item.replaceChildren(doc.createElement("br")), selection().collapse(item, 0);
                } else if (command === "insertUnorderedList" || command === "insertOrderedList") {
                    const block = block_of(at.startContainer)!;
                    const item = doc.createElement("li");
                    item.append(...block.childNodes);
                    const list = doc.createElement(command === "insertOrderedList" ? "ol" : "ul");
                    list.append(item);
                    block.replaceWith(list);
                    selection().collapse(item, 0);
                } else if (command === "insertLineBreak") {
                    delete_range(at);
                    const br = doc.createElement("br");
                    at.insertNode(br);
                    // A break at the end of a block gets a second one after it, which gives its row a height.
                    if (!br.nextSibling?.textContent && !br.nextElementSibling) br.after(doc.createElement("br"));
                    selection().collapse(br.parentNode!, Array.from(br.parentNode!.childNodes).indexOf(br as ChildNode) + 1);
                } else if (command === "insertHTML") {
                    // The text of the range is replaced by the markup, which lands inline in the first block.
                    delete_range(at, false);
                    const last = block_of(at.endContainer);
                    if (last && last !== block_of(at.startContainer) && !last.textContent) last.remove();
                    const fragment = at.createContextualFragment(value ?? "");
                    at.insertNode(fragment);
                } else if (command === "insertParagraph" && block_of(at.startContainer)?.matches("li:not(:has(img))") && !block_of(at.startContainer)!.textContent) {
                    // Enter in an empty item leaves the list: a paragraph stands in its place, and the items below it get a list of their own.
                    const item = block_of(at.startContainer)!;
                    const list = item.parentElement!;
                    const paragraph = doc.createElement("p");
                    paragraph.append(doc.createElement("br"));
                    const rest = list.cloneNode(false) as Element;
                    while (item.nextSibling) rest.append(item.nextSibling);
                    item.remove();
                    list.after(paragraph);
                    if (rest.hasChildNodes()) paragraph.after(rest);
                    if (!list.hasChildNodes()) list.remove();
                    selection().collapse(paragraph, 0);
                } else if (command === "insertParagraph") {
                    // The block holding the caret splits there: the rest moves to a new block after it.
                    at.deleteContents();
                    let block = (block_of(at.startContainer) ?? at.startContainer) as Node;
                    while (!block_of(block) && block.parentNode && block.parentNode !== doc.body) block = block.parentNode;
                    if (block.parentNode === doc.body && at.startContainer === doc.body) block = at.startContainer;
                    const rest = doc.createRange();
                    rest.setStart(at.startContainer, at.startOffset);
                    rest.setEndAfter(block.lastChild ?? block);
                    const fresh = doc.createElement(block.nodeName.toLowerCase());
                    fresh.append(rest.extractContents());
                    if (!block.textContent && !(block as Element).querySelector("br,img")) (block as Element).append(doc.createElement("br"));
                    if (!fresh.textContent && !fresh.querySelector("br")) fresh.replaceChildren(doc.createElement("br"));
                    block.parentNode!.insertBefore(fresh, block.nextSibling);
                    // A block marked `data-quote` splits as a reply quote does in Gecko: an extra empty line comes with the new one.
                    if ((block as Element).hasAttribute("data-quote")) block.parentNode!.insertBefore(Object.assign(doc.createElement("div"), { innerHTML: "<br>" }), fresh);
                    selection().collapse(fresh, 0);
                } else if (command !== "removeFormat") return false;
                if (doc.body.innerHTML !== text_before) after_edit?.(command);
                return true;
            },
        });
    };
    install();
    const editor = {
        id: "messageEditor",
        localName: "editor",
        closest: () => null,
        get contentDocument() {
            return dom.window.document;
        },
        focus: () => void focuses++,
        ownerDocument: { defaultView: { gMsgCompose: compose } },
    };
    return {
        editor,
        get window() {
            return dom.window as never;
        },
        get document() {
            return dom.window.document;
        },
        ran,
        ran_over,
        compose,
        shell,
        images_in_paste,
        layout,
        highlights,
        sheets,
        focused: () => focuses,
        get after_edit() {
            return after_edit;
        },
        set after_edit(hook) {
            after_edit = hook;
        },
        get paste() {
            return paste;
        },
        set paste(hook) {
            paste = hook;
        },
        get plain_text() {
            return plain_text;
        },
        set plain_text(on) {
            plain_text = on;
        },
        replace(next) {
            dom = new JSDOM(`<!doctype html><body>${next}</body>`);
            past.length = future.length = 0;
            install();
        },
        select(node, start, end = start) {
            dom.window.getSelection()!.setBaseAndExtent(node, start, node, end);
        },
    };
}
