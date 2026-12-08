// Key handling in a message document. It holds no browser global: `start_body_script` takes the window and storage as arguments, so node tests drive every path with stubs.

import type { TreeLeaf } from "../../vendor/desertfox/prefix_tree.ts";
import { event_to_token } from "../../vendor/desertfox/keys/token.ts";
import type { KeyEventLike } from "../../vendor/desertfox/keys/token.ts";
import { is_typing_element } from "../chrome/focus.ts";
import type { FocusNode } from "../chrome/focus.ts";
import { NORMAL_MODE, is_plain_printable, matcher_for_tree, report_of } from "../shared/keymap_tree.ts";
import { BODY_SCRIPT_LIVE_ATTRIBUTE, BODY_SCRIPT_STARTING_ATTRIBUTE, BODY_SCRIPT_STARTING_MS, BODY_SCRIPT_STARTING_NAMED_KEYS, HINT_STYLE_STORAGE_KEY, KEYMAP_STORAGE_KEY, MESSAGE_SCROLL_STEP_PX, SETTINGS_STORAGE_KEY } from "../shared/protocol.ts";
import type { BodyFindReply, BodyFindRequest, BodyFindWordRequest, BodyHintsRequest, BodyInvokeRequest, BodyModeRequest, BodyOpenLinkRequest, BodyPendingRequest, BodyTreeField, BodyTreeReply, BodyTreeRequest, BodyYankRequest, HintAction, JsonValue } from "../shared/protocol.ts";
import { leaves_insert } from "../chrome/escape_rule.ts";
import { create_finder } from "./body_find.ts";
import type { FindWindow, Finder } from "./body_find.ts";
import { create_hint_session } from "./body_hints.ts";
import type { HintElement, HintSession, HintWindow } from "./body_hints.ts";
import { best_effort } from "../shared/swallow.ts";

export interface BodyKeyEvent extends KeyEventLike {
    target: unknown;
    /** False for an event that page script dispatched. */
    isTrusted: boolean;
    defaultPrevented?: boolean;
    repeat?: boolean;
    preventDefault(): void;
    stopPropagation(): void;
}

/** The part of a select element the own page keys use. */
interface SelectNode {
    selectedIndex: number;
    options: { length: number };
    blur(): void;
    dispatchEvent(event: Event): boolean;
}

export interface BodyWindow extends FindWindow, HintWindow {
    addEventListener(type: "keydown", listener: (event: BodyKeyEvent) => void, capture: boolean): void;
    addEventListener(type: "scroll" | "blur" | "pointerdown", listener: () => void, capture: boolean): void;
    removeEventListener(type: "keydown", listener: (event: BodyKeyEvent) => void, capture: boolean): void;
    scrollBy(options: { top?: number; left?: number; behavior: "instant" }): void;
    scrollTo(options: { top?: number; left?: number; behavior: "instant" }): void;
    document: HintWindow["document"] & { body: unknown; documentElement: { scrollHeight: number; setAttribute(name: string, value: string): void; removeAttribute(name: string): void } };
}

