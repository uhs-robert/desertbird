// The parent script of the `draftwin` API: the compose window that saves a `mail draft` and is never shown, so no key the user types can reach the draft. The build wraps it in an IIFE and a footer defines the ExtensionAPI class `draftwin`. Thunderbird loads it when the first call arrives.
// A hidden window that stays behind keeps the application running with no window, so `close_hidden` is the only way out of one and every path ends there.
// The globals of the compose window below are Thunderbird's own (`MsgComposeCommands.js`), measured on Betterbird and Thunderbird 153 (docs/thunderbird-behavior.md, "Hidden compose window").

import { guard } from "./platform.ts";
import type { ExtensionContext, MainWindow } from "./platform.ts";
import type { DraftSaveResult, DraftwinOpenArgs, DraftwinSave, OpenedDraft } from "../shared/protocol.ts";

const COMPOSE_WINDOW_URL = "chrome://messenger/content/messengercompose/messengercompose.xhtml";
const COMMON_DIALOG_URL = "chrome://global/content/commonDialog.xhtml";
const COPY_STATUS_STRINGS = "chrome://messenger/locale/messengercompose/composeMsgs.properties";
const SAVE_ENDED = "mail:composeSendProgressStop";
const QUIT_ASKED = "quit-application-requested";
/** Past the 30 s after which `drafts.ts` closes the window itself, so it only fires when the background page died. */
export const BACKSTOP_MS = 35_000;
/** Leaves most of the 30 s of a draft to the visible window that takes over. */
export const EDITOR_LIMIT_MS = 10_000;
export const CLOSE_RETRY_MS = 50;
export const CLOSE_TRIES = 100;
export const SLOW_CLOSE_RETRY_MS = 5_000;

interface StatusRecord {
    addedNodes: Iterable<{ textContent: string | null }>;
}

interface DraftWindow extends Omit<MainWindow, "addEventListener"> {
    closed: boolean;
    opener: unknown;
    location: { href: string };
    document: MainWindow["document"] & { documentElement: { removeAttribute(name: string): void } };
    close(): void;
    composeEditorReady?: boolean;
    addEventListener(type: "compose-editor-ready", listener: () => void, options: { once: true }): void;
    docShell: { treeOwner: { QueryInterface(iface: unknown): { getInterface(iface: unknown): { visibility: boolean } } } };
    MutationObserver: new (callback: (records: StatusRecord[]) => void) => { observe(node: unknown, options: object): void; takeRecords(): StatusRecord[]; disconnect(): void };
    gContentChanged: boolean;
    gMsgCompose: { bodyModified: boolean; addMsgSendListener(listener: object): void; removeMsgSendListener(listener: object): void };
    gSaveOperationInProgress: boolean;
    gEditingDraft: unknown;
    pillifyRecipients(): Promise<void>;
    GenericSendMessage(mode: number): Promise<void>;
    /** Set on the window object itself, the one thing a later load of this script can still read. */
    desertbird_hidden_draft?: true;
}

interface HiddenDraft {
    window: DraftWindow;
    saving: boolean;
    /** Settles when `close_hidden` closed the window. */
    closed: Promise<void>;
    mark_closed(): void;
    watches_quit: boolean;
    stop_watching(): void;
}

interface MessageHeader {
    messageId: string;
    folder: { getUriForMsg(header: MessageHeader): string };
}

type DraftwinContext = ExtensionContext & { extension: { messageManager: { get(id: number): MessageHeader }; tabManager: { convert(window: unknown): { id: number } } } };

interface ComposeParams {
    composeFields: unknown;
    originalMsgURI: string;
    type: number;
    format: number;
    identity: unknown;
}

declare const ChromeUtils: { importESModule(url: string): Record<string, any>; generateQI(interfaces: string[]): unknown };
declare const Cc: Record<string, { createInstance(iface: unknown): unknown }>;
declare const Ci: Record<string, any>;
declare const Components: { isSuccessCode(status: number): boolean };
declare const Services: {
    obs: { addObserver(observer: object, topic: string): void; removeObserver(observer: object, topic: string): void };
    strings: { createBundle(url: string): { GetStringFromName(name: string): string } };
    wm: { getEnumerator(type: string | null): Iterable<DraftWindow> };
    ww: { openWindow(parent: null, url: string, name: string, features: string, args: unknown): DraftWindow };
};

let hidden: HiddenDraft | null = null;
// Read through a call after a wait, since `close_hidden` may have run in between and the compiler does not see that.
const owned_now = (): HiddenDraft | null => hidden;

