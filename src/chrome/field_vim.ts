// Vim editing in the text fields of a compose window, shipped as `experiment/fieldvim.sys.mjs`. `composewin.js` loads it on the first key that starts vim mode (Alt+N, or Escape while the `vim_on_escape` setting is on), so a window that never uses vim never reads it. It joins the vendored engine and session to the focused field through the adapters of `field_boxes.ts`, and holds the vim state of each window it serves.
// The compose runtime keeps the compose window's own mode. This module answers each key that arrives while that mode is vim with a verdict, and tells the runtime through `set_label` when the label changes or vim ends.

import { event_to_token, is_chord } from "../../vendor/desertfox/keys/token.ts";
import type { KeyEventLike } from "../../vendor/desertfox/keys/token.ts";
import type { Register, RegisterWrite } from "../../vendor/desertfox/vim_edit/index.ts";
import { create_session } from "../../vendor/desertfox/vim_session/session.ts";
import { payload_port } from "../../vendor/desertfox/vim_session/payload.ts";
import { keep_chain } from "../shared/swallow.ts";
import { adapt } from "./field_boxes.ts";
import type { Exec, FieldBox, FieldWindow } from "./field_boxes.ts";
import { TEXT_ONLY, body_payloads, row_boxes_of, takes_markup } from "./field_body.ts";
import { read_clipboard, write_clipboard } from "./field_clipboard.ts";
import { CLIPBOARD_REGISTER, storage_name } from "../../vendor/desertfox/register_names.ts";
import type { ComposeField } from "./compose_runtime.ts";
import type { MacroHost, Macros } from "./field_vim_macro.ts";
import type * as FieldVimMacro from "./field_vim_macro.ts";
import type * as FieldVimBlock from "./field_vim_block.ts";

declare const ChromeUtils: { importESModule(url: string): unknown };

/** What the status bar label of a window in vim mode reads, and the color of the mode it takes. Replace mode shows as INSERT until it has a label of its own. The runtime keeps a label as the mode of the window, and the label drawing reads `name` and `color` from it. */
export interface VimLabel {
    /** `VIM [N]`, `VIM [I]`, `VIM [V]`, `VIM [VL]` or `VIM [VB]`, with ` recording @a` after it while a macro records. */
    readonly name: string;
    readonly color: "normal" | "insert" | "visual";
}
const NORMAL: VimLabel = { name: "VIM [N]", color: "normal" };
const INSERT: VimLabel = { name: "VIM [I]", color: "insert" };
const VISUAL: VimLabel = { name: "VIM [V]", color: "visual" };
const VISUAL_LINE: VimLabel = { name: "VIM [VL]", color: "visual" };
const VISUAL_BLOCK: VimLabel = { name: "VIM [VB]", color: "visual" };

/** What the runtime does with a key: `take` means vim used it, `tree` means the compose keys read it, and `pass` means Thunderbird keeps it. */
export type VimVerdict = "take" | "tree" | "pass";

export interface VimKeyEvent extends KeyEventLike {
    repeat?: boolean;
}

export interface VimWindow extends FieldWindow {
    document: FieldWindow["document"] & { getElementById(id: string): ({ textContent: string | null } & Partial<Element>) | null };
    setTimeout(callback: () => void, ms: number): unknown;
    /** Thunderbird's update of its Edit menu. */
    goUpdateGlobalEditMenuItems?(): void;
}

export interface VimHost<Window> {
    /** The label of the window changed, or vim ended for it (`normal`) and the window is back in the compose normal mode. */
    set_label(window: Window, label: VimLabel | "normal"): void;
    /** Runs a key that waited, as if it was typed now. It goes back to the runtime, because the keys before it can have started a sequence of the compose keys. True when the window is in the compose insert mode, where the key is the field's to type. */
    replay(window: Window, event: VimKeyEvent): boolean | void;
    /** Moves the focus as a field jump does, and leaves the mode alone. */
    focus_field(window: Window, field: ComposeField): void;
    /** The `vim_wrapped_rows` setting as it is now. */
    wrapped_rows(): boolean;
}

