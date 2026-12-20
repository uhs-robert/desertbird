// The message body for the field vim host: the box (the vendored rich box over the body editor's document, with the editor focused before any command, and the editor's own undo and redo) and the hooks that keep links, images, formatting and list items in a register.

import { create_rich_box } from "../../vendor/desertfox/vim_rich/box.ts";
import type { RichBox } from "../../vendor/desertfox/vim_rich/box.ts";
import { run_command } from "../../vendor/desertfox/vim_rich/box.ts";
import type { RichWindow } from "../../vendor/desertfox/vim_rich/text.ts";
import type { PayloadHooks } from "../../vendor/desertfox/vim_session/payload.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import type { Exec } from "../../vendor/desertfox/vim_session/direct_adapter.ts";

declare const Cc: Record<string, { createInstance(iface: unknown): unknown }>;
declare const Ci: Record<string, unknown>;
declare const Cu: { createHTMLCopyEncoder(): CopyEncoder };

interface Transferable {
    init(context: null): void;
    addDataFlavor(flavor: string): void;
    setTransferData(flavor: string, data: unknown): void;
}

/** What the editor's own copy fills the clipboard with: the markup of a range, the elements around it and the depth of its ends in them. */
interface CopyEncoder {
    init(document: Document, type: string, flags: number): void;
    setRange(range: Range): void;
    encodeToStringWithContext(context: { value?: string }, info: { value?: string }): string;
}

interface BodyEditor {
    readonly flags: number;
    pasteTransferable(held: Transferable): void;
}

/** The box of a body. `editor_` is the HTML editor, or undefined in a plain-text compose window, whose editor would take pasted elements although the message cannot hold them. */
type BodyBox = RichBox & { exec: Exec; readonly editor_: BodyEditor | undefined };

const PLAIN_TEXT_EDITOR = 1;

/** The box over the body `host` of the editor window `win`. `focus_editor` gives the editor the focus: the editing commands run on the focused editor only. The text is read again after any mutation, so a text read right after an edit is the editor's own result. */
export function create_body_box(win: RichWindow, host: HTMLElement, focus_editor: () => void): BodyBox {
    const rich = create_rich_box(win, host);
    // `setBaseAndExtent` never scrolls, so a motion would leave the caret out of view. The ranges of one key are set one after the other, so the scroll waits for the end of the key (a resolved promise: system modules have no `queueMicrotask`) and happens once, and only when the moving end of the selection is outside the view.
    let scroll_due = false;
    const follow_caret = () => {
        scroll_due = false;
        const selection = win.getSelection();
        const node = selection?.focusNode;
        if (!selection || !node) return;
        const at = selection.focusOffset;
        const size = node.nodeType === 3 ? (node as Text).length : node.childNodes.length;
        const range = win.document.createRange();
        range.setStart(node, size > at ? at : Math.max(at - 1, 0));
        range.setEnd(node, size > at ? at + 1 : at);
        const { top, bottom, height } = range.getBoundingClientRect();
        if (!height) return;
        if (top < 0) win.scrollBy(0, top);
        else if (bottom > win.innerHeight) win.scrollBy(0, bottom - win.innerHeight);
    };
    const { editor } = (win as unknown as { docShell: { editor: BodyEditor } }).docShell;
    // The rich box's getters stay live through the prototype: nothing is copied, so each read is current.
    const box: BodyBox = Object.assign(Object.create(rich) as RichBox, {
        editor_: editor.flags & PLAIN_TEXT_EDITOR ? undefined : editor,
        setSelectionRange: (start: number, end: number, direction?: string) => {
            focus_editor();
            rich.setSelectionRange(start, end, direction);
            if (!scroll_due) void ignore_refusal(Promise.resolve().then(follow_caret));
            scroll_due = true;
        },
        // Undo and redo are the editor's own commands, called directly: the key the rich box presses first does nothing in this editor, and `beginTransaction` breaks redo.
        exec: ((command, text) => {
            focus_editor();
            return command === "undo" || command === "redo" ? win.document.execCommand(command) : run_command(win, host, box, command, text);
        }) as Exec,
    });
    return box;
}

