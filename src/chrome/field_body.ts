// The message body for the field vim host: the box (the vendored rich box over the body editor's document, with the editor focused before any command, and the editor's own undo and redo) and the hooks that keep links, images, formatting and list items in a register.

import { create_rich_box } from "../../vendor/desertfox/vim_rich/box.ts";
import type { RichBox } from "../../vendor/desertfox/vim_rich/box.ts";
import { CLIPBOARD_REGISTER } from "../../vendor/desertfox/register_names.ts";
import { run_command } from "../../vendor/desertfox/vim_rich/box.ts";
import type { RichWindow } from "../../vendor/desertfox/vim_rich/text.ts";
import type { PayloadHooks } from "../../vendor/desertfox/vim_session/payload.ts";
import type { BoxOf } from "../../vendor/desertfox/vim_edit/index.ts";
import type { Exec } from "../../vendor/desertfox/vim_session/direct_adapter.ts";
import { HTML_FLAVORS, create_transferable, hold_text } from "./field_clipboard.ts";
import type { Payload, Row, Transferable } from "./field_clipboard.ts";

declare const Cu: { createHTMLCopyEncoder(): CopyEncoder };

/** What the editor's own copy fills the clipboard with: the markup of a range, the elements around it and the depth of its ends in them. */
interface CopyEncoder {
    init(document: Document, type: string, flags: number): void;
    setRange(range: Range): void;
    encodeToStringWithContext(context: { value?: string }, info: { value?: string }): string;
}

export interface BodyEditor {
    readonly flags: number;
    getModificationCount(): number;
    pasteTransferable(held: Transferable): void;
    readonly selectionController: Record<"lineMove" | "intraLineMove" | "pageMove", (forward: boolean, extend: boolean) => void>;
}

export interface BodyShell {
    readonly editor: BodyEditor;
    /** False refuses every image load of the document, background pictures included, whatever the mail's own rules say. */
    allowImages: boolean;
}

/** The box of a body. `editor_` is the HTML editor, or undefined in a plain-text compose window, whose editor would take pasted elements although the message cannot hold them. `shell_` is the docShell of the body. `range_` is the one range of the box, moved to each place that is looked at: the editor updates every live range for every node it removes, so a range for each of thousands of rows makes their delete take seconds. `element_` is the editor element of the compose window. */
export type BodyBox = RichBox & { exec: Exec; readonly break_line_: (within_paragraph: boolean) => boolean; readonly move_by_layout_: (token: string) => boolean; readonly editor_: BodyEditor | undefined; readonly shell_: BodyShell; readonly range_: Range; readonly element_: Element };

/** Where each character of a body box is drawn, for the motions over screen rows. None for the box of a header field, which never wraps. */
export function row_boxes_of(box: object): BoxOf | undefined {
    if (!("range_" in box)) return undefined;
    const { edge_at_, range_, host_ } = box as BodyBox;
    // `scrollLeft` is not taken off: in a quirks-mode document, which a compose body is, the body reports the scroll of the window there, and its rectangle has moved by that already.
    const origin = host_.getBoundingClientRect().left;
    return (from, to) => {
        const first = edge_at_(from);
        const last = edge_at_(to);
        if (!first || !last) return undefined;
        range_.setStart(first.node, first.offset);
        range_.setEnd(last.node, last.offset);
        const drawn = Array.from(range_.getClientRects()).find((rect) => rect.width > 0 && rect.height > 0);
        return drawn && { left: drawn.left - origin, top: drawn.top, bottom: drawn.bottom };
    };
}

// The caret keys whose way depends on where the text wraps, which the flat text of the box does not know.
const LAYOUT_MOVES: Record<string, ["lineMove" | "intraLineMove" | "pageMove", forward: boolean]> = { ArrowUp: ["lineMove", false], ArrowDown: ["lineMove", true], Home: ["intraLineMove", false], End: ["intraLineMove", true], PageUp: ["pageMove", false], PageDown: ["pageMove", true] };

