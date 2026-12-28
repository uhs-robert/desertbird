// The `draft` frame of the bridge: a program outside Thunderbird asks for a draft, and the add-on saves it to the Drafts folder of the chosen identity, in that identity's own compose format with its signature and, on a reply, the quote. The body goes in the way a quick reply does, as text that is never read as markup, with bare https:// addresses as links in an HTML draft. With `format: "markdown"` an HTML draft instead gets DOM nodes rebuilt from the allowlist of `compose_markdown.ts`, never a string of HTML; a plain-text draft keeps the Markdown source as text. This frame never sends, and its reply names the saved version (`id` and `revision`) when that can be found. Every field is checked before the first compose call, and every refusal is a fixed text that never echoes the request.

import { best_effort, ignore_refusal, keep_chain, refused_as } from "../../shared/swallow.ts";
import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import type { Timers } from "../hud/toasts.ts";
import { details_with_text } from "../compose_insert.ts";
import type { ComposeDetails } from "../compose_insert.ts";
import type { MarkdownNodes } from "../compose_markdown.ts";
import { address_of, resolve_identity } from "../handlers/identity.ts";
import type { Identity, IdentityApi, IdentityContext } from "../handlers/identity.ts";
import type { DraftSaveResult, DraftwinApi, DraftwinSave } from "../../shared/protocol.ts";
import { MAX_BODY_BYTES, clean_body, cut_to_bytes, is_message_id } from "./reads.ts";

export interface DraftSettings {
    bridge: boolean;
    bridge_allow_drafts: boolean;
}

/** What a compose call takes. It carries no body and no format, so Thunderbird opens the window as the identity says and the body goes in afterwards. */
interface DraftDetails {
    to?: string[];
    cc?: string[];
    subject: string;
    identityId: string;
}

const RECIPIENT_FIELDS = ["to", "cc", "bcc"] as const;
// A contact or a mailing list can come as an object, with `id` in Manifest V2 and `nodeId` in V3.
type Recipient = string | { type: string; id?: string; nodeId?: string };
type Recipients = Record<(typeof RECIPIENT_FIELDS)[number], Recipient[]>;
type ComposeDetailsRead = ComposeDetails & Partial<Recipients>;

interface ComposeTab {
    id?: number;
    windowId?: number;
}

export interface DraftsApi extends IdentityApi {
    messages: { get(id: number): Promise<IdentityContext | null> };
    // Only the calls a draft needs. The add-on holds no `compose.send` permission, so the MailExtension API refuses a send even if one were added here. The Experiment sends through Thunderbird's own command on the send key, which the bridge cannot reach.
    compose: {
        beginNew(message_id: undefined, details: DraftDetails): Promise<ComposeTab>;
        beginReply(message_id: number, reply_type: "replyToSender", details: DraftDetails): Promise<ComposeTab>;
        getComposeDetails(tab_id: number): Promise<ComposeDetailsRead>;
        setComposeDetails(tab_id: number, details: { body: string } | { plainTextBody: string } | Partial<Recipients>): Promise<unknown>;
        saveMessage(tab_id: number, options: { mode: "draft" }): Promise<{ messages?: { id: number }[] } | undefined>;
    };
    windows: {
        getLastFocused(): Promise<{ id?: number; focused?: boolean }>;
        remove(window_id: number): Promise<void>;
        update(window_id: number, properties: { focused: true }): Promise<unknown>;
    };
}

export interface BridgeDraftsDeps {
    api: DraftsApi;
    /** The compose window that is never shown. Absent when the Experiment failed to load, and then every draft saves through a visible window. */
    draftwin: DraftwinApi | undefined;
    read_settings(): Promise<DraftSettings>;
    markdown: MarkdownNodes;
    timers: Timers;
    /** The id and revision of a saved draft, or undefined when it cannot be found yet. */
    saved_version(saved: SavedDraft): Promise<DraftVersion | undefined>;
}

/** What a save tells about the message it left: a visible window knows its id, the hidden one only its Message-ID. */
export type SavedDraft = { id: number } | { message_id: string };

export interface DraftVersion {
    id: number;
    revision: string;
}

type Reply = ({ ok: true } & Partial<DraftVersion>) | { ok: false; message: string };

const refuse = (message: string) => ({ ok: false as const, message });