/** One row of a register with more than text. It holds no object of its window, which can close before the put. */
interface Row {
    text_: string;
    /** The command that makes the list the row was an item of. */
    list_: string | undefined;
    /** The copy of the row, for a row with more than plain text in it. */
    held_?: Transferable;
    /** How many links and images the copy holds, so a paste that lost one is noticed. */
    marks_: number;
}

// `nsIDocumentEncoder.SkipInvisibleContent`, which an ordinary copy sets too: without it the copy takes scripts and hidden text along.
const SKIP_INVISIBLE_CONTENT = 1 << 19;
const MAX_HELD_CHARS = 1 << 20;
// Each row of a put reads the whole text again, so the time grows with the square of the rows: about one second for 100.
const MAX_ROWS = 100;
const QUOTE = "blockquote[type=cite],[_moz_quote]";
const LINK = "a[href]";
const STYLED = ":not(br,span:not([style]))";
const TEXT_ONLY = { notice: "Only the text was kept" };

const element_of = (node: Node): Element => (node.nodeType === 3 ? node.parentElement! : (node as Element));

function must<Answer>(answer: Answer): NonNullable<Answer> {
    if (!answer) throw new Error("the editor did not take the payload");
    return answer;
}

function range_in(box: BodyBox, start: number, text: string): Range {
    const range = box.host_.ownerDocument.createRange();
    const from = must(box.edge_at_(start));
    const to = must(box.edge_at_(start + text.length));
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    return range;
}

const marks_in = (range: Range): number => range.cloneContents().querySelectorAll(`${LINK},img`).length + (element_of(range.commonAncestorContainer).closest(LINK) ? 1 : 0);

// The copy of a range as an ordinary copy would put it on the clipboard, from the encoder behind that copy. The clipboard itself is not used: it can hold formats that cannot be put back or even seen. The markup goes into the held object as it is and nowhere else, so only the editor's paste ever reads it.
function copy_of(range: Range): { held_: Transferable; size_: number } {
    const encoder = Cu.createHTMLCopyEncoder();
    encoder.init(range.startContainer.ownerDocument!, "text/html", SKIP_INVISIBLE_CONTENT);
    encoder.setRange(range);
    const context: { value?: string } = {};
    const info: { value?: string } = {};
    const markup = encoder.encodeToStringWithContext(context, info);
    const held_ = Cc["@mozilla.org/widget/transferable;1"]!.createInstance(Ci["nsITransferable"]) as Transferable;
    held_.init(null);
    for (const [flavor, data] of [
        ["text/html", markup],
        ["text/_moz_htmlcontext", context.value],
        ["text/_moz_htmlinfo", info.value],
    ] as const) {
        held_.addDataFlavor(flavor);
        held_.setTransferData(flavor, Object.assign(Cc["@mozilla.org/supports-string;1"]!.createInstance(Ci["nsISupportsString"]) as object, { data }));
    }
    return { held_, size_: markup.length };
}

