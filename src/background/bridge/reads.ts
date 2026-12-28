// The eight read frames of the bridge: `folders`, `messages`, `message`, `linked_document`, `attachments`, `attachment` (answered by `attachment_file.ts`), `contacts` and `compose` (answered by `compose_read.ts`). Each is off until its share setting and `bridge` are on, checked in storage at request time. Every string a sender controls is cleaned here, and a body leaves only as marked, untrusted text.

import { refused_as } from "../../shared/swallow.ts";
import { plain_body } from "../handlers/clipboard.ts";
import type { MessagePart } from "../handlers/clipboard.ts";
import { safe_filename } from "../safe_filename.ts";
import { is_attachment_request } from "./attachment_file.ts";
import type { create_attachment_file } from "./attachment_file.ts";
import { is_ref } from "./attachment_ref.ts";
import type { AttachmentRefs } from "./attachment_ref.ts";
import { document_file_name, scan_message } from "./message_links.ts";
import type { MessageContents, MessageLink, ParseHtml } from "./message_links.ts";

export const READ_VERBS = ["folders", "messages", "message", "linked_document", "attachments", "attachment", "contacts", "compose"] as const;
export type ReadVerb = (typeof READ_VERBS)[number];

export interface ShareSettings {
    bridge: boolean;
    bridge_share_headers: boolean;
    bridge_share_bodies: boolean;
    bridge_share_attachments: boolean;
    bridge_share_attachment_files: boolean;
    bridge_share_folders: boolean;
    bridge_share_contacts: boolean;
    /** Read with the share settings because the `linked_document` frame needs it too. */
    bridge_allow_link_downloads: boolean;
    /** Read with the share settings because the `compose` frame needs it too. */
    bridge_allow_drafts: boolean;
}

interface ReadFolder {
    id: string;
    name?: string;
    path: string;
    accountId: string;
    isRoot?: boolean;
    isVirtual?: boolean;
    isUnified?: boolean;
}

interface ReadHeader {
    id: number;
    headerMessageId?: string;
    author?: string;
    subject?: string;
    date?: Date | string;
    recipients?: string[];
    read?: boolean;
    flagged?: boolean;
    headersOnly?: boolean;
}

/** The fields of a `contacts.quickSearch` node that the reader looks at. The node holds far more (phones, addresses, notes, the whole vCard), and none of it is read. */
interface ReadContact {
    type?: string;
    remote?: boolean;
    properties?: { DisplayName?: string; FirstName?: string; LastName?: string; PrimaryEmail?: string; SecondEmail?: string };
}

/** A part of `messages.getFull` with the fields the encryption check reads. */
export type FullPart = MessagePart & { decryptionStatus?: string; parts?: FullPart[] };

export interface ReadsApi {
    accounts: { list(): Promise<{ id: string; name?: string }[]> };
    folders: {
        query(query: object): Promise<ReadFolder[]>;
        get(folder_id: string): Promise<ReadFolder>;
        getFolderInfo(folder_id: string): Promise<{ unreadMessageCount?: number; totalMessageCount?: number }>;
    };
    messages: {
        get(id: number): Promise<ReadHeader>;
        // `decrypt: false` keeps an encrypted part encrypted, so the check below sees its content type.
        getFull(id: number, options: { decrypt: false }): Promise<FullPart>;
        query(query: { folderId: string; unread?: true }): Promise<{ id: string | null; messages: ReadHeader[] }>;
        continueList(list_id: string): Promise<{ id: string | null; messages: ReadHeader[] }>;
        listAttachments(id: number): Promise<{ name?: string; partName: string; size?: number; contentType?: string; contentDisposition?: string; headers?: Record<string, string[]> }[]>;
    };
    messengerUtilities: { convertToPlainText(html: string): Promise<string> };
    contacts: { quickSearch(query_info: { searchString: string; includeLocal: boolean; includeRemote: boolean; includeReadOnly: boolean; includeReadWrite: boolean }): Promise<ReadContact[]> };
}

