// The requests of the body script, which runs in a message document. A key of that document whose command lives in the background (`/` opens the command line) arrives here.

import type { Registry } from "../../vendor/desertfox/registry/define.ts";
import { check_args } from "../../vendor/desertfox/registry/check_args.ts";
import type { BodyHintsRequest, BodyInvokeRequest, BodyModeRequest, BodyOpenLinkRequest, BodyPendingRequest, BodyTreeField, BodyTreeReply, BodyTreeRequest, BodyYankRequest, HintAction, JsonValue, KeysInvocation, KeysMode } from "../shared/protocol.ts";
import type { ThemedHints } from "./handlers/hint_window.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import { MESSAGE_WINDOW_TYPE } from "./window_types.ts";
import type { NotificationsApi } from "./notify.ts";

export interface BodyRequestApi extends NotificationsApi {
    messageDisplay: { getDisplayedMessages(tab_id: number): Promise<{ id: number }[]>; onMessageDisplayed?: { addListener(listener: (tab: { id?: number; windowId?: number; type?: string }) => void): void } };
    windows: { get(window_id: number): Promise<{ type?: string }> };
}

export interface BodyRequestDeps {
    registry: Registry;
    api: BodyRequestApi;
    /** The ids of the commands a message key binds now, by default or by a user key. A request for any other command is dropped. */
    allowed: () => Promise<ReadonlySet<string>>;
    /** The Experiment that labels a message and sends the Enter of a hint pick. Absent when it failed to load: the body script then labels the body itself and leaves the Enter to the user. */
    hints?: Partial<ThemedHints> | undefined;
    /** Writes the text of a yank to the clipboard. Absent in a setup with no clipboard. */
    write_text?: ((text: string) => Promise<void>) | undefined;
    /** The hud, told which keys a message document has typed of a sequence. Absent in a setup with no hud. */
    which_key?: { on_body_pending(window_id: number, keys: string[], source: "message" | "window" | "own", held?: boolean): Promise<void>; message_loaded?(window_id: number): void } | undefined;
    /** Takes the mode a message document reports (insert mode), as the key runtimes' own mode events are taken. */
    on_mode?: ((event: KeysMode) => void) | undefined;
    /** Runs one invocation through the router and its validator. It reports its own failures and answers false for one. */
    run(invocation: KeysInvocation): Promise<boolean>;
}

const COMPOSE_WINDOW_TYPE = "messageCompose";
// The tab type of a message tab and of the one tab of a message window.
const MESSAGE_DISPLAY_TAB_TYPE = "messageDisplay";

// The one command whose key loads another message into the document that sent it, so a hold it ran in must pass to the next document.
const LOADS_NEXT_MESSAGE = "step.message";

// Long enough for a message to load and its body script to ask, short enough that a later load the user starts some other way never picks the hold up.
const HELD_STEP_LIFETIME_MS = 3000;

/** A hold the steps of one tab left for the documents they load: the group, where the next document must be to take it, and how many documents still get it. */
interface HeldStep {
    window_id: number;
    /** Unset until the window type is read, so no document can take the record before its step runs. */
    tree?: BodyTreeField;
    keys: string[];
    /** One per held step whose document has not asked yet. A second step during a load adds one, so the last document of a fast `u u` still gets the hold, whether or not the middle one ran its script. */
    owed: number;
    expires_at: number;
}

function read_invoke(message: unknown): BodyInvokeRequest | undefined {
    const request = message as Partial<Record<string, unknown>> | null;
    if (typeof request !== "object" || request === null || request["type"] !== "body.invoke") return undefined;
    const { command, args, count, held } = request;
    if (typeof command !== "string" || typeof args !== "object" || args === null || Array.isArray(args) || typeof count !== "number" || !Number.isInteger(count) || count < 1) return undefined;
    const held_keys = Array.isArray(held) && held.length > 0 && held.every((key) => typeof key === "string") ? { held: held as string[] } : {};
    return { type: "body.invoke", command, args: args as Record<string, JsonValue>, count, ...held_keys };
}

function read_pending(message: unknown): BodyPendingRequest | undefined {
    const request = message as Partial<Record<string, unknown>> | null;
    if (typeof request !== "object" || request === null || request["type"] !== "body.pending") return undefined;
    const { keys, tree, held } = request;
    return Array.isArray(keys) && keys.every((key) => typeof key === "string") ? { type: "body.pending", keys: keys as string[], ...(tree === "own" || tree === "window" ? { tree } : {}), ...(held === true && { held }) } : undefined;
}