const mail_services = () => ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs")["MailServices"];
const copy_failed_text = (): string => Services.strings.createBundle(COPY_STATUS_STRINGS).GetStringFromName("copyMessageFailed");

const timers = (): { setTimeout(run: () => void, ms: number): unknown; clearTimeout(timer: unknown): void } => ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs") as never;

/** The windows that ignored a close so far. Each stays here, with its tries going on, until it is gone. */
const closing = new Map<DraftWindow, Promise<void>>();

/**
 * Closes a window of ours, dropping its content with no question. Settles once it is gone, or after `CLOSE_TRIES`, so that a window which refuses holds up no later draft. The tries then go on slowly, also after `shutdown`, because the timers are Thunderbird's own.
 * Thunderbird's prompt about a failed save is modal, and a window ignores `close()` until its prompt ended (measured). So when the close comes during a save, the prompt goes first, which answers it with "Don't Save", and the window is tried again.
 * The hidden window can be the application's most recent one, and then other parts of Thunderbird parent their prompts to it. Outside a save those stay until the user answers. When the close comes during a save, nothing tells such a prompt from the one about the save, so for the first `CLOSE_TRIES` it can be dismissed too.
 */
function close_window(window: DraftWindow): Promise<void> {
    const under_way = closing.get(window);
    if (under_way) return under_way;
    // Read once: Thunderbird 153 ESR asks a second time after the first prompt closed and the save counts as ended.
    const was_saving = window.gSaveOperationInProgress;
    const settled = new Promise<void>((resolve) => {
        const attempt = (failed_tries: number): void => {
            if (was_saving && failed_tries < CLOSE_TRIES) for (const other of Array.from(Services.wm.getEnumerator(null))) if (other.opener === window && other.location.href === COMMON_DIALOG_URL) other.close();
            window.close();
            if (window.closed) {
                closing.delete(window);
                return resolve();
            }
            timers().setTimeout(() => attempt(failed_tries + 1), failed_tries < CLOSE_TRIES ? CLOSE_RETRY_MS : SLOW_CLOSE_RETRY_MS);
            if (failed_tries !== CLOSE_TRIES) return;
            resolve();
            console.warn("desertbird: a hidden compose window does not close yet");
            // Without its type Thunderbird's `windows` API no longer lists it as a compose window, so no compose command picks it.
            window.document.documentElement.removeAttribute("windowtype");
        };
        attempt(0);
    });
    if (!window.closed) closing.set(window, settled);
    return settled;
}

/** Gives up the hidden window and closes it. A second call does nothing. */
function close_hidden(): Promise<void> | undefined {
    const draft = hidden;
    if (!draft) return;
    hidden = null;
    draft.stop_watching();
    const gone = close_window(draft.window);
    draft.mark_closed();
    return gone;
}

/** Closes the windows an earlier load of this script left behind. Only the marker tells them apart: a hidden window reads exactly like a shown one, and only `open` sets the marker. */
function close_leftovers(): void {
    for (const window of Array.from(Services.wm.getEnumerator(null))) if (window.desertbird_hidden_draft === true) void close_window(window);
}

/** Thunderbird asks about each changed compose window at a quit, and nobody can see this one. A closed window is still asked in the same quit, so it is marked unchanged first (measured). One that is saving is left to Thunderbird's own question. */
const quit_observer = {
    observe(subject: { QueryInterface(iface: unknown): { data: boolean } }): void {
        const already_refused = subject.QueryInterface(Ci["nsISupportsPRBool"]).data;
        if (!hidden || hidden.saving || already_refused) return;
        hidden.window.gContentChanged = false;
        hidden.window.gMsgCompose.bodyModified = false;
        void close_hidden();
    },
};

function compose_params(context: DraftwinContext, { identityId, originalId }: DraftwinOpenArgs): ComposeParams {
    const params = Cc["@mozilla.org/messengercompose/composeparams;1"]!.createInstance(Ci["nsIMsgComposeParams"]) as ComposeParams;
    params.composeFields = Cc["@mozilla.org/messengercompose/composefields;1"]!.createInstance(Ci["nsIMsgCompFields"]);
    const is_reply = typeof originalId === "number";
    if (is_reply) {
        const header = context.extension.messageManager.get(originalId);
        params.originalMsgURI = header.folder.getUriForMsg(header);
    }
    params.type = is_reply ? Ci["nsIMsgCompType"].Reply : Ci["nsIMsgCompType"].New;
    params.format = Ci["nsIMsgCompFormat"].Default;
    params.identity = mail_services().accounts.allIdentities.find((identity: { key: string }) => identity.key === identityId);
    if (!params.identity) throw new Error("no identity has that id");
    return params;
}