export const DRAFT_REFUSALS = {
    off: refuse("off"),
    bad_request: refuse("the request has a missing or bad field"),
    bad_address: refuse("bad address"),
    bad_subject: refuse("the subject is over 998 characters or holds a control character"),
    body_too_long: refuse("the body is over 64 KiB"),
    no_such_identity: refuse("no such identity"),
    no_identity: refuse("no account has an identity"),
    identities_unread: refuse("the identities could not be read"),
    no_such_message: refuse("no such message"),
    not_saved: refuse("the draft could not be saved"),
    recipients_unconfirmed: refuse("a draft was saved but its recipients could not be confirmed, so check it in Drafts and delete it if they are wrong"),
    /** Nothing was saved, unless the draft went through the visible window, which stays open. */
    timed_out: refuse("timed out"),
    save_unfinished: refuse("the save did not finish in time, so a draft may exist: check Drafts before trying again"),
} as const;

export const MAX_RECIPIENTS = 10;
// RFC 5322 caps a header line at 998 characters.
export const MAX_SUBJECT_CHARS = 998;
const MAX_ADDRESS_CHARS = 254;
// A save to an IMAP Drafts folder can wait on Thunderbird's own retry prompt, or on a passphrase for an encrypted draft, for as long as nobody answers.
export const SAVE_TIMEOUT_MS = 30_000;
// Looking up the saved version comes on top of the save, and the host stops waiting for both at 40 s.
export const VERSION_TIMEOUT_MS = 5_000;

// Bcc and attachments are left out on purpose, so a field the frame does not name is refused rather than ignored.
const DRAFT_FIELDS = new Set(["verb", "request_id", "to", "cc", "subject", "body", "from", "reply_to_id", "format"]);

// A bare address only. A display name, a comma or a group would let one entry carry several recipients past the count cap, so they are refused.
const ADDRESS = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
export const SUBJECT_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
// Zero-width and bidirectional marks can hide or reorder text in the subject line, as in the reads.
export const FORMAT = /\p{Cf}/gu;

export const is_address_list = (value: unknown, min: number): value is string[] => Array.isArray(value) && value.length >= min && value.length <= MAX_RECIPIENTS && value.every((entry) => typeof entry === "string");
export const is_address = (entry: string): boolean => entry.length <= MAX_ADDRESS_CHARS && ADDRESS.test(entry);

interface CheckedDraft {
    to: string[];
    cc: string[];
    subject: string;
    body: string;
    from?: string;
    reply_to_id?: number;
    markdown?: true;
}

/** The recipients, subject and body of a draft or of a `compose_set`, checked once for both. `optional` lets To, Cc and the subject be absent (a replace leaves them alone). The body is always required. */
export function check_message_fields(fields: { to: unknown; cc: unknown; subject: unknown; body: unknown }, rules: { to_min: number; optional: boolean }): { to?: string[]; cc?: string[]; subject?: string; body: string } | { ok: false; message: string } {
    const { to, cc, subject, body } = fields;
    const absent_ok = (value: unknown): boolean => rules.optional && value === undefined;
    if (!absent_ok(to) && !is_address_list(to, rules.to_min)) return DRAFT_REFUSALS.bad_request;
    if (!absent_ok(cc) && !is_address_list(cc, 0)) return DRAFT_REFUSALS.bad_request;
    if (!absent_ok(subject) && typeof subject !== "string") return DRAFT_REFUSALS.bad_request;
    if (typeof body !== "string") return DRAFT_REFUSALS.bad_request;
    const addresses = [...((to as string[] | undefined) ?? []), ...((cc as string[] | undefined) ?? [])];
    if (!addresses.every(is_address)) return DRAFT_REFUSALS.bad_address;
    if (typeof subject === "string" && (Array.from(subject).length > MAX_SUBJECT_CHARS || SUBJECT_CONTROL.test(subject))) return DRAFT_REFUSALS.bad_subject;
    if (cut_to_bytes(body, MAX_BODY_BYTES).cut) return DRAFT_REFUSALS.body_too_long;
    return { ...(to !== undefined && { to: to as string[] }), ...(cc !== undefined && { cc: cc as string[] }), ...(typeof subject === "string" && { subject: subject.replace(FORMAT, "") }), body: clean_body(body) };
}

