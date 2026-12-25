// The keys of a compose window: one mode per window, shared by the body and the address and subject fields. It holds no Thunderbird global: the parent hands in a `ComposeDeps`, so node tests drive every path with fakes.

import { COMPILED_KEYMAP_VERSION } from "../shared/protocol.ts";
import type { JsonValue, KeysInvocation, KeysPending } from "../shared/protocol.ts";
import type { LeafStep } from "../../vendor/desertfox/prefix_tree.ts";
import type { KeydownEvent, KeyTarget, WindowListener } from "./runtime.ts";
import type { FieldVim, VimHost, VimLabel } from "./field_vim.ts";

/** `insert` and `normal` are the compose window's own modes. A vim label is vim mode: it is the mode and the text of the status bar label at once. */
export type ComposeMode = "insert" | "normal" | VimLabel;

/** Where the focus of a compose window sits: the body editor, a text field of the header (an address input, a pill being edited, the subject), or anything else (From, the attachment list, a sidebar, the find bar), where every key passes. */
export type ComposeTarget = "body" | "field" | "other";

export const COMPOSE_FIELDS = ["to", "cc", "bcc", "subject", "body"] as const;
export type ComposeField = (typeof COMPOSE_FIELDS)[number];

/** The two Thunderbird commands the window keys run. Both open a prompt that waits in a nested event loop, so the parent runs them from a timer. */
export type ComposeCommand = "cmd_close" | "cmd_sendWithCheck";

/** A node of the compiled compose tree: a branch with children by key token, or a leaf with steps. */
interface ComposeNode {
    children?: Record<string, ComposeNode>;
    steps?: LeafStep[];
}

export interface ComposeKeyEvent extends KeydownEvent {
    repeat?: boolean;
    isComposing?: boolean;
}

export interface ComposeDeps<Window> {
    /** Calls `on_load_window` for each compose window already open and for each one opened later. */
    register_window_listener(listener: WindowListener<Window>): void;
    unregister_window_listener(): void;
    open_windows(): Window[];
    /** Where the key listener goes: above the window, so it sees a key before Thunderbird's handlers do. */
    key_target_of(window: Window): KeyTarget;
    target_of(window: Window): ComposeTarget;
    /** Whether the focused field uses Escape itself: an open address popup closes, a pill being edited goes back to its address. */
    field_takes_escape(window: Window): boolean;
    focus_field(window: Window, field: ComposeField): void;
    run_command(window: Window, command: ComposeCommand): void;
    /** Draws the mode label of the window, or removes it for null. */
    show_mode(window: Window, mode: ComposeMode | null): void;
    window_id_of(window: Window): number;
    /** Reads the vim module, on the first key that starts vim mode in any window. The same module serves every window. Throws when it does not load, and the key then does what it did before vim. */
    load_vim(host: VimHost<Window>): FieldVim<Window>;
    emit(event: KeysInvocation | KeysPending): void;
}

export interface ComposeRuntime {
    /** `allow_send` is the `compose_send` setting: while it is off the send key runs nothing. `vim_on_escape` is the setting of that name: while it is on, Escape from typing in a field starts vim mode. `vim_wrapped_rows` is the setting of that name, which vim asks for at each key. */
    install(tree: { version: number; root: unknown }, allow_send: boolean, vim_on_escape: boolean, vim_wrapped_rows: boolean): void;
    /** Runs a field jump or close in the hooked window of that id, as its key does. Throws when no such window is hooked or a jump names no field. */
    act(window_id: number, action: ComposeAction, field?: ComposeField): void;
    shutdown(): void;
}

/** What `act` may start from outside the window. Send is left out on purpose: no caller outside the keys may send. */
export type ComposeAction = "focus" | "close";
const ACT_LEAVES: Record<ComposeAction, string> = { focus: "compose.focus", close: "compose.close" };

/** The leaves the runtime runs itself. Each other leaf goes to the background. */
export const COMPOSE_CHROME_IDS = ["compose.focus", "compose.close", "compose.send", "vim.enter"] as const;