export interface BridgeReadsDeps {
    api: ReadsApi;
    read_settings(): Promise<ShareSettings>;
    /** Whether the optional `addressBooks` permission is granted. Checked before each contacts search. */
    address_books_granted(): Promise<boolean>;
    refs: AttachmentRefs;
    /** The `attachment` frame, which `attachment_file.ts` builds. */
    attachment_file: ReturnType<typeof create_attachment_file>;
    /** Must give a document without a window, as `DOMParser` does, so a hostile message loads and runs nothing. */
    parse_html: ParseHtml;
    /** The `compose` frame, which `compose_read.ts` builds. */
    compose(): Promise<Reply>;
}

export type Reply = { ok: true; [field: string]: unknown } | { ok: false; message: string };

export const refuse = (message: string): Reply & { ok: false } => ({ ok: false, message });

// Fixed refusals: none echoes what the caller sent.
const BAD_REQUEST = refuse("the request has a missing or bad field");
const NO_SUCH_FOLDER = refuse("no such folder");
export const NO_SUCH_MESSAGE = refuse("no such message");
export const ENCRYPTED = refuse("the message is encrypted, so its body never leaves Thunderbird");

const LINKS_HEADERS_ONLY = refuse("only the headers of the message are downloaded, so its links cannot be read");
const LINKS_UNREADABLE = refuse("the links of the message could not be read");
const NO_SUCH_LINK = refuse("no such document link in the message, read the message again");

const NO_CONTACTS_PERMISSION = refuse("the addressBooks permission is not granted, run :permissions.grant addressBooks and press Grant");
const QUERY_TOO_SHORT = refuse("the query is too short, every word needs at least 2 characters");
const CONTACTS_FAILED = refuse("the address book could not be searched");

const GATES: Record<ReadVerb, { settings: (keyof ShareSettings)[]; refusal: string }> = {
    folders: { settings: ["bridge_share_folders"], refusal: "folder sharing is off, set bridge_share_folders to true" },
    // A folder id is the folder's path, so a "no such folder" answer would confirm a guessed name while folder sharing is off.
    messages: { settings: ["bridge_share_headers", "bridge_share_folders"], refusal: "header or folder sharing is off, set bridge_share_headers and bridge_share_folders to true" },
    message: { settings: ["bridge_share_headers", "bridge_share_bodies"], refusal: "body sharing is off, set bridge_share_headers and bridge_share_bodies to true" },
    // The address is part of the body, and the message id comes from the headers.
    linked_document: { settings: ["bridge_share_headers", "bridge_share_bodies", "bridge_allow_link_downloads"], refusal: "link downloads are off, set bridge_share_headers, bridge_share_bodies and bridge_allow_link_downloads to true" },
    attachments: { settings: ["bridge_share_attachments"], refusal: "attachment sharing is off, set bridge_share_attachments to true" },
    attachment: { settings: ["bridge_share_attachments", "bridge_share_attachment_files"], refusal: "attachment file sharing is off, set bridge_share_attachments and bridge_share_attachment_files to true" },
    contacts: { settings: ["bridge_share_contacts"], refusal: "contact sharing is off, set bridge_share_contacts to true" },
    // The draft being written holds quoted mail, and a program that reads it is the draft workflow.
    compose: { settings: ["bridge_share_bodies", "bridge_allow_drafts"], refusal: "compose sharing is off, set bridge_share_bodies and bridge_allow_drafts to true" },
};

export const MAX_FOLDER_ID_CHARS = 1024;
export const MAX_MESSAGES = 200;
export const DEFAULT_MESSAGES = 50;
// The body cap counts UTF-8 bytes, which is what the reply size counts.
export const MAX_BODY_BYTES = 64 * 1024;
// One line of a header list. A subject or address longer than this is cut, so 200 rows stay far below the host's 1 MiB reply cap.
export const MAX_FIELD_CHARS = 512;
const MAX_RECIPIENTS = 100;
const MAX_ATTACHMENTS = 500;
const MAX_FOLDERS = 5000;
export const MAX_CONTACTS = 20;
export const MIN_QUERY_WORD_CHARS = 2;
const MAX_QUERY_CHARS = 100;
const MAX_QUERY_WORDS = 5;
// Kept under the host's 1 MiB cap with room for the reply envelope. A list over it drops rows from its end and says `truncated`.
export const MAX_REPLY_BYTES = 900 * 1024;

