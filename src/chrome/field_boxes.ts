// The boxes the field vim host edits through. Each adapter says which focused element it covers and how its document lands an edit, so a second kind of field joins the list in `ADAPTERS` and the host stays as it is.

import type { Exec, TextBox } from "../../vendor/desertfox/vim_session/direct_adapter.ts";

/** What an adapter needs of a compose window: the focused element and the document that runs the editing commands. */
export interface FieldWindow {
    document: {
        activeElement: Element | null;
        execCommand(command: string, show_ui: boolean, value?: string): boolean;
    };
}

export interface FieldAdapter<Window extends FieldWindow> {
    /** The box over `field`, or undefined when this adapter does not cover it. The same box for the same element: the session tells one field from another by identity. */
    box_of(window: Window, field: Element | null): TextBox | undefined;
    /** The editing command of the box's document. */
    exec_of(window: Window): Exec;
}

/** A single-line text input of the compose window: the subject and the address inputs, which hold only the text being typed (a finished address is a pill outside the input). An input is itself a `TextBox`, so the direct adapter of the vendored session works on it as it is. A type with no caret API (`selectionStart` is null) and a password are left alone. */
export const input_adapter: FieldAdapter<FieldWindow> = {
    box_of: (_window, field) => (field?.localName === "input" && (field as HTMLInputElement).type !== "password" && typeof (field as HTMLInputElement).selectionStart === "number" ? (field as HTMLInputElement) : undefined),
    exec_of: (window) => (command, text) => window.document.execCommand(command, false, text),
};

export const ADAPTERS: readonly FieldAdapter<FieldWindow>[] = [input_adapter];

/** The box of the focused element and the adapter that made it. */
export function adapt<Window extends FieldWindow>(window: Window, field: Element | null): { box: TextBox; adapter: FieldAdapter<Window> } | undefined {
    for (const adapter of ADAPTERS as readonly FieldAdapter<Window>[]) {
        const box = adapter.box_of(window, field);
        if (box) return { box, adapter };
    }
    return undefined;
}
