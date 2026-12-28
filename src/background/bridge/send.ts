// The `send` frame of the bridge: a program outside Thunderbird asks to send one saved draft at the revision it reviewed, and a person answers y or n in the Thunderbird window first. No setting skips that prompt. Thunderbird sends the draft from its own compose window (`sendwin`).
// Every reply carries an `outcome`. `not_sent` is said only when nothing can have left, and everything unclear is `unknown`, because the caller may try again after the first and never after the second.

import { best_effort, ignore_refusal, refused_as, warn_and_go } from "../../shared/swallow.ts";
import type { SendwinApi, SendwinRefusal, SendwinResult } from "../../shared/protocol.ts";
import type { Timers } from "../hud/toasts.ts";
import type { ConfirmRequest, ConfirmResult } from "./confirm.ts";
import type { DraftReview, Mailbox } from "./draft_read.ts";
import { clean_name, clean_uncut_line, cut_to_chars, is_message_id } from "./reads.ts";
import type { SendLedger, SendState, SentDraft } from "./send_ledger.ts";

export interface SendSettings {
    bridge: boolean;
    bridge_allow_send: boolean;
}

type Address = string | { type?: string };

/** What the opened window holds, as `compose.getComposeDetails` gives it. */
interface WindowDetails {
    identityId?: string;
    from?: Address;
    to?: Address[];
    cc?: Address[];
    bcc?: Address[];
    replyTo?: Address[] | Address;
    newsgroups?: string[] | string;
    subject?: string;
    returnReceipt?: boolean;
    deliveryStatusNotification?: boolean;
    attachVCard?: boolean;
}

export interface SendApi {
    compose: {
        getComposeDetails(tab_id: number): Promise<WindowDetails>;
        listAttachments(tab_id: number): Promise<{ name?: string; size?: number }[]>;
    };
    messengerUtilities: { parseMailboxString(mailboxes: string): Promise<{ email?: string }[]> };
}

export interface BridgeSendDeps {
    api: SendApi;
    /** Absent when the Experiment failed to load. Nothing is sent then. */
    sendwin: SendwinApi | undefined;
    /** `review` of `draft_read.ts`: undefined when the draft changed while it was read. */
    review(id: number): Promise<DraftReview | undefined>;
    ledger: SendLedger;
    read_settings(): Promise<SendSettings>;
    request_confirm(request: ConfirmRequest): Promise<ConfirmResult>;
    /** Whether the main window the prompt mounts in is the front window. */
    main_window_in_front(): Promise<boolean>;
    timers: Timers;
    now_ms(): number;
}

type Reply = { ok: true; outcome: "sent" | "sent_no_copy" } | { ok: false; outcome: "not_sent" | "unknown"; message: string };

const not_sent = (message: string): Reply => ({ ok: false, outcome: "not_sent", message });
const unknown = (message: string): Reply => ({ ok: false, outcome: "unknown", message });

export const SEND_REFUSALS = {
    off: not_sent("sending is off, set bridge and bridge_allow_send to true"),
    bad_request: not_sent("the request has a missing or bad field"),
    busy: not_sent("another draft is being sent"),
    unsupported: not_sent("this Thunderbird cannot send from the bridge"),
    unreadable: not_sent("no such draft, or it could not be read"),
    changed: not_sent("the draft changed since it was reviewed, review it again"),
    differs: not_sent("Thunderbird would send the draft differently from what was shown, so open it by hand"),
    already_sent: not_sent("the draft was already sent"),
    maybe_sent: not_sent("the draft may already have been sent: check Sent, and if it did not go out, save the draft again"),
    no_record: not_sent("the record of sent drafts could not be read or written"),
    attachment_reminder: not_sent("the draft has a reminder about a missing attachment"),
    not_in_front: not_sent("the mail window is not in front"),
    prompt_busy: not_sent("another prompt is showing"),
    denied: not_sent("denied"),
    timed_out: not_sent("timed out"),
    too_slow: not_sent("the draft took too long to read, try again"),
    not_opened: not_sent("Thunderbird could not open the draft"),
    failed: not_sent("the command failed"),
    unknown: unknown("the send did not end clearly, so its window is shown in Thunderbird"),
} as const;

