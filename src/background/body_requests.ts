// The requests of the page script, which runs on DesertBird's own pages (the help site, start and grant pages). A key of such a page whose command lives in the background (`:` opens the command line) arrives here.

import type { BodyInvokeRequest, BodyModeRequest, BodyPendingRequest, BodyYankRequest, JsonValue, KeysInvocation, KeysMode } from "../shared/protocol.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import type { NotificationsApi } from "./notify.ts";

export interface BodyRequestApi extends NotificationsApi {
    messageDisplay: { getDisplayedMessages(tab_id: number): Promise<{ id: number }[]>; onMessageDisplayed?: { addListener(listener: (tab: { id?: number; windowId?: number; type?: string }) => void): void } };
    windows: { get(window_id: number): Promise<{ type?: string }> };
}

export interface BodyRequestDeps {
    api: BodyRequestApi;
    /** The ids of the commands a key of a message or an own page binds now, by default or by a user key. A request for any other command is dropped. */
    allowed: () => Promise<ReadonlySet<string>>;
    /** Writes the text of a yank to the clipboard. Absent in a setup with no clipboard. */
    write_text?: ((text: string) => Promise<void>) | undefined;
    /** The hud, told which keys an own page has typed of a sequence. Absent in a setup with no hud. */
    which_key?: { on_body_pending(window_id: number, keys: string[], source: "message" | "window" | "own", held?: boolean): Promise<void>; message_loaded?(window_id: number): void } | undefined;
    /** Takes the mode an own page reports (insert mode), as the key runtimes' own mode events are taken. */
    on_mode?: ((event: KeysMode) => void) | undefined;
    /** Runs one invocation through the router and its validator. It reports its own failures and answers false for one. */
    run(invocation: KeysInvocation): Promise<boolean>;
}

const COMPOSE_WINDOW_TYPE = "messageCompose";
// The tab type of a message tab and of the one tab of a message window.
const MESSAGE_DISPLAY_TAB_TYPE = "messageDisplay";

function read_invoke(message: unknown): BodyInvokeRequest | undefined {
    const request = message as Partial<Record<string, unknown>> | null;
    if (typeof request !== "object" || request === null || request["type"] !== "body.invoke") return undefined;
    const { command, args, count } = request;
    if (typeof command !== "string" || typeof args !== "object" || args === null || Array.isArray(args) || typeof count !== "number" || !Number.isInteger(count) || count < 1) return undefined;
    return { type: "body.invoke", command, args: args as Record<string, JsonValue>, count };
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

/** Answers a runtime message of the page script, or returns undefined for a message that is not one. The window and the tab come from the sender, which a page cannot write. */
export function create_body_requests(deps: BodyRequestDeps): (message: unknown, sender: Sender) => Promise<unknown> | undefined {
    // A message that replaces the start page in the reading pane ends the start page's insert mode and its which-key panel. The panel of the reading pane's own keys stays: `pages.js` ends it on the load itself and keeps a held one.
    // Keyed by tab, since another tab of the window may show a message while a page stays in insert mode.
    const inserting = new Map<number, number>();
    deps.api.messageDisplay?.onMessageDisplayed?.addListener(({ id, windowId, type }) => {
        if (windowId !== undefined && type !== MESSAGE_DISPLAY_TAB_TYPE) deps.which_key?.message_loaded?.(windowId);
        const window_id = id === undefined ? undefined : inserting.get(id);
        if (id === undefined || window_id === undefined) return;
        inserting.delete(id);
        deps.on_mode?.({ command: "mode", mode: "normal", windowId: window_id });
    });

    async function invoke(request: BodyInvokeRequest, sender: Sender): Promise<unknown> {
        const { id: tab_id, windowId: window_id } = sender.tab ?? {};
        if (tab_id === undefined || window_id === undefined) return {};
        // A compose window sends no `body.invoke` (its keys run in the chrome runtime), so it runs nothing here.
        const window_type = (await ignore_refusal(deps.api.windows.get(window_id)))?.type;
        // A window that is gone or cannot be read has no commands: the check never falls back to the larger set.
        if (window_type === undefined || window_type === COMPOSE_WINDOW_TYPE || !(await deps.allowed()).has(request.command)) return {};
        // A page of the add-on is a tab with no message. The call may refuse for a page, and the key then runs with no messages.
        const message_ids = is_start_page_sender(sender) ? [] : (await deps.api.messageDisplay.getDisplayedMessages(tab_id).catch((error: unknown) => (console.error("desertbird body request:", error), []))).map((message) => message.id);
        await deps.run({ command: request.command, args: request.args, count: request.count, windowId: window_id, messageIds: message_ids });
        return {};
    }

    // The text is of a link in a mail, which the user chose with a label. An empty one would clear the clipboard.
    async function yank(request: BodyYankRequest): Promise<unknown> {
        if (request.text.trim() !== "") await deps.write_text?.(request.text);
        return {};
    }

    return (message, sender) => {
        const pending = read_pending(message);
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
        const yanked = message as Partial<BodyYankRequest> | null;
        if (yanked?.type === "body.yank" && typeof yanked.text === "string") return yank({ type: "body.yank", text: yanked.text });
        const request = read_invoke(message);
        return request === undefined ? undefined : invoke(request, sender);
    };
}