/** Opens the window and takes ownership of it. The visibility goes off before Thunderbird gets to draw it. */
function open_hidden(params: ComposeParams): HiddenDraft {
    const { setTimeout, clearTimeout } = timers();
    let mark_closed = () => {};
    const closed = new Promise<void>((resolve) => (mark_closed = resolve));
    const window = Services.ww.openWindow(null, COMPOSE_WINDOW_URL, "_blank", "all,chrome,dialog=no,status,toolbar", params);
    const backstop = setTimeout(() => void close_hidden(), BACKSTOP_MS);
    hidden = {
        window,
        saving: false,
        closed,
        mark_closed,
        watches_quit: false,
        stop_watching() {
            clearTimeout(backstop);
            if (this.watches_quit) Services.obs.removeObserver(quit_observer, QUIT_ASKED);
        },
    };
    window.desertbird_hidden_draft = true;
    window.docShell.treeOwner.QueryInterface(Ci["nsIInterfaceRequestor"]).getInterface(Ci["nsIBaseWindow"]).visibility = false;
    return hidden;
}

const editor_ready = (window: DraftWindow): Promise<void> => (window.composeEditorReady ? Promise.resolve() : new Promise((resolve) => window.addEventListener("compose-editor-ready", () => resolve(), { once: true })));

/** Settles when the editor is ready or the window was closed. Rejects after `EDITOR_LIMIT_MS`. */
async function wait_for_editor({ window, closed }: HiddenDraft): Promise<void> {
    const { setTimeout, clearTimeout } = timers();
    let limit: unknown;
    const too_late = new Promise<never>((_resolve, reject) => (limit = setTimeout(() => reject(new Error("its editor did not get ready")), EDITOR_LIMIT_MS)));
    await Promise.race([editor_ready(window), closed, too_late]).finally(() => clearTimeout(limit));
}

/** What `save` uses, checked while nothing is filled in yet, so a Thunderbird that changed is found before a save can half work. */
function check_save_parts(window: DraftWindow): void {
    const present =
        typeof window.GenericSendMessage === "function" &&
        typeof window.pillifyRecipients === "function" &&
        typeof window.gSaveOperationInProgress === "boolean" &&
        typeof window.gMsgCompose?.addMsgSendListener === "function" &&
        typeof Ci["nsIMsgCompDeliverMode"]?.AutoSaveAsDraft === "number" &&
        window.document.getElementById("statusText") !== null;
    if (!present || !copy_failed_text()) throw new Error("Thunderbird's draft save has changed");
}

/**
 * Opens the one hidden window and answers with its tab once its editor is ready. Answers null, with no window left, when this Thunderbird cannot do it, and the caller then saves through a visible window.
 * Rejects when no other window may open in its place: one is owned already, it was closed meanwhile, or it would not close.
 */
async function open(context: DraftwinContext, args: DraftwinOpenArgs): Promise<OpenedDraft | null> {
    if (hidden) throw new Error("a hidden draft is open already");
    close_leftovers();
    let draft: HiddenDraft | null = null;
    try {
        draft = open_hidden(compose_params(context, args));
        await wait_for_editor(draft);
        if (owned_now() === draft) {
            check_save_parts(draft.window);
            // The newest observer is asked first (measured), so this one comes after the window's own was added. Until now the window held nothing a quit would ask about.
            Services.obs.addObserver(quit_observer, QUIT_ASKED);
            draft.watches_quit = true;
            return { tabId: context.extension.tabManager.convert(draft.window).id };
        }
    } catch (error) {
        console.warn("desertbird: no hidden compose window, so the draft opens a visible one", error);
        const owned = owned_now();
        void close_hidden();
        const was_closed_meanwhile = draft !== null && owned !== draft;
        if (!was_closed_meanwhile && (owned === null || owned.window.closed)) return null;
        throw new Error("the hidden window did not close");
    }
    throw new Error("the window closed before it was ready");
}