// C0 and C1 controls and the format characters (zero-width marks, bidirectional controls, the soft hyphen, tag characters), which can hide or reorder text.
const CONTROL_OR_FORMAT = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/gu;
// A body keeps its line breaks and tabs.
const BODY_CONTROL_OR_FORMAT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}]/gu;

const utf8 = new TextEncoder();
const byte_length = (text: string): number => utf8.encode(text).length;

/** Cuts at a code point, never inside a surrogate pair. */
export function cut_to_chars(text: string, max_chars: number): { text: string; cut: boolean } {
    const points = Array.from(text);
    return points.length <= max_chars ? { text, cut: false } : { text: points.slice(0, max_chars).join(""), cut: true };
}

/** Cuts to at most `max_bytes` of UTF-8, at a code point. */
export function cut_to_bytes(text: string, max_bytes: number): { text: string; cut: boolean } {
    if (byte_length(text) <= max_bytes) return { text, cut: false };
    let bytes = 0;
    let end = 0;
    for (const point of text) {
        const size = byte_length(point);
        if (bytes + size > max_bytes) break;
        bytes += size;
        end += point.length;
    }
    return { text: text.slice(0, end), cut: true };
}

/** A line with its controls and format characters removed and nothing cut, for a caller that must know whether `clean_line` would cut it. */
export const clean_uncut_line = (text: string | undefined): string => (text ?? "").replace(CONTROL_OR_FORMAT, "").trim();

/** One line of sender-controlled text: controls and format characters removed, cut to `MAX_FIELD_CHARS`. */
export const clean_line = (text: string | undefined): string => cut_to_chars(clean_uncut_line(text), MAX_FIELD_CHARS).text;

/** The name of an attachment, as every frame shows it. */
export const clean_name = (name: string | undefined): string => safe_filename(name ?? "", "attachment");

export const clean_body = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/[\u2028\u2029]/g, "\n").replace(BODY_CONTROL_OR_FORMAT, "");

const ENCRYPTED_TYPES = ["multipart/encrypted", "application/pkcs7-mime", "application/x-pkcs7-mime", "application/pgp-encrypted"];
const INLINE_PGP = "-----BEGIN PGP MESSAGE-----";

/** True when any part is encrypted, by content type, by Thunderbird's decryption status, or as inline PGP text. Under `decrypt: false` Thunderbird marks the root `skipped` when it holds encrypted parts and `none` when it does not. */
export function is_encrypted(part: FullPart): boolean {
    const type = part.contentType?.toLowerCase().split(";")[0]?.trim() ?? "";
    if (ENCRYPTED_TYPES.includes(type)) return true;
    if (part.decryptionStatus !== undefined && part.decryptionStatus !== "none") return true;
    if (part.body?.includes(INLINE_PGP)) return true;
    return (part.parts ?? []).some(is_encrypted);
}

interface LinkedDocumentRequest {
    id: number;
    ref: string;
}

export const is_message_id = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const is_linked_document_request = (request: Record<string, unknown>): request is Record<string, unknown> & LinkedDocumentRequest => is_message_id(request.id) && is_ref(request.ref);
const is_folder_id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_FOLDER_ID_CHARS;

const iso_date = (date: Date | string | undefined): string => {
    const parsed = date === undefined ? new Date(Number.NaN) : new Date(date);
    return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
};

const contact_name = ({ properties = {} }: ReadContact): string => clean_line(properties.DisplayName?.trim() || [properties.FirstName, properties.LastName].filter(Boolean).join(" "));

// One address: no space, angle bracket, comma, quote or backslash, so it stays a bare `local@domain` that a draft takes as it is.
const BARE_ADDRESS = /^[^\s<>(),;:"\\@]+@[^\s<>(),;:"\\@]+$/u;

const contact_emails = ({ properties = {} }: ReadContact): string[] => {
    const cleaned = [properties.PrimaryEmail, properties.SecondEmail].map((address) => clean_line(address));
    return [...new Set(cleaned.filter((address) => BARE_ADDRESS.test(address)))];
};