/** The box over the body `host` of the editor window `win`, which sits in `element_` of the compose window. `focus_editor` gives the editor the focus: the editing commands run on the focused editor only. The text is read again after any mutation, so a text read right after an edit is the editor's own result. */
export function create_body_box(win: RichWindow, host: HTMLElement, element_: Element, focus_editor: () => void): BodyBox {
    const rich = create_rich_box(win, host);
    const range = win.document.createRange();
    const PLAIN_TEXT_EDITOR = 1;
    const shell_ = (win as unknown as { docShell: BodyShell }).docShell;
    const { editor } = shell_;
    // The rich box's getters stay live through the prototype: nothing is copied, so each read is current.
    const box: BodyBox = Object.assign(Object.create(rich) as RichBox, {
        editor_: editor.flags & PLAIN_TEXT_EDITOR ? undefined : editor,
        shell_,
        range_: range,
        element_,
        setSelectionRange: (start: number, end: number, direction?: string) => {
            focus_editor();
            rich.setSelectionRange(start, end, direction);
        },
        // Undo and redo are the editor's own commands, called directly: the key the rich box presses first does nothing in this editor, and `beginTransaction` breaks redo.
        exec: ((command, text) => {
            focus_editor();
            if (command === "undo") return undo();
            return command === "redo" ? win.document.execCommand(command) : run_command(win, host, box, command, text);
        }) as Exec,
        // What a typed Enter and Shift+Enter do in the body, each as one undo step (measured, `docs/thunderbird-behavior.md`, "Enter in the body").
        break_line_: (within_paragraph: boolean) => {
            focus_editor();
            return win.document.execCommand(within_paragraph ? "insertLineBreak" : "insertParagraph");
        },
        move_by_layout_: (token: string) => {
            const [, shift, key] = /^<(S-)?(\w+)>$/.exec(token) ?? [];
            const move = key && LAYOUT_MOVES[key];
            if (!move) return false;
            focus_editor();
            editor.selectionController[move[0]](move[1], !!shift);
            return true;
        },
    });
    // With the spell checker on, the editor can break off its undo of a new row: the rows are one again, but the step stays, no input event comes and no selection is left (DesertFox #1679).
    // A copy of the detection in `walk_history` of the vendored box, which sends a key press first, and a macro run must not dispatch one. DesertFox does not export its own, so this one stays; compare the two at each pin move.
    function undo(): boolean {
        box.undo_broke_off_ = true;
        const watcher = new win.MutationObserver(() => {});
        watcher.observe(host, { subtree: true, childList: true, characterData: true });
        const took = win.document.execCommand("undo");
        if (!watcher.takeRecords().length || win.getSelection()?.rangeCount) box.undo_broke_off_ = false;
        watcher.disconnect();
        return took && !box.undo_broke_off_;
    }
    // Every undo but a broken-off one says so in an input event. `count_edit_` would clear the mark too, but it also raises the `turn_` of the body in every other compose window, and an undo or redo under way there stops when that changes. Those bodies share no undo history with this one.
    host.addEventListener("input", () => (box.undo_broke_off_ = false), true);
    return box;
}

// `nsIDocumentEncoder.SkipInvisibleContent`, which an ordinary copy sets too: without it the copy takes scripts and hidden text along.
const SKIP_INVISIBLE_CONTENT = 1 << 19;
const MAX_HELD_CHARS = 1 << 20;
const QUOTE = "blockquote[type=cite],[_moz_quote]";
const STYLED = ":not(br,span:not([style]))";
// No blank, so the editor never collapses it.
const GUARD = "\u2060";
export const TEXT_ONLY = { notice: "Only the text was kept" };
const LEFT_OUT = { notice: "An embedded item was left out" };

const element_of = (node: Node): Element => (node.nodeType === 3 ? node.parentElement! : (node as Element));

function must<Answer>(answer: Answer): NonNullable<Answer> {
    if (!answer) throw new Error("the editor did not take the payload");
    return answer;
}

const block_at = (box: BodyBox, index: number): Element | undefined => box.edge_at_(index)?.block;