function read_mode(message: unknown): BodyModeRequest | undefined {
    const request = message as Partial<Record<string, unknown>> | null;
    if (typeof request !== "object" || request === null || request["type"] !== "body.mode") return undefined;
    return request["mode"] === "insert" || request["mode"] === "normal" ? { type: "body.mode", mode: request["mode"] } : undefined;
}

type Sender = { tab?: { id?: number; windowId?: number }; url?: string };

// The start page sits in the message pane over a message that may stay selected, so its keys act on no message. The mail tab reports the selection as displayed.
const is_start_page_sender = (sender: Sender): boolean => /^moz-extension:\/\/[^/]+\/start\/start\.html$/.test((sender.url ?? "").split(/[?#]/)[0] ?? "");

/** Answers a runtime message of the body script, or returns undefined for a message that is not one. The window and the messages come from the sender, which a mail cannot write. */
export function create_body_requests(deps: BodyRequestDeps): (message: unknown, sender: Sender) => Promise<unknown> | undefined {
    // A new message loads into the same browser and its fresh body script starts in normal mode with no keys typed, so insert mode that a body reported ends there, and so does its which-key panel (a hold the labels of a pick outlived, say).
    // Keyed by tab, since another tab of the window may show a message while this body stays in insert mode.
    const inserting = new Map<number, number>();
    // Memory only, keyed by tab. A record lives HELD_STEP_LIFETIME_MS after its last step, also once taken, so a load event that comes after the new document asked still leaves the panel up.
    const held_steps = new Map<number, HeldStep>();
    const live_held_step = (tab_id: number): HeldStep | undefined => {
        const step = held_steps.get(tab_id);
        return step && step.expires_at > Date.now() ? step : undefined;
    };
    deps.api.messageDisplay?.onMessageDisplayed?.addListener(({ id, windowId, type }) => {
        // The held panel stays up for the document that takes the hold over. A message tab or message window takes its keys in the window handler, which ends its own panel on the load and keeps a held one.
        if (windowId !== undefined && type !== MESSAGE_DISPLAY_TAB_TYPE && !(id !== undefined && live_held_step(id))) deps.which_key?.message_loaded?.(windowId);
        const window_id = id === undefined ? undefined : inserting.get(id);
        if (id === undefined || window_id === undefined) return;
        inserting.delete(id);
        deps.on_mode?.({ command: "mode", mode: "normal", windowId: window_id });
    });

    async function invoke(request: BodyInvokeRequest, sender: Sender): Promise<unknown> {
        const { id: tab_id, windowId: window_id } = sender.tab ?? {};
        if (tab_id === undefined || window_id === undefined) return {};
        const held_step = record_held_step(request, tab_id, window_id);
        // A step that never runs, or that Thunderbird refuses, loads nothing: the document that sent it keeps its own hold, and no later load may take this step's share.
        const give_back = () => held_step && --held_step.owed <= 0 && held_steps.get(tab_id) === held_step && held_steps.delete(tab_id);
        // A compose window sends no `body.invoke` (its keys run in the chrome runtime), so it runs nothing here.
        const window_type = (await ignore_refusal(deps.api.windows.get(window_id)))?.type;
        // A window that is gone or cannot be read has no commands: the check never falls back to the larger set.
        if (window_type === undefined || window_type === COMPOSE_WINDOW_TYPE || !(await deps.allowed()).has(request.command)) return (give_back(), {});
        if (held_step) held_step.tree ??= window_type === MESSAGE_WINDOW_TYPE ? "window_tree" : "message_tree";
        // A page of the add-on is a tab with no message. The call may refuse for a page, and the key then runs with no messages.
        const message_ids = is_start_page_sender(sender) ? [] : (await deps.api.messageDisplay.getDisplayedMessages(tab_id).catch((error: unknown) => (console.error("desertbird body request:", error), []))).map((message) => message.id);
        if (!(await deps.run({ command: request.command, args: request.args, count: request.count, windowId: window_id, messageIds: message_ids }))) give_back();
        return {};
    }

    // The record goes in before the first await of `invoke`, so an Escape report that comes during the awaits finds it and ends it.
    function record_held_step(request: BodyInvokeRequest, tab_id: number, window_id: number): HeldStep | undefined {
        if (request.held === undefined || request.command !== LOADS_NEXT_MESSAGE) return undefined;
        const live = live_held_step(tab_id);
        if (live) return ((live.owed += 1), (live.expires_at = Date.now() + HELD_STEP_LIFETIME_MS), live);
        for (const [id, step] of held_steps) if (step.expires_at <= Date.now()) held_steps.delete(id);
        const step: HeldStep = { window_id, keys: request.held, owed: 1, expires_at: Date.now() + HELD_STEP_LIFETIME_MS };
        held_steps.set(tab_id, step);
        return step;
    }

    // Runs with no await between the read and the take, so two documents that ask at once never both get one share.
    function take_held_step(sender: Sender, tree: BodyTreeField): string[] | undefined {
        const { id: tab_id, windowId: window_id } = sender.tab ?? {};
        const step = tab_id === undefined ? undefined : held_steps.get(tab_id);
        if (tab_id === undefined || step === undefined) return undefined;
        if (step.expires_at > Date.now() && step.owed > 0 && step.window_id === window_id && step.tree === tree) return (step.owed -= 1, step.keys);
        // No document can take this record, yet the load kept its panel up, showing a hold that nothing has.
        held_steps.delete(tab_id);
        deps.which_key?.message_loaded?.(step.window_id);
        return undefined;
    }

    async function tree_answer(sender: Sender): Promise<BodyTreeReply> {
        const tree = await tree_field_of(sender);
        const held = take_held_step(sender, tree);
        return held ? { tree, held } : { tree };
    }

    // The Enter goes to the window of the sender and no other, so a mail that fakes this message can at worst press Enter on its own link.
    async function open_link(sender: Sender): Promise<unknown> {
        if (sender.tab?.windowId !== undefined) await deps.hints?.sendEnter?.({ windowId: sender.tab.windowId });
        return {};
    }

    // One label set over the header and the body. The action passes the command's own validator, as from any other source. -1 hands the labels back to the body script. The tab goes along: the theme read and the trip to the parent take time, and the parent answers 0 when another tab is in front by then.
    async function hints_pick(request: Partial<BodyHintsRequest>, sender: Sender): Promise<number> {
        const command = deps.registry.get("hint.pick");
        const checked = command && check_args(command, { action: request.action });
        const { id: tab_id, windowId: window_id } = sender.tab ?? {};
        if (!checked?.ok || tab_id === undefined || window_id === undefined || !deps.hints?.pick) return -1;
        return deps.hints.pick({ windowId: window_id, tabId: tab_id, action: checked.args["action"] as HintAction, place: "message" });
    }

    // A message window runs message mode. A sender with no window, or a window that is gone, gets the message keys.
    async function tree_field_of(sender: Sender): Promise<BodyTreeField> {
        const window_id = sender.tab?.windowId;
        const window = window_id === undefined ? undefined : await ignore_refusal(deps.api.windows.get(window_id));
        return window?.type === MESSAGE_WINDOW_TYPE ? "window_tree" : "message_tree";
    }

    // The text is of a link in a mail, which the user chose with a label. An empty one would clear the clipboard.
    async function yank(request: BodyYankRequest): Promise<unknown> {
        if (request.text.trim() !== "") await deps.write_text?.(request.text);
        return {};
    }

    return (message, sender) => {
        const pending = read_pending(message);
        // A report with no hold (Escape, a key outside the group, a blur) ends the hold the steps of this tab handed over, also one whose load has not come yet.
        if (pending !== undefined && !pending.held && sender.tab?.id !== undefined) held_steps.delete(sender.tab.id);
        if (pending !== undefined) return sender.tab?.windowId === undefined ? Promise.resolve({}) : deps.which_key?.on_body_pending(sender.tab.windowId, pending.keys, pending.tree ?? "message", pending.held).then(() => ({}));
        const mode = read_mode(message);
        if (mode !== undefined) {
            const window_id = sender.tab?.windowId;
            if (window_id !== undefined) {
                if (sender.tab?.id !== undefined) (mode.mode === "insert" ? inserting.set(sender.tab.id, window_id) : inserting.delete(sender.tab.id));
                deps.on_mode?.({ command: "mode", mode: mode.mode, windowId: window_id });
            }
            return Promise.resolve({});
        }
        if ((message as Partial<BodyOpenLinkRequest> | null)?.type === "body.open_link") return open_link(sender);
        if ((message as Partial<BodyTreeRequest> | null)?.type === "body.tree") return tree_answer(sender);
        const hints = message as Partial<BodyHintsRequest> | null;
        if (hints?.type === "body.hints") return hints_pick(hints, sender);
        const yanked = message as Partial<BodyYankRequest> | null;
        if (yanked?.type === "body.yank" && typeof yanked.text === "string") return yank({ type: "body.yank", text: yanked.text });
        const request = read_invoke(message);
        return request === undefined ? undefined : invoke(request, sender);
    };
}