const CONFIRM_REFUSALS: Record<Exclude<ConfirmResult, "yes">, Reply> = { no: SEND_REFUSALS.denied, timeout: SEND_REFUSALS.timed_out, busy: SEND_REFUSALS.prompt_busy };

export const WINDOW_REFUSALS: Record<SendwinRefusal, Reply> = {
    offline: not_sent("Thunderbird is offline"),
    no_server: not_sent("the sender has no outgoing server"),
    open_elsewhere: not_sent("the draft is open in a compose window"),
    sign_or_encrypt: not_sent("the sender's identity signs or encrypts its mail, so send this draft by hand"),
    changed: SEND_REFUSALS.changed,
    attachment_reminder: SEND_REFUSALS.attachment_reminder,
    asked: not_sent("Thunderbird had a question before the send, so send this draft by hand"),
    not_started: not_sent("Thunderbird did not start the send"),
    server: not_sent("the mail server refused the message or could not be reached"),
    certificate: not_sent("the certificate of the mail server is not trusted, and Thunderbird is asking about it"),
};

const SEEN_BEFORE: Record<SendState, Reply> = { sent: SEND_REFUSALS.already_sent, sending: SEND_REFUSALS.maybe_sent, unknown: SEND_REFUSALS.maybe_sent };

export const MAX_PROMPT_SUBJECT_CHARS = 200;
/** The host waits 110 s and a send takes up to 60 s, so it has to start before this. The prompt has 30 s of it. */
export const START_LIMIT_MS = 48_000;

const SEND_FIELDS = new Set(["verb", "request_id", "id", "revision"]);
const REVISION = /^[0-9a-f]{32}$/;

function check_fields({ id, revision, ...rest }: Record<string, unknown>): { id: number; revision: string } | undefined {
    return is_message_id(id) && typeof revision === "string" && REVISION.test(revision) && Object.keys(rest).every((field) => SEND_FIELDS.has(field)) ? { id, revision } : undefined;
}