// Sets the range of the box to the text of a row, or of a part of one, from index `start`. Answers the elements in it, and those around its start up to the block. A clone of the range has them too, but Gecko loads the images of a clone, and one that the window blocks tells its sender that the mail was read.
function elements_in_row(box: BodyBox, start: number, text: string): Element[] {
    const range = box.range_;
    const from = box.edge_at_(start)!;
    const to = box.edge_at_(start + text.length)!;
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    const block = from.block!;
    const found: Element[] = [];
    for (let up = element_of(from.node); up !== block; up = up.parentElement!) found.push(up);
    const SHOW_ELEMENT = 1;
    const walker = block.ownerDocument.createTreeWalker(block, SHOW_ELEMENT);
    let node: Node | null = (walker.currentNode = from.node.childNodes[from.offset] ?? from.node);
    // `place` is -1 for a node that starts before the range, 0 in it and 1 after it.
    for (let place: number; node && (place = range.comparePoint(node, 0)) < 1; node = walker.nextNode()) if (!place && node.nodeType === 1) found.push(node as Element);
    return found;
}

const marks_in = (elements: Element[]): number => elements.filter((element) => element.matches("a[href],img")).length;

// A picture that the text of the body does not show. A style attribute keeps the text its author wrote, so the name of the function can have capitals or an escape in it (`\75rl(`), and `image-set()` takes a bare string.
const BACKGROUNDS = "[background],[style*='url(' i],[style*='image-set(' i],[style*='\\\\']";

// True for an image that was never loaded, because the window blocks it, and for any background picture, video or sound, which do not tell. A paste lets the window load what it brings, and that would tell the sender that the mail was read.
const is_blocked = (element: Element): boolean => element.matches(`video,audio,${BACKGROUNDS}`) || (element as { getRequest?: (type: number) => unknown } & Element).getRequest?.(0) === null;

// The copy of a range as an ordinary copy would put it on the clipboard, and its length. The copy comes from the encoder behind that copy. A plain yank never uses the clipboard itself: it can hold formats that cannot be put back or even seen. The markup goes into the held object as it is and nowhere else, so only the editor's paste ever reads it.
function copy_of(range: Range): [held: Transferable, length: number] {
    const encoder = Cu.createHTMLCopyEncoder();
    encoder.init(range.startContainer.ownerDocument!, "text/html", SKIP_INVISIBLE_CONTENT);
    encoder.setRange(range);
    const context: { value?: string } = {};
    const info: { value?: string } = {};
    const markup = encoder.encodeToStringWithContext(context, info);
    const held = create_transferable();
    [markup, context.value, info.value].forEach((data, nth) => hold_text(held, HTML_FLAVORS[nth]!, data));
    return [held, markup.length];
}

// True when the focused box takes formatting: the body of an HTML compose window.
export const takes_markup = (box: unknown): boolean => !!(box as BodyBox | undefined)?.editor_;

// Runs a put of another program's copy with no image load in the body. `allowRemoteContent` cannot do that: in a reply, Thunderbird lets in what the original mail or its sender may load, whatever the window says. The window's paste handler turns it on, so the put gives its old value back too. Both come back after the microtasks of the put, in which Gecko starts an image.
function without_images<Answer>({ shell_, element_ }: BodyBox, put: () => Answer): Answer {
    const compose = (element_.ownerDocument.defaultView as unknown as { gMsgCompose: { allowRemoteContent: boolean } }).gMsgCompose;
    const { allowRemoteContent } = compose;
    const { allowImages } = shell_;
    shell_.allowImages = false;
    try {
        return put();
    } finally {
        void Promise.resolve().then(() => {
            compose.allowRemoteContent = allowRemoteContent;
            shell_.allowImages = allowImages;
        });
    }
}