/** The checks that need no API call. */
function check_fields(request: Record<string, unknown>): CheckedDraft | Reply {
    if (Object.keys(request).some((field) => !DRAFT_FIELDS.has(field))) return DRAFT_REFUSALS.bad_request;
    const { to, cc = [], subject, body, from, reply_to_id, format } = request;
    if (format !== undefined && format !== "markdown") return DRAFT_REFUSALS.bad_request;
    if (reply_to_id !== undefined && !is_message_id(reply_to_id)) return DRAFT_REFUSALS.bad_request;
    if (from !== undefined && (typeof from !== "string" || from.length > MAX_ADDRESS_CHARS)) return DRAFT_REFUSALS.bad_request;
    const message = check_message_fields({ to, cc, subject, body }, { to_min: reply_to_id === undefined ? 1 : 0, optional: false });
    if ("ok" in message) return message;
    return { to: message.to!, cc: message.cc!, subject: message.subject!, body: message.body, ...(from !== undefined && { from }), ...(reply_to_id !== undefined && { reply_to_id }), ...(format === "markdown" && { markdown: true as const }) };
}

const is_refusal = (checked: CheckedDraft | Reply): checked is Reply => "ok" in checked;

/** What tells two recipients apart: the address without its name, since Thunderbird adds the one of a contact by itself, or the type and id of an object. */
const recipient_key = (recipient: Recipient): string => (typeof recipient === "string" ? address_of(recipient) : JSON.stringify([recipient.type, recipient.id ?? recipient.nodeId]));

function same_recipients(one: Recipient[], other: Recipient[]): boolean {
    const [first, second] = [new Set(one.map(recipient_key)), new Set(other.map(recipient_key))];
    return first.size === second.size && [...first].every((key) => second.has(key));
}

/** One draft on its way to Drafts. The timeout reads it to say what is known, and a late step reads it to stop. */
interface DraftRun {
    timed_out: boolean;
    /** `visible` from the moment the hidden window turned out not to work. */
    window: "hidden" | "visible";
    /** What the hidden window got to. `saved` stays through a correction: a draft exists from the first save on. */
    progress: "unsaved" | "saving" | "saved";
    /** The message the latest save left, which a correction replaces. */
    saved?: SavedDraft | undefined;
}

