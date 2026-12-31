// Key handling on DesertBird's own pages (the help site, start and grant pages). It holds no browser global: `start_body_script` takes the window and storage as arguments, so node tests drive every path with stubs.

import type { TreeLeaf } from "../../vendor/desertfox/prefix_tree.ts";
import { event_to_token } from "../../vendor/desertfox/keys/token.ts";
import type { KeyEventLike } from "../../vendor/desertfox/keys/token.ts";
import { is_typing_element } from "../chrome/focus.ts";
import type { FocusNode } from "../chrome/focus.ts";
import { NORMAL_MODE, is_plain_printable, matcher_for_tree, report_of } from "../shared/keymap_tree.ts";
import { BODY_SCRIPT_LIVE_ATTRIBUTE, HINT_STYLE_STORAGE_KEY, KEYMAP_STORAGE_KEY, MESSAGE_SCROLL_STEP_PX, SETTINGS_STORAGE_KEY } from "../shared/protocol.ts";
import type { BodyFindReply, BodyFindRequest, BodyFindWordRequest, BodyInvokeRequest, BodyModeRequest, BodyPendingRequest, BodyYankRequest, HintAction, JsonValue } from "../shared/protocol.ts";
import { leaves_insert } from "../chrome/escape_rule.ts";
import { create_finder } from "../shared/find.ts";
import type { FindWindow, Finder } from "../shared/find.ts";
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

/** The input types that take no text, as in DesertFox's `takes_typing`. The page keys run on a focused one. A copy of `NOT_TEXT_INPUT_TYPES` in `../chrome/page_actor_child.ts`: the actor bundle may import next to nothing (`test/build.test.ts`). `is_typing_element`, which other chrome runtimes use, counts every input. */
const NON_TEXT_INPUT_TYPES = new Set(["button", "checkbox", "radio", "submit", "reset", "image", "file", "color", "range", "hidden"]);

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
    sendMessage(message: BodyInvokeRequest | BodyModeRequest | BodyPendingRequest | BodyYankRequest): Promise<unknown>;
    onMessage: { addListener(listener: (message: unknown) => Promise<BodyFindReply> | undefined): void };
}

interface BodyContext {
    window: BodyWindow;
    step_px: number;
    finder: Finder;
    hints: HintSession;
    pick(action: HintAction | undefined): void;
}

// An own page has no mail to lie about a link, so a pick clicks by script.
const click = (element: HintElement) => element.click();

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

// The tree of the keymap record an own page runs: the page keys with find and hints.
const TREE_FIELD = "own_tree";

const log_error = (error: unknown) => console.error("desertbird message keys:", error);

const INSERT_MODE = "mode.insert";

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

/** The scroll step in the stored settings, or the default when it is absent or below 1. */
function scroll_step_of(settings: unknown): number {
    const step = (settings as { message_scroll_step_px?: unknown } | null | undefined)?.message_scroll_step_px;
    return typeof step === "number" && Number.isFinite(step) && step >= 1 ? step : MESSAGE_SCROLL_STEP_PX;
}

/** The own page tree of the keymap record in storage. A record that is absent or of another shape gives null. */
function tree_of_record(record: unknown): { version: number; root: unknown } | null {
    const tree = (record as Record<string, { version?: unknown; root?: unknown } | undefined> | null | undefined)?.[TREE_FIELD];
    return typeof tree?.version === "number" ? { version: tree.version, root: tree.root } : null;
}

