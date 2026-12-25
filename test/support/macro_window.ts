// A compose window in vim mode for the macro tests. Keys are written in the notation of a macro. A key that vim passes on does to the field what the browser would, with the events that go with it.

import { create_field_vim } from "../../src/chrome/field_vim.ts";
import type { FieldVim, VimKeyEvent, VimLabel, VimVerdict } from "../../src/chrome/field_vim.ts";
import { keys_of } from "../../src/chrome/macro_keys.ts";
import { compose_window } from "./compose_window.ts";
import type { ComposeField } from "../../src/chrome/compose_runtime.ts";
import type { BodyShell } from "../../src/chrome/field_body.ts";
import type { FakeInput } from "./compose_window.ts";

export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Stops the clock, so a run never gives the window its events in the middle, however slow the machine is. Answers the way back. */
export function stop_clock(): () => void {
    const { now } = Date;
    Date.now = () => 0;
    return () => void (Date.now = now);
}

export function key_event(token: string): VimKeyEvent {
    const [, mods = "", name] = /^<([ACMS]*-)?(\w+|\[)>$/.exec(token) ?? [];
    const key = name === "Space" ? " " : (name ?? token);
    return Object.assign({ key, code: "", ctrlKey: mods.includes("C"), altKey: mods.includes("A"), shiftKey: mods.includes("S"), metaKey: false }, { isTrusted: true, type: "keydown", defaultPrevented: false });
}

/** `html` gives the window a body with that markup, and the focus starts in it. */
export function macro_window(text = "", { html, id = 1, vim }: { html?: string; id?: number; vim?: FieldVim<never> } = {}) {
    const compose = compose_window(id, html);
    const window = compose.window as never;
    const labels: string[] = [];
    const replayed: string[] = [];
    const the_vim: FieldVim<never> =
        vim ??
        create_field_vim<never>({
            set_label: (_window, label) => labels.push(label === "normal" ? "normal" : (label as VimLabel).name),
            replay: (_window, event) => (replayed.push(event.key), void press_event(event)),
            focus_field: (_window, field) => jump_to(field),
            wrapped_rows: () => true,
        });
    const jump_to = (field: ComposeField) => {
        if (field === "body") compose.window.focusMsgBody();
        else if (field === "subject") (compose.window.document.getElementById("msgSubject") as unknown as { focus(): void }).focus();
        else compose.window.showAndFocusAddressRow(`addressRow${field[0]!.toUpperCase()}${field.slice(1)}`);
    };
    const input = () => compose.window.document.activeElement as unknown as FakeInput;
    const body = compose.body;
    const in_body = () => input().id === "messageEditor";
    const { subject } = compose.fields;
    subject.value = text;
    subject.setSelectionRange(0, 0);
    compose.focus(html === undefined ? "subject" : "body");
    if (body) {
        const first = body.document.createTreeWalker(body.document.body, 4).nextNode();
        body.select(first ?? body.document.body.firstChild!, 0);
    }
    const events_of_edits = (inputType: string) => (in_body() ? (body!.window.dispatchEvent(new body!.window.InputEvent("input", { inputType })), compose.fire("input", { inputType, isTrusted: true })) : compose.fire("input", { inputType, isTrusted: true }));
    for (const field of Object.values(compose.fields)) {
        if (!("exec" in field)) continue;
        const exec = field.exec as FakeInput["exec"];
        (field as FakeInput).exec = (command, added) => {
            const done = exec(command, added);
            compose.fire("input", { inputType: command, isTrusted: true });
            return done;
        };
    }
    if (body) {
        const { execCommand } = body.document;
        body.document.execCommand = (command, ui, value) => {
            const done = execCommand.call(body.document, command, ui, value);
            events_of_edits(command);
            return done;
        };
    }

    // Backspace and the caret keys of the body. True when the key was one of them.
    function type_in_body({ key, shiftKey }: VimKeyEvent): boolean {
        const selection = body!.window.getSelection()!;
        const at = selection.focusOffset;
        const { selectionController } = (body!.window as unknown as { docShell: { editor: BodyShell["editor"] } }).docShell.editor;
        const moves: Record<string, () => void> = {
            Backspace: () => (selection.isCollapsed && selection.setBaseAndExtent(selection.focusNode!, at - 1, selection.focusNode!, at), void body!.document.execCommand("delete")),
            ArrowLeft: () => selection.collapse(selection.focusNode, at - 1),
            ArrowRight: () => selection.collapse(selection.focusNode, at + 1),
            ArrowUp: () => selectionController.lineMove(false, shiftKey),
            ArrowDown: () => selectionController.lineMove(true, shiftKey),
            Home: () => selectionController.intraLineMove(false, shiftKey),
            End: () => selectionController.intraLineMove(true, shiftKey),
            PageUp: () => selectionController.pageMove(false, shiftKey),
            PageDown: () => selectionController.pageMove(true, shiftKey),
            Tab: () => void body!.document.execCommand("insertText", false, "\t"),
        };
        moves[key]?.();
        if (moves[key]) body!.window.dispatchEvent(new body!.window.Event("keyup"));
        return key in moves;
    }

    // What Thunderbird does with a key that can finish a recipient or move the focus. True when the key was one of them.
    function move_natively({ key, shiftKey }: VimKeyEvent): boolean {
        const field = input();
        const { to, cc, bcc } = compose.fields;
        const is_address = [to, cc, bcc].includes(field);
        const has_text = is_address && !!field.value.trim();
        const finish = () => (compose.recipients.push(field.value.trim()), (field.value = ""), field.setSelectionRange(0, 0));
        if (is_address && /^[, ]$/.test(key) && !has_text) return true;
        if (is_address && key === "," && field.value.includes("@")) return finish(), true;
        if (!/^(?:Tab|Enter)$/.test(key) || (in_body() && !(key === "Tab" && shiftKey))) return false;
        if (has_text) finish();
        if (has_text && !(key === "Tab" && shiftKey)) return true;
        const shown = [to, ...[cc, bcc].filter((row) => !row.in_hidden_row), subject, compose.fields.body];
        const next = shown[shown.indexOf(field) + (key === "Tab" && shiftKey ? -1 : 1)];
        if (!next) return true;
        // On its way between the Subject and the body, Tab stops at a splitter.
        if (key === "Tab" && next !== subject && field === subject && compose.window.stops_at_splitter) compose.move_focus({ id: "headersSplitter", localName: "hr" });
        else compose.move_focus(next);
        if (key === "Tab" && "exec" in next) (next as FakeInput).setSelectionRange(0, (next as FakeInput).value.length);
        return true;
    }

    // What the browser does with a key that nobody took.
    function type_natively(event: VimKeyEvent): void {
        const run = (command: string, value?: string) => (in_body() ? body!.document.execCommand(command, false, value) : input().exec(command, value));
        const field = in_body() ? undefined : input();
        const move = (to: number) => field!.setSelectionRange(Math.max(0, Math.min(to, field!.value.length)), Math.max(0, Math.min(to, field!.value.length)));
        const edit = (command: string, value?: string) => (compose.fire("beforeinput", { isTrusted: true, inputType: command }), run(command, value));
        if (event.ctrlKey || event.altKey) return;
        if (move_natively(event)) return;
        if (in_body() && type_in_body(event)) return;
        if ([...event.key].length === 1) edit("insertText", event.key);
        else if (event.key === "Enter" && in_body()) run(event.shiftKey ? "insertLineBreak" : "insertParagraph");
        else if (event.key === "Backspace" && field) {
            if (field.selectionStart === field.selectionEnd) field.setSelectionRange(Math.max(0, field.selectionStart! - 1), field.selectionStart!);
            edit("delete");
        } else if (event.key === "ArrowLeft" && field) move(field.selectionStart! - 1);
        else if (event.key === "ArrowRight" && field) move(field.selectionStart! + 1);
        else if (event.key === "Home" && field) move(0);
        else if (event.key === "End" && field) move(field.value.length);
        compose.fire("keyup", { isTrusted: true, key: event.key });
    }
    function press_event(event: VimKeyEvent, bound = false): VimVerdict {
        const verdict = the_vim.press(window, event, bound, []);
        if (verdict === "pass") type_natively(event);
        return verdict;
    }
    const press = (key: string, bound = false) => press_event(key_event(keys_of(key)[0] ?? key), bound);
    /** Types keys one at a time, with a pause after each. */
    const type = async (keys: string) => {
        for (const key of keys_of(keys)) {
            press_event(key_event(key));
            await settle();
        }
    };
    /** Lets a run that yields go on until its last key. */
    const finish = async (turns = 400) => {
        for (let turn = 0; turn < turns; turn++) {
            await settle();
            compose.timers.splice(0).forEach((timer) => timer());
        }
    };
    // The timers of the window clear a message, so the last one is kept here.
    let message = "";
    let shown = "";
    Object.defineProperty(compose.window.document.status, "textContent", { get: () => shown, set: (text: string) => ((shown = text), (message = text || message)) });
    the_vim.enter(window, false);
    return {
        compose, vim: the_vim, window, subject, body, labels, replayed, press, press_event, type, finish,
        label: () => labels.at(-1),
        status: () => compose.window.document.status.textContent,
        last_message: () => message,
        /** The text of the body, a row for each block. */
        rows: () => [...body!.document.body.children].map((child) => child.textContent),
        put_caret: (at: number) => subject.setSelectionRange(at, at),
    };
}
export type MacroWindow = ReturnType<typeof macro_window>;
