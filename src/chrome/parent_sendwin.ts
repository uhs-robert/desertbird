// The parent script of the `sendwin` API: the compose window that sends a saved draft for the bridge. It stays apart from `parent_draftwin.ts`, so the path that saves cannot send. The build wraps it in an IIFE and a footer defines the ExtensionAPI class `sendwin`. Thunderbird loads it when the first call arrives.
// The window is Thunderbird's own Draft window, so threading, the Sent copy, the replied mark and the removal of the draft are Thunderbird's. It is hidden until it closes, or until the user is needed.
// The globals of the compose window below are Thunderbird's own (`MsgComposeCommands.js`), measured on Betterbird and Thunderbird 153 (docs/thunderbird-behavior.md, "Hidden send window").

import { guard } from "./platform.ts";
import type { ExtensionContext } from "./platform.ts";
import type { SendwinDraftArgs, SendwinRefusal, SendwinResult } from "../shared/protocol.ts";

const COMPOSE_WINDOW_URL = "chrome://messenger/content/messengercompose/messengercompose.xhtml";
const PROGRESS_WINDOW_URL = "chrome://messenger/content/messengercompose/sendProgress.xhtml";
const COMMON_DIALOG_URL = "chrome://global/content/commonDialog.xhtml";
const COPY_STATUS_STRINGS = "chrome://messenger/locale/messengercompose/composeMsgs.properties";
export const OPEN_LIMIT_MS = 10_000;
export const SEND_LIMIT_MS = 60_000;
/** For a window that opened and was never sent, because the background page died. A send clears it. */
export const IDLE_LIMIT_MS = 60_000;
export const CLOSE_RETRY_MS = 50;
export const CLOSE_TRIES = 100;

interface ComposeFields {
    draftId: string;
    from: string;
    to: string;
    cc: string;
    bcc: string;
    replyTo: string;
    newsgroups: string;
    followupTo: string;
    subject: string;
    returnReceipt: boolean;
    DSN: boolean;
    attachVCard: boolean;
    attachments: Iterable<{ name: string; url: string }>;
}

interface ChromeWindow {
    closed: boolean;
    opener: unknown;
    location: { href: string };
    arguments?: { QueryInterface(iface: unknown): { type: number; originalMsgURI: string; composeFields: ComposeFields | null } }[];
    document: { title: string; getElementById(id: string): { textContent: string | null } | null };
    docShell: { treeOwner: { QueryInterface(iface: unknown): { getInterface(iface: unknown): { visibility: boolean } } } };
    addEventListener(type: string, listener: (event: SendEvent) => void, options?: { once: true }): void;
    close(): void;
}

interface SendEvent {
    detail: { msgType: number };
    preventDefault(): void;
}

interface ComposeWindow extends ChromeWindow {
    composeEditorReady?: boolean;
    gContentChanged: boolean;
    gMsgCompose?: { bodyModified: boolean; compFields: ComposeFields; addMsgSendListener(listener: object): void; removeMsgSendListener(listener: object): void } | null;
    gCurrentIdentity: Identity;
    gSendSigned: boolean;
    gSendEncrypted: boolean;
    gManualAttachmentReminder: boolean;
    progressListener: { onProgressChange(...args: unknown[]): unknown };
    DoSpellCheckBeforeSend(): boolean;
    GetComposeDetails(): ComposeFields;
    pillifyRecipients(): Promise<void>;
    GenericSendMessage(mode: number): Promise<void>;
}

interface Identity {
    key: string;
    signMail: boolean;
    encryptionPolicy: number;
}

interface MessageHeader {
    folder: { getUriForMsg(header: MessageHeader): string };
}

type SendwinContext = ExtensionContext & { extension: { messageManager: { get(id: number): MessageHeader }; tabManager: { convert(window: unknown): { id: number } } } };

declare const ChromeUtils: { importESModule(url: string): Record<string, any>; generateQI(interfaces: string[]): unknown };
declare const Ci: Record<string, any>;
declare const Cr: Record<"NS_ERROR_FAILURE" | "NS_ERROR_ABORT" | "NS_ERROR_UNKNOWN_HOST" | "NS_ERROR_CONNECTION_REFUSED" | "NS_ERROR_OFFLINE", number>;
declare const Components: { isSuccessCode(status: number): boolean };
declare const Services: {
    io: { offline: boolean };
    strings: { createBundle(url: string): { GetStringFromName(name: string): string } };
    wm: { getEnumerator(type: string): Iterable<ComposeWindow> };
    ww: { registerNotification(observer: object): void; unregisterNotification(observer: object): void };
};

