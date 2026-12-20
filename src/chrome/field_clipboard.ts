// The system clipboard as the register `+` of the field vim host. A read gives plain text and, for an HTML body, the formatted copy in an object whose markup no script reads. A write takes the register of a yank or delete that stands.

import { clipboard_register, register_text } from "../../vendor/desertfox/register_names.ts";
import type { Register } from "../../vendor/desertfox/vim_edit/index.ts";
import { writable_text } from "../../vendor/desertfox/vim_rich/text.ts";

declare const Cc: Record<string, { createInstance(iface: unknown): unknown }>;
declare const Ci: Record<string, unknown>;
interface Clipboard {
    getData(into: Transferable, clipboard: number): void;
    setData(from: Transferable, owner: null, clipboard: number): void;
    hasDataMatchingFlavors(flavors: string[], clipboard: number): boolean;
}
declare const Services: { clipboard: Clipboard };

export interface Transferable {
    init(context: null): void;
    addDataFlavor(flavor: string): void;
    setTransferData(flavor: string, data: unknown): void;
    getTransferData(flavor: string, into: { value?: unknown }): void;
}

/** What a body register holds beside its text. */
export interface Payload {
    rows_: Row[];
    /** One copy of the whole range, for the clipboard. It leaves with the write. */
    whole_?: Transferable | undefined;
    /** The copy came from another program, so its images are none that this window loaded. */
    foreign_?: boolean;
}

/** One row of a register with more than text, or the whole copy of another program. It holds no object of its window, which can close before the put. */
export interface Row {
    text_: string;
    /** The command that makes the list the row was an item of. */
    list_?: string;
    /** The copy of the row, for a row with more than plain text in it. */
    held_?: Transferable;
    /** How many links and images the copy holds, so a paste that lost one is noticed. */
    marks_?: number;
}

/** The markup of a copy, the elements around it and the depth of its ends in them. */
export const HTML_FLAVORS = ["text/html", "text/_moz_htmlcontext", "text/_moz_htmlinfo"] as const;
const PLAIN_FLAVOR = "text/plain";
// Tells the module's own copy from the same text copied elsewhere, which can carry another link.
const OWN_FLAVOR = "application/x-desertbird-register";
// Gecko gives the program that owns the clipboard about a second for each format. After a read that slow, no further format is asked for.
const READ_LIMIT_MS = 900;
// `nsIClipboard.kGlobalClipboard`, the clipboard of Ctrl+C.
const GLOBAL_CLIPBOARD = 1;

const create = (contract: string, iface: string) => Cc[`@mozilla.org/${contract};1`]!.createInstance(Ci[iface]) as object;

export function create_transferable(): Transferable {
    const made = create("widget/transferable", "nsITransferable") as Transferable;
    made.init(null);
    return made;
}

function hold(held: Transferable, flavor: string, data: unknown): void {
    held.addDataFlavor(flavor);
    held.setTransferData(flavor, data);
}

export const hold_text = (held: Transferable, flavor: string, data: string | undefined): void => hold(held, flavor, Object.assign(create("supports-string", "nsISupportsString"), { data }));

// One flavor for each read: the clipboard fills only the first one it finds. The answer is the object that holds the string, not the string. A flavor that is not there throws.
function read_flavor(flavor: string): unknown {
    const held = create_transferable();
    held.addDataFlavor(flavor);
    Services.clipboard.getData(held, GLOBAL_CLIPBOARD);
    const found: { value?: unknown } = {};
    held.getTransferData(flavor, found);
    return found.value;
}

const has_flavor = (flavor: string): boolean => Services.clipboard.hasDataMatchingFlavors([flavor], GLOBAL_CLIPBOARD);

// The markup goes from object to object, so only the editor's paste ever reads it. Throws when there is markup that cannot be had.
function read_markup(started: number): Transferable | undefined {
    let held: Transferable | undefined;
    for (const flavor of HTML_FLAVORS) {
        if (!has_flavor(flavor)) break;
        if (Date.now() - started > READ_LIMIT_MS) {
            if (held) break;
            throw new Error("the clipboard is too slow");
        }
        const markup = read_flavor(flavor);
        hold((held ??= create_transferable()), flavor, markup);
    }
    return held;
}

// The register last written to the clipboard, and the same one with the text that went there. Memory only, like the other registers.
let last_register: Register;
let last_written: Register | undefined;

/** The register the clipboard stands for, or undefined when it holds no text. `has_lines` is for a box of several lines, and `takes_markup` for one that can hold more than text. `on_text_only` hears that the clipboard has markup that could not be read. The read waits for the program that owns the clipboard, and other events run meanwhile. */
export function read_clipboard(has_lines: boolean, takes_markup: boolean, on_text_only: () => void): Register | undefined {
    const started = Date.now();
    let text: string;
    try {
        text = (read_flavor(PLAIN_FLAVOR) as { QueryInterface(iface: unknown): { data: string } }).QueryInterface(Ci["nsISupportsString"]).data;
    } catch {
        return undefined;
    }
    if (!text) return undefined;
    const found = clipboard_register(text, last_written);
    const is_last_write = found === last_written;
    if (is_last_write && has_flavor(OWN_FLAVOR)) return last_register;
    // Text of several lines from another program goes on lines of its own: in the middle of a line the editor splits that line around it, and the formatting is lost. A field of one line has no line below, so there it goes in at the cursor.
    const linewise = is_last_write ? found.linewise : has_lines && (found.linewise || found.text.includes("\n"));
    let held_: Transferable | undefined;
    try {
        held_ = takes_markup ? read_markup(started) : undefined;
    } catch (error) {
        console.warn("desertbird: vim clipboard", error);
        on_text_only();
    }
    return { ...found, linewise, payload: held_ && ({ rows_: [{ text_: found.text, held_ }], foreign_: true } satisfies Payload) };
}

/** Writes a register to the clipboard: its text, and the copy of its range when it has one. */
export function write_clipboard(register: Register): void {
    const payload = register.payload as Payload | undefined;
    const held = payload?.whole_ ?? create_transferable();
    if (payload) payload.whole_ = undefined;
    const written: Register = { ...register, text: writable_text(register.text, register.block !== undefined), payload: undefined };
    hold_text(held, PLAIN_FLAVOR, register_text(written));
    hold_text(held, OWN_FLAVOR, "1");
    Services.clipboard.setData(held, null, GLOBAL_CLIPBOARD);
    last_register = register;
    last_written = written;
}
