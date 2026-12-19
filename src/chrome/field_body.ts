// The box of the message body for the field vim host: the vendored rich box over the body editor's document, with the editor focused before any command, and the editor's own undo and redo.

import { create_rich_box } from "../../vendor/desertfox/vim_rich/box.ts";
import type { RichBox } from "../../vendor/desertfox/vim_rich/box.ts";
import { run_command } from "../../vendor/desertfox/vim_rich/box.ts";
import type { RichWindow } from "../../vendor/desertfox/vim_rich/text.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import type { Exec } from "../../vendor/desertfox/vim_session/direct_adapter.ts";

/** The box over the body `host` of the editor window `win`. `focus_editor` gives the editor the focus: the editing commands run on the focused editor only. The text is read again after any mutation, so a text read right after an edit is the editor's own result. */
export function create_body_box(win: RichWindow, host: HTMLElement, focus_editor: () => void): RichBox & { exec: Exec } {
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
    // The rich box's getters stay live through the prototype: nothing is copied, so each read is current.
    const box: RichBox & { exec: Exec } = Object.assign(Object.create(rich) as RichBox, {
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