/** The token of the compiled tree for a typed character or a chord on one (`j`, `<CS-t>`), or null for a named key, which no compose key binds. Shift on a chord with a letter shows as `S` with the letter in lower case: Ctrl+Shift+T arrives as `t` with Shift held (measured), and as `T` under Caps Lock. */
export function compose_token(event: ComposeKeyEvent): string | null {
    const key = event.key;
    if ([...key].length !== 1) return null;
    const mods = (event.altKey ? "A" : "") + (event.ctrlKey ? "C" : "") + (event.metaKey ? "M" : "");
    const is_letter = key.toLowerCase() !== key.toUpperCase();
    return mods ? `<${mods}${event.shiftKey && is_letter ? "S" : ""}-${is_letter ? key.toLowerCase() : key}>` : key === " " ? "<Space>" : key;
}

// What would change the draft in normal mode. Tab and Shift+Tab move the focus in a field, and make a pill of a typed address there, so only the body holds them back (a plain-text body inserts a tab).
const EDITING_KEYS = /^(?:Enter|Backspace|Delete)$/;

const no_such = () => new Error("no such compose window, action or field");

export function create_compose_runtime<Window>(deps: ComposeDeps<Window>): ComposeRuntime {
    const hooked = new Map<Window, { target: KeyTarget; handler: (event: ComposeKeyEvent) => void }>();
    // Memory only: a window opens in insert mode, and the mode changes only on Escape and `i`, never on focus, because a draft save moves the focus.
    const modes = new Map<Window, ComposeMode>();
    let root: ComposeNode | null = null;
    // The branch of a half-typed sequence and its window. A key in another window starts over.
    let pending: ComposeNode | null = null;
    let sequence_window: Window | null = null;
    // The typed tokens of `pending`, and the ones last reported, so the background hears only a change.
    let typed: string[] = [];
    let told = "";
    let allow_send = false;
    let vim_on_escape = false;
    let vim_wrapped_rows = false;
    let listening = false;
    // Loaded on the first key that starts vim mode.
    let vim: FieldVim<Window> | null = null;
    // The keys that arrived in the `act` that runs now, by window.
    const act_keys = new Map<Window, Set<ComposeKeyEvent>>();
    const is_vim = (mode: ComposeMode | undefined) => typeof mode === "object";

    const report = (window: Window, keys: string[], root?: true) => deps.emit({ command: "pending", keys, ...(root && { root }), windowId: deps.window_id_of(window), source: "compose" });

    // Sets the half-typed sequence and reports it to the hud of its window. An empty report ends the panel.
    const set_pending = (window: Window | null, node: ComposeNode | null, tokens: string[] = []) => {
        pending = node;
        typed = node ? tokens : [];
        const keys = typed.join(" ");
        // `told` is empty until a prefix is reported, and a prefix is reported only for a window, so a null window never reaches the emit.
        if (keys === told) return;
        told = keys;
        report(window!, typed);
    };

    const set_mode = (window: Window, mode: ComposeMode) => {
        if (is_vim(modes.get(window)) && !is_vim(mode)) vim?.exit(window);
        modes.set(window, mode);
        set_pending(window, null);
        deps.show_mode(window, mode);
    };

    function run_leaf(window: Window, steps: LeafStep[]): void {
        for (const { runs_in, invocation } of steps) {
            const id = invocation.id;
            const args = (invocation.args ?? {}) as Record<string, JsonValue>;
            // The key list panel is the hud's, so the runtime asks for it with a root report. `told` then differs from every real sequence, so the next key reports an end.
            if (id === "help.whichkey") (report(window, [], true), (told = "root"));
            else if (runs_in === "background") deps.emit({ command: id, args, count: invocation.count ?? 1, windowId: deps.window_id_of(window), messageIds: [] });
            // A macro that records takes the jump along, and vim mode with it.
            else if (id !== "compose.focus" || !is_vim(modes.get(window)) || !vim!.jump(window, args["field"])) run_chrome_leaf(window, id, args["field"]);
        }
    }

    // Thunderbird can let the next keys in before a focus call returns. So the mode changes first, and they type in the new field.
    function jump_to(window: Window, field: ComposeField): void {
        // Vim keeps such keys for the end of the turn, and hands them to the new field only when it ends after the move.
        const vim_keeps_keys = is_vim(modes.get(window));
        if (!vim_keeps_keys) set_mode(window, "insert");
        deps.focus_field(window, field);
        if (vim_keeps_keys) set_mode(window, "insert");
    }

    // A jump or close from outside is a turn as a key is, so vim keeps the keys that arrive in it.
    function act_in_turn(window: Window, run: () => void): void {
        if (!vim) return run();
        const is_outermost = !act_keys.has(window);
        if (is_outermost) act_keys.set(window, new Set());
        try {
            // No key, so inside another turn it runs at once instead of waiting.
            vim.take_turn(window, { key: "Unidentified" } as ComposeKeyEvent, run);
        } finally {
            if (is_outermost) act_keys.delete(window);
        }
    }

    // The fixed table of chrome leaves, shared by the keys and `act`. Answers false when the leaf runs nothing.
    function run_chrome_leaf(window: Window, id: string, field: unknown): boolean {
        if (id === "vim.enter") enter_vim(window, false);
        else if (id === "compose.focus" && COMPOSE_FIELDS.includes(field as ComposeField)) jump_to(window, field as ComposeField);
        else if (id === "compose.close") deps.run_command(window, "cmd_close");
        else if (id === "compose.send" && allow_send) deps.run_command(window, "cmd_sendWithCheck");
        else return false;
        return true;
    }

    function replay_key(window: Window, event: ComposeKeyEvent): boolean {
        // Typed before the jump, so it is none of the new field's.
        if (act_keys.get(window)?.has(event) === false) return false;
        const is_field_text = modes.get(window) === "insert";
        on_keydown(window, event);
        return is_field_text;
    }

    // `back` is the entry from typing.
    function enter_vim(window: Window, back: boolean): void {
        if (is_vim(modes.get(window))) return;
        vim ??= deps.load_vim({ set_label: set_mode, replay: replay_key, focus_field: deps.focus_field, wrapped_rows: () => vim_wrapped_rows });
        vim.enter(window, back);
    }

    const take_event = (event: ComposeKeyEvent) => void (event.preventDefault(), event.stopPropagation());

    // An edit or a focus move can wait for the clipboard, and the next key then arrives before this one is done. Vim keeps such a key for its turn. Escape for an open popup, a composition and a focus with no keys of ours never wait.
    function on_key_event(window: Window, event: ComposeKeyEvent): void {
        act_keys.get(window)?.add(event);
        const run = () => on_keydown(window, event);
        if (!vim || event.isComposing || deps.target_of(window) === "other" || (event.key === "Escape" && deps.field_takes_escape(window))) run();
        else if (vim.take_turn(window, event, run)) take_event(event);
    }

    function on_keydown(window: Window, event: ComposeKeyEvent): void {
        if (!root || event.isComposing) return;
        const target = deps.target_of(window);
        if (target === "other" || sequence_window !== window) set_pending(sequence_window, null);
        sequence_window = window;
        if (target === "other") return;
        const take = () => take_event(event);
        const mode = modes.get(window)!;
        const token = compose_token(event);
        // A held key repeats. Only the first press runs, so a held `q` asks to close once.
        const next = token === null || event.repeat ? undefined : (pending ?? root).children?.[token];
        // The half-typed sequence as the Escape below finds it, before it ends the sequence.
        const prefix = typed;
        // An unbound chord stays Thunderbird's (Ctrl+Enter, Ctrl+S).
        const chord = event.ctrlKey || event.altKey || event.metaKey;
        if (event.key === "Escape") {
            set_pending(window, null);
            // Escape in normal mode passes, so Thunderbird still closes the find bar and a notification with it. An open address popup and a pill being edited keep their Escape in every mode.
            if (deps.field_takes_escape(window)) return;
            if (mode === "insert") {
                take();
                // A vim module that does not load leaves Escape what it was before vim.
                if (vim_on_escape) {
                    try {
                        enter_vim(window, true);
                    } catch (error) {
                        set_mode(window, "normal");
                        throw error;
                    }
                } else set_mode(window, "normal");
                return;
            }
        } else if (mode === "insert") {
            // The vim key starts vim mode from typing too, with a modifier held: a plain key bound to it still types.
            if (chord && next?.steps?.[0]?.invocation.id === "vim.enter") (enter_vim(window, false), take());
            return;
        }
        // A window in vim mode asks vim about every key, in the body as in a field.
        if (is_vim(mode)) {
            const verdict = vim!.press(window, event, !!next, prefix);
            if (verdict !== "tree") return void (verdict === "take" && (take(), set_pending(window, null)));
        }
        if (token === "i" && !pending) return void (take(), set_mode(window, "insert"));
        if (!event.repeat && (token !== null || EDITING_KEYS.test(event.key))) set_pending(window, next?.children ? next : null, [...typed, token ?? ""]);
        if (next?.steps) run_leaf(window, next.steps);
        // Any other key that would type is held back.
        if (next || (!chord && (token !== null || EDITING_KEYS.test(event.key) || (event.key === "Tab" && target === "body")))) take();
    }

    function hook(window: Window): void {
        const mode = modes.get(window) ?? "insert";
        modes.set(window, mode);
        // The listener may run once for a window that was open at the install and again when the window listener reports it, so only the label is drawn again.
        deps.show_mode(window, mode);
        if (hooked.has(window)) return;
        const target = deps.key_target_of(window);
        const handler = (event: ComposeKeyEvent) => on_key_event(window, event);
        hooked.set(window, { target, handler });
        target.addEventListener("keydown", handler, true);
    }

    function unhook(window: Window): void {
        const entry = hooked.get(window);
        if (entry) entry.target.removeEventListener("keydown", entry.handler, true);
        hooked.delete(window);
        vim?.exit(window, true);
        modes.delete(window);
        deps.show_mode(window, null);
        if (sequence_window === window) (set_pending(window, null), (sequence_window = null));
    }

    return {
        install(tree, send, on_escape, wrapped_rows) {
            if (tree.version !== COMPILED_KEYMAP_VERSION) throw new Error(`keymap version ${tree.version}`);
            root = tree.root as ComposeNode;
            allow_send = send;
            vim_on_escape = on_escape;
            vim_wrapped_rows = wrapped_rows;
            set_pending(sequence_window, null);
            // A change of the label look redraws the open windows.
            hooked.forEach((_, window) => deps.show_mode(window, modes.get(window)!));
            if (listening) return;
            listening = true;
            deps.register_window_listener({ on_load_window: hook, on_unload_window: unhook });
            for (const window of deps.open_windows()) hook(window);
        },
        act(window_id, action, field) {
            const window = [...hooked.keys()].find((each) => deps.window_id_of(each) === window_id);
            const leaf = ACT_LEAVES[action];
            if (window === undefined || leaf === undefined) throw no_such();
            // A half-typed sequence in another window ends, as a key in this window ends it, so that window's hud hears the end.
            if (sequence_window !== window) set_pending(sequence_window, null);
            let ran = false;
            act_in_turn(window, () => void (ran = run_chrome_leaf(window, leaf, field)));
            if (!ran) throw no_such();
        },
        shutdown() {
            for (const window of [...hooked.keys()]) unhook(window);
            if (listening) deps.unregister_window_listener();
            listening = false;
            root = sequence_window = pending = vim = null;
            typed = [];
            told = "";
        },
    };
}
