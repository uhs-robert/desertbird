// The box of the message body for the field vim host: the flat text of the body editor's document as the vendored rich box reads it, with the quote's phantom line taken out, and the editing commands that land in that editor.
// `create_rich_box` of the vendored code is not used: the body needs the index map of the phantom line, which needs the text model that box keeps to itself.

import { build_rich_text } from "../../vendor/desertfox/vim_rich/text.ts";
import type { RichText, RichWindow } from "../../vendor/desertfox/vim_rich/text.ts";
import { run_command } from "../../vendor/desertfox/vim_rich/box.ts";
import type { RichBox } from "../../vendor/desertfox/vim_rich/box.ts";
import type { Exec } from "../../vendor/desertfox/vim_session/direct_adapter.ts";

/** The text of the body as the engine reads it, and the raw indexes of the line feeds it left out. */
interface BodyText {
    rich: RichText;
    text: string;
    /** Ascending raw indexes of the "\n" that ends the text of a `pre.moz-quote-pre`. Gecko draws no line for it, so the raw text has a line with no cursor position after each quote. */
    phantoms: number[];
}

function read_body(win: RichWindow, host: HTMLElement): BodyText {
    const rich = build_rich_text(win, host);
    const phantoms: number[] = [];
    for (const quote of Array.from(host.querySelectorAll("pre.moz-quote-pre"))) {
        const last = quote.lastChild as Text | null;
        const end = last?.nodeType === 3 && last.data.endsWith("\n") ? rich.index_of_(last, last.data.length) : undefined;
        if (end !== undefined && rich.text[end - 1] === "\n") phantoms.push(end - 1);
    }
    let text = rich.text;
    for (let at = phantoms.length - 1; at >= 0; at--) text = text.slice(0, phantoms[at]!) + text.slice(phantoms[at]! + 1);
    return { rich, text, phantoms };
}

/** The box over the body `host` of the editor window `win`. `focus_editor` gives the editor the focus: the editing commands run on the focused editor only. The text is read again after any mutation, so a text read right after an edit is the editor's own result. */
export function create_body_box(win: RichWindow, host: HTMLElement, focus_editor: () => void): RichBox & { exec: Exec } {
    let model: BodyText | undefined;
    const observer = new win.MutationObserver(() => (model = undefined));
    observer.observe(host, { subtree: true, childList: true, characterData: true });
    let stale = false;
    const current = (): BodyText => {
        if (observer.takeRecords().length > 0) model = undefined;
        return (model ??= read_body(win, host));
    };
    // The raw index of a text index: past a phantom line feed the raw text has one more character.
    const raw_of = (index: number): number => current().phantoms.reduce((raw, at) => (at < raw ? raw + 1 : raw), index);
    const text_index = (raw: number): number => raw - current().phantoms.filter((at) => at < raw).length;
    // The editor can move the selection by itself after an edit, so it is read at each access.
    const ends = () => {
        const selection = win.getSelection();
        const read = (node: Node | null, offset: number) => (node ? current().rich.index_of_(node, offset) : undefined);
        const anchor = read(selection?.anchorNode ?? null, selection?.anchorOffset ?? 0);
        const focus = read(selection?.focusNode ?? null, selection?.focusOffset ?? 0);
        const [from, to] = [anchor ?? 0, focus ?? anchor ?? 0];
        return { anchor: text_index(from), focus: text_index(to) };
    };
    const edge_at_ = (index: number) => current().rich.edge_at_(raw_of(index));
    const box: RichBox & { exec: Exec } = {
        get value() {
            return current().text;
        },
        get selectionStart() {
            const { anchor, focus } = ends();
            return Math.min(anchor, focus);
        },
        get selectionEnd() {
            const { anchor, focus } = ends();
            return Math.max(anchor, focus);
        },
        get selectionDirection() {
            const { anchor, focus } = ends();
            return focus < anchor ? "backward" : "forward";
        },
        maxLength: -1,
        readOnly: false,
        localName: "div",
        get stale_() {
            return stale;
        },
        host_: host,
        edge_at_,
        setSelectionRange: (start, end, direction) => {
            focus_editor();
            const first = edge_at_(start);
            const last = edge_at_(end);
            // A range that cannot be placed leaves the selection where it was, so the edit after it must not run.
            stale = !first || !last;
            if (!first || !last) return;
            const [from, to] = direction === "backward" ? [last, first] : [first, last];
            win.getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
        },
        // Undo and redo are the editor's own commands, called directly: the key the rich box presses first does nothing in this editor, and `beginTransaction` breaks redo.
        exec: (command, text) => {
            focus_editor();
            return command === "undo" || command === "redo" ? win.document.execCommand(command) : run_command(win, host, box, command, text);
        },
    };
    return box;
}
