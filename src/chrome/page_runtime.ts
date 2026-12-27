// Key handling in the tabs of the main window that are not the mail tab, in the mail tab's reading pane and in a message window. It holds no Thunderbird global: the parent hands in a `PageDeps`, so node tests drive every path with fakes.

import type { JsonValue, KeyPosition, KeysEvent } from "../shared/protocol.ts";
import { event_to_token } from "../../vendor/desertfox/keys/token.ts";
import { NORMAL_MODE, is_plain_printable, matcher_for_tree, report_of } from "../shared/keymap_tree.ts";
import { hint_key_sequences, is_typed_character } from "../shared/hint_hold.ts";
import type { MatchResult } from "../../vendor/desertfox/keys/matcher.ts";
import { leaves_insert } from "./escape_rule.ts";
import type { KeydownEvent, KeyTarget, WindowListener } from "./runtime.ts";
import type { Situation } from "./readable_focus.ts";
import type { KeyEventTargets } from "./focus.ts";

export interface PageDeps<Window> {
    /** Calls `on_load_window` for each main window already open and for each one opened later. */
    register_window_listener(listener: WindowListener<Window>): void;
    unregister_window_listener(): void;
    open_windows(): Window[];
    /** Where the key listener goes. It must sit above the window, so this bundle sees a key before the key runtime does. */
    key_target_of(window: Window): KeyTarget;
    situation_of(window: Window, event: KeyEventTargets): Situation;
    /** Whether the window is a message window, whose message keys are message mode's (the window tree). */
    is_message_window(window: Window): boolean;
    /** The MailExtension ids of the message the front tab shows, read when the key is pressed. */
    message_ids_of(window: Window): number[];
    /** Whether the front tab is a message tab, the mail tab or a message window. */
    shows_message(window: Window): boolean;
    /** Runs a reading action of the front tab's document: a scroll, or in a message a find step. An id it has no action for does nothing. */
    scroll(window: Window, id: string, count: number | undefined): void;
    on_tab_select(window: Window, listener: () => void): () => void;
    on_window_blur(window: Window, listener: () => void): () => void;
    /** Whether the focus sits in the overlay's browser while its page is not ready. Plain keys are dropped then, whatever the hold timer says. */
    overlay_is_loading(window: Window): boolean;
    /** Takes the focus out of the text field that has it. */
    blur_focused(window: Window): void;
    /** The page actor, once it runs. */
    child(): ChildPort | null;
    /** Moves the focus for a pane command, inside the key's own handler: a move through the background would come after the next key. True when a pane took the focus, false when none did, and null when the command is no pane move or the front tab is not the mail tab. */
    run_pane_key(window: Window, id: string, args: object | undefined): boolean | null;
    /** The focused pane and the shown folder, for the event of a key. Empty when the front tab is not the mail tab. */
    key_position(window: Window): KeyPosition;
    window_id_of(window: Window): number;
    /** How many hint picks have ended in the window. A change since a hold began means the labels came and went, so the hold ends. */
    hints_done_of(window: Window): number;
    /** When the hold of a hint pick after a typo ends, in `now` time. NaN or 0 with none. */
    hint_hold_ends_at(window: Window): number;
    /** Calls `listener` each time the front message tab, the mail tab's reading pane or a message window shows a message (Thunderbird's `MsgLoaded`), with whether Thunderbird goes on to load the web page of that feed item. Returns the stop. */
    on_message_loaded(window: Window, listener: (loads_web_page: boolean) => void): () => void;
    /** Calls `listener` after each focus move inside the window. Returns the stop. */
    on_focus_in(window: Window, listener: () => void): () => void;
    /** Milliseconds, for the hold timeout. */
    now(): number;
    emit(event: KeysEvent): void;
}

/** A key the page actor's child took in a web page or another add-on's page, as an event that cancels nothing: the child already did. `field` tells whether a text field had the focus, and `defaultPrevented` whether the page used an Escape. `message` tells that the page is a message body's (a feed item's web page), so the key runs as a message key. */
export interface ChildKey extends KeydownEvent {
    field: boolean;
    message: boolean;
}

/** The page actor as the runtime sees it. Each call names the window and acts on the page of its front tab. */
export interface ChildPort {
    /** Whether the child of the front tab's page is on and has the focus, so the chrome leaves every key of that page to it. */
    takes_keys(window: unknown): boolean;
    /** Hands the insert flag of the window to its children. Called on every set, so each reset of the sequence reaches them. */
    set_insert(window: unknown, on: boolean): void;
    /** Each answers false when the front tab's page has no child, so the chrome acts on its own documents. The parent's `scroll` and `blur_focused` ask these first. */
    scroll(window: unknown, id: string, count: number | undefined): boolean;
    blur(window: unknown): boolean;
}

