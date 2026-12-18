// Vim editing in the text fields of a compose window, shipped as `experiment/fieldvim.sys.mjs`. `composewin.js` loads it on the first key that starts vim mode (Alt+N, or Escape while the `vim_on_escape` setting is on), so a window that never uses vim never reads it. It joins the vendored engine and session to the focused field through the adapters of `field_boxes.ts`, and holds the vim state of each window it serves.
// The compose runtime keeps the compose window's own mode. This module answers each key that arrives while that mode is vim with a verdict, and tells the runtime through `set_label` when the label changes or vim ends.

import { event_to_token, is_chord } from "../../vendor/desertfox/keys/token.ts";
import type { KeyEventLike } from "../../vendor/desertfox/keys/token.ts";
import type { Register, RegisterWrite } from "../../vendor/desertfox/vim_edit/index.ts";
import { create_session } from "../../vendor/desertfox/vim_session/session.ts";
import { keep_chain } from "../shared/swallow.ts";
import { adapt } from "./field_boxes.ts";
import type { FieldBox, FieldWindow } from "./field_boxes.ts";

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
    document: FieldWindow["document"] & { getElementById(id: string): ({ textContent: string | null } & Partial<Element>) | null };
    setTimeout(callback: () => void, ms: number): unknown;
}

export interface VimHost<Window> {
    /** The label of the window changed, or vim ended for it (`normal`) and the window is back in the compose normal mode. */
    set_label(window: Window, label: VimLabel | "normal"): void;
}

export interface FieldVim<Window> {
    /** Starts vim in the field that has the focus, and sets the label of the window. `back` is the entry from typing, which steps the caret left of the last typed character as Escape does in vim. */
    enter(window: Window, back: boolean): void;
    /** `bound` is whether the compose keys bind this key now, and `prefix` the keys of the sequence they wait on (`["g"]`), empty when none. */
    press(window: Window, event: VimKeyEvent, bound: boolean, prefix: readonly string[]): VimVerdict;
    /** Takes the window out of vim mode. The session stays, with its dot, last find and registers, until the window `closed`. */
    exit(window: Window, closed?: boolean): void;
}

// The registers of every compose window, in this one module instance. Memory only: they die with the app. Only the unnamed register and `a` to `z` are kept, as DesertFox's store does.
const registers = new Map<string, Register>();
const STORED_REGISTER = /^[a-z"]$/;

const TOAST_MS = 4000;
// What the vendored session says when the text after an edit is not the text it expected.
const CHANGED_EDIT = "The field changed the edit";
// Keys that move the focus or the caret of the field the way the field itself does, so vim leaves them alone.
const NATIVE_KEYS = /^<(?:S-)?(?:Tab|F\d+|Home|End|PageUp|PageDown)>$/;
const TAB_KEYS = /^<(?:S-)?Tab>$/;
const EVENTS = ["mouseup", "input", "blur"] as const;
const G_KEYS = /^[geE]$/;
// Keys that vim claims although the compose keys bind them. `e` and `s` have Ctrl+E and Ctrl+S for the same jobs, and `,` is the reverse find, so the compose `,` prefix works in the compose normal mode only. The other prefixes, `g` apart, stay the compose keys'.
const VIM_OVER_COMPOSE = /^[es,]$/;
const ARROWS: Record<string, string> = { "<ArrowLeft>": "h", "<ArrowRight>": "l", "<ArrowUp>": "k", "<ArrowDown>": "j" };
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
    /** The field a `"` was typed in while it waits for the letter of a register name: the session is told both together, so it can read the register first. A focus in another field drops it. */
    quote: Element | null;
    /** False while the window is out of vim mode, so an answer that arrives late does nothing. */
    active: boolean;
    /** The field the last key went to, so a key in another one is told from a key in the same. */
    field: Element | null;
    /** The last change of the session before the key being handled, to tell a change that key made from an older one. */
    change_before: unknown;
    /** The text of the box while a visual mode shows it, so a change from outside is seen. */
    seen: string | undefined;
    /** The event targets this entry listens on (the window of the fields and the document of the body), with the one listener. */
    watched: Map<FieldBox["events"], (event: Event) => void>;
}

