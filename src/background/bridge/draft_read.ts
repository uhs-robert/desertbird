// A saved draft as a person has to see it before it is sent: the `draft_show` read frame, the revision that names one saved version, and the blockers that rule a draft out. Nothing here sends.

import { ignore_refusal, refused_as } from "../../shared/swallow.ts";
import { plain_body } from "../handlers/clipboard.ts";
import { MAX_BODY_BYTES, NO_SUCH_MESSAGE, clean_body, clean_line, clean_name, cut_to_bytes, is_encrypted, is_message_id, refuse } from "./reads.ts";
import type { FullPart, Reply } from "./reads.ts";
import { is_address } from "./drafts.ts";
import type { DraftVersion, SavedDraft } from "./drafts.ts";

export const MAX_SEND_RECIPIENTS = 20;
export const MAX_SEND_ATTACHMENTS = 10;
const MAX_LISTED_ADDRESSES = 100;
const MAX_LISTED_ATTACHMENTS = 100;

export interface DraftReadSettings {
    bridge: boolean;
    bridge_allow_send: boolean;
    bridge_share_headers: boolean;
    bridge_share_bodies: boolean;
}

interface DraftHeader {
    id: number;
    folder?: { specialUse?: string[]; isVirtual?: boolean; isUnified?: boolean };
}

export interface DraftReadApi {
    messages: {
        get(id: number): Promise<DraftHeader>;
        getFull(id: number, options: { decrypt: false }): Promise<FullPart & { headers?: Record<string, string[]> }>;
        // A binary string: one character for each byte.
        getRaw(id: number, options: { data_format: "BinaryString" }): Promise<string>;
        listAttachments(id: number): Promise<{ name?: string; size?: number }[]>;
        query(query: { headerMessageId: string }): Promise<{ messages: DraftHeader[] }>;
    };
    messengerUtilities: {
        convertToPlainText(html: string): Promise<string>;
        parseMailboxString(mailboxes: string): Promise<{ name?: string; email?: string }[]>;
    };
    identities: { list(): Promise<{ id: string; email?: string }[]> };
}

export interface DraftReadDeps {
    api: DraftReadApi;
    read_settings(): Promise<DraftReadSettings>;
}

/** As the header holds it, not cleaned: `email` is what Thunderbird would send to. */
export interface Mailbox {
    name: string;
    email: string;
}

export const DRAFT_BLOCKERS = {
    not_a_draft: "the message is not in a Drafts folder",
    encrypted: "the draft is encrypted",
    signed: "the draft is signed",
    newsgroup: "the draft is addressed to a newsgroup",
    no_recipient: "the draft has no recipient",
    bad_recipient: "a recipient is not a plain email address",
    too_many_recipients: `the draft has more than ${MAX_SEND_RECIPIENTS} recipients`,
    too_many_attachments: `the draft has more than ${MAX_SEND_ATTACHMENTS} attachments`,
    no_subject: "the draft has no subject",
    body_too_long: `the text of the draft is over ${MAX_BODY_BYTES / 1024} KiB, so it cannot be reviewed whole`,
    no_identity: "no identity matches the sender of the draft",
} as const;

export interface DraftReview {
    id: number;
    revision: string;
    /** The Message-ID header, without brackets. It is new on every save. */
    message_id: string;
    from: Mailbox[];
    to: Mailbox[];
    cc: Mailbox[];
    bcc: Mailbox[];
    reply_to: Mailbox[];
    subject: string;
    attachments: { name: string; size: number }[];
    body: string;
    truncated: boolean;
    /** Why this draft cannot be sent, whatever the state of Thunderbird. */
    blocker?: string;
}

export const DRAFT_READ_REFUSALS = {
    bridge_off: refuse("the bridge is off, set bridge to true"),
    sharing_off: refuse("draft review is off, set bridge_allow_send, bridge_share_headers and bridge_share_bodies to true"),
    bad_request: refuse("the request has a missing or bad field"),
    unreadable: refuse("the draft could not be read"),
} as const;

const FRAME_FIELDS = new Set(["verb", "request_id", "id"]);
// Thunderbird rewrites these lines in a local folder when a message is read, flagged or tagged.
const LOCAL_STATE_HEADER = /^X-Mozilla-(?:Status2?|Keys):.*(?:\r?\n[ \t].*)*(?:\r?\n|$)/gim;
const SIGNED_TYPES = ["multipart/signed", "application/pkcs7-signature", "application/x-pkcs7-signature", "application/pgp-signature"];
const INLINE_SIGNED = /^-----BEGIN PGP SIGNED MESSAGE-----/m;

