// A saved draft as a person has to see it before it is sent: the `draft_show` read frame, the revision that names one saved version, and the blockers that rule a draft out. Nothing here sends.

import { ignore_refusal, refused_as } from "../../shared/swallow.ts";
import { body_texts } from "../handlers/clipboard.ts";
import { query_all } from "../handlers/message_query.ts";
import type { MessageQueryApi } from "../handlers/message_query.ts";
import { html_with_targets } from "./message_links.ts";
import type { ParseHtml } from "./message_links.ts";
import { MAX_FIELD_CHARS, NO_SUCH_MESSAGE, clean_body, clean_line, clean_name, clean_uncut_line, cut_to_bytes, is_encrypted, is_message_id, refuse } from "./reads.ts";
import type { FullPart, Reply } from "./reads.ts";
import { is_address } from "./drafts.ts";
import type { DraftVersion, SavedDraft } from "./drafts.ts";

export const MAX_SEND_RECIPIENTS = 20;
export const MAX_SEND_ATTACHMENTS = 10;
const MAX_LISTED_ADDRESSES = 100;
const MAX_LISTED_ATTACHMENTS = 100;
// Above the cap on a body a program writes: the addresses written into the text of a reply to a newsletter outgrow that one. A full body stays under the host's 1 MiB cap on a reply, even with every byte escaped.
export const MAX_REVIEW_BODY_BYTES = 256 * 1024;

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
    folders: { query(query: { specialUse: ["drafts"] }): Promise<{ id: string; isVirtual?: boolean; isUnified?: boolean }[]> };
    messages: MessageQueryApi & {
        get(id: number): Promise<DraftHeader>;
        getFull(id: number, options: { decrypt: false }): Promise<FullPart & { headers?: Record<string, string[]> }>;
        // A binary string: one character for each byte.
        getRaw(id: number, options: { data_format: "BinaryString" }): Promise<string>;
        listAttachments(id: number): Promise<{ name?: string; size?: number }[]>;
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
    /** Must give a document without a window, as `DOMParser` does. */
    parse_html: ParseHtml;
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
    subject_too_long: `the subject is over ${MAX_FIELD_CHARS} characters, so it cannot be reviewed whole`,
    too_many_reply_to: `the draft has more than ${MAX_LISTED_ADDRESSES} Reply-To addresses, so they cannot be reviewed whole`,
    body_too_long: `the text of the draft is over ${MAX_REVIEW_BODY_BYTES / 1024} KiB, so it cannot be reviewed whole`,
    no_identity: "no identity matches the sender of the draft",
} as const;

export interface DraftOptions {
    return_receipt: boolean;
    delivery_status: boolean;
    vcard: boolean;
    attachment_reminder: boolean;
}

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
    /** The identity that sends it: the one the draft names, else the first with the sender's address. */
    identity_id?: string;
    /** What the draft asks of Thunderbird beyond its text, from `X-Mozilla-Draft-Info`. */
    options: DraftOptions;
    /** Why this draft cannot be sent, whatever the state of Thunderbird. */
    blocker?: string;
}