const size_text = (size: number): string => (size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`);

// The address first, because a display name can imitate one.
function mailbox_line(label: string, { name, email }: Mailbox): string {
    const shown_name = clean_uncut_line(name);
    return `${label}: ${clean_uncut_line(email)}${shown_name === "" ? "" : ` (${shown_name})`}`;
}

/** Every line of the prompt: what leaves with the message and to whom, each address whole and none left out. */
export function prompt_lines(draft: DraftReview): string[] {
    const { return_receipt, delivery_status, vcard } = draft.options;
    const subject = cut_to_chars(clean_uncut_line(draft.subject), MAX_PROMPT_SUBJECT_CHARS);
    const mailboxes: [string, Mailbox[]][] = [["From", draft.from], ["To", draft.to], ["Cc", draft.cc], ["Bcc", draft.bcc], ["Reply-To", draft.reply_to]];
    return [
        ...mailboxes.flatMap(([label, list]) => list.map((mailbox) => mailbox_line(label, mailbox))),
        `Subject: ${subject.text}${subject.cut ? "\u2026" : ""}`,
        ...draft.attachments.map(({ name, size }) => `Attachment: ${name} (${size_text(size)})`),
        ...(vcard ? ["Attachment: your business card (vCard)"] : []),
        ...(return_receipt ? ["Asks for: a return receipt"] : []),
        ...(delivery_status ? ["Asks for: a delivery status notification"] : []),
    ];
}

const as_list = <T>(value: T[] | T | undefined): T[] => (value === undefined || value === "" ? [] : Array.isArray(value) ? value : [value]);
const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

export function create_bridge_send(deps: BridgeSendDeps) {
    const { api, ledger } = deps;
    // The whole way from the first check to the end of the send. The host frees its own slot when the caller leaves, so this one decides.
    let sending = false;
    let window_open = false;

    const is_allowed = async (): Promise<boolean> => {
        const settings = await deps.read_settings();
        return settings.bridge && settings.bridge_allow_send;
    };

    /** Whether the window holds what the prompt showed. Names are left out: Thunderbird may write one another way, and a name does not change who gets the mail. */
    async function shows_draft(tab_id: number, draft: DraftReview): Promise<boolean> {
        const details = await api.compose.getComposeDetails(tab_id);
        const attachments = await api.compose.listAttachments(tab_id);
        const emails = async (value: Address[] | Address | undefined): Promise<(string | undefined)[]> => {
            const list = as_list(value);
            if (!list.every((entry): entry is string => typeof entry === "string")) return [undefined];
            return list.length === 0 ? [] : (await api.messengerUtilities.parseMailboxString(list.join(", "))).map(({ email }) => email);
        };
        const in_window = await Promise.all([details.from, details.to, details.cc, details.bcc, details.replyTo].map(emails));
        const in_draft = [draft.from, draft.to, draft.cc, draft.bcc, draft.reply_to].map((list) => list.map(({ email }) => email));
        return (
            details.identityId === draft.identity_id &&
            same(in_window, in_draft) &&
            as_list(details.newsgroups).length === 0 &&
            clean_uncut_line(details.subject) === clean_uncut_line(draft.subject) &&
            details.returnReceipt === draft.options.return_receipt &&
            details.deliveryStatusNotification === draft.options.delivery_status &&
            details.attachVCard === draft.options.vcard &&
            same(attachments.map(({ name, size }) => [clean_name(name), size ?? 0]), draft.attachments.map(({ name, size }) => [name, size]))
        );
    }

    async function record_end(draft: SentDraft, result: SendwinResult): Promise<void> {
        // A record that cannot be written keeps `sending`, which refuses the draft from then on.
        const written = result.outcome === "not_sent" ? ledger.forget(draft) : ledger.mark(draft, result.outcome === "unknown" ? "unknown" : "sent");
        await written.catch(warn_and_go("the record of a send"));
    }

    /** From the stored `sending` on, no path says `not_sent` unless the window said so. */
    async function send_open_draft(sendwin: SendwinApi, draft: SentDraft): Promise<Reply> {
        try {
            await ledger.mark(draft, "sending");
        } catch {
            return SEND_REFUSALS.no_record;
        }
        let result: SendwinResult;
        try {
            result = await sendwin.send();
        } catch (error) {
            console.warn("desertbird: a send ended with an error", error);
            result = { outcome: "unknown" };
        }
        await record_end(draft, result);
        if (result.outcome === "not_sent") return WINDOW_REFUSALS[result.refusal];
        return result.outcome === "unknown" ? SEND_REFUSALS.unknown : { ok: true, outcome: result.outcome };
    }

    async function run_send({ id, revision }: { id: number; revision: string }): Promise<Reply> {
        const { sendwin } = deps;
        if (!(await is_allowed())) return SEND_REFUSALS.off;
        if (!sendwin) return SEND_REFUSALS.unsupported;
        const started_ms = deps.now_ms();
        const time_left = (): number => START_LIMIT_MS - (deps.now_ms() - started_ms);

        /** The outcome of `work`, or `late` once the send could no longer end in time. A stalled server so never holds the slot. */
        const in_time = async <T>(work: Promise<T>): Promise<T | "late"> => {
            let timer: unknown;
            const late = new Promise<"late">((resolve) => (timer = deps.timers.set(() => resolve("late"), Math.max(0, time_left()))));
            return Promise.race([work, late]).finally(() => deps.timers.clear(timer));
        };
        /** The draft as it is now, or why it is not the one that was reviewed. */
        const read_draft = async (): Promise<DraftReview | { refusal: Reply }> => {
            const draft = await in_time(refused_as(deps.review(id), null));
            if (draft === "late") return { refusal: SEND_REFUSALS.too_slow };
            if (draft === null) return { refusal: SEND_REFUSALS.unreadable };
            if (draft?.blocker !== undefined) return { refusal: not_sent(draft.blocker) };
            return draft?.revision === revision ? draft : { refusal: SEND_REFUSALS.changed };
        };

        // Asked before the draft is read, because a sent one is gone from Drafts.
        const state_of = (sought: Partial<SentDraft>) => refused_as(ledger.state_of(sought), "unreadable" as const);
        let state = await state_of({ revision });
        if (state === undefined) {
            const draft = await read_draft();
            if ("refusal" in draft) return draft.refusal;
            state = await state_of(draft);
            if (state === undefined) return approve_and_send(sendwin, draft, { id, read_draft, in_time, time_left });
        }
        return state === "unreadable" ? SEND_REFUSALS.no_record : SEEN_BEFORE[state];
    }

    interface Pace {
        id: number;
        read_draft(): Promise<DraftReview | { refusal: Reply }>;
        in_time<T>(work: Promise<T>): Promise<T | "late">;
        time_left(): number;
    }

    async function approve_and_send(sendwin: SendwinApi, draft: DraftReview, { id, read_draft, in_time, time_left }: Pace): Promise<Reply> {
        if (draft.options.attachment_reminder) return SEND_REFUSALS.attachment_reminder;
        const args = { messageId: id, identityId: draft.identity_id! };
        const obstacle = await refused_as(sendwin.check(args), "failed" as const);
        if (obstacle !== null) return obstacle === "failed" ? SEND_REFUSALS.unsupported : WINDOW_REFUSALS[obstacle];
        if (!(await deps.main_window_in_front())) return SEND_REFUSALS.not_in_front;
        const answer = await deps.request_confirm({ action: "send", lines: prompt_lines(draft) });
        if (answer !== "yes") return CONFIRM_REFUSALS[answer];
        if (!(await is_allowed())) return SEND_REFUSALS.off;
        const after_yes = await read_draft();
        if ("refusal" in after_yes) return after_yes.refusal;
        const obstacle_now = await refused_as(sendwin.check(args), "failed" as const);
        if (obstacle_now !== null) return obstacle_now === "failed" ? SEND_REFUSALS.unsupported : WINDOW_REFUSALS[obstacle_now];
        let handed_over = false;
        window_open = true;
        try {
            const opened = await ignore_refusal(sendwin.open(args));
            if (!opened) return SEND_REFUSALS.not_opened;
            const is_same = await in_time(refused_as(shows_draft(opened.tabId, draft), false));
            if (is_same === "late") return SEND_REFUSALS.too_slow;
            const in_window = await read_draft();
            if ("refusal" in in_window) return in_window.refusal;
            if (!is_same) return SEND_REFUSALS.differs;
            if (!(await is_allowed())) return SEND_REFUSALS.off;
            if (time_left() <= 0) return SEND_REFUSALS.too_slow;
            handed_over = true;
            return await send_open_draft(sendwin, draft);
        } finally {
            if (!handed_over) await best_effort(sendwin.close());
            window_open = false;
        }
    }

    /** Answers one send frame. The settings are read from storage now, again after the yes and once more before the send. */
    async function send(request: Record<string, unknown>): Promise<Reply> {
        const checked = check_fields(request);
        if (!checked) return SEND_REFUSALS.bad_request;
        if (sending) return SEND_REFUSALS.busy;
        sending = true;
        try {
            return await run_send(checked);
        } catch (error) {
            // `send_open_draft` answers for itself, so nothing was sent when an error lands here.
            console.warn("desertbird: a send request failed", error);
            return SEND_REFUSALS.failed;
        } finally {
            sending = false;
        }
    }

    /** Whether a compose window that is open may be the hidden one of a send. No other bridge frame may read or change that one. */
    const in_progress = (): boolean => window_open;

    return { send, in_progress };
}