/** Starts the keys of one own page. A picked link, button, checkbox or radio is clicked by script. A yank sends the text to the background, which owns the clipboard. The tree comes from storage and follows `storage.onChanged`. Until a tree is in, the live marker stays off. */
export async function start_body_script(window: BodyWindow, storage: BodyStorage, runtime: BodyRuntime): Promise<void> {
    let matcher: ReturnType<typeof matcher_for_tree> | null = null;
    const root_element = window.document.documentElement;
    // Read once per page, so a theme change shows on the next page.
    let hint_colors = "background: #ffd33d !important;";
    let hint_letters: string | undefined;
    const hints = create_hint_session(window, click, () => hint_colors, (text) => void runtime.sendMessage({ type: "body.yank", text }).catch(log_error), () => hint_letters);
    const cancel = () => (hints.cancel(), own_labels_gone());

    // With nothing to label no labels end, so the held report goes again at once.
    function pick(action: HintAction | undefined): void {
        if (hints.begin(action)) (hidden_hold = last_report).held && report();
        else report(last_report);
    }

    const context: BodyContext = { window, step_px: MESSAGE_SCROLL_STEP_PX, finder: create_finder(() => window), hints, pick };

    // No `hints.onDone` follows labels the page draws itself, so the page hides a held panel while they show and shows it again when they end. It keeps the report from before the labels, held or not: a plain one sends nothing again.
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
        void best_effort(runtime.sendMessage({ type: "body.pending", keys, held, tree: "own" }));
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

    function run_leaf(leaf: TreeLeaf, typed_count: number | undefined): void {
        for (const step of leaf.steps) {
            const count = typed_count ?? step.invocation.count ?? 1;
            if (step.invocation.id === INSERT_MODE) (reset_sequence(), cancel(), set_insert(true));
            else if (step.runs_in === "message") ACTIONS[step.invocation.id]?.(context, count, step.invocation.args ?? {});
            // The background checks the command and its args again. A refusal there is shown as a notification.
            else if (step.runs_in === "background") {
                // The command line takes the keys, so a hold must not wait behind it.
                if (step.invocation.id === "cmdline.open") reset_sequence();
                runtime.sendMessage({ type: "body.invoke", command: step.invocation.id, args: (step.invocation.args ?? {}) as Record<string, JsonValue>, count }).catch(log_error);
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

    // A focused select swallows every key: Escape does not leave it and j/k only type-ahead.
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
        if (context.hints.active()) return on_hint_key(event);
        if (!matcher || token === null) return;
        if (insert) return void (token === "<Escape>" || token === "<C-[>" ? escaped = event : undefined);
        const target = event.target as FocusNode | null;
        if (target?.localName === "select" && on_select_key(event, target as unknown as SelectNode)) return reset_sequence();
        const textless_input = target?.localName === "input" && NON_TEXT_INPUT_TYPES.has((target as { type?: string }).type ?? "");
        // Read before the blur below, whose window listener resets the sequence.
        const was_pending = reported !== "";
        // Escape does nothing to such an input natively, so the page keys leave it.
        if (textless_input && token === "<Escape>") (target as unknown as { blur(): void }).blur();
        if (!textless_input && is_typing_element(target)) return reset_sequence();
        // Escape ends a half-typed sequence or count. With a sequence pending it is cancelled too. With none pending it goes on to Thunderbird, which may use it.
        if (token === "<Escape>") {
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
        if (result.kind_ === "match") run_leaf(result.leaf, result.count);
    }

    function install(record: unknown): void {
        const tree = tree_of_record(record);
        try {
            matcher = tree && matcher_for_tree(tree);
        } catch (error) {
            log_error(error);
            matcher = null;
        }
        if (matcher) root_element.setAttribute(BODY_SCRIPT_LIVE_ATTRIBUTE, "");
        else {
            root_element.removeAttribute(BODY_SCRIPT_LIVE_ATTRIBUTE);
            cancel();
        }
        // The new matcher holds nothing, so labels already up end with no held panel.
        reset_sequence();
    }

    window.addEventListener("keydown", on_keydown, true);
    // In the bubble phase, after the page's own handlers: an Escape one of them used keeps insert mode.
    window.addEventListener("keydown", (event) => leaves_insert(escaped, event) && set_insert(false), false);
    // A half-typed sequence must not wait across a tab switch. It ends before the labels end below, so their end sends no held report after the hud closed the panel for the switch.
    window.addEventListener("blur", () => (reset_sequence(), set_insert(false)), true);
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
    const stored = await storage.get([KEYMAP_STORAGE_KEY, SETTINGS_STORAGE_KEY, HINT_STYLE_STORAGE_KEY]);
    hint_colors = (stored[HINT_STYLE_STORAGE_KEY] as string | undefined) ?? hint_colors;
    context.step_px = scroll_step_of(stored[SETTINGS_STORAGE_KEY]);
    const letters = (stored[SETTINGS_STORAGE_KEY] as { hint_letters?: unknown } | undefined)?.hint_letters;
    hint_letters = typeof letters === "string" && letters.length >= 2 ? letters.toLowerCase() : undefined;
    install(stored[KEYMAP_STORAGE_KEY]);
}