export interface FieldVim<Window> {
    /** Starts vim in the field that has the focus, and sets the label of the window. `back` is the entry from typing, which steps the caret left of the last typed character as Escape does in vim. */
    enter(window: Window, back: boolean): void;
    /** `bound` is whether the compose keys bind this key now, and `prefix` the keys of the sequence they wait on (`["g"]`), empty when none. */
    press(window: Window, event: VimKeyEvent, bound: boolean, prefix: readonly string[]): VimVerdict;
    /** Runs one whole key of the window through `run`, with what the compose keys do for it. True for a key that came in the middle of another one: it did not run, and waits or is dropped. */
    take_turn(window: Window, event: VimKeyEvent, run: () => void): boolean;
    /** Runs a field jump of the compose keys inside vim mode, for the macro that records. False when none does, and then the jump is the runtime's. */
    jump(window: Window, field: unknown): boolean;
    /** Takes the window out of vim mode. The session stays, with its dot, last find and registers, until the window `closed`. */
    exit(window: Window, closed?: boolean): void;
}

// The registers of every compose window, in this one module instance. Memory only: they die with the app. Only the unnamed register and `a` to `z` are kept, as DesertFox's store does.
const registers = new Map<string, Register>();
const STORED_REGISTER = /^[a-z"]$/;

const payloads = payload_port(body_payloads);

const TOAST_MS = 4000;
const MENU_UPDATE_MS = 200;
// The parts of Thunderbird's Edit menu update that look at Paste, by the id of their command set.
const PASTE_UPDATES = /^(?:globalEditMenuItems|editMenuCommandSetAll)$/;
// Keys that move the focus or the caret of the field the way the field itself does, so vim leaves them alone.
const NATIVE_KEYS = /^<(?:S-)?(?:Tab|F\d+|Home|End|PageUp|PageDown)>$/;
const HEADER_MOVE_KEYS = /^<(?:S-)?(?:Tab|Enter)>$/;
const TAB_KEYS = /^<(?:S-)?Tab>$/;
const ARROW_KEYS = /^<(?:S-)?Arrow/;
// What a put that waits must never block: close, quit and the window switch.
const WINDOW_KEYS = /^<(?:[CM]S?-w|[CM]-q|A-F4|[AM]-Tab)>$/;
const EVENTS = ["mouseup", "input", "blur", "mousedown", "keyup", "beforeinput", "paste", "compositionstart", "commandupdate"] as const;
const VIM_G_KEYS = /^[geEjk0^$]$/;
const ARROWS: Record<string, string> = { "<ArrowLeft>": "h", "<ArrowRight>": "l", "<ArrowUp>": "k", "<ArrowDown>": "j" };
// An arrow is the letter of its motion, except for a command that waits for a character and in Replace mode, where it must not type a letter.
const letter_of_arrow: MacroHost["letter_of_arrow"] = (token, { mode, parse }) => (parse.wait || mode === "replace" ? token : (ARROWS[token] ?? token));
// Keys that vim claims although the compose keys bind them. `e` and `s` have Ctrl+E and Ctrl+S for the same jobs, and `,` is the reverse find, so the compose `,` prefix works in the compose normal mode only. The other prefixes, `g` apart, stay the compose keys'. In VIM [I] Ctrl+V pastes whatever the compose keys bind it to, and in Replace mode such a binding runs.
const VIM_OVER_COMPOSE = /^(?:[es,]|<C-v>)$/;
const VIM_CHORDS = /^<C-[rv]>$/;
const PUT_KEYS = /^[pP.]$/;
// The registers that only the session holds, so nothing has to be read for them.
const OWN_REGISTER = /[\d-]/;

type Phase = "normal" | "insert";
type Part = "vim_visual" | "vim_visual_line" | "vim_visual_block" | "vim_replace" | undefined;
const PART_LABELS: Record<NonNullable<Part>, VimLabel> = { vim_visual: VISUAL, vim_visual_line: VISUAL_LINE, vim_visual_block: VISUAL_BLOCK, vim_replace: INSERT };

// A module beside this one, read by the first key that needs it. The load is synchronous. Undefined where it failed, and the next such key tries again.
function load_part<Part>(name: string, load: () => Part): Part | undefined {
    try {
        return load();
    } catch (error) {
        console.warn(`desertbird: vim ${name}`, error);
        return undefined;
    }
}

interface Entry {
    session: ReturnType<typeof create_session<Element>>;
    /** The macros, once the first `q` or `@` has loaded them. */
    macros: Macros | undefined;
    macro_host: MacroHost;
    /** Set while the macros load and until the keys that arrived meanwhile are on their way. They wait in `held`, so none overtakes the `q` or `@`. Each load has an object of its own, and one that finds another here was left behind by its window. */
    loading: object | null;
    /** The place of a `q` or `@` whose macros did not load. The key after it names a register and must not run as a command. */
    unread_name: { place: unknown } | null;
    /** A visual mode over a mouse selection goes on, which the macros have to know when they load in it. */
    by_mouse: boolean;
    phase: Phase;
    part: Part;
    /** Set while a command waits for a register and until it ends: the keys after it wait in `held`, so none overtakes it. A read of the clipboard and a paste both let new key events in. */
    reading: Promise<void> | null;
    /** Set while a key runs, a held one included. An edit or a focus move can let new key events in, and those wait in `held`. */
    in_key: boolean;
    /** Set while the held keys go on. A new key waits behind them, also once one of them has ended vim mode. */
    releases_held: boolean;
    /** An update of the Edit menu is on its way. */
    menu_update_due: boolean;
    /** The keys that wait for another key, a put or a run, in the order typed. `place` is the box a key was typed in, or for a key typed in a run the one that run ends in, and undefined until then. A key whose box has lost the focus is dropped. */
    held: { event: VimKeyEvent; place: unknown; in_run?: boolean }[];
    /** A key that was typed in a run goes on now. The text of the run is not the user's, so such a key makes no recipient of it. */
    releases_run_key: boolean;
    /** The field a `"` was typed in while it waits for the letter of a register name: the session is told both together, so it can read the register first. A focus in another field drops it. */
    quote: Element | null;
    /** False while the window is out of vim mode, so an answer that arrives late does nothing. */
    active: boolean;
    /** The box the last key went to (the element itself for a focus with no box), so a key in another field, or in a body document that replaced the old one (none is known to happen in a compose window), is told from a key in the same. */
    field: unknown;
    /** The text of the box while a visual mode shows it, so a change from outside is seen. */
    seen: string | undefined;
    /** The block operations, once the first block key has loaded them. */
    block: FieldVimBlock.FieldBlock | undefined;
    /** The event targets this entry listens on (the window of the fields and the document of the body), with the one listener. */
    watched: Map<FieldBox["events"], (event: Event) => void>;
}

export function create_field_vim<Window extends VimWindow>(host: VimHost<Window>): FieldVim<Window> {
    const entries = new Map<Window, Entry>();

    function show_label(window: Window, entry: Entry): void {
        // The label of each key of a run would cost more than the key.
        if (!entry.active || entry.macros?.is_running()) return;
        const label = entry.phase === "insert" ? INSERT : entry.part ? PART_LABELS[entry.part] : NORMAL;
        const register = entry.macros?.recording();
        host.set_label(window, register ? { ...label, name: `${label.name} recording @${register}` } : label);
    }

    // The number of the latest status text per window: a timer clears only its own show, so an equal repeat is not cut short by the first one's timer.
    const toast_numbers = new WeakMap<Window, number>();

    // The status text of the window, which clears itself. A window with no such element shows nothing.
    function show_toast(window: Window, message: string): void {
        const status = window.document.getElementById("statusText");
        if (!status) return;
        status.textContent = message;
        const number = (toast_numbers.get(window) ?? 0) + 1;
        toast_numbers.set(window, number);
        window.setTimeout(() => void (toast_numbers.get(window) === number && status.textContent === message && (status.textContent = "")), TOAST_MS);
    }

    const place_of = (window: Window): unknown => adapt(window, window.document.activeElement)?.box ?? window.document.activeElement;

    function hold(window: Window, entry: Entry, until: Promise<unknown>): void {
        const held = (entry.reading = keep_chain(until));
        void held.then(() => {
            if (entry.reading !== held) return;
            entry.reading = null;
            release_held(window, entry);
        });
    }

    // Runs what can jump to another field. The keys that wait in the field it leaves go along.
    function take_held_along<Result>(window: Window, entry: Entry, move: () => Result): Result {
        const from = place_of(window);
        const result = move();
        for (const key of entry.held) if (key.place === from) key.place = place_of(window);
        return result;
    }

    function release_held(window: Window, entry: Entry): void {
        if (entry.in_key) return;
        entry.in_key = entry.releases_held = true;
        try {
            run_held(window, entry);
        } finally {
            entry.in_key = entry.releases_held = false;
        }
    }

    function run_held(window: Window, entry: Entry): void {
        // A held key can be a put or a run itself, and then the rest waits for that one.
        while (!entry.reading && !entry.loading && !entry.macros?.is_running() && entry.held.length) {
            const { event, place, in_run } = entry.held.shift()!;
            // A key typed before the focus moved is none of the new field's.
            if (place !== undefined && place !== place_of(window)) continue;
            // A key that throws must not keep the rest waiting.
            try {
                const token = event_to_token(event)!;
                if (in_run && HEADER_MOVE_KEYS.test(token)) {
                    const moved = entry.macros!.move_by_held_key(token);
                    if (moved === false) entry.held = [];
                    if (moved !== undefined) continue;
                }
                // The field never saw the key, and its event has no effect any more. So what the field would do with it is done here.
                // Where a key before it ended vim mode, it is the compose keys' or, after a jump, text for the new field.
                if (!entry.active || entry.phase === "insert") {
                    if (entry.active ? vim.press(window, event, false, []) !== "pass" : !take_held_along(window, entry, () => host.replay(window, event))) continue;
                    if ([...event.key].length === 1 && !is_chord(token)) entry.macro_host.exec("insertText", event.key);
                    else (entry.macros ?? (load_macros(window, entry) || undefined))?.press_key(token);
                } else if (!entry.macros?.press_native_key(token)) {
                    entry.releases_run_key = !!in_run;
                    host.replay(window, event);
                }
            } catch (error) {
                console.warn("desertbird: vim key", error);
            } finally {
                entry.releases_run_key = false;
            }
        }
    }

    // The session outlives vim mode, so the dot, the last find and the registers of the window survive a return. `exit` with `closed` drops it.
    function end(entry: Entry, closed = false): void {
        // First, because the end of a recording draws the label of a window that is still in vim mode.
        entry.active = false;
        entry.macros?.end(closed);
        // The keys typed after the one that ends vim mode are for what comes next. A load that vim mode ends under drops its keys.
        const held = entry.in_key && !entry.loading && !closed ? entry.held : [];
        Object.assign(entry, { phase: "normal", part: undefined, quote: null, unread_name: null, loading: null, by_mouse: false, seen: undefined, held, reading: null });
        for (const [target, listener] of entry.watched) for (const type of EVENTS) target?.removeEventListener(type, listener, true);
        entry.watched.clear();
        entry.session.exit();
    }

    // Thunderbird updates its Edit menu inside each call that starts or ends a selection or moves the focus. For Paste it waits for the clipboard, with new key events coming in: about 55 ms while the clipboard is empty. So the update of all edits of a key and of the keys right after it runs once, later.
    function put_off_menu_update(window: Window, entry: Entry, event: Event): void {
        if (!entry.in_key || !PASTE_UPDATES.test((event.target as Partial<Element>).id ?? "")) return;
        event.stopImmediatePropagation();
        if (entry.menu_update_due) return;
        entry.menu_update_due = true;
        window.setTimeout(() => {
            entry.menu_update_due = false;
            if (entries.get(window) === entry) window.goUpdateGlobalEditMenuItems?.();
        }, MENU_UPDATE_MS);
    }

    // The mouse, the typing and the blur of the field reach the session and the macros, which the keys alone do not tell: a click moves the caret or selects, an input event is an undo entry of an insert, and a blur ends the insert. The body has a document of its own, so the targets are looked at again at each key.
    function watch(window: Window, entry: Entry, target: FieldBox["events"]): void {
        if (!target || entry.watched.has(target)) return;
        const listener = (event: Event) => {
            if (!entry.active) return;
            if (event.type === "commandupdate") return put_off_menu_update(window, entry, event);
            // The input events of the body reach the window too. Counted twice, they would send the undo of a run past its start.
            if (event.type === "input" && target !== adapt(window, window.document.activeElement)?.events) return;
            if (event.type === "mouseup") entry.session.mouse_up_();
            else if (event.type === "input") entry.session.count_input_(event);
            if (event.type !== "blur") entry.macros?.on_event(event);
            else {
                entry.session.focus_left_();
                // A blur comes before the focus is anywhere else, and leaving the body sends no other event. Another window that takes the focus leaves it where it is here.
                if (entry.macros?.is_running() || entry.macros?.recording()) window.setTimeout(() => void (entry.active && entry.macros?.check_place(place_of(window))), 0);
            }
        };
        entry.watched.set(target, listener);
        for (const type of EVENTS) target.addEventListener(type, listener, true);
    }

    function create_entry(window: Window): Entry {
        const field = () => window.document.activeElement;
        const entry: Entry = { session: undefined as never, macros: undefined, macro_host: undefined as never, loading: null, unread_name: null, by_mouse: false, phase: "normal", part: undefined, reading: null, in_key: false, releases_held: false, menu_update_due: false, held: [], releases_run_key: false, quote: null, active: true, field: null, seen: undefined, block: undefined, watched: new Map() };
        const read_register = (name: string): Register | undefined => {
            if (OWN_REGISTER.test(name)) return entry.session.peek_().registers[name];
            if (name !== CLIPBOARD_REGISTER) return registers.get(name);
            const found = adapt(window, field());
            const say = (message: string) => void (entry.active && show_toast(window, message));
            const register = read_clipboard(!!found?.body, takes_markup(found?.box), () => say(TEXT_ONLY.notice));
            if (!register) say("No text on the clipboard");
            return register;
        };
        const exec: Exec = (command, text) => {
            const found = adapt(window, field());
            return !!found && (entry.macros?.allow_edit(found.box, text) ?? true) && (entry.block?.land_put(found, text) ?? found.exec(command, text));
        };
        entry.macro_host = {
            document: window.document,
            focus_field: (name) => {
                take_held_along(window, entry, () => host.focus_field(window, name));
                // The next key is no first one in this field.
                entry.field = place_of(window);
            },
            session: () => entry.session,
            field: () => adapt(window, field()),
            place: () => place_of(window),
            registers,
            read_register,
            letter_of_arrow,
            vim_g_keys: VIM_G_KEYS,
            exec,
            is_typing: () => entry.phase === "insert",
            end_typing: () => end_typing(window, entry),
            say: (message) => show_toast(window, message),
            label_changed: () => show_label(window, entry),
            pause: () => new Promise((resolve) => void window.setTimeout(resolve, 0)),
            run_ended: (finished) => {
                note_shown_text(window, entry);
                show_label(window, entry);
                if (!finished) return void (entry.held = []);
                for (const key of entry.held) key.place ??= place_of(window);
                release_held(window, entry);
            },
        };
        entry.session = create_session<Element>({
            key_read_: (key, before, result, secret) => {
                if (before.mode === "normal") entry.by_mouse = false;
                entry.macros?.key_read_(key, before, result, secret);
            },
            mouse_took_: (mode) => {
                entry.by_mouse = true;
                entry.macros?.mouse_took_(mode);
            },
            focused_: field,
            as_box_: (element) => adapt(window, element)?.box,
            is_secret_: () => false,
            show_toast_: (message) => show_toast(window, message),
            // The editor lands some edits its own way (a reply quote splits, two blocks join): its text stands, and the register, the dot and the undo group go on from it.
            accept_changed_: true,
            payloads_: payloads,
            row_boxes_: row_boxes_of,
            wrapped_rows_: () => host.wrapped_rows(),
            // `insert` is the typing of the field itself. `normal` is the session ending vim, as when the focus has left every box it covers.
            set_mode_: (mode) => {
                if (!entry.active) return;
                if (mode === "normal") return (end(entry), host.set_label(window, "normal"));
                entry.phase = "insert";
                show_label(window, entry);
            },
            set_part_: (part) => {
                entry.part = part;
                show_label(window, entry);
            },
            block: () => entry.block,
            load_block_: () => {
                entry.block ??= load_part("block", () => (ChromeUtils.importESModule(new URL("fieldvim_block.sys.mjs", import.meta.url).href) as typeof FieldVimBlock).create_field_block(() => adapt(window, field()), () => { const { state, ends } = entry.session.save(); return state.mode === "normal" ? undefined : ends.caret; }));
                return entry.block ? undefined : Promise.resolve({ ok: false, message: "Visual block mode did not load" });
            },
            indent: () => ({ width: 2, expand: true }),
            kept_groups_: (text) => entry.macros?.kept_groups(text),
            // A run waits for its own puts.
            hold_keys_: (until) => void (entry.macros?.is_running() || hold(window, entry, until)),
            drop_held_: () => {},
            // The clipboard is read in the callback, after the session holds the keys. Only a put asks for it, see `normal_key`.
            read_register_: (name) => Promise.resolve().then(() => {
                const running = entry.macros?.is_running();
                // A run reads the register at its name too, and there the clipboard would be read for a yank.
                if (running && name === CLIPBOARD_REGISTER && entry.session.peek_().parse.wait) return undefined;
                const register = read_register(name);
                return entry.macros ? entry.macros.allow_put(register) : register;
            }),
            write_registers_: (wrote: readonly RegisterWrite[]) => {
                for (const { name, register } of wrote) {
                    if (STORED_REGISTER.test(name)) registers.set(name, register);
                    if (name !== CLIPBOARD_REGISTER) continue;
                    try {
                        write_clipboard(register);
                    } catch (error) {
                        console.warn("desertbird: vim clipboard", error);
                        show_toast(window, "Could not copy to the clipboard");
                    }
                }
            },
            exec,
        });
        return entry;
    }

    const report = (window: Window, outcome: ReturnType<Entry["session"]["run"]>): void => {
        const show = (result: { ok: boolean; message?: string }) => void (!result.ok && result.message && show_toast(window, result.message));
        if (outcome instanceof Promise) void outcome.then(show);
        else show(outcome);
    };

    // The macros of the window. Undefined when they did not load, and false when the window left vim mode meanwhile, so the key that asked is none any more.
    function load_macros(window: Window, entry: Entry): Macros | undefined | false {
        const loading = (entry.loading = {});
        const macros = load_part("macros", () => (ChromeUtils.importESModule(new URL("fieldvim_macro.sys.mjs", import.meta.url).href) as typeof FieldVimMacro).create_macros(entry.macro_host));
        if (entry.loading !== loading) return false;
        entry.loading = null;
        if (!macros) show_toast(window, "Macros did not load");
        else if (entry.by_mouse) macros.mouse_took_("normal");
        return (entry.macros = macros);
    }

    // Lets the keys that arrived during a load go on, after the key at hand and what it does to the sequence of the compose keys.
    function release_after_load(window: Window, entry: Entry): void {
        if (!entry.held.length) return;
        const loading = (entry.loading = {});
        void Promise.resolve().then(() => {
            if (entry.loading !== loading) return;
            entry.loading = null;
            release_held(window, entry);
        });
    }

    // Reads a key as a part of `q`, `@` or the name after them, and loads the macros for the first one.
    function take_macro_key(window: Window, entry: Entry, token: string, repeats: boolean): boolean {
        const { unread_name } = entry;
        if (unread_name && repeats) return true;
        entry.unread_name = null;
        if (unread_name?.place === place_of(window)) return true;
        if (entry.macros) return entry.macros.take_key(token, repeats);
        const { mode, parse } = entry.session.peek_();
        if (!/^[q@]$/.test(token) || mode === "replace" || /\D/.test(parse.typed.join(""))) return false;
        if (repeats) return true;
        const place = place_of(window);
        const macros = load_macros(window, entry);
        if (macros === false) return true;
        // A focus that moved drops the key, as it does between the key and the name.
        if (place === place_of(window)) {
            if (macros) macros.take_key(token);
            else {
                entry.unread_name = { place };
                // The count of the command goes with it.
                if (parse.typed.length) entry.session.on_token("<Escape>");
            }
        }
        release_after_load(window, entry);
        return true;
    }

    // The key of a vim mode that is not in insert. The session reads a key while a command is half typed, or in visual and Replace mode. With nothing half typed the key is a command of the compose keys (a bound key that vim does not claim) or of the engine.
    function normal_key(window: Window, entry: Entry, token: string, bound: boolean, prefix: readonly string[], repeats: boolean): VimVerdict {
        // After a refused change the session drops every plain key until Escape and says so. No key may take another route (a put, a register name, the compose keys) meanwhile.
        if ((token === "<C-v>" || !is_chord(token)) && entry.session.save().state.blocked) {
            entry.quote = null;
            entry.session.on_token(token);
            return "take";
        }
        // `"` and the letter of a register name go to the session together, which reads the register from the store first: another window may have filled it.
        if (entry.quote) {
            const same_field = entry.quote === window.document.activeElement;
            entry.quote = null;
            if (same_field && /^[a-zA-Z]$/.test(token)) return (report(window, entry.session.run([], token, undefined)), "take");
            if (same_field) report(window, entry.session.run(['"'], undefined, undefined));
        }
        if (!prefix.length && take_macro_key(window, entry, token, repeats)) return "take";
        // A put and the `.` of one read their register first, so they always go through `run`: with a count in front (`3p`) the session's sink would put from the window's own copy, which another window or program may have left behind. A put reads the register that the session already has the name of. A visual mode reads the typed name in `on_token`.
        // The clipboard is read for a put alone. A read at its name would let a slow program hold up a yank too.
        const { mode, parse } = entry.session.save().state;
        // An append reads its register first too. In a visual mode, or with a count in front, the name comes here.
        if (parse.wait === "register" && /^[A-Z]$/.test(token)) return (report(window, entry.session.feed_key_(token, token.toLowerCase(), false)), "take");
        if (PUT_KEYS.test(token) && !prefix.length && mode === "normal" && !parse.wait && !parse.operator) {
            const name = token === "." || OWN_REGISTER.test(parse.register ?? "") ? undefined : parse.register;
            return (report(window, name ? entry.session.feed_key_(token, storage_name(name), true) : entry.session.run([token], undefined, undefined)), "take");
        }
        // A count or an operator before an arrow works as before `h`, `l`, `k` and `j`.
        if (!prefix.length) token = letter_of_arrow(token, { mode, parse });
        if (entry.session.on_token(token) === "handled") return "take";
        // While a macro records, only `q` ends the recording, so Escape does not leave vim mode under it.
        if (token === "<Escape>") return prefix.length || entry.macros?.recording() ? "take" : (end(entry), host.set_label(window, "normal"), "take");
        if (token === '"' && !prefix.length) return ((entry.quote = window.document.activeElement), "take");
        // The compose keys wait on a prefix. After a `g`, `ge`, `gE` and `gg` are vim's and every other key is theirs. After any other prefix the key is theirs too.
        const after_g = prefix.length === 1 && prefix[0] === "g" && VIM_G_KEYS.test(token);
        if (prefix.length && !after_g) return bound ? "tree" : "take";
        if (bound && !VIM_OVER_COMPOSE.test(token)) return "tree";
        report(window, entry.session.run(after_g ? ["g", token] : [token], undefined, undefined));
        return "take";
    }

    // `back` steps the caret left, as the Escape that ends typing does. The session reveals the caret after a vim key only, and that Escape is none.
    function start_session(window: Window, entry: Entry, back: boolean): void {
        entry.session.start(back);
        const box = back ? adapt(window, window.document.activeElement)?.box : undefined;
        box?.reveal_?.(box.selectionStart ?? 0);
    }

    function end_typing(window: Window, entry: Entry): void {
        entry.phase = "normal";
        start_session(window, entry, true);
        show_label(window, entry);
    }

    // The text a visual mode shows, so the next key sees a change from outside.
    function note_shown_text(window: Window, entry: Entry): void {
        const shown = entry.active && entry.part?.startsWith("vim_visual");
        entry.seen = shown ? adapt(window, window.document.activeElement)?.box.value : undefined;
    }

    function read_key(window: Window, entry: Entry, event: VimKeyEvent, bound: boolean, prefix: readonly string[]): VimVerdict {
        // Ctrl+[ is Escape in vim. The other chords are Thunderbird's or the compose keys', except Ctrl+R, the redo of vim, and Ctrl+V, its block mode.
        const typed = event_to_token(event);
        const token = typed === "<C-[>" ? "<Escape>" : typed;
        const field = window.document.activeElement;
        const found = adapt(window, field);
        watch(window, entry, found?.events);
        const place = found?.box ?? field;
        // The field is recorded only by a key that gets past the returns below: a Shift, End or Ctrl keydown must not use up the move that the next letter has to see.
        const moved = entry.field !== place;
        if (token !== null) entry.macros?.note_key(place);
        const is_running = entry.macros?.is_running();
        if (is_running || entry.loading) {
            if (token === null) return "pass";
            if (WINDOW_KEYS.test(token) && !bound) return "tree";
            if (is_running && token === "<Escape>") entry.macros!.interrupt();
            else entry.held.push({ event, place: is_running ? undefined : place, in_run: is_running! });
            return "take";
        }
        if (entry.phase === "insert" && token !== "<Escape>") {
            entry.macros?.note_typed_key(event as never, token);
            entry.session.caret_key_(event as never);
            return "pass";
        }
        if (token === null) return "pass";
        // While a put waits, the keys of vim and of the compose keys wait with it, in order. A key of the field or of Thunderbird would overtake them, and it cannot be run later, so it does nothing. The field that the focus moved to keeps its keys.
        const waits = entry.reading && !moved;
        // The session has no typing phase for Replace mode, and Ctrl+V pastes there too.
        const is_vim_chord = token === "<C-r>" || (token === "<C-v>" && entry.session.save().state.mode !== "replace");
        const is_own_chord = is_chord(token) && !is_vim_chord;
        if (waits && !bound && (is_own_chord || NATIVE_KEYS.test(token) || ARROW_KEYS.test(token))) return WINDOW_KEYS.test(token) ? "tree" : "take";
        // Tab in the body is held back as in the compose normal mode: it would type a tab into the draft.
        if (!waits) entry.macros?.note_native_key(token);
        if (NATIVE_KEYS.test(token)) return found?.body && TAB_KEYS.test(token) ? "tree" : "pass";
        if (entry.phase === "insert") {
            entry.field = place;
            entry.macros?.note_escape();
            end_typing(window, entry);
            return "take";
        }
        if (is_own_chord && !waits) return "tree";
        if (entry.reading) return (entry.held.push({ event, place }), "take");
        entry.field = place;
        // A visual mode or Replace mode that the key finds in another field than its own, or over a text that changed from outside (an undo by Ctrl+Z, a paste, a spell check fix, the bridge), no longer fits. Replace mode is typing, so the typing goes on in the new field. A visual range only ends: the key that finds it runs no command. The check for the field comes first, since the text of another field always differs. Escape still leaves vim.
        const { mode } = entry.session.save().state;
        const visual = mode.startsWith("visual");
        if (moved && token !== "<Escape>" && (mode === "replace" || visual)) {
            entry.session.start();
            if (mode === "replace") (entry.phase = "insert"), host.set_label(window, INSERT);
            return mode === "replace" ? "pass" : "take";
        }
        if (visual && !moved && entry.seen !== undefined && found && found.box.value !== entry.seen) return (entry.session.start(), "take");
        const verdict = normal_key(window, entry, token, bound, prefix, !!event.repeat);
        note_shown_text(window, entry);
        return verdict;
    }

    const vim: FieldVim<Window> = {
        enter(window, back) {
            const entry = entries.get(window) ?? create_entry(window);
            entries.set(window, entry);
            entry.active = true;
            entry.field = place_of(window);
            // The window sees the mouse in the fields, and the body's document the mouse in the body, so both listen from the start: a click that moves the focus comes before the next key.
            watch(window, entry, window as FieldBox["events"]);
            watch(window, entry, adapt(window, window.document.getElementById("messageEditor") as Element | null)?.events);
            start_session(window, entry, back);
            host.set_label(window, NORMAL);
        },
        press(window, event, bound, prefix) {
            const entry = entries.get(window);
            if (!entry?.active) return "tree";
            const verdict = read_key(window, entry, event, bound, prefix);
            // A jump, a save or a send. A lone `g` can still be vim's.
            const runs_compose_key = verdict === "tree" && (prefix.length || event_to_token(event) !== "g");
            if (!runs_compose_key || !entry.releases_run_key || !entry.macros?.has_unfinished_address()) return verdict;
            entry.held = [];
            return "take";
        },
        take_turn(window, event, run) {
            const entry = entries.get(window);
            if (!entry) return run(), false;
            if (!entry.in_key) {
                entry.in_key = true;
                try {
                    run();
                } finally {
                    entry.in_key = false;
                    release_held(window, entry);
                }
                return false;
            }
            const typed = event_to_token(event);
            const token = typed === "<C-[>" ? "<Escape>" : typed;
            // A run and a load hold keys by rules of their own. A dead key and a key of a composition have no token.
            if (token === null || WINDOW_KEYS.test(token) || !(entry.active || entry.releases_held) || entry.loading || entry.macros?.is_running()) return run(), false;
            // Its own action cannot be run later, and now it would come before the key at hand is done.
            const is_dropped = NATIVE_KEYS.test(token) || (is_chord(token) && !VIM_CHORDS.test(token));
            if (!is_dropped) entry.held.push({ event, place: place_of(window) });
            return true;
        },
        jump(window, field) {
            const entry = entries.get(window);
            return !!entry?.active && !!entry.macros?.jump(field);
        },
        exit(window, closed) {
            const entry = entries.get(window);
            if (entry?.active) end(entry, closed);
            if (closed) {
                if (entry) entry.held = [];
                entries.delete(window);
            }
            // After a jump the keys that waited are for the field it went to.
            for (const key of entry?.held ?? []) key.place = place_of(window);
        },
    };
    return vim;
}