/** One draft from its open to its end. `current` holds it only while its window is ours to hide and close. */
interface HeldSend {
    uri: string;
    window: ComposeWindow | null;
    progress_window: ChromeWindow | null;
    /** The last dialog that was left to the user. */
    dialog: ChromeWindow | null;
    /** A second window with the same draft came up, so ours cannot be told from the user's. */
    has_rival: boolean;
    /** The fields as the window opened, before the background compares it with the prompt. A later change differs from this, an earlier one from the prompt. */
    approved?: string;
    sending: boolean;
    /** The last moment to stop the send has passed. */
    passed_gate: boolean;
    /** Set when the send must stop at the gate, with the reason. */
    refusal: SendwinRefusal | undefined;
    server_is_smtp: boolean;
    started: boolean;
    /** Every byte of the message may be with the server. */
    data_left: boolean;
    succeeded: boolean;
    failure: number | undefined;
    timer: unknown;
    on_window(): void;
    settle(result: SendwinResult): void;
    stop_watching(): void;
}

let current: HeldSend | null = null;
// Read through a call after a wait, since another path may have released it in between and the compiler does not see that.
const current_now = (): HeldSend | null => current;

const mail_services = () => ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs")["MailServices"];
const timers = (): { setTimeout(run: () => void, ms: number): unknown; clearTimeout(timer: unknown): void } => ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs") as never;
const compose_text = (name: string): string => Services.strings.createBundle(COPY_STATUS_STRINGS).GetStringFromName(name);
const not_sent = (refusal: SendwinRefusal): SendwinResult => ({ outcome: "not_sent", refusal });

function set_visible(window: ChromeWindow, visibility: boolean): void {
    window.docShell.treeOwner.QueryInterface(Ci["nsIInterfaceRequestor"]).getInterface(Ci["nsIBaseWindow"]).visibility = visibility;
}

/** Shows the window, with the progress window that was hidden beside it. A dialog that is up already would end behind them, so it is taken off the screen and put back last. */
function show_windows({ window, progress_window, dialog }: HeldSend): void {
    if (dialog && !dialog.closed) set_visible(dialog, false);
    for (const each of [window, progress_window, dialog]) if (each && !each.closed) set_visible(each, true);
}

/** Ends our hold on the window and shows it. From here on it is the user's. */
function hand_over(held: HeldSend): void {
    if (current === held) current = null;
    held.stop_watching();
    show_windows(held);
}

/** Closes the window with no question. It ignores a close while a dialog of it is up, so it is tried again, and shown when it stays: a hidden window that never closes would keep the application running. */
function close_held(held: HeldSend): void {
    if (current === held) current = null;
    held.stop_watching();
    const { window } = held;
    if (!window) return;
    const attempt = (failed_tries: number): void => {
        if (window.closed) return;
        window.gContentChanged = false;
        if (window.gMsgCompose) window.gMsgCompose.bodyModified = false;
        window.close();
        if (window.closed) return;
        if (failed_tries < CLOSE_TRIES) timers().setTimeout(() => attempt(failed_tries + 1), CLOSE_RETRY_MS);
        else set_visible(window, true);
    };
    attempt(0);
}

const without_query = (uri: string | undefined): string => (uri ?? "").split("?")[0]!;

const edits_draft = (fields: ComposeFields | null | undefined, uri: string): boolean => without_query(fields?.draftId) === without_query(uri);

const is_open_elsewhere = (uri: string, own: ComposeWindow | null): boolean => Array.from(Services.wm.getEnumerator("msgcompose")).some((window) => window !== own && edits_draft(window.gMsgCompose?.compFields, uri));

function find_draft(context: SendwinContext, { messageId, identityId }: SendwinDraftArgs) {
    const header = context.extension.messageManager.get(messageId);
    const identity: Identity | undefined = mail_services().accounts.allIdentities.find((each: Identity) => each.key === identityId);
    if (!identity) throw new Error("no identity has that id");
    const server: { type: string } | null = mail_services().outgoingServer.getServerByIdentity(identity);
    return { header, uri: header.folder.getUriForMsg(header), identity, server };
}

function refusal_of({ uri, identity, server }: ReturnType<typeof find_draft>): SendwinRefusal | null {
    if (Services.io.offline) return "offline";
    if (!server) return "no_server";
    if (is_open_elsewhere(uri, null)) return "open_elsewhere";
    return identity.signMail || identity.encryptionPolicy > 0 ? "sign_or_encrypt" : null;
}

const check = (context: SendwinContext, args: SendwinDraftArgs): SendwinRefusal | null => refusal_of(find_draft(context, args));