export interface BodyStorage {
    get(keys: string[]): Promise<Record<string, unknown>>;
    onChanged: { addListener(listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void };
}

/** The ways to reach the background page: send a request, and answer the ones it sends. */
export interface BodyRuntime {
    sendMessage(message: BodyHintsRequest | BodyInvokeRequest | BodyModeRequest | BodyOpenLinkRequest | BodyPendingRequest | BodyTreeRequest | BodyYankRequest): Promise<unknown>;
    onMessage: { addListener(listener: (message: unknown) => Promise<BodyFindReply> | undefined): void };
}

interface BodyContext {
    window: BodyWindow;
    step_px: number;
    finder: Finder;
    hints: HintSession;
    pick(action: HintAction | undefined): void;
}

type Action = (context: BodyContext, count: number, args: Record<string, unknown>) => void;

// Pixels of one `h` or `l`, the step of DesertFox.
const SIDEWAYS_PX = 50;

const scroll_by = (side: "top" | "left", pixels_of: (context: BodyContext) => number): Action => (context, count) => context.window.scrollBy({ [side]: pixels_of(context) * count, behavior: "instant" });
const half_page = ({ window }: BodyContext) => window.innerHeight / 2;
const whole_page = ({ window }: BodyContext) => window.innerHeight;

// The fixed table of what a leaf of this document may run. An id that is not here does nothing. The null prototype keeps an id such as `constructor` from finding an inherited property.
const ACTIONS: Record<string, Action> = {
    __proto__: null as never,
    "message.scroll_down": scroll_by("top", ({ step_px }) => step_px),
    "message.scroll_up": scroll_by("top", ({ step_px }) => -step_px),
    "message.half_page_down": scroll_by("top", half_page),
    "message.half_page_up": scroll_by("top", (context) => -half_page(context)),
    "message.page_down": scroll_by("top", whole_page),
    "message.page_up": scroll_by("top", (context) => -whole_page(context)),
    "message.scroll_left": scroll_by("left", () => -SIDEWAYS_PX),
    "message.scroll_right": scroll_by("left", () => SIDEWAYS_PX),
    "message.edge_left": ({ window }) => window.scrollTo({ left: -1e9, behavior: "instant" }),
    "message.edge_right": ({ window }) => window.scrollTo({ left: 1e9, behavior: "instant" }),
    "message.top": ({ window }) => window.scrollTo({ top: 0, behavior: "instant" }),
    "message.bottom": ({ window }) => window.scrollTo({ top: window.document.documentElement.scrollHeight, behavior: "instant" }),
    "message.find_next": ({ finder }) => finder.step(false),
    "message.find_prev": ({ finder }) => finder.step(true),
    "hint.pick": ({ pick }, _count, args) => pick(args["action"] as HintAction | undefined),
};

export type TreeField = BodyTreeField | "own_tree";

const log_error = (error: unknown) => console.error("desertbird message keys:", error);

const INSERT_MODE = "mode.insert";

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

// About a fast burst of keys. A queue that fills up drops the rest, still cancelled.
const MAX_QUEUED_KEYS = 16;

/** The scroll step in the stored settings, or the default when it is absent or below 1. */
function scroll_step_of(settings: unknown): number {
    const step = (settings as { message_scroll_step_px?: unknown } | null | undefined)?.message_scroll_step_px;
    return typeof step === "number" && Number.isFinite(step) && step >= 1 ? step : MESSAGE_SCROLL_STEP_PX;
}

/** The keymap record in storage, read for the tree of this document: a message document reads `message_tree`, one in a message window `window_tree` and an own page `own_tree`. A record that is absent or of another shape gives null. */
function tree_of_record(record: unknown, tree_field: TreeField): { version: number; root: unknown } | null {
    const tree = (record as Record<string, { version?: unknown; root?: unknown } | undefined> | null | undefined)?.[tree_field];
    return typeof tree?.version === "number" ? { version: tree.version, root: tree.root } : null;
}

/** Starts the keys of one message document. `open_pick` runs on a picked link or button. A yank sends the text to the background, which owns the clipboard. The default asks the background for a trusted Enter. A page of the add-on passes a script click: it has no mail to lie about a link, and the trusted Enter is refused outside the message pane. The tree comes from storage and follows `storage.onChanged`. Until a tree is in, the live marker stays off. `first_tree` is the first answer to `body.tree`, waited for before the keys go live, so a hold it hands over is open before the first key. Keys typed before then are queued and run after the hold opens. Resolves to a switch for a later answer. */
export async function start_body_script(window: BodyWindow, storage: BodyStorage, runtime: BodyRuntime, open_pick: (element: HintElement) => void = () => void runtime.sendMessage({ type: "body.open_link" }).catch(log_error), tree_field: TreeField = "message_tree", parent_pick: (action: HintAction | undefined) => Promise<number> = async () => -1, first_tree?: Promise<unknown>): Promise<(answer: unknown) => void> {
    let matcher: ReturnType<typeof matcher_for_tree> | null = null;
    const root_element = window.document.documentElement;
    // From the first line the document owns its keys: `pages.js` leaves them to a starting document, so none runs at the window root while this script waits for its tree. Undefined once the keys went live.
    const started_at = Date.now();
    let queued: BodyKeyEvent[] | undefined = [];
    root_element.setAttribute(BODY_SCRIPT_STARTING_ATTRIBUTE, String(started_at));
    // False once a key reached the live keys or the document lost the focus. A late hand-over then finds the document in another state, so it opens no hold.
    let hold_resumable = true;
    // Read once per document: each message loads the script anew, so a theme change shows on the next message.
    let hint_colors = "background: #ffd33d !important;";
    let hint_letters: string | undefined;
    let hold_until = 0;
    // The pick whose answer is still out. A cancel, Escape or a keymap change clears it and leaves the hold: a late answer then draws nothing, and keys typed before the parent's labels still run nothing. Only the answer of this pick ends the hold early, else the 1.5 s do.
    let asked = 0;
    const hints = create_hint_session(window, open_pick, () => hint_colors, (text) => void runtime.sendMessage({ type: "body.yank", text }).catch(log_error), () => hint_letters);
    const cancel = () => ((asked = 0), hints.cancel(), own_labels_gone());

    // `parent_pick` labels the header and the body as one set, and the parent then takes the keys. Plain keys typed before its labels show would run as commands here, so they are dropped until the answer, at most 1.5 s. The parent answers once its labels show, and they own the keys from then. An answer below 0 or a failure means the parent cannot read this body, and the body labels itself.
    function pick(action: HintAction | undefined): void {
        const held = (asked = hold_until = Date.now() + 1500);
        // The report is read at the answer, so a Backspace before it (which leaves the hold) counts. With nothing to label no labels end, so the held report goes again at once.
        const answered = (count: number) => held === asked && ((hold_until = 0), count < 0 && (hints.begin(action) ? (hidden_hold = last_report).held && report() : report(last_report)));
        void parent_pick(action).then(answered, () => answered(-1));
    }

    const context: BodyContext = { window, step_px: MESSAGE_SCROLL_STEP_PX, finder: create_finder(window), hints, pick };

    // No `hints.onDone` follows labels the body draws itself, so the body hides a held panel while they show and shows it again when they end. It keeps the report from before the labels, held or not: a plain one sends nothing again.
    let hidden_hold: ReturnType<typeof report_of> | undefined;
    function own_labels_gone(): void {
        if (hidden_hold && !hints.active()) (report(hidden_hold), (hidden_hold = undefined));
    }

    // Tells the background the typed prefix for which-key. It sends only a change, so a plain key with no sequence sends nothing. A held report always goes, since a hint pick may have hidden the panel.
    let reported = "";
    let last_report: ReturnType<typeof report_of> = { keys: [] };
    function report(next: ReturnType<typeof report_of> = { keys: [] }): void {
        const { keys, held } = (last_report = next);
        const joined = [held, ...keys].join(" ");
        if (joined === reported && !held) return;
        reported = joined;
        void best_effort(runtime.sendMessage({ type: "body.pending", keys, held, ...(tree_field === "message_tree" ? {} : { tree: tree_field === "own_tree" ? "own" : "window" }) }));
    }

    // A hold the labels hid ends with the sequence, so their end sends no held report.
    function reset_sequence(): void {
        matcher?.reset();
        hidden_hold = undefined;
        report();
    }

    // Insert mode (`i`). A blur ends it, so it does not follow the focus to another pane.
    let insert = false;
    let escaped: BodyKeyEvent | null = null;
    function set_insert(on: boolean): void {
        if (insert === on) return;
        insert = on;
        void best_effort(runtime.sendMessage({ type: "body.mode", mode: on ? "insert" : "normal" }));
    }

    function run_leaf(leaf: TreeLeaf, typed_count: number | undefined, held: string[] | undefined): void {
        for (const step of leaf.steps) {
            const count = typed_count ?? step.invocation.count ?? 1;
            if (step.invocation.id === INSERT_MODE) (reset_sequence(), cancel(), set_insert(true));
            else if (step.runs_in === "message") ACTIONS[step.invocation.id]?.(context, count, step.invocation.args ?? {});
            // The background checks the command and its args again. A refusal there is shown as a notification.
            else if (step.runs_in === "background") {
                // The command line takes the keys, so a hold must not wait behind it.
                if (step.invocation.id === "cmdline.open") reset_sequence();
                runtime.sendMessage({ type: "body.invoke", command: step.invocation.id, args: (step.invocation.args ?? {}) as Record<string, JsonValue>, count, ...(held && { held }) }).catch(log_error);
            }
        }
    }

    // While the labels show, every key is for them. A key that is not a letter or a modifier cancels them.
    function on_hint_key(event: BodyKeyEvent): void {
        event.preventDefault();
        event.stopPropagation();
        if (MODIFIER_KEYS.has(event.key)) return;
        context.hints.feed([...event.key].length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey ? { kind: "typed", letter: event.key.toLowerCase() } : { kind: "cancel" });
        own_labels_gone();
    }

    // A focused select swallows every key on an own page: Escape does not leave it and j/k only type-ahead. A select in a mail keeps its native keys, so only an own page gets this.
    function on_select_key(event: BodyKeyEvent, select: SelectNode): boolean {
        if (event.ctrlKey || event.altKey || event.metaKey) return false;
        if (event.key === "Escape") return (select.blur(), true);
        const step = event.key === "j" ? 1 : event.key === "k" ? -1 : 0;
        if (!step) return false;
        event.preventDefault();
        const index = select.selectedIndex;
        select.selectedIndex = Math.min(Math.max(index + step, 0), select.options.length - 1);
        // The page reads the choice from these events, as it does for a native arrow key.
        if (select.selectedIndex !== index) for (const type of ["input", "change"]) select.dispatchEvent(new Event(type, { bubbles: true }));
        return true;
    }

    // A script in the document can dispatch keydown events. Only a real key press may run a command.
    function on_keydown(event: BodyKeyEvent): void {
        if (!event.isTrusted) return;
        const token = event_to_token(event);
        if (queued) {
            // A chord and the other named keys pass as they would with no tree, since a replay cannot give a cancelled key back to Thunderbird. Past the bound the window root takes the keys again.
            if (token === null || !(is_plain_printable(token) || BODY_SCRIPT_STARTING_NAMED_KEYS.includes(token)) || is_typing_element(event.target as FocusNode | null) || Date.now() - started_at >= BODY_SCRIPT_STARTING_MS) return;
            if (queued.length < MAX_QUEUED_KEYS) queued.push(event);
            return void (event.preventDefault(), event.stopPropagation());
        }
        hold_resumable = false;
        if (context.hints.active()) return on_hint_key(event);
        if (!matcher || token === null) return;
        if (insert) return void (token === "<Escape>" || token === "<C-[>" ? escaped = event : undefined);
        const target = event.target as FocusNode | null;
        if (tree_field === "own_tree" && target?.localName === "select" && on_select_key(event, target as unknown as SelectNode)) return reset_sequence();
        if (is_typing_element(target)) return reset_sequence();
        if (hold_until > Date.now() && is_plain_printable(token)) return void (event.preventDefault(), event.stopPropagation());
        // Escape ends a half-typed sequence or count. With a sequence pending it is cancelled too, or Thunderbird closes a message window under the open panel. With none pending it goes on to Thunderbird, which may use it.
        if (token === "<Escape>") {
            const was_pending = reported !== "";
            asked = 0;
            reset_sequence();
            return was_pending ? (event.preventDefault(), event.stopPropagation()) : undefined;
        }
        const result = matcher.feed(NORMAL_MODE, token, event.repeat);
        // A leaf run in a hold reports its group before it runs, so a leaf that ends the sequence ends the panel after.
        report(report_of(result));
        // A chord takes the named-key path: it runs and is cancelled only when the keymap binds it, so Thunderbird keeps every chord the keymap leaves free. The Space that ended a hold is spent.
        if (result.kind_ === "no_match" && !is_plain_printable(token) && !result.ended_) return;
        // Thunderbird binds single keys such as `a` and `r`, so a plain key stops here whether or not it matched.
        event.preventDefault();
        event.stopPropagation();
        if (result.kind_ === "match") run_leaf(result.leaf, result.count, result.held_);
    }

    let last_record: unknown;
    function install(record: unknown): void {
        last_record = record;
        const tree = tree_of_record(record, tree_field);
        try {
            matcher = tree && matcher_for_tree(tree);
        } catch (error) {
            log_error(error);
            matcher = null;
        }
        asked = 0;
        if (matcher) root_element.setAttribute(BODY_SCRIPT_LIVE_ATTRIBUTE, "");
        else {
            root_element.removeAttribute(BODY_SCRIPT_LIVE_ATTRIBUTE);
            cancel();
        }
        // The new matcher holds nothing, so labels already up end with no held panel.
        reset_sequence();
    }

    window.addEventListener("keydown", on_keydown, true);
    // In a message window Thunderbird closes the window on an Escape nobody cancelled, so the Escape that leaves insert is cancelled here, after leaves_insert has judged it. Cancelling at capture would make leaves_insert read it as used.
    window.addEventListener("keydown", (event) => {
        if (!leaves_insert(escaped, event)) return;
        set_insert(false);
        if (tree_field === "window_tree" && event.key === "Escape") event.preventDefault();
    }, false);
    // A half-typed `d` must not wait across a tab switch, or `d`, `J`, `K`, `d` trashes a message. It runs before the labels end below, so their end sends no held report after the hud closed the panel for the switch.
    // A blur while starting drops the queued keys and the hold to come, as it ends both in a live document.
    window.addEventListener("blur", () => (reset_sequence(), set_insert(false), (queued &&= []), (hold_resumable = false)), true);
    // The labels sit at fixed places. They end when the page moves under them, the window loses the focus or a click lands elsewhere.
    for (const type of ["scroll", "blur", "pointerdown"] as const) window.addEventListener(type, cancel, true);
    runtime.onMessage.addListener((message) => {
        const request = message as Partial<BodyFindRequest> | null;
        if (request?.type !== "body.find") return undefined;
        if (typeof request.pattern === "string") return Promise.resolve({ found: context.finder.start(request.pattern) });
        const word_request = message as Partial<BodyFindWordRequest>;
        return word_request.source === "word" ? Promise.resolve(context.finder.start_word(word_request.backwards === true)) : undefined;
    });
    storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        if (changes[SETTINGS_STORAGE_KEY]) context.step_px = scroll_step_of(changes[SETTINGS_STORAGE_KEY].newValue);
        if (changes[KEYMAP_STORAGE_KEY]) install(changes[KEYMAP_STORAGE_KEY].newValue);
    });
    const [stored, answer] = await Promise.all([storage.get([KEYMAP_STORAGE_KEY, SETTINGS_STORAGE_KEY, HINT_STYLE_STORAGE_KEY]), first_tree]);
    hint_colors = (stored[HINT_STYLE_STORAGE_KEY] as string | undefined) ?? hint_colors;
    context.step_px = scroll_step_of(stored[SETTINGS_STORAGE_KEY]);
    const letters = (stored[SETTINGS_STORAGE_KEY] as { hint_letters?: unknown } | undefined)?.hint_letters;
    hint_letters = typeof letters === "string" && letters.length >= 2 ? letters.toLowerCase() : undefined;
    // Opens the group a held step of the document before left, as if `] Space` were typed again, with its panel.
    function take_hold(held: unknown): void {
        if (!Array.isArray(held)) return;
        const installed = hold_resumable ? matcher : null;
        const result = installed && [...held as string[], "<Space>"].map((key) => installed.feed(NORMAL_MODE, key)).pop();
        if (result?.kind_ === "pending" && result.held_) report(report_of(result));
        // With no tree, a keymap where the group no longer holds, a key already typed or a blur, the panel the load kept up must still close. A plain report would send nothing, since nothing pends.
        else ((reported = "declined"), reset_sequence());
    }

    const { tree, held } = (answer ?? {}) as Partial<BodyTreeReply>;
    if (tree) tree_field = tree;
    install(stored[KEYMAP_STORAGE_KEY]);
    take_hold(held);
    // The queued keys run as if typed after the hold opened. A queue past the bound is dropped: the window root took the later keys. A queued Escape was cancelled, so no page handler used it, and it leaves insert mode here.
    const starting_keys = queued;
    queued = undefined;
    root_element.removeAttribute(BODY_SCRIPT_STARTING_ATTRIBUTE);
    if (Date.now() - started_at < BODY_SCRIPT_STARTING_MS) for (const event of starting_keys) (on_keydown(event), escaped === event && set_insert(false));
    // A later answer comes for a message window whose background could not answer within the first wait. It switches the tree, and opens a hold it hands over only if no key came first.
    return (later) => {
        const { tree: later_tree, held: later_held } = (later ?? {}) as Partial<BodyTreeReply>;
        if (later_tree && later_tree !== tree_field) ((tree_field = later_tree), install(last_record));
        take_hold(later_held);
    };
}
