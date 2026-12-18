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
}

export function fake_body(html: string): FakeBody {
    let dom = new JSDOM(`<!doctype html><body>${html}</body>`);
    const ran: string[] = [];
    let focuses = 0;
    const past: string[] = [];
    const future: string[] = [];
    const install = (): void => {
        const doc = dom.window.document;
        const selection = () => dom.window.getSelection()!;
        const snapshot = () => (past.push(doc.body.innerHTML), (future.length = 0));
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
                if (command === "insertText") {
                    at.deleteContents();
                    const text = doc.createTextNode(value ?? "");
                    at.insertNode(text);
                    // The placeholder break of an empty block goes when text comes in.
                    const holder = text.parentElement;
                    if (holder && holder !== doc.body && holder.childNodes.length === 2) holder.querySelector(":scope > br")?.remove();
                    selection().collapse(text, text.length);
                } else if (command === "delete") {
                    at.deleteContents();
                    selection().collapse(at.startContainer, at.startOffset);
                } else if (command === "insertParagraph") {
                    // The block holding the caret splits there: the rest moves to a new block after it.
                    at.deleteContents();
                    let block = at.startContainer as Node;
                    while (block.parentNode && block.parentNode !== doc.body) block = block.parentNode;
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
        focused: () => focuses,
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
