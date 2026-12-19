// A message body for the tests of the body adapter: a jsdom document with the editing commands the vim host uses, written the way Gecko's editor acts on the cases the tests cover. jsdom has no `execCommand`. Each command is one undo step, as measured on Thunderbird, and an undo selects nothing.

import { JSDOM } from "jsdom";

export interface FakeBody {
    /** The `editor#messageEditor` element the focus sits on, with the document of the body. */
    editor: { id: string; localName: string; contentDocument: Document; focus(): void };
    window: Window & typeof globalThis;
    document: Document;
    /** Every editing command the document ran, in order. */
    ran: string[];
    /** How many times the editor was focused. */
    focused: () => number;
    /** Replaces the document, as a format switch does: the editor element stays, its document and body are new. */
    replace(html: string): void;
    select(node: Node, start: number, end?: number): void;
    /** What the window says about the layout, which jsdom has none of: the height of the view, the rectangle of a range (none by default) and the scrolls asked for, as the vertical distance of each. */
    layout: { view: number; rect: ((range: Range) => { top: number; bottom: number; height: number }) | undefined; scrolls: number[] };
    /** Runs after each editing command that changed the document, to stand for an editor that lands an edit its own way. */
    after_edit: ((command: string) => void) | undefined;
}

export function fake_body(html: string): FakeBody {
    let dom = new JSDOM(`<!doctype html><body>${html}</body>`);
    const ran: string[] = [];
    let focuses = 0;
    const past: string[] = [];
    const future: string[] = [];
    let after_edit: FakeBody["after_edit"];
    const layout: FakeBody["layout"] = { view: 100, rect: undefined, scrolls: [] };
    const BLOCKS = new Set(["DIV", "P", "LI", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "TD"]);
    const install = (): void => {
        const doc = dom.window.document;
        const win = dom.window as unknown as { Range: { prototype: { getBoundingClientRect(this: Range): unknown } }; scrollBy(x: number, y: number): void };
        win.Range.prototype.getBoundingClientRect = function (this: Range) {
            return layout.rect?.(this) ?? { top: 0, bottom: 0, height: 0 };
        };
        win.scrollBy = (_x, y) => void layout.scrolls.push(y);
        Object.defineProperty(dom.window, "innerHeight", { get: () => layout.view, configurable: true });
        const selection = () => dom.window.getSelection()!;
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
                    if (was === undefined) return false;
                    to.push(doc.body.innerHTML);
                    doc.body.innerHTML = was;
                    selection().removeAllRanges();
                    return true;
                }
                if (!at) return false;
                snapshot();
                const text_before = doc.body.innerHTML;
                if (command === "insertText") {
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
                } else if (command === "insertLineBreak") {
                    delete_range(at);
                    const br = doc.createElement("br");
                    at.insertNode(br);
                    selection().collapse(br.parentNode!, Array.from(br.parentNode!.childNodes).indexOf(br as ChildNode) + 1);
                } else if (command === "insertHTML") {
                    // The text of the range is replaced by the markup, which lands inline in the first block.
                    delete_range(at, false);
                    const last = block_of(at.endContainer);
                    if (last && last !== block_of(at.startContainer) && !last.textContent) last.remove();
                    const fragment = at.createContextualFragment(value ?? "");
                    at.insertNode(fragment);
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
                    if (!fresh.textContent && !fresh.querySelector("br")) fresh.replaceChildren(doc.createElement("br"));
                    block.parentNode!.insertBefore(fresh, block.nextSibling);
                    // A block marked `data-quote` splits as a reply quote does in Gecko: an extra empty line comes with the new one.
                    if ((block as Element).hasAttribute("data-quote")) block.parentNode!.insertBefore(Object.assign(doc.createElement("div"), { innerHTML: "<br>" }), fresh);
                    selection().collapse(fresh, 0);
                } else return false;
                if (doc.body.innerHTML !== text_before) after_edit?.(command);
                return true;
            },
        });
    };
    install();
    const editor = {
        id: "messageEditor",
        localName: "editor",
        get contentDocument() {
            return dom.window.document;
        },
        focus: () => void focuses++,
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
        layout,
        focused: () => focuses,
        get after_edit() {
            return after_edit;
        },
        set after_edit(hook) {
            after_edit = hook;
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