/** A dialog of our window. A question before the send started is answered with its close, which cancels the send. Any other one is the user's, with the window behind it. */
function meet_dialog(held: HeldSend, dialog: ChromeWindow): void {
    held.dialog = dialog;
    if (held.succeeded) {
        const copy_failed = held.window?.document.getElementById("statusText")?.textContent === compose_text("copyMessageFailed");
        return held.settle({ outcome: copy_failed ? "sent_no_copy" : "sent" });
    }
    const is_question = dialog.location.href === COMMON_DIALOG_URL;
    // Thunderbird sends when its spell check window closes, so nothing but a common dialog is ever closed here.
    const has_failed = held.failure !== undefined && surely_failed(held, held.failure);
    if (!is_question || (held.started && !has_failed)) return show_windows(held);
    if (!has_failed) held.refusal ??= dialog.document.title === compose_text("attachmentReminderTitle") ? "attachment_reminder" : "asked";
    dialog.close();
}

/** Meets each window as it opens. `DOMContentLoaded` is the first moment a window says what it is, and it comes before the window is drawn. */
function watch_windows(held: HeldSend): () => void {
    let watching = true;
    const loaded = (window: ChromeWindow): void => {
        if (!watching) return;
        if (window.location.href === COMPOSE_WINDOW_URL) {
            const params = window.arguments?.[0]?.QueryInterface(Ci["nsIMsgComposeParams"]);
            if (params?.type !== Ci["nsIMsgCompType"].Draft || !(edits_draft(params?.composeFields, held.uri) || without_query(params?.originalMsgURI) === without_query(held.uri))) return;
            if (held.window === null) {
                held.window = window as ComposeWindow;
                set_visible(window, false);
                held.on_window();
            } else if (!held.sending) held.has_rival = true;
        } else if (held.window !== null && window.opener === held.window) {
            if (window.location.href === PROGRESS_WINDOW_URL) {
                held.progress_window = window;
                set_visible(window, false);
            } else window.addEventListener("load", () => void (watching && meet_dialog(held, window)), { once: true });
        }
    };
    const observer = {
        observe(window: ChromeWindow, topic: string): void {
            if (topic === "domwindowopened") window.addEventListener("DOMContentLoaded", () => loaded(window), { once: true });
            else if (window === held.window) closed(held);
        },
    };
    Services.ww.registerNotification(observer);
    return () => {
        if (watching) Services.ww.unregisterNotification(observer);
        watching = false;
    };
}

function closed(held: HeldSend): void {
    held.on_window();
    if (held.succeeded) held.settle({ outcome: "sent" });
    else held.settle(held.passed_gate ? { outcome: "unknown" } : not_sent("not_started"));
}

/**
 * Opens the draft the way Thunderbird does and takes the window that comes up. A window that comes after `OPEN_LIMIT_MS` is not taken: by then it could be one the user opened.
 * Two windows with this draft mean that the user opened it in the same moment, so both are shown and neither is sent.
 */
async function open(context: SendwinContext, args: SendwinDraftArgs): Promise<{ tabId: number }> {
    if (current) throw new Error("a draft is being sent already");
    const draft = find_draft(context, args);
    const refusal = refusal_of(draft);
    if (refusal) throw new Error(refusal);
    const { setTimeout, clearTimeout } = timers();
    const held: HeldSend = { uri: draft.uri, window: null, progress_window: null, dialog: null, has_rival: false, sending: false, passed_gate: false, refusal: undefined, server_is_smtp: draft.server?.type === "smtp", started: false, data_left: false, succeeded: false, failure: undefined, timer: undefined, on_window() {}, settle() {}, stop_watching() {} };
    const stop_windows = watch_windows(held);
    held.stop_watching = () => (stop_windows(), clearTimeout(held.timer));
    current = held;
    let limit: unknown;
    try {
        const ready = new Promise<void>((resolve, reject) => {
            limit = setTimeout(() => reject(new Error("it did not open in time")), OPEN_LIMIT_MS);
            held.on_window = () => {
                const { window } = held;
                if (window?.closed !== false) reject(new Error("the window closed"));
                else if (window.composeEditorReady) resolve();
                else window.addEventListener("compose-editor-ready", () => resolve(), { once: true });
            };
        });
        mail_services().compose.OpenComposeWindow(null, draft.header, draft.uri, Ci["nsIMsgCompType"].Draft, Ci["nsIMsgCompFormat"].Default, draft.identity, null, null);
        await ready;
        if (current_now() !== held) throw new Error("it was given up");
        if (held.has_rival) throw new Error("open_elsewhere");
        held.window!.GetComposeDetails();
        held.approved = approved_fields(held.window!);
    } catch (error) {
        if (held.has_rival) hand_over(held);
        else close_held(held);
        throw error;
    } finally {
        clearTimeout(limit);
    }
    held.timer = setTimeout(() => close_held(held), IDLE_LIMIT_MS);
    return { tabId: context.extension.tabManager.convert(held.window).id };
}

