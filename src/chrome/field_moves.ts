// The fields of a compose window for a macro: which one a key leads to, and the address suggestions, which are off while a macro records or runs because they change the text at a moment of their own.
// The ids are Thunderbird's own compose markup, and the ways of the keys are measured (docs/thunderbird-behavior.md, "Keys that move the focus").

import type { Exec } from "../../vendor/desertfox/vim_session/direct_adapter.ts";
import type { ComposeField } from "./compose_runtime.ts";

/** The fields in the order Tab goes through them, each with the letter that jumps there after a `g`. Fixed, whatever keys the user has bound, so the text of a macro means the same everywhere. */
const FIELDS: readonly { name: ComposeField; id: string; letter: string }[] = [
    { name: "to", id: "toAddrInput", letter: "t" },
    { name: "cc", id: "ccAddrInput", letter: "c" },
    { name: "bcc", id: "bccAddrInput", letter: "b" },
    { name: "subject", id: "msgSubject", letter: "s" },
    { name: "body", id: "messageEditor", letter: "m" },
];

/** An address input of Thunderbird, with the toolkit's autocomplete on it. */
interface SuggestingInput extends HTMLInputElement {
    completeDefaultIndex?: boolean;
    minResultsForPopup: number;
    closePopup(): void;
    nsIAutocompleteInput: unknown;
    /** One service for every input. */
    controller: { input: { wrappedJSObject: unknown } | null; searchString: string; matchCount: number };
}

const NEVER = 1_000_000;

// A suggestion shows as text selected behind what the user typed, which is the string that was searched for. A selection of the user starts elsewhere.
function shows_suggestion({ controller, nsIAutocompleteInput, selectionStart, selectionEnd, value }: SuggestingInput): boolean {
    return controller.input?.wrappedJSObject === nsIAutocompleteInput && controller.matchCount > 0 && selectionStart === controller.searchString.length && selectionStart < selectionEnd! && selectionEnd === value.length;
}

export function create_field_moves(document: { activeElement: Element | null; getElementById(id: string): unknown }, exec: Exec) {
    const element_of = (id: string) => document.getElementById(id) as Element | null;
    const current = () => FIELDS.find(({ id }) => id === document.activeElement?.id);
    // Gives each input its suggestions back. Undefined while they are on.
    let give_back: (() => void)[] | undefined;

    // Tab and Shift+Tab have a use of their own in a list and a table.
    function is_in_list(): boolean {
        const node = (document.activeElement as HTMLIFrameElement).contentDocument?.getSelection()?.focusNode;
        return !!(node?.nodeType === 1 ? (node as Element) : node?.parentElement)?.closest("li,td,th");
    }

    return {
        /** The name of the focused field, undefined for anything but the five. */
        current: (): ComposeField | undefined => current()?.name,
        field_of_letter: (letter: string): ComposeField | undefined => FIELDS.find((field) => field.letter === letter)?.name,
        letter_of_field: (name: unknown): string | undefined => FIELDS.find((field) => field.name === name)?.letter,
        /** Where Tab, Enter or one of them with Shift leads from the focused field. Undefined for a key that leads to none of the five. */
        field_after(key: string): ComposeField | undefined {
            const from = current();
            if (!from) return undefined;
            if (from.name === "body" && (key !== "<S-Tab>" || is_in_list())) return undefined;
            // It only finishes a recipient there.
            if (key === "<S-Enter>" && from.name !== "subject") return from.name;
            const shown = FIELDS.filter((field) => field === from || !element_of(field.id)?.closest(".address-row.hidden"));
            const step = { "<Tab>": 1, "<Enter>": 1, "<S-Enter>": 1, "<S-Tab>": -1 }[key];
            return step ? shown[shown.indexOf(from) + step]?.name : undefined;
        },
        /** Switches the suggestions of the address inputs off, or back to what they were. No preference is involved. */
        set_suggestions(on: boolean): void {
            if (on === !give_back) return;
            if (on) {
                give_back!.forEach((restore) => restore());
                give_back = undefined;
                return;
            }
            give_back = [];
            const focused = document.activeElement;
            // The focused one can be another: the edit box of a finished recipient, or Reply-To.
            for (const element of new Set([...FIELDS.map(({ id }) => element_of(id)), focused])) {
                const input = element as SuggestingInput | null;
                if (input?.completeDefaultIndex === undefined) continue;
                const { completeDefaultIndex, minResultsForPopup } = input;
                give_back.push(() => Object.assign(input, { completeDefaultIndex, minResultsForPopup }));
                const shows = input === focused && shows_suggestion(input);
                Object.assign(input, { completeDefaultIndex: false, minResultsForPopup: NEVER });
                input.closePopup();
                if (shows) exec("delete");
            }
        },
    };
}