/** The hooks of the vendored `payload_port`: a yank or delete keeps the rows of a range that has more than text, and a put brings them back through the editor's own paste. A capture that throws leaves the register its text, and the user is told. */
export const body_payloads: Required<PayloadHooks> = {
    capture(text_box, { start, end, linewise }, appends_to) {
        const box = text_box as unknown as BodyBox;
        if (!box.editor_) return undefined;
        const rich: [Row, Range][] = [];
        let is_rich = !!appends_to?.payload;
        let is_signature = false;
        let at = start;
        const rows = box.value.slice(start, end).split("\n").map((text_): Row => {
            const row: Row = { text_, list_: undefined, marks_: 0 };
            const block = box.edge_at_(at)?.block;
            const list = linewise && block?.closest("li")?.parentElement;
            if (list) (row.list_ = list.localName === "ol" ? "insertOrderedList" : "insertUnorderedList"), (is_rich = true);
            if (text_) {
                const range = range_in(box, at, text_);
                let up = element_of(range.commonAncestorContainer);
                while (up !== block && !up.matches(STYLED)) up = up.parentElement!;
                if (up !== block || range.cloneContents().querySelector(STYLED)) {
                    // The signature and the line above a quote belong to their place, so they go as text.
                    if (up.closest(".moz-signature,.moz-cite-prefix")) is_signature = true;
                    else (row.marks_ = marks_in(range)), rich.push([row, range]);
                }
            }
            at += text_.length + 1;
            return row;
        });
        is_rich ||= !!rich.length;
        const notice = is_signature || (appends_to && is_rich) ? TEXT_ONLY : undefined;
        if (!is_rich || appends_to) return notice;
        let size = 0;
        for (const [row, range] of rich) {
            const { held_, size_ } = copy_of(range);
            row.held_ = held_;
            if ((size += size_) > MAX_HELD_CHARS) return TEXT_ONLY;
        }
        return { payload: rows, ...notice };
    },
    // A false answer is silent, for a box that cannot hold more than text. A throw tells the user that only the text was kept.
    put(text_box, { register, count_, edit_: { start, end, insert }, lead_, tail_ }, step) {
        const box = text_box as unknown as BodyBox;
        const editor = box.editor_;
        if (!editor) return false;
        const rows = register.payload as Row[];
        const host = box.host_;
        const run = (edit: () => boolean) => must(step(edit));
        const command = (name: string) => run(() => host.ownerDocument.execCommand(name));
        const closest = (index: number, selector: string) => element_of(must(box.edge_at_(index)).node).closest(selector);
        const quote = closest(start, QUOTE);
        const place_caret = (at: number) => box.setSelectionRange(at, at);
        // Enter takes the caret out of a quote, and a line break leaves it there. Elsewhere the box's own insert guards an empty list item, which Enter would take out of its list, and it leaves the caret above the break there.
        const break_line = () => {
            const at = box.selectionStart;
            if (quote) command("insertLineBreak");
            else run(() => box.exec("insertText", "\n"));
            place_caret(at + 1);
        };

        const was = box.value.slice(start, end);
        const copies = rows.length * count_;
        must(copies <= MAX_ROWS);
        if (was && (copies > 1 || !rows[0]!.held_ || lead_ || was.includes("\n"))) {
            // The old text would show again halfway, where `u` stops.
            must(!insert.startsWith(was));
            // The rows after the first go before its text does: the editor leaves no block behind where whole blocks go in one delete.
            const row_end = start + `${was}\n`.indexOf("\n");
            for (const [from, to] of [[row_end, end], [start, row_end]] as const) {
                if (from === to) continue;
                box.setSelectionRange(from, to);
                run(() => box.exec("delete"));
            }
        }
        // The row below goes down first, so every copy lands on a row of its own in front of it.
        if (tail_) {
            break_line();
            place_caret(start);
        }
        if (lead_) break_line();
        const first = box.selectionStart;
        let made_list: string | undefined;
        for (let nth = 0; nth < copies; nth++) {
            const { text_, list_, held_, marks_ } = rows[nth % rows.length]!;
            if (nth && (register.linewise || nth % rows.length)) break_line();
            if (!text_) continue;
            const at = box.selectionStart;
            // A list is made before its text goes in: the undo walk stops at a last step that changed no text. Enter in the empty item leaves the list.
            if (list_ ? !quote && !closest(at, "li") : made_list) command((made_list = list_) ?? "insertParagraph");
            run(() => {
                if (!held_) return box.exec("insertText", text_);
                const seen = new (host.ownerDocument.defaultView as RichWindow).MutationObserver(() => {});
                seen.observe(host, { subtree: true, childList: true, characterData: true });
                try {
                    editor.pasteTransferable(held_);
                } catch (error) {
                    console.warn("desertbird: vim paste", error);
                }
                // The paste answers nothing and can fail halfway, so its effect is the answer.
                return seen.takeRecords().length > 0;
            });
            // The paste drops what is not safe, such as a script link. Over the same text it stands as it is: a failure there would leave it for Ctrl+R to bring back.
            if (marks_ && was !== insert) must(marks_in(range_in(box, at, text_)) >= marks_);
        }
        for (const index of [first, box.selectionStart]) must(closest(index, QUOTE) === quote);
        // The session takes the caret from the box where the editor landed the text its own way.
        if (register.linewise) place_caret(first);
        return true;
    },
};