/** The same for two reads of one saved version, whatever happened to its flags and tags in between. It covers every other byte: sender, recipients, subject, body and attachments. */
export async function revision_of_raw(raw: string): Promise<string> {
    const header_end = /\r?\n\r?\n/.exec(raw)?.index ?? raw.length;
    const kept = raw.slice(0, header_end).replace(LOCAL_STATE_HEADER, "") + raw.slice(header_end);
    const bytes = Uint8Array.from(kept, (character) => character.charCodeAt(0));
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest, 0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const is_in_drafts = ({ folder }: DraftHeader): boolean => folder?.specialUse?.includes("drafts") === true && !folder.isVirtual && !folder.isUnified;

const type_of = (part: FullPart | undefined): string => part?.contentType?.toLowerCase().split(";")[0]?.trim() ?? "";

const has_inline_signature = (part: FullPart): boolean => INLINE_SIGNED.test(part.body ?? "") || (part.parts ?? []).some(has_inline_signature);

// Only the message's own type counts, so a signed mail attached to a draft does not make the draft signed.
const is_signed = (root: FullPart): boolean => [root, root.parts?.[0]].some((part) => SIGNED_TYPES.includes(type_of(part))) || has_inline_signature(root);

function blocker_of(review: DraftReview, newsgroups: boolean, has_identity: boolean): string | undefined {
    const recipients = [...review.to, ...review.cc, ...review.bcc];
    if (newsgroups) return DRAFT_BLOCKERS.newsgroup;
    if (recipients.length === 0) return DRAFT_BLOCKERS.no_recipient;
    // A mailing list is a name with no dotted domain, and it would expand only at the send.
    if (![...recipients, ...review.reply_to].every(({ email }) => is_address(email))) return DRAFT_BLOCKERS.bad_recipient;
    if (recipients.length > MAX_SEND_RECIPIENTS) return DRAFT_BLOCKERS.too_many_recipients;
    if (review.attachments.length > MAX_SEND_ATTACHMENTS) return DRAFT_BLOCKERS.too_many_attachments;
    if (review.subject.trim() === "") return DRAFT_BLOCKERS.no_subject;
    if (review.truncated) return DRAFT_BLOCKERS.body_too_long;
    return has_identity ? undefined : DRAFT_BLOCKERS.no_identity;
}

/** One mailbox as one line of text. The name is quoted when it holds a character that could pass for a second address. */
function mailbox_line({ name, email }: Mailbox): string {
    const shown_name = clean_line(name);
    const address = clean_line(email);
    if (shown_name === "") return address;
    const quoted = /[<>()[\]:;@\\,"]/.test(shown_name) ? `"${shown_name.replace(/[\\"]/g, "\\$&")}"` : shown_name;
    return address === "" ? quoted : `${quoted} <${address}>`;
}

const listed_lines = (mailboxes: Mailbox[]): string[] => mailboxes.slice(0, MAX_LISTED_ADDRESSES).map(mailbox_line);

function frame_of(review: DraftReview): Reply {
    const { id, revision, blocker } = review;
    const address_lists = [review.from, review.to, review.cc, review.bcc, review.reply_to];
    return {
        ok: true,
        draft: {
            id,
            revision,
            from: listed_lines(review.from).join(", "),
            to: listed_lines(review.to),
            cc: listed_lines(review.cc),
            bcc: listed_lines(review.bcc),
            reply_to: listed_lines(review.reply_to),
            subject: clean_line(review.subject),
            attachments: review.attachments.slice(0, MAX_LISTED_ATTACHMENTS),
            body: review.body,
            truncated: review.truncated || address_lists.some((list) => list.length > MAX_LISTED_ADDRESSES),
            untrusted: true,
            ...(blocker !== undefined && { blocker }),
        },
    };
}

export function create_draft_read(deps: DraftReadDeps) {
    const { api } = deps;

    const revision_of = async (id: number): Promise<string> => revision_of_raw(await api.messages.getRaw(id, { data_format: "BinaryString" }));

    async function mailboxes(values: string[] | undefined): Promise<Mailbox[]> {
        if (!values?.length) return [];
        const parsed = await api.messengerUtilities.parseMailboxString(values.join(", "));
        return parsed.map(({ name, email }) => ({ name: name ?? "", email: email ?? "" }));
    }

    async function has_identity(key: string | undefined, from: Mailbox[]): Promise<boolean> {
        const [sender, ...others] = from;
        if (sender === undefined || others.length > 0) return false;
        const address = sender.email.toLowerCase();
        return (await api.identities.list()).some((identity) => identity.id === key || identity.email?.toLowerCase() === address);
    }

    /**
     * Reads one saved draft whole, with its blocker. It checks no setting. Throws when there is no such message or it cannot be read.
     * A message that is not a draft, or is encrypted, comes back with no content: the first is not this frame's to give, and the second never leaves Thunderbird.
     */
    async function review(id: number): Promise<DraftReview> {
        const header = await api.messages.get(id);
        const revision = await revision_of(id);
        const root = await api.messages.getFull(id, { decrypt: false });
        const headers = root.headers ?? {};
        const empty: DraftReview = { id, revision, message_id: headers["message-id"]?.[0]?.trim().replace(/^<|>$/g, "") ?? "", from: [], to: [], cc: [], bcc: [], reply_to: [], subject: "", attachments: [], body: "", truncated: false };
        if (!is_in_drafts(header)) return { ...empty, blocker: DRAFT_BLOCKERS.not_a_draft };
        // Before `listAttachments`, which would decrypt the message.
        if (is_encrypted(root)) return { ...empty, blocker: DRAFT_BLOCKERS.encrypted };
        const text = await plain_body(root, (html) => api.messengerUtilities.convertToPlainText(html));
        const body = cut_to_bytes(clean_body(text), MAX_BODY_BYTES);
        const [from, to, cc, bcc, reply_to] = await Promise.all(["from", "to", "cc", "bcc", "reply-to"].map((name) => mailboxes(headers[name]))) as [Mailbox[], Mailbox[], Mailbox[], Mailbox[], Mailbox[]];
        const attachments = (await api.messages.listAttachments(id)).map(({ name, size }) => ({ name: clean_name(name), size: size ?? 0 }));
        const read: DraftReview = { ...empty, from, to, cc, bcc, reply_to, subject: headers["subject"]?.[0] ?? "", attachments, body: body.text, truncated: body.cut };
        const newsgroups = [...(headers["newsgroups"] ?? []), ...(headers["followup-to"] ?? [])].some((value) => value.trim() !== "");
        const blocker = is_signed(root) ? DRAFT_BLOCKERS.signed : blocker_of(read, newsgroups, await has_identity(headers["x-identity-key"]?.[0]?.trim(), from));
        return blocker === undefined ? read : { ...read, blocker };
    }

    /** The id and revision of a draft that was just saved, or undefined when it cannot be found or read yet. */
    async function version_of(saved: SavedDraft): Promise<DraftVersion | undefined> {
        let id: number;
        if ("id" in saved) id = saved.id;
        else {
            const found = (await ignore_refusal(api.messages.query({ headerMessageId: saved.message_id })))?.messages.filter(is_in_drafts) ?? [];
            if (found.length !== 1) return undefined;
            id = found[0]!.id;
        }
        const revision = await ignore_refusal(revision_of(id));
        return revision === undefined ? undefined : { id, revision };
    }

    async function settings_refusal(): Promise<Reply | undefined> {
        const settings = await deps.read_settings();
        if (!settings.bridge) return DRAFT_READ_REFUSALS.bridge_off;
        return settings.bridge_allow_send && settings.bridge_share_headers && settings.bridge_share_bodies ? undefined : DRAFT_READ_REFUSALS.sharing_off;
    }

    /** Answers one `draft_show` frame. */
    async function show(request: Record<string, unknown>): Promise<Reply> {
        const refusal = await settings_refusal();
        if (refusal) return refusal;
        const { id } = request;
        if (!is_message_id(id) || Object.keys(request).some((field) => !FRAME_FIELDS.has(field))) return DRAFT_READ_REFUSALS.bad_request;
        if ((await refused_as(api.messages.get(id), undefined)) === undefined) return NO_SUCH_MESSAGE;
        const reply = await refused_as(review(id).then(frame_of), DRAFT_READ_REFUSALS.unreadable);
        // A read from an IMAP folder can take long enough for a setting to be turned off meanwhile.
        return (await settings_refusal()) ?? reply;
    }

    return { review, version_of, show };
}

export type DraftRead = ReturnType<typeof create_draft_read>;
