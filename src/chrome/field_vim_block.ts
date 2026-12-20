// Visual block mode of the vim module: the block operations of the vendored engine and the drawing of a block in the message body. Shipped as `experiment/fieldvim_block.sys.mjs`, which `field_vim.ts` loads on the first block key or the first put of a block register.
// The drawing is a CSS highlight over ranges, so nothing is written into the body: a node or a style there would go out with the mail.

import { BLOCK_OPS } from "../../vendor/desertfox/vim_edit/block.ts";
import { draw_block } from "../../vendor/desertfox/vim_edit/block_draw.ts";
import type { BlockRows } from "../../vendor/desertfox/vim_edit/block_draw.ts";
import { read_register } from "../../vendor/desertfox/vim_edit/registers.ts";
import type { BlockOps } from "../../vendor/desertfox/vim_edit/visual.ts";
import type { BodyBox } from "./field_body.ts";
import type { FieldBox } from "./field_boxes.ts";

export interface FieldBlock extends BlockOps {
    /** Lands the insert of `text` over the selection of the body when it is the put of a block that adds rows, and answers as the editing command does. Undefined for every other edit, which the caller lands. */
    land_put(field: FieldBox, text: string | undefined): boolean | undefined;
}

type Part = [from: number, to: number];
type BodyWindow = Window & typeof globalThis & { windowUtils: { USER_SHEET: number; loadSheetUsingURIString(uri: string, type: number): void } };

const HIGHLIGHT = "desertbird-block";
// The colors of the native selection, which draws the row of the caret.
const SHEET = `data:text/css,${encodeURIComponent(`::highlight(${HIGHLIGHT}){background-color:Highlight;color:HighlightText}`)}`;
const styled = new WeakSet<Document>();

const rows_in = (text: string): number => text.split("\n").length;

function create_painter() {
    let shown: { win: BodyWindow; box: BodyBox; text: string; parts: Part[]; hidden: boolean; stop(): void } | undefined;

    // Safe to call for a window that has closed, whose objects throw.
    const clear = (): void => {
        const ended = shown;
        shown = undefined;
        try {
            ended?.stop();
        } catch {
            // The drawing went with its document.
        }
    };

    // Only the rows near the view get a range, through one live range that is moved: the editor updates each live range for every node it removes, so a range for each row of a long block makes the next large delete many times slower. A `StaticRange` is not updated.
    const draw_rows_in_view = (): void => {
        const { win, box, parts } = shown!;
        const place = ([from, to]: Part): Range => {
            const [start, end] = [box.edge_at_(from)!, box.edge_at_(to)!];
            box.range_.setStart(start.node, start.offset);
            box.range_.setEnd(end.node, end.offset);
            return box.range_;
        };
        // One screen more on either side, so a picture that loads above brings no bare row into view.
        const margin = win.innerHeight;
        let low = 0;
        let high = parts.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (place(parts[middle]!).getBoundingClientRect().bottom < -margin) low = middle + 1;
            else high = middle;
        }
        const ranges: StaticRange[] = [];
        for (const part of parts.slice(low)) {
            const range = place(part);
            if (range.getBoundingClientRect().top > win.innerHeight + margin) break;
            const { startContainer, startOffset, endContainer, endOffset } = range;
            ranges.push(new win.StaticRange({ startContainer, startOffset, endContainer, endOffset }));
        }
        win.CSS.highlights.set(HIGHLIGHT, new win.Highlight(...ranges));
    };

    // The session says nothing of what happens without a vim key. A scroll brings other rows into view, also the scroll that follows the caret after the key was drawn. A focus elsewhere hides the block, and its return shows it again, since the session is still in block mode. A change of the markup alone (a bold) replaces the nodes the ranges stand in, so the block is drawn again. A changed text hides the block, and the next key ends the mode.
    function watch(win: BodyWindow, box: BodyBox): () => void {
        const hide = () => void win.CSS.highlights.delete(HIGHLIGHT);
        const refresh = () => (shown!.hidden || box.value !== shown!.text ? hide() : draw_rows_in_view());
        const follow_focus = ({ type }: Event) => {
            shown!.hidden = type === "blur";
            refresh();
        };
        const listeners = { scroll: refresh, resize: refresh, focus: follow_focus, blur: follow_focus };
        for (const [type, listener] of Object.entries(listeners)) win.addEventListener(type, listener as EventListener, true);
        const observer = new win.MutationObserver(refresh);
        observer.observe(box.host_, { subtree: true, childList: true, characterData: true });
        return () => {
            observer.disconnect();
            for (const [type, listener] of Object.entries(listeners)) win.removeEventListener(type, listener as EventListener, true);
            hide();
        };
    }

    function paint(box: BodyBox, { first_row, caret_row, parts }: BlockRows): void {
        const others = parts.filter((part, nth): part is Part => !!part && part[0] < part[1] && first_row + nth !== caret_row);
        // The fields of one line have no `host_`.
        if (!others.length || !box.host_) return clear();
        try {
            const { ownerDocument } = box.host_;
            const win = ownerDocument.defaultView as BodyWindow;
            if (!styled.has(ownerDocument)) win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.USER_SHEET);
            styled.add(ownerDocument);
            if (shown?.box !== box) {
                clear();
                shown = { win, box, text: "", parts: others, hidden: false, stop: watch(win, box) };
            }
            Object.assign(shown, { text: box.value, parts: others, hidden: false });
            draw_rows_in_view();
        } catch (error) {
            // The block works without its drawing, and the row of the caret still shows.
            console.warn("desertbird: vim block", error);
            clear();
        }
    }
    return { paint, clear };
}