export const DRAFT_READ_REFUSALS = {
    bridge_off: refuse("the bridge is off, set bridge to true"),
    sharing_off: refuse("draft review is off, set bridge_allow_send, bridge_share_headers and bridge_share_bodies to true"),
    bad_request: refuse("the request has a missing or bad field"),
    unreadable: refuse("the draft could not be read"),
    changed: refuse("the draft changed while it was read"),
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
    // A plain loop: `Uint8Array.from` with a mapping takes over a second and hundreds of megabytes for a large attachment.
    const bytes = new Uint8Array(kept.length);
    for (let at = 0; at < kept.length; at++) bytes[at] = kept.charCodeAt(at);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest, 0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const is_in_drafts = ({ folder }: DraftHeader): boolean => folder?.specialUse?.includes("drafts") === true && !folder.isVirtual && !folder.isUnified;

const type_of = (part: FullPart | undefined): string => part?.contentType?.toLowerCase().split(";")[0]?.trim() ?? "";

// Only the message's own type and text count, so a signed mail or file attached to a draft does not make the draft signed.
const is_signed = (root: FullPart): boolean => [root, root.parts?.[0]].some((part) => SIGNED_TYPES.includes(type_of(part))) || body_texts(root, "text/").some((text) => INLINE_SIGNED.test(text));

function options_of(draft_info = ""): DraftOptions {
    const is_on = (name: string): boolean => new RegExp(`(?:^|;)\\s*${name}=[1-9]`, "i").test(draft_info);
    return { return_receipt: is_on("receipt"), delivery_status: is_on("DSN"), vcard: is_on("vcard"), attachment_reminder: is_on("attachmentreminder") };
}

const is_cut = (line: string): boolean => clean_line(line) !== line;

function blocker_of(review: DraftReview, newsgroups: boolean, has_identity: boolean): string | undefined {
    const recipients = [...review.to, ...review.cc, ...review.bcc];
    if (newsgroups) return DRAFT_BLOCKERS.newsgroup;
    if (recipients.length === 0) return DRAFT_BLOCKERS.no_recipient;
    // A mailing list is a name with no dotted domain, and it would expand only at the send.
    if (![...recipients, ...review.reply_to].every(({ email }) => is_address(email))) return DRAFT_BLOCKERS.bad_recipient;
    if (recipients.length > MAX_SEND_RECIPIENTS) return DRAFT_BLOCKERS.too_many_recipients;
    if (review.attachments.length > MAX_SEND_ATTACHMENTS) return DRAFT_BLOCKERS.too_many_attachments;
    const subject = clean_uncut_line(review.subject);
    if (subject === "") return DRAFT_BLOCKERS.no_subject;
    if (is_cut(subject)) return DRAFT_BLOCKERS.subject_too_long;
    if (review.reply_to.length > MAX_LISTED_ADDRESSES) return DRAFT_BLOCKERS.too_many_reply_to;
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
            truncated: review.truncated || is_cut(clean_uncut_line(review.subject)) || address_lists.some((list) => list.length > MAX_LISTED_ADDRESSES),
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

    async function identity_of(key: string | undefined, from: Mailbox[]): Promise<string | undefined> {
        const [sender, ...others] = from;
        if (sender === undefined || others.length > 0) return undefined;
        const address = sender.email.toLowerCase();
        const identities = await api.identities.list();
        return (identities.find((identity) => identity.id === key) ?? identities.find((identity) => identity.email?.toLowerCase() === address))?.id;
    }

    /** The text of the draft. An HTML part wins over a plain one, since it is what the compose window opens and sends. */
    async function body_of(root: FullPart): Promise<string> {
        const html = body_texts(root, "text/html").join("\n");
        if (html.trim() === "") return body_texts(root, "text/plain").join("\n");
        return api.messengerUtilities.convertToPlainText(html_with_targets(html, deps.parse_html));
    }

    /**
     * Reads one saved draft whole, with its blocker. It checks no setting. Throws when there is no such message or it cannot be read.
     * A message that is not a draft, or is encrypted, comes back with no content: the first is not this frame's to give, and the second never leaves Thunderbird.
     */
    async function read_as(id: number, revision: string): Promise<DraftReview> {
        const header = await api.messages.get(id);
        const root = await api.messages.getFull(id, { decrypt: false });
        const headers = root.headers ?? {};
        const empty: DraftReview = { id, revision, message_id: headers["message-id"]?.[0]?.trim().replace(/^<|>$/g, "") ?? "", from: [], to: [], cc: [], bcc: [], reply_to: [], subject: "", attachments: [], body: "", truncated: false, options: options_of(headers["x-mozilla-draft-info"]?.[0]) };
        if (!is_in_drafts(header)) return { ...empty, blocker: DRAFT_BLOCKERS.not_a_draft };
        // Before `listAttachments`, which would decrypt the message.
        if (is_encrypted(root)) return { ...empty, blocker: DRAFT_BLOCKERS.encrypted };
        const body = cut_to_bytes(clean_body(await body_of(root)), MAX_REVIEW_BODY_BYTES);
        const [from, to, cc, bcc, reply_to] = await Promise.all(["from", "to", "cc", "bcc", "reply-to"].map((name) => mailboxes(headers[name]))) as [Mailbox[], Mailbox[], Mailbox[], Mailbox[], Mailbox[]];
        const attachments = (await api.messages.listAttachments(id)).map(({ name, size }) => ({ name: clean_name(name), size: size ?? 0 }));
        const identity_id = await identity_of(headers["x-identity-key"]?.[0]?.trim(), from);
        const read: DraftReview = { ...empty, ...(identity_id !== undefined && { identity_id }), from, to, cc, bcc, reply_to, subject: headers["subject"]?.[0] ?? "", attachments, body: body.text, truncated: body.cut };
        const newsgroups = [...(headers["newsgroups"] ?? []), ...(headers["followup-to"] ?? [])].some((value) => value.trim() !== "");
        const blocker = is_signed(root) ? DRAFT_BLOCKERS.signed : blocker_of(read, newsgroups, identity_id !== undefined);
        return blocker === undefined ? read : { ...read, blocker };
    }

    /** `read_as` with the revision of exactly what it read: the message is hashed before and after, and read once more when the two differ. Undefined when it changed both times. */
    async function review(id: number): Promise<DraftReview | undefined> {
        let revision = await revision_of(id);
        for (let attempt = 0; attempt < 2; attempt++) {
            const read = await read_as(id, revision);
            const revision_after = await revision_of(id);
            if (revision_after === revision) return read;
            revision = revision_after;
        }
        return undefined;
    }

    /** Only the Drafts folders are searched, every page of them: a search of all accounts is slow, and its first page can hold just the copy of another folder. */
    async function saved_drafts(message_id: string): Promise<{ id: number }[]> {
        const folders = (await api.folders.query({ specialUse: ["drafts"] })).filter((folder) => !folder.isVirtual && !folder.isUnified);
        const found = await Promise.all(folders.map((folder) => query_all(api.messages, { folderId: folder.id, headerMessageId: message_id, autoPaginationTimeout: 0 })));
        return found.flat();
    }

    /** The id and revision of a draft that was just saved, or undefined when it cannot be found or read yet. */
    async function version_of(saved: SavedDraft): Promise<DraftVersion | undefined> {
        let id: number;
        if ("id" in saved) id = saved.id;
        else {
            const found = (await ignore_refusal(saved_drafts(saved.message_id))) ?? [];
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
        const reply = await refused_as(review(id).then((read) => (read ? frame_of(read) : DRAFT_READ_REFUSALS.changed)), DRAFT_READ_REFUSALS.unreadable);
        // A read from an IMAP folder can take long enough for a setting to be turned off meanwhile.
        return (await settings_refusal()) ?? reply;
    }

    return { review, version_of, show };
}

export type DraftRead = ReturnType<typeof create_draft_read>;