/** Everything about the message that the user approved and that a hook of the send could still change. */
function approved_fields(window: ComposeWindow): string {
    const fields = window.gMsgCompose!.compFields;
    const addresses = (list: string): string[] => mail_services().headerParser.parseEncodedHeaderW(list || "").map((each: { email: string }) => each.email);
    return JSON.stringify([window.gCurrentIdentity.key, ...[fields.from, fields.to, fields.cc, fields.bcc, fields.replyTo].map(addresses), fields.newsgroups, fields.followupTo, fields.subject.trimEnd(), fields.returnReceipt, fields.DSN, fields.attachVCard, Array.from(fields.attachments, ({ name, url }) => [name, url])]);
}

/** What makes the window another message than the approved one. */
function change_of(held: HeldSend, window: ComposeWindow): SendwinRefusal | undefined {
    if (window.gSendSigned || window.gSendEncrypted) return "sign_or_encrypt";
    return approved_fields(window) === held.approved ? undefined : "changed";
}

/** Whether a failed send can be told from one whose answer got lost. Only a refusal of an SMTP server is an answer to the whole message. */
function surely_failed(held: HeldSend, code: number): boolean {
    if (!held.started || [Cr.NS_ERROR_UNKNOWN_HOST, Cr.NS_ERROR_CONNECTION_REFUSED, Cr.NS_ERROR_OFFLINE].includes(code)) return true;
    return held.server_is_smtp && (!held.data_left || code === Cr.NS_ERROR_FAILURE);
}

/** Follows the send in Thunderbird's own listeners. Returns the way to stop. */
function watch_send(held: HeldSend, window: ComposeWindow): () => void {
    const compose = window.gMsgCompose!;
    const send_listener = {
        QueryInterface: ChromeUtils.generateQI(["nsIMsgSendListener"]),
        onStartSending: () => void (held.started = true),
        onSendProgress() {},
        onStatus() {},
        onSendNotPerformed() {},
        onGetDraftFolderURI() {},
        onStopSending(_message_id: string, code: number) {
            if (Components.isSuccessCode(code)) held.succeeded = true;
            else if (!held.succeeded && (held.failure === undefined || held.failure === Cr.NS_ERROR_ABORT)) held.failure = code;
            // Thunderbird tells of each failure as an abort first and with its real code right after. The report of the failure is a dialog that would wait for the user, so an unclear one is answered now.
            if (!held.succeeded && held.failure !== undefined && held.failure !== Cr.NS_ERROR_ABORT && !surely_failed(held, held.failure)) held.settle({ outcome: "unknown" });
        },
        // Thunderbird now asks about the certificate, which only the user can answer.
        onTransportSecurityError: () => held.settle(not_sent("certificate")),
    };
    compose.addMsgSendListener(send_listener);
    // The one sign that the bytes of the message go out. Thunderbird sends the end of the message only after the last of these calls.
    const { progressListener } = window;
    const { onProgressChange } = progressListener;
    progressListener.onProgressChange = function (...args: unknown[]) {
        if (held.started && Number(args[5]) > 0) held.data_left = true;
        return onProgressChange.apply(this, args);
    };
    return () => {
        progressListener.onProgressChange = onProgressChange;
        if (!window.closed) window.gMsgCompose?.removeMsgSendListener(send_listener);
    };
}

/** The last moment before Thunderbird builds the message, after every hook of other add-ons and every check of the window. */
function guard_gate(held: HeldSend, window: ComposeWindow): void {
    const send_now = Ci["nsIMsgCompDeliverMode"].Now;
    // Once the window is the user's, only a send they started passes, and once. The gate cannot tell theirs from one of ours that a hook still holds, so ours may take the turn of a Send that is under way, and theirs then stops.
    let started_by_user = false;
    window.addEventListener("compose-prepare-message-start", (event) => {
        if (current !== held && event.detail.msgType === send_now) started_by_user = true;
    });
    window.addEventListener("compose-prepare-message-completed", () => void (started_by_user = false));
    window.addEventListener("compose-send-message", (event) => {
        if (held.passed_gate) return;
        // An autosave comes through here too, while a hook keeps the send waiting. Its end would reach our listeners as the end of the send, so there is none until the window is the user's.
        if (event.detail.msgType !== send_now) return void (current === held && event.preventDefault());
        if (current !== held) {
            if (!started_by_user) event.preventDefault();
            return void (started_by_user = false);
        }
        held.refusal ??= change_of(held, window);
        if (held.refusal === undefined) held.passed_gate = true;
        else event.preventDefault();
    });
}