export interface PageRuntime {
    /** Runs a key from the page actor's child as the front tab's own, as a message key when the child sits in a message body. It never runs a command that takes the message away. Null tells that the front tab's child said hello (a new page, or a key typed in the page's field), which ends insert mode, the half-typed sequence and its key list, as a tab change does. */
    on_child_key(window: unknown, key: ChildKey | null): void;
    install(trees: { page: { version: number; root: unknown }; message: { version: number; root: unknown }; window: { version: number; root: unknown }; typing: { version: number; root: unknown } }, hold_commands?: readonly string[]): void;
    /** Opens the load wait of the window with that id for a command a command line starts, as the key path does for a key. Does nothing for a command that loads no other message, an unknown window or a front tab that is not a message. */
    wait_for_load(window_id: number, command: string): void;
    shutdown(): void;
}

// How long plain keys are dropped after a command that opens the overlay. The same wait as the mail runtime, which shares no state with this bundle.
const HOLD_MS = 1500;

// The commands that take the message out of its folder.
const TAKES_MESSAGE_AWAY = ["msg.delete", "msg.archive", "msg.move", "msg.snooze"];
// A key of the page actor's child never runs one of these, not even after a load wait: the child runs in the web page's process, and a compromised process could send any key. Undo moves mail back out of the folder it sits in now. It loads no other message, so it stays out of the load wait.
const BARRED_FROM_PAGE = [...TAKES_MESSAGE_AWAY, "msg.undo"];
// The wait after a command that loads another message: the keys typed while it loads run once it shows, so none acts on the message the command left. A step moves on, and Thunderbird shows the next message after a delete, an archive or a move takes the shown one away. A command that loads nothing (a step at the last message) ends the wait by the cap: the next key or load after it drops the waiting keys and the sequence.
const LOADS_ANOTHER_MESSAGE = ["step.message", ...TAKES_MESSAGE_AWAY];
const LOAD_WAIT_MS = 1000;
const MAX_WAITING_KEYS = 16;
// The named keys of a sequence or a hold (`] Space u`, a Backspace, the Escape that ends a hold) wait with the plain keys. A replay cannot give a cancelled key back to Thunderbird, so every other named key and every chord runs at once: Delete, the arrows and Ctrl+W still reach it.
const WAITING_NAMED_KEYS = ["<Space>", "<Backspace>", "<Escape>"];

const KEY_LIST = "help.whichkey";
const CLOSE_TAB = "tab.close";

// A count or a register is no start of a pick, though the matcher waits at the root for it.
const reaches_hint = (result: MatchResult): boolean => hint_key_sequences(result.kind_ === "match" ? result.leaf : result.kind_ === "pending" && result.typed_.length ? result.node : {}).length > 0;