export function create_field_vim<Window extends VimWindow>(host: VimHost<Window>): FieldVim<Window> {
    const entries = new Map<Window, Entry>();

    const label_of = (entry: Entry): VimLabel => (entry.phase === "insert" ? INSERT : entry.part ? PART_LABELS[entry.part] : NORMAL);

    // A refused command says why in the status text of the window, which clears itself. A window with no such element shows nothing.
    function show_toast(window: Window, message: string): void {
        // The editor landed an edit in its own way (a reply quote splits, two blocks join): the text is its result and vim goes on from it. The session saw a refusal and stayed in normal mode, so a command that starts typing (`o`, `cw`) starts it here, or the typing that follows would run as commands.
        const entry = entries.get(window);
        if (message === CHANGED_EDIT && entry?.active) {
            const change = entry.session.save().state.last_change;
            // A command of the key just typed that goes on typing: `o`, `O`, `s`, `S`, `C` and `c` with a motion or text object.
            if (change && change !== entry.change_before && (/^[oOsSC]$/.test(change.keys.at(-1) ?? "") || change.keys[0] === "c")) {
                entry.phase = "insert";
                host.set_label(window, INSERT);
            }
        }
        const status = window.document.getElementById("statusText");
        if (!status) return;
        status.textContent = message;
        window.setTimeout(() => void (status.textContent === message && (status.textContent = "")), TOAST_MS);
    }

    function hold(entry: Entry, until: Promise<unknown>): void {
        const held = (entry.reading = keep_chain(until));
        void held.then(() => void (entry.reading === held && (entry.reading = null)));
    }

    // The session outlives vim mode, so the dot, the last find and the registers of the window survive a return. `exit` with `closed` drops it.
    function end(entry: Entry): void {
        Object.assign(entry, { active: false, phase: "normal", part: undefined, quote: null, seen: undefined });
        for (const [target, listener] of entry.watched) for (const type of EVENTS) target?.removeEventListener(type, listener, true);
        entry.watched.clear();
        entry.session.exit();
    }

    // The mouse, the typing and the blur of the field reach the session, which the keys alone do not tell: a click moves the caret or selects, an input event is an undo entry of an insert, and a blur ends the insert. The body has a document of its own, and a new one after a format switch, so the targets are looked at again at each key.
    function watch(entry: Entry, target: FieldBox["events"]): void {
        if (!target || entry.watched.has(target)) return;
        const listener = (event: Event) => {
            if (!entry.active) return;
            if (event.type === "mouseup") entry.session.mouse_up();
            else if (event.type === "input") entry.session.count_input();
            else entry.session.focus_left();
        };
        entry.watched.set(target, listener);
        for (const type of EVENTS) target.addEventListener(type, listener, true);
    }

    function create_entry(window: Window): Entry {
        const field = () => window.document.activeElement;
        const entry: Entry = { session: undefined as never, phase: "normal", part: undefined, reading: null, quote: null, active: true, field: null, change_before: undefined, seen: undefined, watched: new Map() };
        entry.session = create_session<Element>({
            focused: field,
            as_box: (element) => adapt(window, element)?.box,
            is_secret: () => false,
            show_toast: (message) => show_toast(window, message),
            // `insert` is the typing of the field itself. `normal` is the session ending vim, as when the focus has left every box it covers.
            set_mode: (mode) => {
                if (!entry.active) return;
                if (mode === "normal") return (end(entry), host.set_label(window, "normal"));
                entry.phase = "insert";
                host.set_label(window, label_of(entry));
            },
            set_part: (part) => {
                entry.part = part;
                if (entry.active) host.set_label(window, label_of(entry));
            },
            // A compose field has no block mode, so Ctrl-V stays the paste of Thunderbird and `<` and `>` in a visual mode refuse.
            block: () => undefined,
            load_block: () => Promise.resolve({ ok: false, message: "Not available in a compose field" }),
            indent: () => ({ width: 2, expand: true }),
            hold_keys: (until) => hold(entry, until),
            drop_held: () => {},
            read_register: (name) => Promise.resolve(registers.get(name)),
            write_registers: (wrote: readonly RegisterWrite[]) => {
                for (const { name, register } of wrote) if (STORED_REGISTER.test(name)) registers.set(name, register);
            },
            exec: (command, text) => adapt(window, field())?.exec(command, text) ?? false,
        });
        return entry;
    }

    const report = (window: Window, outcome: ReturnType<Entry["session"]["run"]>): void => {
        const show = (result: { ok: boolean; message?: string }) => void (!result.ok && result.message && show_toast(window, result.message));
        if (outcome instanceof Promise) void outcome.then(show);
        else show(outcome);
    };

    // The key of a vim mode that is not in insert. The session reads a key while a command is half typed, or in visual and Replace mode. With nothing half typed the key is a command of the compose keys (a bound key that vim does not claim) or of the engine.
    function normal_key(window: Window, entry: Entry, token: string, bound: boolean, prefix: readonly string[]): VimVerdict {
        // `"` and the letter of a register name go to the session together, which reads the register from the store first: another window may have filled it.
        if (entry.quote) {
            const same_field = entry.quote === window.document.activeElement;
            entry.quote = null;
            if (same_field && /^[a-zA-Z]$/.test(token)) return (report(window, entry.session.run([], token, undefined)), "take");
            if (same_field) report(window, entry.session.run(['"'], undefined, undefined));
        }
        // A put reads the register store first, so it always goes through `run`: with a count in front (`3p`) the session's sink would put from the window's own copy, which another window may have left behind.
        if (PUT_KEYS.test(token) && !prefix.length) return (report(window, entry.session.run([token], undefined, undefined)), "take");
        // An arrow is the letter of its motion, so a count or an operator before it works as before `h`, `l`, `k` and `j`. After `f`, `r` or `"` it stays an arrow, which is no character for them, and in Replace mode it must not type a letter.
        if (token in ARROWS) {
            const { mode, parse } = entry.session.save().state;
            if (!prefix.length && !parse.wait && mode !== "replace") token = ARROWS[token]!;
        }
        if (entry.session.on_token(token) === "handled") return "take";
        if (token === "<Escape>") return prefix.length ? "take" : (end(entry), host.set_label(window, "normal"), "take");
        if (token === '"' && !prefix.length) return ((entry.quote = window.document.activeElement), "take");
        // The compose keys wait on a prefix. After a `g`, `ge`, `gE` and `gg` are vim's and every other key is theirs. After any other prefix the key is theirs too.
        const after_g = prefix.length === 1 && prefix[0] === "g" && G_KEYS.test(token);
        if (prefix.length && !after_g) return bound ? "tree" : "take";
        if (bound && !VIM_OVER_COMPOSE.test(token)) return "tree";
        report(window, entry.session.run(after_g ? ["g", token] : [token], undefined, undefined));
        return "take";
    }

    return {
        enter(window, back) {
            const entry = entries.get(window) ?? create_entry(window);
            entries.set(window, entry);
            entry.active = true;
            entry.field = window.document.activeElement;
            // The window sees the mouse in the fields, and the body's document the mouse in the body, so both listen from the start: a click that moves the focus comes before the next key.
            watch(entry, window as FieldBox["events"]);
            watch(entry, adapt(window, window.document.getElementById("messageEditor") as Element | null)?.events);
            entry.session.start(back);
            host.set_label(window, NORMAL);
        },
        press(window, event, bound, prefix) {
            const entry = entries.get(window);
            if (!entry?.active) return "tree";
            // Ctrl+[ is Escape in vim. The other chords are Thunderbird's or the compose keys', except Ctrl+R, the redo of vim.
            const typed = event_to_token(event);
            const token = typed === "<C-[>" ? "<Escape>" : typed;
            const field = window.document.activeElement;
            const found = adapt(window, field);
            watch(entry, found?.events);
            const moved = entry.field !== field;
            entry.field = field;
            if (entry.phase === "insert" && token !== "<Escape>") return (entry.session.caret_key(event as never), "pass");
            if (token === null) return "pass";
            // Tab in the body is held back as in the compose normal mode: it would type a tab into the draft.
            if (NATIVE_KEYS.test(token)) return found?.body && TAB_KEYS.test(token) ? "tree" : "pass";
            if (entry.phase === "insert") {
                entry.phase = "normal";
                entry.session.start(true);
                host.set_label(window, label_of(entry));
                return "take";
            }
            if (is_chord(token) && token !== "<C-r>") return "tree";
            // The text changed under a visual mode (an undo by Ctrl+Z, a paste, a spell check fix, the bridge): the range it holds no longer fits, so the mode starts over.
            if (entry.seen !== undefined && found && found.box.value !== entry.seen) entry.session.start();
            // A key in another field than the last one, while the label promises something the new field does not hold: Replace mode is typing, so the typing goes on there, and a visual range belongs to the field it began in, so the key only ends it. A half-typed operator is dropped by the session, and the key is a plain command of the new field. Escape still leaves vim.
            if (moved && token !== "<Escape>") {
                const { mode } = entry.session.save().state;
                if (mode === "replace" || mode.startsWith("visual")) {
                    entry.session.start();
                    if (mode === "replace") (entry.phase = "insert"), host.set_label(window, INSERT);
                    return mode === "replace" ? "pass" : "take";
                }
            }
            entry.change_before = entry.session.save().state.last_change;
            // A key that arrives while a command waits for its register runs after it, in the order typed.
            if (entry.reading) {
                hold(entry, entry.reading.then(() => void (entry.active && normal_key(window, entry, token, false, []))));
                return "take";
            }
            const verdict = normal_key(window, entry, token, bound, prefix);
            entry.seen = entry.active && entry.part?.startsWith("vim_visual") && found ? found.box.value : undefined;
            return verdict;
        },
        exit(window, closed) {
            const entry = entries.get(window);
            if (entry?.active) end(entry);
            if (closed) entries.delete(window);
        },
    };
}