/** Drops rows from the end until the reply fits under `MAX_REPLY_BYTES`. */
function fit_rows<T>(rows: T[], reply_of: (rows: T[], truncated: boolean) => Reply, truncated: boolean): Reply {
    let kept = rows;
    let cut = truncated;
    while (kept.length > 0 && byte_length(JSON.stringify(reply_of(kept, cut))) > MAX_REPLY_BYTES) {
        kept = kept.slice(0, Math.max(0, Math.floor(kept.length * 0.9)));
        cut = true;
    }
    return reply_of(kept, cut);
}

/** Whether the message shows the attachment in its text, or undefined when only an unread HTML part could tell. A sender may leave out the disposition of an embedded picture, and Thunderbird then reports `attachment`. */
function is_inline({ contentDisposition, headers }: { contentDisposition?: string; headers?: Record<string, string[]> }, contents: MessageContents | undefined): boolean | undefined {
    if (contentDisposition === "inline") return true;
    if (contents === undefined) return undefined;
    const content_id = headers?.["content-id"]?.[0]?.trim().replace(/^<|>$/g, "");
    return content_id !== undefined && contents.shown_content_ids.has(content_id);
}

/** Why `bridge` or the share settings of the verb refuse now, or undefined. */
export function share_refusal(verb: ReadVerb, settings: Partial<ShareSettings>): Reply & { ok: false } | undefined {
    if (!settings.bridge) return refuse("the bridge is off, set bridge to true");
    const gate = GATES[verb];
    return gate.settings.every((name) => settings[name]) ? undefined : refuse(gate.refusal);
}