/** The block operations of one compose window, whose focused field `focused` answers. `visual_caret` is where the caret of a visual mode stood before the key, which the selection of the box does not tell. In the body of an HTML window a put that adds rows is refused: the editor would type every row of the put again, and their links and images would be lost. */
export function create_field_block(focused: () => FieldBox | undefined, visual_caret: () => number): FieldBlock {
    const { paint, clear } = create_painter();
    // The put at hand, when it adds rows to the body. Nothing else may find it: a later edit can insert the same text.
    let put_with_new_rows: { insert: string; caret: number } | undefined;
    // The engine has no refusal with a reason, and one without would lose the register that a visual `p` fills. So the edit goes on, and `land_put` refuses it.
    const check_rows = <Put extends ReturnType<BlockOps["put_"]>>(text: string, caret: number, put: Put): Put => {
        const { edit } = put;
        const { box, body } = focused() ?? {};
        // A read-only body never asks for the landing.
        const adds_rows = body && !box!.readOnly && edit && rows_in(edit.insert) > rows_in(text.slice(edit.start, edit.end));
        put_with_new_rows = adds_rows ? { insert: edit.insert, caret } : undefined;
        return put;
    };
    return {
        ...BLOCK_OPS,
        put_: (text, caret, register, count, before, removed) => check_rows(text, removed ? visual_caret() : caret, BLOCK_OPS.put_(text, caret, register, count, before, removed)),
        operate_(key, context) {
            const done = BLOCK_OPS.operate_(key, context);
            const puts_block = /p/i.test(key) && read_register(context.registers, context.register, undefined)?.block !== undefined;
            return puts_block ? check_rows(context.text, context.ends.caret, done) : done;
        },
        draw_: (box, ends) => draw_block(box, ends, (rows) => paint(box as unknown as BodyBox, rows)),
        clear_: clear,
        land_put({ box, exec }, text) {
            const put = put_with_new_rows;
            put_with_new_rows = undefined;
            if (!put || text !== put.insert) return undefined;
            if ((box as unknown as BodyBox).editor_) {
                // The session walks back this many steps of a refused edit unread, and an earlier refusal can have left a count.
                box.sure_steps_ = 0;
                box.refusal_ = "Not enough lines below the cursor for the block";
                box.setSelectionRange(put.caret, put.caret);
                return false;
            }
            // The changed rows go in above the old ones, which then go, and the new rows come last. The editor joins a text typed over the whole last line of a plain body to the line above. The delete also parts the new rows from text typed at that end a moment ago, or both would be one undo step.
            const [start, end] = [box.selectionStart!, box.selectionEnd!];
            const rows = text.split("\n");
            const new_rows = rows.splice(rows_in(box.value.slice(start, end)));
            const changed_rows = rows.join("\n");
            const below = start + changed_rows.length;
            const over = (from: number, to: number, command: "insertText" | "delete", inserted?: string) => (box.setSelectionRange(from, to), exec(command, inserted));
            return over(start, start, "insertText", changed_rows) && over(below, below + end - start, "delete") && over(below, below, "insertText", `\n${new_rows.join("\n")}`);
        },
    };
}