/** What the end of `GenericSendMessage` says. Undefined leaves it to the window, which closes after a success. */
function result_of_call(held: HeldSend): SendwinResult | undefined {
    if (held.succeeded) return undefined;
    if (held.failure !== undefined) return surely_failed(held, held.failure) ? not_sent(held.refusal ?? (held.started ? "server" : "not_started")) : { outcome: "unknown" };
    return held.started ? { outcome: "unknown" } : not_sent(held.refusal ?? "not_started");
}

function result_at_limit(held: HeldSend): SendwinResult {
    if (held.succeeded) return { outcome: "sent_no_copy" };
    if (held.failure !== undefined && surely_failed(held, held.failure)) return not_sent("server");
    if (held.passed_gate) return { outcome: "unknown" };
    held.refusal ??= "not_started";
    return not_sent(held.refusal);
}

/** Makes the window ready to send and answers why the draft must not go out, if it must not. */
async function prepare(held: HeldSend, window: ComposeWindow): Promise<SendwinRefusal | undefined> {
    const own_spell_check = window.DoSpellCheckBeforeSend;
    const stop_watching = held.stop_watching;
    // Closing Thunderbird's spell check window sends, and nobody would see that window behind a hidden one.
    window.DoSpellCheckBeforeSend = () => false;
    held.stop_watching = () => {
        stop_watching();
        // The user may send from the window by hand, and then their own setting counts.
        if (!window.closed) window.DoSpellCheckBeforeSend = own_spell_check;
    };
    await window.pillifyRecipients();
    if (current_now() !== held || window.closed) return "not_started";
    if (Services.io.offline) return "offline";
    if (held.has_rival || is_open_elsewhere(held.uri, window)) return "open_elsewhere";
    if (window.gManualAttachmentReminder) return "attachment_reminder";
    window.GetComposeDetails();
    return change_of(held, window);
}

/** Sends the open draft with Thunderbird's own send. The mode is written out here and never comes from a caller. Every end is an answer, so a rejection of the call says nothing about the mail. */
async function send(): Promise<SendwinResult> {
    const held = current;
    if (!held?.window || held.sending) return not_sent("not_started");
    const { window } = held;
    const { setTimeout, clearTimeout } = timers();
    held.sending = true;
    clearTimeout(held.timer);
    let stop_watching_send = () => {};
    let refusal: SendwinRefusal | undefined;
    try {
        refusal = await prepare(held, window);
        if (!refusal) {
            guard_gate(held, window);
            stop_watching_send = watch_send(held, window);
        }
    } catch (error) {
        console.warn("desertbird: a draft could not be made ready", error);
        refusal = "not_started";
    }
    if (refusal) {
        close_held(held);
        return not_sent(refusal);
    }
    const ended = new Promise<SendwinResult>((resolve) => (held.settle = resolve));
    held.timer = setTimeout(() => held.settle(result_at_limit(held)), SEND_LIMIT_MS);
    const call_ended = () => {
        const result = result_of_call(held);
        if (result) held.settle(result);
    };
    window.GenericSendMessage(Ci["nsIMsgCompDeliverMode"].Now).then(call_ended, call_ended);
    const result = await ended;
    try {
        stop_watching_send();
        // The certificate question stays with its window, so the user can answer it.
        if (result.outcome === "not_sent" && result.refusal !== "certificate") close_held(held);
        else hand_over(held);
    } catch (error) {
        // The result stands: a rejection would say that nothing was sent.
        console.warn("desertbird: the send window could not be put back", error);
    }
    return result;
}

function close(): void {
    if (current && !current.sending) close_held(current);
}

export function get_sendwin_api(context: ExtensionContext) {
    return {
        sendwin: {
            check: guard("sendwin.check", (args: SendwinDraftArgs) => check(context as SendwinContext, args)),
            open: guard("sendwin.open", (args: SendwinDraftArgs) => open(context as SendwinContext, args)),
            send: guard("sendwin.send", send),
            close: guard("sendwin.close", close),
        },
    };
}

/** A send under way goes on without us, so its window is shown. */
export function shutdown(): void {
    if (current?.sending) hand_over(current);
    else close();
}