export function create_bridge_drafts(deps: BridgeDraftsDeps) {
    const { api } = deps;
    // One draft at a time, so there is never more than one hidden window, and a visible one gives back the focus it found. `SAVE_TIMEOUT_MS` frees the queue from a save that never ends.
    let queue: Promise<unknown> = Promise.resolve();
    // The frames queued or running. A timed-out draft counts as ended, though a visible window stays open for the user.
    let in_flight = 0;
    let shows_window = false;

    // `from` names an identity by its exact address. Without it, a reply takes the identity the original was addressed to and a new draft the default one, as the keys do.
    async function identity_for(draft: CheckedDraft, original: IdentityContext | undefined): Promise<Identity | Reply> {
        try {
            if (draft.from !== undefined) return (await api.identities.list()).find((identity) => identity.email === draft.from) ?? DRAFT_REFUSALS.no_such_identity;
            return await resolve_identity(api, original ?? {});
        } catch (error) {
            return error instanceof RuntimeRefusal ? DRAFT_REFUSALS.no_identity : DRAFT_REFUSALS.identities_unread;
        }
    }

    /** The outcome of `work`, or `undefined` when it takes longer than `ms`. `on_expire` runs in the timer itself, so no step of `work` comes between the two. */
    function within<T>(ms: number, work: Promise<T>, on_expire: () => void): Promise<T | undefined> {
        let timer: unknown;
        const expired = new Promise<undefined>((resolve) => (timer = deps.timers.set(() => (on_expire(), resolve(undefined)), ms)));
        return Promise.race([work, expired]).finally(() => deps.timers.clear(timer));
    }

    /** The expected fields whose recipients differ from the ones in the window. */
    async function wrong_recipients(tab_id: number, expected: Recipients): Promise<Partial<Recipients>> {
        const saved = await api.compose.getComposeDetails(tab_id);
        return Object.fromEntries(RECIPIENT_FIELDS.filter((field) => !same_recipients(saved[field] ?? [], expected[field])).map((field) => [field, expected[field]]));
    }

    /**
     * Keys the user types while a visible window is open can land in an address field, and the save turns them into a recipient, a whole contact when autocomplete has a match. So the recipients are checked after the save: typed text is in no read before it. No key reaches a hidden window, where the check is only a safety net.
     * One correction in the same window, whose second save replaces the draft of the first. Setting the recipients can itself pick up typed text, so the second save is checked as well.
     */
    async function confirm_recipients(tab_id: number, expected: Recipients, save: () => Promise<DraftSaveResult>): Promise<Reply> {
        const wrong = await wrong_recipients(tab_id, expected);
        if (Object.keys(wrong).length === 0) return { ok: true };
        await api.compose.setComposeDetails(tab_id, wrong);
        if ((await save()) !== "saved") return DRAFT_REFUSALS.recipients_unconfirmed;
        const still_wrong = await wrong_recipients(tab_id, expected);
        return Object.keys(still_wrong).length === 0 ? { ok: true } : DRAFT_REFUSALS.recipients_unconfirmed;
    }

    /** Puts the body into an opened window. Answers the recipients the save must leave: a field the request names none for keeps what Thunderbird put there, the recipients of a reply or the Cc and Bcc an identity adds to every message. */
    async function insert_body(tab_id: number, draft: CheckedDraft, details: DraftDetails): Promise<Recipients> {
        const opened = await api.compose.getComposeDetails(tab_id);
        await api.compose.setComposeDetails(tab_id, details_with_text(opened, draft.body, { link_urls: true, no_empty_tail: true, ...(draft.markdown && { markdown_nodes: (target: Document) => deps.markdown.nodes_of(draft.body, target) }) }));
        return { to: details.to ?? opened.to ?? [], cc: details.cc ?? opened.cc ?? [], bcc: opened.bcc ?? [] };
    }

    /** Saves through the window that is never shown and closes it, unless the run timed out. Answers `undefined`, with nothing saved and no window left, when this Thunderbird has no such window. */
    async function save_hidden(draftwin: DraftwinApi, draft: CheckedDraft, details: DraftDetails, run: DraftRun): Promise<Reply | undefined> {
        const { identityId, ...fields } = details;
        const save = async (): Promise<DraftSaveResult> => {
            // The last step before the call, with no wait between them, so no save starts once the timeout has answered.
            if (run.timed_out) throw new Error("the draft timed out before its save");
            if (run.progress === "unsaved") run.progress = "saving";
            const { result, messageId }: DraftwinSave = await draftwin.save();
            run.saved = messageId === undefined ? undefined : { message_id: messageId };
            return result;
        };
        try {
            const opened = await draftwin.open({ identityId, ...(draft.reply_to_id !== undefined && { originalId: draft.reply_to_id }) });
            if (opened === null) return undefined;
            await api.compose.setComposeDetails(opened.tabId, fields);
            const expected = await insert_body(opened.tabId, draft, details);
            const result = await save();
            if (result === "failed") return DRAFT_REFUSALS.not_saved;
            if (result === "unknown") return DRAFT_REFUSALS.save_unfinished;
            run.progress = "saved";
            return await refused_as(confirm_recipients(opened.tabId, expected, save), DRAFT_REFUSALS.recipients_unconfirmed);
        } catch {
            // Nothing after a save that worked lands here, and a save rejects only when it never started.
            return DRAFT_REFUSALS.not_saved;
        } finally {
            // After a timeout `save_to_drafts` has closed it, and the hidden window of now belongs to the next draft.
            if (!run.timed_out) await best_effort(draftwin.close());
        }
    }

    /** Saves through a window the user sees, the way for a Thunderbird whose hidden window does not work. Gives the focus back to the window that had it, when Thunderbird had it. */
    async function save_visible(draft: CheckedDraft, details: DraftDetails, run: DraftRun): Promise<Reply> {
        const had_focus = await ignore_refusal(api.windows.getLastFocused());
        let tab: ComposeTab | undefined;
        // A rejected `beginNew` returns no tab, so a window it opened before failing stays open. Closing a new compose window found by comparing `windows.getAll` could close one the user opened at that moment.
        const compose_and_save = async (): Promise<Reply> => {
            tab = draft.reply_to_id === undefined ? await api.compose.beginNew(undefined, details) : await api.compose.beginReply(draft.reply_to_id, "replyToSender", details);
            const tab_id = tab.id;
            if (tab_id === undefined) return DRAFT_REFUSALS.not_saved;
            const save = async (): Promise<DraftSaveResult> => {
                const id = (await api.compose.saveMessage(tab_id, { mode: "draft" }))?.messages?.[0]?.id;
                run.saved = id === undefined ? undefined : { id };
                return "saved";
            };
            const expected = await insert_body(tab_id, draft, details);
            await save();
            return await refused_as(confirm_recipients(tab_id, expected, save), DRAFT_REFUSALS.recipients_unconfirmed);
        };
        const outcome = await refused_as(compose_and_save(), DRAFT_REFUSALS.not_saved);
        // The window stays open after a timeout: closing it under a pending save could drop the draft, and the user can still see and save it.
        if (run.timed_out) return outcome;
        if (tab?.windowId !== undefined) await best_effort(api.windows.remove(tab.windowId));
        // Only a Thunderbird window that had the focus gets it back. Raising one when another program had the focus would steal it a second time.
        if (had_focus?.focused === true && had_focus.id !== undefined) await best_effort(api.windows.update(had_focus.id, { focused: true }));
        return outcome;
    }

    /** What is known when the time is up. */
    function timeout_answer(run: DraftRun): Reply {
        if (run.window === "visible" || run.progress === "unsaved") return DRAFT_REFUSALS.timed_out;
        return run.progress === "saving" ? DRAFT_REFUSALS.save_unfinished : DRAFT_REFUSALS.recipients_unconfirmed;
    }

    /** Saves one draft within `SAVE_TIMEOUT_MS`, the hidden window and the visible one that replaces it together, because the host waits only a little longer. */
    async function save_to_drafts(draft: CheckedDraft, identity_id: string, run: DraftRun): Promise<Reply> {
        const { draftwin } = deps;
        const details: DraftDetails = { subject: draft.subject, identityId: identity_id };
        // An empty `to` or `cc` on a reply keeps the recipients Thunderbird picks for it.
        if (draft.to.length > 0) details.to = draft.to;
        if (draft.cc.length > 0) details.cc = draft.cc;
        const save = async (): Promise<Reply> => {
            const answer = draftwin && (await save_hidden(draftwin, draft, details, run));
            if (answer || run.timed_out) return answer ?? DRAFT_REFUSALS.timed_out;
            run.window = "visible";
            shows_window = true;
            return save_visible(draft, details, run);
        };
        try {
            const outcome = await within(SAVE_TIMEOUT_MS, save(), () => (run.timed_out = true));
            if (outcome !== undefined) return outcome;
            // Awaited, so the next draft never finds this window still open.
            if (draftwin && run.window === "hidden") await best_effort(draftwin.close());
            return timeout_answer(run);
        } finally {
            shows_window = false;
        }
    }

    async function create(request: Record<string, unknown>): Promise<Reply> {
        const settings = await deps.read_settings();
        if (!settings.bridge || !settings.bridge_allow_drafts) return DRAFT_REFUSALS.off;
        const draft = check_fields(request);
        if (is_refusal(draft)) return draft;
        let original: IdentityContext | undefined;
        if (draft.reply_to_id !== undefined) {
            original = (await ignore_refusal(api.messages.get(draft.reply_to_id))) ?? undefined;
            if (!original) return DRAFT_REFUSALS.no_such_message;
        }
        const identity = await identity_for(draft, original);
        if ("ok" in identity) return identity;
        const run: DraftRun = { timed_out: false, window: "hidden", progress: "unsaved" };
        const answer = await save_to_drafts(draft, identity.id, run);
        return answer.ok && run.saved ? { ...answer, ...(await version_of(run.saved)) } : answer;
    }

    /** A draft that was saved stays `ok` when its version cannot be told. */
    const version_of = (saved: SavedDraft): Promise<DraftVersion | undefined> => within(VERSION_TIMEOUT_MS, refused_as(deps.saved_version(saved), undefined), () => {});

    /** Answers one draft frame. The settings are read from storage now, so a setting turned off a moment ago already refuses. The reply is `ok`, with the id and revision of the saved draft when they are known, or a fixed refusal. It never carries the draft itself. */
    function draft(request: Record<string, unknown>): Promise<Reply> {
        in_flight++;
        const answer = queue.then(() => create(request)).finally(() => in_flight--);
        queue = keep_chain(answer);
        return answer;
    }

    /** Whether a draft frame is queued or running, so a compose window that is open may be its own. */
    const in_progress = (): boolean => in_flight > 0;

    /** Whether the running draft uses a visible window, which takes the focus. A hidden one never has it. */
    const takes_focus = (): boolean => shows_window;

    return { draft, in_progress, takes_focus };
}