/** Follows one save of the window to its end. Its `result` is read after Thunderbird said the save ended. */
function watch_save(window: DraftWindow) {
    const { mfn } = mail_services();
    const failed_text = copy_failed_text();
    let mark_ended = () => {};
    const ended = new Promise<void>((resolve) => (mark_ended = resolve));
    const saved_ids = new Set<string>();
    let has_ended = false;
    let arrived_id: string | undefined;
    let send_failed = false;
    let copy_failed = false;
    let last_copy_failed = false;
    const read_status = (records: StatusRecord[]) => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (!node.textContent) continue;
                last_copy_failed = node.textContent === failed_text;
                copy_failed ||= last_copy_failed;
            }
        }
    };
    const status = new window.MutationObserver(read_status);
    const ended_observer = {
        observe(subject: { wrappedJSObject: { composeWindow: unknown } }): void {
            if (subject.wrappedJSObject.composeWindow !== window) return;
            has_ended = true;
            mark_ended();
        },
    };
    const send_listener = {
        QueryInterface: ChromeUtils.generateQI(["nsIMsgSendListener"]),
        onStartSending() {},
        onSendProgress() {},
        onStatus() {},
        onSendNotPerformed() {},
        onTransportSecurityError() {},
        onGetDraftFolderURI: (message_id: string) => void saved_ids.add(message_id.replace(/^<|>$/g, "")),
        onStopSending: (_message_id: string, code: number) => void (send_failed ||= !Components.isSuccessCode(code)),
    };
    const folder_listener = {
        msgAdded: (header: MessageHeader) => {
            if (saved_ids.has(header.messageId)) arrived_id = header.messageId;
        },
    };
    status.observe(window.document.getElementById("statusText"), { childList: true });
    Services.obs.addObserver(ended_observer, SAVE_ENDED);
    window.gMsgCompose.addMsgSendListener(send_listener);
    mfn.addListener(folder_listener, mfn.msgAdded);
    const outcome = (): DraftSaveResult => {
        read_status(status.takeRecords());
        if (arrived_id !== undefined) return "saved";
        if (!has_ended || send_failed || last_copy_failed) return "failed";
        return copy_failed ? "unknown" : "saved";
    };
    return {
        ended,
        /** After a failed copy only the message in the folder proves a save: on Thunderbird 153 ESR a Retry reports success and saves nothing. With no sign either way the draft counts as saved: an IMAP folder can report it late, and calling that a failure would invite a second draft. */
        result(): DraftwinSave {
            const result = outcome();
            // A late folder has announced the Message-ID of the copy but not shown it yet.
            const message_id = arrived_id ?? [...saved_ids].at(-1);
            return result === "saved" && message_id !== undefined ? { result, messageId: message_id } : { result };
        },
        stop(): void {
            status.disconnect();
            Services.obs.removeObserver(ended_observer, SAVE_ENDED);
            mfn.removeListener(folder_listener);
            window.gMsgCompose?.removeMsgSendListener(send_listener);
        },
    };
}

/**
 * Saves the hidden window to Drafts in Thunderbird's automatic save mode, the one that opens no progress window. A rejection means that no save started. Once one started the answer is a result, `unknown` when a draft may exist.
 * `GenericSendMessage` can also send, so the mode is written out here and never comes from a caller.
 */
async function save(): Promise<DraftwinSave> {
    const draft = hidden;
    if (!draft || draft.saving) throw new Error("no hidden draft is ready to save");
    const { window } = draft;
    draft.saving = true;
    try {
        // As Thunderbird's own `SaveAsDraft` does before its save.
        window.gEditingDraft = true;
        await window.pillifyRecipients();
        if (owned_now() !== draft) throw new Error("the hidden draft closed before its save");
        const watched = watch_save(window);
        try {
            try {
                // The call can also come back, or throw, before it got as far as a save, and then no end is ever reported.
                const end_if_started = () => (window.gSaveOperationInProgress ? watched.ended : undefined);
                await Promise.race([window.GenericSendMessage(Ci["nsIMsgCompDeliverMode"].AutoSaveAsDraft).then(end_if_started, end_if_started), draft.closed]);
                return owned_now() === draft ? watched.result() : { result: "unknown" };
            } finally {
                watched.stop();
            }
        } catch {
            // Also for a `stop` that throws: a rejection would say that no save started.
            return { result: "unknown" };
        }
    } finally {
        draft.saving = false;
    }
}

export function get_draftwin_api(context: ExtensionContext) {
    return {
        draftwin: {
            open: guard("draftwin.open", (args: DraftwinOpenArgs) => open(context as DraftwinContext, args)),
            save: guard("draftwin.save", save),
            close: guard("draftwin.close", close_hidden),
        },
    };
}

export function shutdown(): void {
    void close_hidden();
}