const hooks: Required<PayloadHooks> = {
    capture(text_box, { start, end, linewise, register }, appends_to, to) {
        const box = text_box as unknown as BodyBox;
        if (!box.editor_) return undefined;
        const rows_: Row[] = [];
        let is_rich = !!appends_to?.payload;
        let notice: { notice: string } | undefined;
        let size = 0;
        let at = start;
        for (const text_ of box.value.slice(start, end).split("\n")) {
            const row: Row = { text_ };
            rows_.push(row);
            const list = linewise && block_at(box, at)?.closest("li")?.parentElement;
            if (list) (row.list_ = list.localName === "ol" ? "insertOrderedList" : "insertUnorderedList"), (is_rich = true);
            if (text_) {
                const elements = elements_in_row(box, at, text_);
                if (elements.some((element) => element.matches(STYLED))) {
                    // The signature and the line above a quote belong to their place, so they go as text.
                    if (element_of(box.range_.commonAncestorContainer).closest(".moz-signature,.moz-cite-prefix")) notice = TEXT_ONLY;
                    else {
                        is_rich = true;
                        if (elements.some(is_blocked)) {
                            row.text_ = box.writable_(text_);
                            notice = LEFT_OUT;
                        } else {
                            if (!appends_to) {
                                const [held, length] = copy_of(box.range_);
                                row.held_ = held;
                                if ((size += length) > MAX_HELD_CHARS) return TEXT_ONLY;
                            }
                            row.marks_ = marks_in(elements);
                        }
                    }
                }
            }
            at += text_.length + 1;
        }
        // The put has to come to the text of its register, so the placeholder of an image that was left out goes from there too.
        register.text = rows_.map(({ text_ }) => text_).join("\n");
        if (!is_rich) return notice;
        if (appends_to) return TEXT_ONLY;
        const payload: Payload = { rows_ };
        // A row kept as text has something in it that must not leave with the markup of the range.
        if (!notice && to.includes(CLIPBOARD_REGISTER)) {
            const [from, until] = [box.edge_at_(start)!, box.edge_at_(end)!];
            box.range_.setStart(from.node, from.offset);
            box.range_.setEnd(until.node, until.offset);
            // The copy can hold the blocks of the rows and what is around them, which the look at each row leaves out.
            if ([...box.host_.querySelectorAll(BACKGROUNDS)].some((element) => box.range_.intersectsNode(element))) notice = LEFT_OUT;
            else payload.whole_ = copy_of(box.range_)[0];
        }
        return { payload, ...notice };
    },
    // A false answer is silent, for a box that cannot hold more than text. A throw tells the user that only the text was kept.
    put(text_box, { register, count_, edit_: { start, end, insert }, lead_, tail_ }, step) {
        const box = text_box as unknown as BodyBox;
        const editor = box.editor_;
        if (!editor) return false;
        const { rows_: rows, foreign_ } = register.payload as Payload;
        const { ownerDocument } = box.host_;
        const run = (edit: () => boolean) => must(step(edit));
        const command = (name: string) => run(() => ownerDocument.execCommand(name));
        const closest = (index: number, selector: string) => element_of(box.edge_at_(index)!.node).closest(selector);
        const quote = closest(start, QUOTE);
        const place_caret = (at: number) => box.setSelectionRange(at, at);
        const type = (text: string) => run(() => box.exec("insertText", text));
        const erase = (from: number, to: number) => {
            if (from === to) return;
            box.setSelectionRange(from, to);
            run(() => box.exec("delete"));
        };
        // Enter takes the caret out of a quote, and a line break leaves it there. Elsewhere the box's own insert guards an empty list item, which Enter would take out of its list, and it leaves the caret above the break there.
        // `is_above` is for a break at the start of a row, which goes above it.
        const break_line = (is_above?: boolean) => {
            const at = box.selectionStart;
            if (quote) {
                // A break at the edge of a link lands in it, and the row with it. A link that goes on past the break keeps the row.
                const link = closest(at, "a[href]");
                if (link && !link.contains(box.edge_at_(is_above ? at - 1 : at + 1)?.node as Node)) {
                    const caret = ownerDocument.getSelection()!.getRangeAt(0);
                    if (is_above) caret.setEndBefore(link);
                    else caret.setStartAfter(link);
                }
                command("insertLineBreak");
            } else type("\n");
            place_caret(at + 1);
        };

        const was = box.value.slice(start, end);
        const backgrounds = () => box.host_.querySelectorAll(BACKGROUNDS).length;
        const backgrounds_before = backgrounds();
        const copies = rows.length * count_;
        // Each row of a put reads the whole text again, so the time grows with the square of the rows: about one second for 100.
        const MAX_ROWS = 100;
        must(copies <= MAX_ROWS);
        if (was && (copies > 1 || !rows[0]!.held_ || lead_ || was.includes("\n"))) {
            // The old text would show again halfway, where `u` stops.
            must(!insert.startsWith(was));
            // The rows after the first go before its text does: the editor leaves no block behind where whole blocks go in one delete.
            const row_end = start + `${was}\n`.indexOf("\n");
            erase(row_end, end);
            erase(start, row_end);
        }
        // The row below goes down first, so every copy lands on a row of its own in front of it. That holds for an item with a list inside it too: Enter at its end would tear that list off, and the start of the first inner item is the same place in the text.
        const is_above_inner_list = lead_ && !tail_ && !quote && block_at(box, start + 1)?.parentElement?.closest("li") === block_at(box, start);
        if (tail_ || is_above_inner_list) {
            const at = start + (tail_ ? 0 : 1);
            place_caret(at);
            break_line(true);
            place_caret(at);
        }
        if (lead_ && !is_above_inner_list) break_line();
        const first = box.selectionStart;
        let last_list: string | undefined;
        let is_styled = false;
        for (let nth = 0; nth < copies; nth++) {
            const { text_, list_, held_, marks_ } = rows[nth % rows.length]!;
            if (nth && (register.linewise || nth % rows.length)) break_line();
            const at = box.selectionStart;
            const in_list = closest(at, "li");
            const changes_list = !quote && (list_ ? !in_list : last_list && in_list);
            // A list is made before its text goes in: the undo walk stops at a last step that changed no text. Enter in the empty item leaves the list.
            if (changes_list) command(list_ ?? "insertParagraph");
            last_list = list_;
            if (!held_) {
                if (text_) {
                    // Enter carries the bold of a copy above into a plain row.
                    if (is_styled) command("removeFormat");
                    is_styled = false;
                    type(text_);
                } else if (changes_list) {
                    // So that step needs a character to add and take out again.
                    type(GUARD);
                    erase(at, at + 1);
                }
                continue;
            }
            is_styled = true;
            const below = box.value.slice(box.selectionEnd!);
            run(() => {
                // The paste answers nothing and can fail halfway, so the editor's count of its changes is the answer.
                const changes = editor.getModificationCount();
                try {
                    editor.pasteTransferable(held_);
                } catch (error) {
                    console.warn("desertbird: vim paste", error);
                }
                return editor.getModificationCount() !== changes;
            });
            // Blocks pasted into the empty row of the put leave that row below them.
            const pasted_to = box.selectionStart;
            if (foreign_ && register.linewise && box.value.slice(pasted_to) === `\n${below}`) erase(pasted_to, pasted_to + 1);
            // The paste drops what is not safe, such as a script link. Over the same text it stands as it is: a failure there would leave it for Ctrl+R to bring back.
            if (marks_ && was !== insert) must(marks_in(elements_in_row(box, at, text_)) >= marks_);
        }
        must(!foreign_ || backgrounds() === backgrounds_before);
        must([first, box.selectionStart].every((index) => closest(index, QUOTE) === quote));
        // The session takes the caret from the box where the editor landed the text its own way.
        if (register.linewise) place_caret(first);
        return true;
    },
};

/** The hooks of the vendored `payload_port`: a yank or delete keeps the rows of a range that has more than text, and a put brings them back through the editor's own paste. A capture that throws leaves the register its text, and the user is told. */
export const body_payloads: Required<PayloadHooks> = {
    ...hooks,
    put: (box, put, step) => {
        const run = () => hooks.put(box, put, step);
        return (put.register.payload as Payload).foreign_ ? without_images(box as unknown as BodyBox, run) : run();
    },
};