export function create_page_runtime<Window>(deps: PageDeps<Window>): PageRuntime {
    const hooked = new Map<Window, { target: KeyTarget; handler: (event: KeydownEvent) => void; settle: (event: KeydownEvent) => void; reset_typing: () => void; stop_listening: (() => void)[] }>();
    let matcher: ReturnType<typeof matcher_for_tree> | null = null;
    // A message tab and the reading pane take the message tree, so their keys and their meaning follow the message's.
    let message_matcher: ReturnType<typeof matcher_for_tree> | null = null;
    // A message window takes the message mode tree. It never shows a page tab, and a message tab never runs this tree, so a window switch, which resets the sequence, is the only way between the two.
    let window_matcher: ReturnType<typeof matcher_for_tree> | null = null;
    let listening = false;
    let sequence_window: Window | null = null;
    // The windows in manual insert mode (`i`): plain keys go to the page, as in a text field. Memory only, and each window has its own.
    const insert = new Set<Window>();
    const set_insert = (window: Window, on: boolean) => {
        if (insert.has(window) !== on) deps.emit({ command: "mode", mode: on ? "insert" : "normal", windowId: deps.window_id_of(window) });
        // Pushed on every call, not only on a change: a tab change or a window blur ends the half-typed sequence, and the push starts the child's walk over too.
        deps.child()?.set_insert(window, on);
        insert[on ? "add" : "delete"](window);
    };
    // The keys that run in a text field: `<Escape>` leaves it, `<A-j>` and `<A-k>` switch tab. Plain keys are never fed, since in a field they are text.
    let typing_matcher: ReturnType<typeof matcher_for_tree> | null = null;
    // The Escape event the capture handler matched. The bubble handler leaves only for the same event, once Thunderbird's own handlers have run: a key one of them used (clearing the quick filter, cancelling an inline edit) has `defaultPrevented` and stays theirs.
    let escaped: KeydownEvent | null = null;
    // Whether that Escape was typed in a text field. In insert mode with no field focused it only leaves the mode, and the focused element (a remote browser, say) keeps the focus.
    let escaped_in_field = false;
    let hold_commands = new Set<string>();
    let hold_until = 0;
    // The picks ended when an f hold began, or null for a hold of the command line, which a hint pick never ends.
    let hints_done_at_hold: number | null = 0;
    // Whether the last report left the panel open. The next key then reports its end, unless it extends the typed prefix.
    let key_list_shown = false;
    // Whether the last key left a hold open. A message that shows with no key ends every other sequence.
    let held_open = false;
    // The windows waiting for the message a command loads, with the keys typed since, the message shown at the command and the end of the cap. A key waits as its `key`, `repeat` and whether the page actor's child sent it: a key typed in the body is an event of a window the load destroys, and reading it after the load throws.
    // `for_page` marks a wait that outlived the load of a feed item whose web page is still to come: the page's child replays its keys. `from_page` marks a wait a key of a page's child opened.
    const waits = new Map<Window, { keys: { key: string; repeat: boolean; child: boolean }[]; shown: string; ends_at: number; for_page?: boolean; from_page?: boolean }>();
    // The message each window's last `MsgLoaded` showed. A tab change drops it: another tab shows another message, so the old id means nothing there.
    const last_shown = new Map<Window, string>();

    const open_load_wait = (window: Window, from_page = false) => waits.set(window, { keys: [], shown: String(deps.message_ids_of(window)), ends_at: deps.now() + LOAD_WAIT_MS, from_page });

    const reset_matchers = () => ((held_open = false), [matcher, message_matcher, window_matcher, typing_matcher].forEach((each) => each?.reset()));

    // The wait of the window, or undefined. A wait past its cap ends here, with its keys and any sequence no hold keeps open: a held step at the last unread message loads nothing, and the next `u` must step again, not undo.
    function wait_of(window: Window) {
        const wait = waits.get(window);
        if (!wait || wait.ends_at > deps.now()) return wait;
        waits.delete(window);
        if (sequence_window === window && !held_open) (end_key_list(window), reset_matchers());
        return undefined;
    }

    // Thunderbird reports the message it shows. A load of the message the step left (one that was still loading) ends no wait. A second load of the message last shown changes nothing either, so it keeps the half-typed sequence a replay left. The keys run in order, and a step among them opens the next wait, which takes the rest.
    function on_message_loaded(window: Window, loads_web_page: boolean): void {
        const open = waits.get(window);
        // A feed item's summary can take past the cap to show, and the cap of its wait counts again from here. A wait older than twice the cap stays dropped, so no stale keys run.
        const wait = loads_web_page && open && open.ends_at + LOAD_WAIT_MS > deps.now() ? open : wait_of(window);
        const shown = String(deps.message_ids_of(window));
        if (shown === (wait ? wait.shown : last_shown.get(window))) return;
        last_shown.set(window, shown);
        if (sequence_window === window && !held_open) (end_key_list(window), reset_matchers());
        // A feed item that loads its web page shows its summary first, and its keys need the page. The wait goes on for the page's child, with the same cap from here, and its hello replays the keys.
        if (wait && loads_web_page) return void Object.assign(wait, { shown, for_page: true, ends_at: deps.now() + LOAD_WAIT_MS });
        waits.delete(window);
        replay(window, wait?.keys);
    }

    function replay(window: Window, keys: { key: string; repeat: boolean; child: boolean }[] = []): void {
        // The waiting keys are plain or named keys with no modifier, so a stand-in with the same `key` gives the same token. Nothing dispatches it, so its cancel calls do nothing, and no bubble listener sees it: a waiting Escape that leaves insert mode ends it here. It was cancelled, so no Thunderbird handler used it.
        const { keyPane } = deps.key_position(window);
        for (const { key, repeat, child } of keys) {
            const stand_in: KeydownEvent = { key, repeat, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: null, preventDefault() {}, stopPropagation() {} };
            on_keydown(window, stand_in, child ? "message" : undefined, true);
            if (escaped === stand_in) set_insert(window, false);
            // A pane move left the message. The keys behind it were typed for the other pane, and a replay can only run them in the message.
            if (deps.key_position(window).keyPane !== keyPane) return;
        }
    }

    function end_key_list(window: Window): void {
        if (key_list_shown) deps.emit({ command: "pending", keys: [], windowId: deps.window_id_of(window) });
        key_list_shown = false;
    }

    // The chrome sees each key of a page whose child takes the keys before the page does. In a message body it acts on two of them. A plain key skips the key bundle, whose reading pane rule would cancel it before the page sees it. And Thunderbird closes a message window on an Escape the page leaves, so in insert mode or under a half-typed sequence the chrome takes that Escape, which the page then never sees.
    function leave_to_child(window: Window, event: KeydownEvent, token: string): void {
        if (!deps.shows_message(window)) return;
        if (is_plain_printable(token)) event.stopPropagation();
        else if (token === "<Escape>" && deps.is_message_window(window) && (insert.has(window) || (sequence_window === window && key_list_shown))) (event.preventDefault(), event.stopPropagation(), set_insert(window, false), end_key_list(window), reset_matchers());
    }

    // `from_child` is set for a key of the page actor's child, the situation the child saw: it read the focus, where the chrome sees only the remote browser. `replayed` is set for a key that waited for a load: its stand-in has no target, so it reads no focus and runs as a message key.
    function on_keydown(window: Window, event: KeydownEvent, from_child?: Situation, replayed = false): void {
        if (!matcher || !message_matcher || !window_matcher || !typing_matcher) return;
        // A chord takes the named-key path: it runs and is cancelled only when the keymap binds it, so Thunderbird keeps every chord the keymap leaves free.
        const token = event_to_token(event);
        if (token === null) return;
        let situation: Situation = replayed ? "message" : deps.situation_of(window, event);
        // The child sends the keys it takes after the chrome saw them, so the chrome leaves them alone: a reset here would break the sequence the child is typing.
        if (from_child ? situation === "pass" : situation === "remote" && deps.child()?.takes_keys(window)) return void (from_child || leave_to_child(window, event, token));
        situation = from_child ?? situation;
        const in_pane = situation === "pane";
        if (in_pane) situation = "message";
        const in_text_field = situation === "field";
        // The focus moved to a document with its own keys, so this flag ends.
        if (insert.has(window) && situation === "typing") set_insert(window, false);
        if (insert.has(window) && situation !== "pass" && situation !== "typing") situation = "field";
        // The overlay's browser has the focus before its page can take a key, and the hold timer can run out first. Plain keys are dropped for as long as that lasts.
        if (is_plain_printable(token) && deps.overlay_is_loading(window)) return void (event.preventDefault(), event.stopPropagation());
        if (hold_until > deps.now()) {
            // The hold ends when the focus is in a text field, which the overlay's browser counts as.
            if (situation === "typing" || situation === "field" || hints_done_at_hold !== null && deps.hints_done_of(window) !== hints_done_at_hold) hold_until = 0;
            else if (situation !== "pass" && is_plain_printable(token)) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
        }
        if (situation === "pass" || situation === "typing") return (end_key_list(window), reset_matchers());
        const wait = wait_of(window);
        // A remote body is a feed item's web page whose child is not up yet (the next page loading, the old one leaving), so its keys wait too.
        if (wait && (situation === "message" || situation === "remote") && (is_plain_printable(token) || WAITING_NAMED_KEYS.includes(token))) {
            if (wait.keys.length < MAX_WAITING_KEYS) wait.keys.push({ key: event.key, repeat: event.repeat === true, child: !!from_child });
            return void (event.preventDefault(), event.stopPropagation());
        }
        const in_field = situation === "field";
        // Insert mode in the reading pane: the key goes on to Thunderbird but skips the key bundle, which swallows plain keys there. The keypress and Thunderbird's own key handling still see it.
        const skip_key_bundle = () => void (in_pane && in_field && event.stopPropagation());
        // A page of another process hides its text fields, so only a chord is safe there. In a text field a plain key is text.
        if ((in_field || situation === "remote") && is_plain_printable(token)) return (end_key_list(window), reset_matchers(), skip_key_bundle());
        // Each matcher keeps a half-typed sequence, so every one not in use starts over: a `d` typed before a text field took Escape must not wait for the second `d`.
        const in_window = deps.is_message_window(window);
        const active = in_field ? typing_matcher : situation === "message" ? (in_window ? window_matcher : message_matcher) : matcher;
        for (const each of [matcher, message_matcher, window_matcher, typing_matcher]) each === active || each.reset();
        if (sequence_window !== window) active.reset();
        sequence_window = window;
        const sequence_open = key_list_shown;
        let result = active.feed(NORMAL_MODE, token, event.repeat);
        // The page actor's child walks its own copy of the keys, which knows no hold, so the keys after the Space would never come: a web page opens none.
        if (from_child && result.kind_ !== "no_match" && result.held_) (active.reset(), (result = { kind_: "no_match" }));
        // After a hint typo the pick drops the same keys, but it listens on the window root after this bundle, so it would see them too late.
        if (is_typed_character(event) && deps.hint_hold_ends_at(window) > deps.now() && !reaches_hint(result)) return void (active.reset(), end_key_list(window), event.preventDefault(), event.stopPropagation());
        const source = situation !== "message" ? "page" : in_window ? "window" : "message";
        const report = report_of(result);
        held_open = !!report.held;
        // A leaf run in a hold reports its group before it runs, so a leaf that ends the sequence ends the panel after.
        if (result.kind_ === "pending" || report.held) {
            key_list_shown = true;
            deps.emit({ command: "pending", ...report, windowId: deps.window_id_of(window), source });
        } else if (!(result.kind_ === "match" && result.leaf.steps.some((step) => step.invocation.id === KEY_LIST))) end_key_list(window);
        // Thunderbird binds single keys of its own in a message tab (`j` is junk), so a plain key stops here whether or not it matched.
        if (result.kind_ === "no_match") {
            // Escape under an open sequence in a message window is cancelled: Thunderbird would close the window. The Space that ended a hold is spent.
            if (result.ended_ || (situation === "message" && (is_plain_printable(token) || (in_window && sequence_open && token === "<Escape>")))) (event.preventDefault(), event.stopPropagation());
            return skip_key_bundle();
        }
        if (result.kind_ === "match") {
            const steps = result.leaf.steps;
            // In a remote page only the close chord runs. The chrome cannot see a text field there, so any other chord (Ctrl+K in a web form) stays the page's own.
            if (situation === "remote" && steps.some((step) => step.runs_in !== "background" || step.invocation.args || step.invocation.id !== CLOSE_TAB)) return;
            // The whole leaf is barred, so a binding that moves and then steps does not run half.
            if (from_child && steps.some((step) => BARRED_FROM_PAGE.includes(step.invocation.id))) return;
            // A pane step behind a step the background runs goes there too, or it would run first.
            let left_for_background = false;
            for (const step of steps) {
                const { id } = step.invocation;
                const count = result.count ?? step.invocation.count;
                if (id === "mode.insert") set_insert(window, true);
                else if (id === "mode.escape") (escaped = event, (escaped_in_field = in_text_field));
                else if (step.runs_in !== "background") deps.scroll(window, id, count);
                else if (id === KEY_LIST) {
                    // The background cannot tell which tree this tab runs, so the event names it.
                    key_list_shown = true;
                    deps.emit({ command: "pending", keys: [], windowId: deps.window_id_of(window), source, root: true });
                } else {
                    if (hold_commands.has(id)) {
                        hold_until = deps.now() + HOLD_MS;
                        hints_done_at_hold = id.startsWith("hint.") ? deps.hints_done_of(window) : null;
                        // The command line takes the keys from here, so a hold must not wait behind it. A hint pick keeps the hold: its labels take the keys, and the group is back when they end.
                        if (hints_done_at_hold === null) (active.reset(), (held_open = false), end_key_list(window));
                    }
                    if (LOADS_ANOTHER_MESSAGE.includes(id) && situation === "message") open_load_wait(window, !!from_child);
                    const args = (step.invocation.args ?? {}) as Record<string, JsonValue>;
                    // Read before the focus moves. A step behind one the background runs acts on what that step leaves, so it carries none.
                    const position = left_for_background ? null : deps.key_position(window);
                    const moved = left_for_background ? null : deps.run_pane_key(window, id, args);
                    if (!moved) {
                        left_for_background = true;
                        deps.emit({ command: id, args, count: count ?? 1, windowId: deps.window_id_of(window), messageIds: situation === "message" ? deps.message_ids_of(window) : [], ...position, ...(moved === false && { refused: true }) });
                    }
                }
            }
        }
        if (event === escaped) return;
        event.preventDefault();
        event.stopPropagation();
    }

    function hook(window: Window): void {
        if (hooked.has(window)) return;
        const handler = (event: KeydownEvent) => on_keydown(window, event);
        const settle = (event: KeydownEvent) => {
            if (!leaves_insert(escaped, event)) return;
            const was_insert = insert.has(window);
            set_insert(window, false);
            escaped_in_field && deps.blur_focused(window);
            // Thunderbird closes a message window on an Escape nobody cancelled. Cancelling here, not at capture, keeps leaves_insert reading the Escape as unused.
            if (was_insert && event.key === "Escape" && deps.is_message_window(window)) event.preventDefault();
        };
        const reset_typing = () => {
            waits.delete(window);
            set_insert(window, false);
            reset_matchers();
            hold_until = 0;
            key_list_shown = false;
        };
        // A click on the tab bar sends no key, so no key handler can end the sequence. `g`, a click away and back, then `g` would run `gg`.
        // A click or a command can move the focus out of the reading pane to the thread list, where the key bundle owns the mode label and repaints it only on a change of its own. No key of this runtime ends the sequence there either: `d`, the list, the pane and `d` would delete.
        const on_focus_in = () => {
            if (deps.situation_of(window, { target: null }) !== "pass") return;
            if (insert.has(window)) set_insert(window, false);
            if (sequence_window === window) (end_key_list(window), reset_matchers());
        };
        const stop_listening = [deps.on_tab_select(window, () => (last_shown.delete(window), reset_typing())), deps.on_window_blur(window, () => {
            // A step from a feed page swaps the focused web page for the item's summary, and the window blurs on the way. The wait for the next page outlives that blur.
            const wait = waits.get(window);
            reset_typing();
            if (wait?.from_page) waits.set(window, wait);
        }), deps.on_message_loaded(window, (loads_web_page) => on_message_loaded(window, loads_web_page)), deps.on_focus_in(window, on_focus_in)];
        const target = deps.key_target_of(window);
        hooked.set(window, { target, handler, settle, reset_typing, stop_listening });
        target.addEventListener("keydown", handler, true);
        target.addEventListener("keydown", settle, false);
    }

    function unhook(window: Window): void {
        const entry = hooked.get(window);
        if (!entry) return;
        entry.target.removeEventListener("keydown", entry.handler, true);
        entry.target.removeEventListener("keydown", entry.settle, false);
        set_insert(window, false);
        waits.delete(window);
        last_shown.delete(window);
        for (const stop of entry.stop_listening) stop();
        hooked.delete(window);
        if (sequence_window === window) sequence_window = null;
    }

    return {
        on_child_key(window, key) {
            if (key) (on_keydown(window as Window, key, key.field ? "field" : key.message ? "message" : "page"), hooked.get(window as Window)?.settle(key));
            else {
                // A new page starts fresh, then runs the keys that waited for it.
                const wait = wait_of(window as Window);
                end_key_list(window as Window);
                hooked.get(window as Window)?.reset_typing();
                if (wait && (wait.for_page || String(deps.message_ids_of(window as Window)) !== wait.shown)) replay(window as Window, wait.keys);
            }
        },
        install(trees, hold = []) {
            matcher = matcher_for_tree(trees.page);
            message_matcher = matcher_for_tree(trees.message);
            window_matcher = matcher_for_tree(trees.window);
            typing_matcher = matcher_for_tree(trees.typing);
            hold_commands = new Set(hold);
            if (listening) return;
            listening = true;
            deps.register_window_listener({ on_load_window: hook, on_unload_window: unhook });
            // The registration reports open windows too. Hooking them again is a no-op and covers a host that does not.
            for (const window of deps.open_windows()) hook(window);
        },
        wait_for_load(window_id, command) {
            const window = [...hooked.keys()].find((each) => deps.window_id_of(each) === window_id);
            if (window && LOADS_ANOTHER_MESSAGE.includes(command) && deps.shows_message(window)) open_load_wait(window);
        },
        shutdown() {
            for (const window of [...hooked.keys()]) unhook(window);
            insert.clear();
            typing_matcher = null;
            if (listening) deps.unregister_window_listener();
            listening = false;
            matcher = null;
            message_matcher = null;
            window_matcher = null;
            hold_until = 0;
            sequence_window = null;
        },
    };
}
