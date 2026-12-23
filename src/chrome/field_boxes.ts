// The boxes the field vim host edits through. Each adapter says which focused element it covers and how its document lands an edit, so a further kind of field joins the list in `ADAPTERS` and the host stays as it is.

import type { Exec, TextBox } from "../../vendor/desertfox/vim_session/direct_adapter.ts";
import { create_body_box } from "./field_body.ts";
import { writable_text } from "../../vendor/desertfox/vim_rich/text.ts";
import type { RichWindow } from "../../vendor/desertfox/vim_rich/text.ts";

/** What an adapter needs of a compose window: the focused element and the document that runs the editing commands. */
export interface FieldWindow {
    document: {
        activeElement: Element | null;
        execCommand(command: string, show_ui: boolean, value?: string): boolean;
    };
    addEventListener?: EventTarget["addEventListener"];
    removeEventListener?: EventTarget["removeEventListener"];
}

/** A field as vim edits it. */
export interface FieldBox {
    box: TextBox;
    /** The editing command of the field's own document. */
    exec: Exec;
    /** Where the mouse, input and blur events of the field arrive, in the capture phase. */
    events: Pick<EventTarget, "addEventListener" | "removeEventListener"> | undefined;
    /** True for the message body, which holds Tab back in the compose normal mode as vim does. */
    body?: true;
    /** True for an address input, where Thunderbird makes a recipient of the text on a comma, Enter or Tab. */
    address?: true;
    /** Enter in the field, or Shift+Enter for `within_paragraph`. A field without it has one line. */
    break_line?(within_paragraph: boolean): boolean;
    /** Moves the caret as the key of `token` does where the text wraps. False for any other key. */
    move_by_layout?(token: string): boolean;
}

export interface FieldAdapter<Window extends FieldWindow> {
    /** The field's box, or undefined when this adapter does not cover it. The same box for the same element: the session tells one field from another by identity. */
    box_of(window: Window, field: Element | null): FieldBox | undefined;
}

// An input keeps one box for its life, so the session tells one field from another by identity. The box reads and writes the input itself and adds `writable_`, which the registers need: the body's U+FFFC, shared through them, must never be typed into an input.
const input_boxes = new WeakMap<HTMLInputElement, TextBox>();
function input_box_of(input: HTMLInputElement): TextBox {
    let box = input_boxes.get(input);
    if (!box) {
        box = new Proxy(input, {
            get(target, name) {
                if (name === "writable_") return writable_text;
                const value = Reflect.get(target, name, target) as unknown;
                return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
            },
            set: (target, name, value) => Reflect.set(target, name, value, target),
        }) as unknown as TextBox;
        input_boxes.set(input, box);
    }
    return box;
}

/** A single-line text input of the compose window: the subject and the address inputs, which hold only the text being typed (a finished address is a pill outside the input). A type with no caret API (`selectionStart` is null) and a password are left alone. */
export const input_adapter: FieldAdapter<FieldWindow> = {
    box_of: (window, field) =>
        field?.localName === "input" && (field as HTMLInputElement).type !== "password" && typeof (field as HTMLInputElement).selectionStart === "number"
            ? { box: input_box_of(field as HTMLInputElement), exec: (command, text) => window.document.execCommand(command, false, text), events: window as FieldBox["events"], ...(field.id !== "msgSubject" && { address: true }) }
            : undefined,
};

interface EditorBrowser {
    contentDocument: (Document & { defaultView: RichWindow | null }) | null;
    focus(): void;
}

// A body document that the editor replaces would have a new body element, so it would get a new box and the old one would go with its document. No route is known that does it: `setComposeDetails` cannot switch the format.
const bodies = new WeakMap<Element, FieldBox>();

/** The message body: `editor#messageEditor` holds the focus while the user types in it, and its document is a separate one with the text. The commands run on that document with the editor focused. */
export const body_adapter: FieldAdapter<FieldWindow> = {
    box_of(_window, field) {
        if (field?.id !== "messageEditor") return undefined;
        try {
            const browser = field as unknown as EditorBrowser;
            const body = browser.contentDocument?.body;
            const win = browser.contentDocument?.defaultView;
            if (!body || !win) return undefined;
            let found = bodies.get(body);
            if (!found) {
                const box = create_body_box(win, body, field, () => (browser.focus(), body.focus()));
                bodies.set(body, (found = { box, exec: box.exec, break_line: box.break_line_, move_by_layout: box.move_by_layout_, events: win, body: true }));
            }
            return found;
        } catch {
            // A window that closed under the key: its documents are dead objects.
            return undefined;
        }
    },
};

export const ADAPTERS: readonly FieldAdapter<FieldWindow>[] = [input_adapter, body_adapter];

/** The box of the focused element and the adapter's other parts. */
export function adapt<Window extends FieldWindow>(window: Window, field: Element | null): FieldBox | undefined {
    for (const adapter of ADAPTERS as readonly FieldAdapter<Window>[]) {
        const found = adapter.box_of(window, field);
        if (found) return found;
    }
    return undefined;
}

export type { Exec };
