// Vim editing in the text fields of a compose window, shipped as `experiment/fieldvim.sys.mjs`. `composewin.js` loads it on the first key that starts vim mode (Alt+N, or Escape while the `vim_on_escape` setting is on), so a window that never uses vim never reads it. It joins the vendored engine and session to the focused field through the adapters of `field_boxes.ts`, and holds the vim state of each window it serves.
// The compose runtime keeps the compose window's own mode. This module answers each key that arrives while that mode is vim with a verdict, and tells the runtime through `set_label` when the label changes or vim ends.

import { event_to_token, is_chord } from "../../vendor/desertfox/keys/token.ts";
import type { KeyEventLike } from "../../vendor/desertfox/keys/token.ts";
import type { Register, RegisterWrite } from "../../vendor/desertfox/vim_edit/index.ts";
import { create_session } from "../../vendor/desertfox/vim_session/session.ts";
import { keep_chain } from "../shared/swallow.ts";
import { adapt } from "./field_boxes.ts";
import type { FieldWindow } from "./field_boxes.ts";

/** What the status bar label of a window in vim mode reads, and the color of the mode it takes. Replace mode shows as INSERT until it has a label of its own. The runtime keeps a label as the mode of the window, and the label drawing reads `name` and `color` from it. */
export interface VimLabel {
    readonly name: "VIM [N]" | "VIM [I]" | "VIM [V]" | "VIM [VL]";
    readonly color: "normal" | "insert" | "visual";
}
const NORMAL: VimLabel = { name: "VIM [N]", color: "normal" };
const INSERT: VimLabel = { name: "VIM [I]", color: "insert" };
const VISUAL: VimLabel = { name: "VIM [V]", color: "visual" };
const VISUAL_LINE: VimLabel = { name: "VIM [VL]", color: "visual" };

/** What the runtime does with a key: `take` means vim used it, `tree` means the compose keys read it, and `pass` means Thunderbird keeps it. */
export type VimVerdict = "take" | "tree" | "pass";

export interface VimKeyEvent extends KeyEventLike {
    repeat?: boolean;
}

export interface VimWindow extends FieldWindow {
    document: FieldWindow["document"] & { getElementById(id: string): { textContent: string | null } | null };
    setTimeout(callback: () => void, ms: number): unknown;
}

export interface VimHost<Window> {
    /** The label of the window changed, or vim ended for it (`normal`) and the window is back in the compose normal mode. */
    set_label(window: Window, label: VimLabel | "normal"): void;
}

export interface FieldVim<Window> {
    /** Starts vim in the field that has the focus, and sets the label of the window. `back` is the entry from typing, which steps the caret left of the last typed character as Escape does in vim. */
    enter(window: Window, back: boolean): void;
    /** `bound` is whether the compose keys bind this key now, and `pending` whether they wait for the rest of a sequence (a `g`). */
    press(window: Window, event: VimKeyEvent, bound: boolean, pending: boolean): VimVerdict;
    /** Drops the vim state of the window: it closed, or a compose key took it out of vim. */
    exit(window: Window): void;
}