export function create_bridge_reads(deps: BridgeReadsDeps) {
    const { api } = deps;

    async function folders(): Promise<Reply> {
        const accounts = new Map((await api.accounts.list()).map((account) => [account.id, clean_line(account.name ?? account.id)]));
        const listed = (await api.folders.query({})).filter((folder) => !folder.isRoot && !folder.isVirtual && !folder.isUnified);
        const rows = await Promise.all(
            listed.slice(0, MAX_FOLDERS).map(async (folder) => {
                const info = await refused_as(api.folders.getFolderInfo(folder.id), { unreadMessageCount: 0, totalMessageCount: 0 });
                return { id: folder.id, name: clean_line(folder.name ?? folder.path), path: clean_line(folder.path), account: accounts.get(folder.accountId) ?? "", unread: info.unreadMessageCount ?? 0, total: info.totalMessageCount ?? 0 };
            }),
        );
        return fit_rows(rows, (kept, truncated) => ({ ok: true, folders: kept, truncated }), listed.length > MAX_FOLDERS);
    }

    async function messages(request: Record<string, unknown>): Promise<Reply> {
        const { folder, limit = DEFAULT_MESSAGES, unread_only = false } = request;
        if (!is_folder_id(folder) || !Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_MESSAGES || typeof unread_only !== "boolean") return BAD_REQUEST;
        try {
            await api.folders.get(folder);
        } catch {
            return NO_SUCH_FOLDER;
        }
        // Thunderbird lists a folder in storage order, oldest first. Every page is read, and only the newest `limit` rows so far are kept, so memory stays at one page plus `limit`.
        const by_newest = (left: ReadHeader, right: ReadHeader) => new Date(right.date ?? 0).getTime() - new Date(left.date ?? 0).getTime();
        let newest: ReadHeader[] = [];
        let seen = 0;
        let page = await api.messages.query({ folderId: folder, ...(unread_only && { unread: true as const }) });
        for (;;) {
            seen += page.messages.length;
            newest = [...newest, ...page.messages].sort(by_newest).slice(0, limit as number);
            if (page.id === null) break;
            page = await api.messages.continueList(page.id);
        }
        const rows = newest.map((header) => ({ id: header.id, from: clean_line(header.author), subject: clean_line(header.subject), date: iso_date(header.date), folder, read: header.read === true, flagged: header.flagged === true }));
        return fit_rows(rows, (kept, truncated) => ({ ok: true, messages: kept, truncated }), seen > rows.length);
    }

    /** The links and pictures of the message, or undefined when they are unknown. The reply then leaves its fields out, because a zero would say that the message has none. */
    function contents_of(header: ReadHeader, root: FullPart): MessageContents | undefined {
        // Thunderbird gives such a message a placeholder body.
        if (header.headersOnly) return undefined;
        try {
            return scan_message(root, deps.parse_html);
        } catch (error) {
            console.warn("desertbird: the links of a message could not be read", error);
            return undefined;
        }
    }

    /** The ref of a link that a download could save, or undefined for every other link. */
    async function download_ref(header: ReadHeader, link: MessageLink): Promise<string | undefined> {
        if (link.kind === "other" || !link.downloadable || link.url === undefined) return undefined;
        return deps.refs.link_ref_of(header, { url: link.url, text: link.text });
    }

    async function link_row(header: ReadHeader, link: MessageLink): Promise<Record<string, unknown>> {
        if (link.kind === "other") return { ...link };
        const { downloadable: _downloadable, named_as: _named_as, ...row } = link;
        const ref = await download_ref(header, link);
        return { ...row, ...(ref !== undefined && { ref }) };
    }

    async function message(request: Record<string, unknown>): Promise<Reply> {
        const { id } = request;
        if (!is_message_id(id)) return BAD_REQUEST;
        let header: ReadHeader;
        let root: FullPart;
        try {
            header = await api.messages.get(id);
            root = await api.messages.getFull(id, { decrypt: false });
        } catch {
            return NO_SUCH_MESSAGE;
        }
        if (is_encrypted(root)) return ENCRYPTED;
        let html_stripped = false;
        // Thunderbird's own converter turns HTML into text. It resolves no link and loads nothing.
        const text = await plain_body(root, (html) => ((html_stripped = true), api.messengerUtilities.convertToPlainText(html)));
        const body = cut_to_bytes(clean_body(text), MAX_BODY_BYTES);
        const shown = {
            id,
            from: clean_line(header.author),
            to: (header.recipients ?? []).slice(0, MAX_RECIPIENTS).map(clean_line),
            subject: clean_line(header.subject),
            date: iso_date(header.date),
            // The root of `getFull` is always `message/rfc822`. The message's own top-level type is its first part.
            content_type: clean_line(root.parts?.[0]?.contentType ?? root.contentType),
            body: body.text,
            untrusted: true,
            html_stripped,
            truncated: body.cut,
        };
        const contents = contents_of(header, root);
        // A ref needs session storage, and a failure there must not cost the caller the body.
        const links = contents && (await refused_as(Promise.all(contents.links.map((link) => link_row(header, link))), undefined));
        if (contents === undefined || links === undefined) return { ok: true, message: shown };
        return fit_rows(links, (kept, links_truncated) => ({ ok: true, message: { ...shown, links: kept, links_truncated, pictures: contents.pictures } }), contents.links_truncated);
    }

    /** The address of one linked document, for the command line to fetch. The message is scanned again, so only a link it still holds has an answer, and no caller can bring an address of its own. */
    async function linked_document({ id, ref }: LinkedDocumentRequest): Promise<Reply> {
        let header: ReadHeader;
        let root: FullPart;
        try {
            header = await api.messages.get(id);
            root = await api.messages.getFull(id, { decrypt: false });
        } catch {
            return NO_SUCH_MESSAGE;
        }
        if (is_encrypted(root)) return ENCRYPTED;
        if (header.headersOnly) return LINKS_HEADERS_ONLY;
        const contents = contents_of(header, root);
        const refs = contents && (await refused_as(Promise.all(contents.links.map((link) => download_ref(header, link))), undefined));
        if (contents === undefined || refs === undefined) return LINKS_UNREADABLE;
        const link = contents.links[refs.indexOf(ref)];
        if (link?.kind !== "document" || link.url === undefined) return NO_SUCH_LINK;
        return { ok: true, url: link.url, name: document_file_name(link) };
    }

    async function attachments(request: Record<string, unknown>): Promise<Reply> {
        const { id } = request;
        if (!is_message_id(id)) return BAD_REQUEST;
        let header: ReadHeader;
        let root: FullPart;
        let listed: Awaited<ReturnType<ReadsApi["messages"]["listAttachments"]>>;
        try {
            header = await api.messages.get(id);
            // `listAttachments` decrypts an encrypted message, which can ask for a passphrase and lists encrypted names. So the check comes first.
            root = await api.messages.getFull(id, { decrypt: false });
            if (is_encrypted(root)) return ENCRYPTED;
            listed = await api.messages.listAttachments(id);
        } catch {
            return NO_SUCH_MESSAGE;
        }
        const contents = contents_of(header, root);
        // Only the count leaves here. The text and address of a link are part of the body, which has its own setting.
        const linked = contents && { linked_documents: contents.document_count };
        // The content leaves only through the `attachment` frame, which has its own setting and asks for the `ref`.
        const rows = await Promise.all(
            listed.slice(0, MAX_ATTACHMENTS).map(async (attachment) => {
                const inline = is_inline(attachment, contents);
                return { part: clean_line(attachment.partName), name: clean_name(attachment.name), size: attachment.size ?? 0, content_type: clean_line(attachment.contentType), ...(inline !== undefined && { inline }), ref: await deps.refs.ref_of(header, attachment) };
            }),
        );
        return fit_rows(rows, (kept, truncated) => ({ ok: true, attachments: kept, truncated, ...linked }), listed.length > MAX_ATTACHMENTS);
    }

    async function contacts(request: Record<string, unknown>): Promise<Reply> {
        const { query, limit = MAX_CONTACTS } = request;
        if (typeof query !== "string" || query.length > MAX_QUERY_CHARS || query.replace(CONTROL_OR_FORMAT, "") !== query || !Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_CONTACTS) return BAD_REQUEST;
        // Thunderbird matches each word on its own, so one short word among long ones would still list a large part of the book. Every word must be long enough.
        const words = query.split(/\s+/).filter((word) => word !== "");
        if (words.length === 0 || words.some((word) => Array.from(word).length < MIN_QUERY_WORD_CHARS)) return QUERY_TOO_SHORT;
        if (words.length > MAX_QUERY_WORDS) return BAD_REQUEST;
        if (!(await deps.address_books_granted())) return NO_CONTACTS_PERMISSION;
        let found: ReadContact[];
        try {
            // The four flags default to true in Thunderbird's schema, so each is spelled out to keep the choice in view. `includeRemote: false` leaves out LDAP books, which a search would send the typed name to. A CardDAV book reports `remote: false` (it is a synced copy in a local database), so it is still searched: the API gives no way to tell it from a local book.
            found = await api.contacts.quickSearch({ searchString: words.join(" "), includeLocal: true, includeRemote: false, includeReadOnly: true, includeReadWrite: true });
        } catch {
            return CONTACTS_FAILED;
        }
        const rows = found
            .filter((node) => node.type === "contact" && node.remote !== true)
            .map((node) => ({ name: contact_name(node), emails: contact_emails(node) }))
            .filter((row) => row.emails.length > 0);
        // Only name and bare addresses are copied. The rest of the node is never read, so it cannot leak by a later field.
        return fit_rows(rows.slice(0, limit as number), (kept, truncated) => ({ ok: true, contacts: kept, untrusted: true, truncated }), rows.length > (limit as number));
    }

    const attachment = async (request: Record<string, unknown>): Promise<Reply> => (is_attachment_request(request) ? deps.attachment_file.read(request) : BAD_REQUEST);

    const READERS: Record<ReadVerb, (request: Record<string, unknown>) => Promise<Reply>> = { folders, messages, message, linked_document: async (request) => (is_linked_document_request(request) ? linked_document(request) : BAD_REQUEST), attachments, attachment, contacts, compose: () => deps.compose() };

    /** Why the settings refuse the verb now, or undefined. Read from storage each time, so a setting turned off a moment ago already refuses. */
    async function settings_refusal(verb: ReadVerb): Promise<Reply | undefined> {
        return share_refusal(verb, await deps.read_settings());
    }

    /** Answers one read frame. */
    async function read(verb: ReadVerb, request: Record<string, unknown>): Promise<Reply> {
        if (verb === "attachment" && !is_attachment_request(request)) return BAD_REQUEST;
        const refusal = await settings_refusal(verb);
        if (refusal) return refusal;
        const reply = await READERS[verb](request);
        // A file or a scan takes seconds, long enough for the owner to turn the setting off, and then nothing leaves.
        return (verb === "attachment" || verb === "linked_document" ? await settings_refusal(verb) : undefined) ?? reply;
    }

    return { read };
}