// The registers of every compose window, in this one module instance. Memory only: they die with the app. Only the unnamed register and `a` to `z` are kept, as DesertFox's store does.
const registers = new Map<string, Register>();
const STORED_REGISTER = /^[a-z"]$/;

const TOAST_MS = 4000;
// Keys that move the focus or the caret of the field the way the field itself does, so vim leaves them alone.
const NATIVE_KEYS = /^<(?:S-)?(?:Tab|F\d+|Home|End|PageUp|PageDown)>$/;
const G_KEYS = /^[geE]$/;
const PUT_KEYS = /^[pP]$/;

type Phase = "normal" | "insert";
type Part = "vim_visual" | "vim_visual_line" | "vim_visual_block" | "vim_replace" | undefined;
const PART_LABELS: Record<NonNullable<Part>, VimLabel> = { vim_visual: VISUAL, vim_visual_line: VISUAL_LINE, vim_visual_block: VISUAL, vim_replace: INSERT };

interface Entry {
    session: ReturnType<typeof create_session<Element>>;
    phase: Phase;
    part: Part;
    /** Set while a command waits for a register: the keys after it wait too, so none overtakes it. */
    reading: Promise<void> | null;
    /** False once the window left vim or closed, so an answer that arrives late does nothing. */
    alive: boolean;
}

export function create_field_vim<Window extends VimWindow>(host: VimHost<Window>): FieldVim<Window> {
    const entries = new Map<Window, Entry>();

    const label_of = (entry: Entry): VimLabel => (entry.phase === "insert" ? INSERT : entry.part ? PART_LABELS[entry.part] : NORMAL);

    // A refused command says why in the status text of the window, which clears itself. A window with no such element shows nothing.
    function show_toast(window: Window, message: string): void {
        const status = window.document.getElementById("statusText");
        if (!status) return;
        status.textContent = message;
        window.setTimeout(() => void (status.textContent === message && (status.textContent = "")), TOAST_MS);
    }

    function hold(entry: Entry, until: Promise<unknown>): void {
        const held = (entry.reading = keep_chain(until));
        void held.then(() => void (entry.reading === held && (entry.reading = null)));
    }

    function end(window: Window, entry: Entry): void {
        entry.alive = false;
        entry.session.exit();
        if (entries.get(window) === entry) entries.delete(window);
    }

    function create_entry(window: Window): Entry {
        const field = () => window.document.activeElement;
        const entry: Entry = { session: undefined as never, phase: "normal", part: undefined, reading: null, alive: true };
        entry.session = create_session<Element>({
            focused: field,
            as_box: (element) => adapt(window, element)?.box,
            is_secret: () => false,
            show_toast: (message) => show_toast(window, message),
            // `insert` is the typing of the field itself. `normal` is the session ending vim, as when the focus has left every box it covers.
            set_mode: (mode) => {
                if (!entry.alive) return;
                if (mode === "normal") return (end(window, entry), host.set_label(window, "normal"));
                entry.phase = "insert";
                host.set_label(window, label_of(entry));
            },
            set_part: (part) => {
                entry.part = part;
                if (entry.alive) host.set_label(window, label_of(entry));
            },
            // A field of one line has no block to work on, so Ctrl-V stays the paste of Thunderbird and `<` and `>` in a visual mode refuse.
            block: () => undefined,
            load_block: () => Promise.resolve({ ok: false, message: "Not available in a one-line field" }),
            indent: () => ({ width: 2, expand: true }),
            hold_keys: (until) => hold(entry, until),
            drop_held: () => {},
            read_register: (name) => Promise.resolve(registers.get(name)),
            write_registers: (wrote: readonly RegisterWrite[]) => {
                for (const { name, register } of wrote) if (STORED_REGISTER.test(name)) registers.set(name, register);
            },
            exec: (command, text) => adapt(window, field())?.adapter.exec_of(window)(command, text) ?? false,
        });
        return entry;
    }

    const report = (window: Window, outcome: ReturnType<Entry["session"]["run"]>): void => {
        const show = (result: { ok: boolean; message?: string }) => void (!result.ok && result.message && show_toast(window, result.message));
        if (outcome instanceof Promise) void outcome.then(show);
        else show(outcome);
    };

    // The key of a vim mode that is not in insert. The session reads a key while a command is half typed, or in visual and Replace mode. With nothing half typed the key is a command of the compose keys (a bound key that vim does not claim) or of the engine.
    function normal_key(window: Window, entry: Entry, token: string, bound: boolean, pending: boolean): VimVerdict {
        // A put reads the register store first, so it always goes through `run`: with a count in front (`3p`) the session's sink would put from the window's own copy, which another window may have left behind.
        if (PUT_KEYS.test(token) && !pending) return (report(window, entry.session.run([token], undefined, undefined)), "take");
        if (entry.session.on_token(token) === "handled") return "take";
        if (token === "<Escape>") return (end(window, entry), host.set_label(window, "normal"), "take");
        // The compose keys wait on a `g`. `gg`, `ge` and `gE` are vim's, and every other key after it is theirs.
        const after_g = pending && G_KEYS.test(token);
        if (pending && !after_g) return bound ? "tree" : "take";
        // Vim claims `e` and `s`: Ctrl+E and Ctrl+S do the same jobs.
        if (bound && token !== "e" && token !== "s") return "tree";
        report(window, entry.session.run(after_g ? ["g", token] : [token], undefined, undefined));
        return "take";
    }

    return {
        enter(window, back) {
            const old = entries.get(window);
            if (old) end(window, old);
            const entry = create_entry(window);
            entries.set(window, entry);
            entry.session.start(back);
            host.set_label(window, NORMAL);
        },
        press(window, event, bound, pending) {
            const entry = entries.get(window);
            if (!entry) return "tree";
            // Ctrl+[ is Escape in vim. The other chords are Thunderbird's or the compose keys', except Ctrl+R, the redo of vim.
            const typed = event_to_token(event);
            const token = typed === "<C-[>" ? "<Escape>" : typed;
            if (token === null || NATIVE_KEYS.test(token)) return "pass";
            if (entry.phase === "insert") {
                if (token !== "<Escape>") return (entry.session.caret_key(event as never), "pass");
                entry.phase = "normal";
                entry.session.start(true);
                host.set_label(window, label_of(entry));
                return "take";
            }
            if (is_chord(token) && token !== "<C-r>") return "tree";
            // A key that arrives while a command waits for its register runs after it, in the order typed.
            if (entry.reading) {
                hold(entry, entry.reading.then(() => void (entry.alive && normal_key(window, entry, token, false, false))));
                return "take";
            }
            return normal_key(window, entry, token, bound, pending);
        },
        exit(window) {
            const entry = entries.get(window);
            if (entry) end(window, entry);
        },
    };
}
