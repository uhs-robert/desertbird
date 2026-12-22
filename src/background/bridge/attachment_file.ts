// The `attachment` read frame: the content of one listed attachment, as base64. The settings gate lives in `reads.ts`.

import type { Timers } from "../hud/toasts.ts";
import { is_attachment_ref } from "./attachment_ref.ts";
import type { AttachmentRefs, RefAttachment, RefHeader } from "./attachment_ref.ts";
import { ENCRYPTED, NO_SUCH_MESSAGE, clean_line, clean_name, is_encrypted, is_message_id, refuse } from "./reads.ts";
import type { FullPart, Reply } from "./reads.ts";

const MIB = 1024 * 1024;
/** The largest file that leaves, in decoded bytes. */
export const MAX_ATTACHMENT_FILE_BYTES = 25 * MIB;
// Shorter than the host's wait of 40 s, so the caller hears why.
export const READ_DEADLINE_MS = 35_000;
const MAX_PART_CHARS = 512;

export const ATTACHMENT_REFUSALS = {
    headers_only: "only the headers of the message are downloaded, so its attachments cannot be read",
    no_such_part: "no such attachment",
    deleted: "the attachment was deleted from the message",
    detached: "the attachment was detached, so its file is not in the message",
    linked: "the attachment is a link, so its file is not in the message",
    not_a_file: "the attachment has no file in the message",
    attached_message: "the attachment is a whole message, which cannot be saved",
    changed: "the message or attachment changed since it was listed, list the attachments again",
    too_large: `the attachment is larger than ${MAX_ATTACHMENT_FILE_BYTES / MIB} MiB`,
    unreadable: "the attachment could not be read",
    busy: "another attachment is being read, try again in a moment",
    timed_out: "the attachment could not be read in time",
} as const;

type FileAttachment = RefAttachment & { type?: string; headers?: Record<string, string[]> };

/** Why the message holds only a placeholder for the attachment, or undefined when it holds the file. */
function missing_file({ type, contentType, headers = {} }: FileAttachment): string | undefined {
    // Thunderbird writes `AttachmentDeleted; date="..."`, but its API compares the whole header with `AttachmentDeleted`, so a removed attachment reports the type `normal`.
    const altered = headers["x-mozilla-altered"]?.[0]?.trim().toLowerCase();
    if (type === "deleted" || altered?.startsWith("attachmentdeleted") || contentType?.toLowerCase() === "text/x-moz-deleted") return ATTACHMENT_REFUSALS.deleted;
    if (type === "detached" || altered !== undefined) return ATTACHMENT_REFUSALS.detached;
    if (type === "linked" || type === "cloudFile" || "x-mozilla-external-attachment-url" in headers || "x-mozilla-cloud-part" in headers) return ATTACHMENT_REFUSALS.linked;
    return type === "normal" ? undefined : ATTACHMENT_REFUSALS.not_a_file;
}

export interface AttachmentFileApi {
    messages: {
        get(id: number): Promise<RefHeader & { headersOnly?: boolean }>;
        getFull(id: number, options: { decrypt: boolean }): Promise<FullPart>;
        listAttachments(id: number): Promise<FileAttachment[]>;
        getAttachmentFile(id: number, part_name: string): Promise<Blob>;
    };
}

export interface AttachmentFileDeps {
    api: AttachmentFileApi;
    refs: AttachmentRefs;
    timers: Timers;
}

interface AttachmentRequest {
    id: number;
    part: string;
    ref: string;
}

export function is_attachment_request(request: Record<string, unknown>): request is Record<string, unknown> & AttachmentRequest {
    const { id, part, ref } = request;
    return is_message_id(id) && typeof part === "string" && part.length > 0 && part.length <= MAX_PART_CHARS && is_attachment_ref(ref);
}

// A multiple of 3, so the base64 of each slice joins with no padding inside.
const ENCODE_SLICE_BYTES = 768 * 1024;
// `String.fromCharCode` takes one argument per byte, and an engine limits how many a call may have.
const BYTES_PER_CALL = 8 * 1024;

/** Encodes slice by slice and waits between slices, so the background page keeps answering keys during a large file. */
export async function base64_of(file: Blob, signal?: AbortSignal): Promise<string> {
    const encoded: string[] = [];
    for (let start = 0; start < file.size; start += ENCODE_SLICE_BYTES) {
        const bytes = new Uint8Array(await file.slice(start, start + ENCODE_SLICE_BYTES).arrayBuffer());
        signal?.throwIfAborted();
        let binary = "";
        for (let at = 0; at < bytes.length; at += BYTES_PER_CALL) binary += String.fromCharCode(...bytes.subarray(at, at + BYTES_PER_CALL));
        encoded.push(btoa(binary));
    }
    return encoded.join("");
}

/**
 * Whether Thunderbird decrypts any part of the message on the way to a file. `is_encrypted` cannot tell for every message: with `decrypt: false` Thunderbird keeps only the start of an attachment, so a text file with a PGP message further down passes as plain, and `getAttachmentFile` then returns it decrypted.
 * This check cannot stand alone either, because it decrypts, which an openly encrypted message must never reach. Only the status is read. The decrypted text is dropped.
 */
export async function decrypts_to_plain_text(api: { messages: Pick<AttachmentFileApi["messages"], "getFull"> }, id: number): Promise<boolean> {
    return (await api.messages.getFull(id, { decrypt: true })).decryptionStatus !== "none";
}

export function create_attachment_file(deps: AttachmentFileDeps) {
    const { api, refs, timers } = deps;
    let reading = false;

    /** The attachment the request names, or why its content must not leave. */
    async function find_listed({ id, part, ref }: AttachmentRequest, signal: AbortSignal): Promise<{ attachment: FileAttachment } | { refusal: Reply }> {
        let header: Awaited<ReturnType<AttachmentFileApi["messages"]["get"]>>;
        let listed: FileAttachment[];
        try {
            header = await api.messages.get(id);
            signal.throwIfAborted();
            // Thunderbird gives such a message a placeholder body, and no attachment in it can be read.
            if (header.headersOnly) return { refusal: refuse(ATTACHMENT_REFUSALS.headers_only) };
            // Before `listAttachments` and `getAttachmentFile`, which both decrypt.
            if (is_encrypted(await api.messages.getFull(id, { decrypt: false }))) return { refusal: ENCRYPTED };
            signal.throwIfAborted();
            listed = await api.messages.listAttachments(id);
        } catch {
            return { refusal: NO_SUCH_MESSAGE };
        }
        // `getAttachmentFile` returns any part, the text of the message too, which has its own setting. Only a listed part may reach it.
        const attachment = listed.find((each) => each.partName === part);
        if (attachment === undefined) return { refusal: refuse(ATTACHMENT_REFUSALS.no_such_part) };
        const missing = missing_file(attachment);
        if (missing !== undefined) return { refusal: refuse(missing) };
        if (attachment.contentType?.trim().toLowerCase().startsWith("message/")) return { refusal: refuse(ATTACHMENT_REFUSALS.attached_message) };
        if ((await refs.ref_of(header, attachment)) !== ref) return { refusal: refuse(ATTACHMENT_REFUSALS.changed) };
        return { attachment };
    }

    /** After the deadline aborts the signal, the next step ends the read, and nobody sees how. */
    async function read_file(request: AttachmentRequest, signal: AbortSignal): Promise<Reply> {
        const found = await find_listed(request, signal);
        signal.throwIfAborted();
        if ("refusal" in found) return found.refusal;
        const { attachment } = found;
        if ((attachment.size ?? 0) > MAX_ATTACHMENT_FILE_BYTES) return refuse(ATTACHMENT_REFUSALS.too_large);
        let file: Blob;
        try {
            if (await decrypts_to_plain_text(api, request.id)) return ENCRYPTED;
            signal.throwIfAborted();
            file = await api.messages.getAttachmentFile(request.id, request.part);
        } catch {
            return refuse(ATTACHMENT_REFUSALS.unreadable);
        }
        signal.throwIfAborted();
        // The id can come to name another message during the read, so the content counts only when the same attachment is still there.
        if ("refusal" in (await find_listed(request, signal))) return refuse(ATTACHMENT_REFUSALS.changed);
        signal.throwIfAborted();
        // The listed size of a text attachment counts characters, not bytes.
        if (file.size > MAX_ATTACHMENT_FILE_BYTES) return refuse(ATTACHMENT_REFUSALS.too_large);
        return { ok: true, name: clean_name(attachment.name), size: file.size, content_type: clean_line(attachment.contentType), data: await base64_of(file, signal) };
    }

    /**
     * One read at a time, since each holds the whole message and file in memory. A second caller is refused at once and does not wait.
     * The deadline is the exception. It frees the slot so a stalled server cannot block every later read, but no call stops a fetch that Thunderbird has begun, so a new read can run beside that one fetch. The old read ends when the fetch does.
     */
    async function read(request: AttachmentRequest): Promise<Reply> {
        if (reading) return refuse(ATTACHMENT_REFUSALS.busy);
        reading = true;
        let timer: unknown;
        const abandoned = new AbortController();
        const deadline = new Promise<Reply>((resolve) => {
            timer = timers.set(() => {
                resolve(refuse(ATTACHMENT_REFUSALS.timed_out));
                abandoned.abort();
            }, READ_DEADLINE_MS);
        });
        try {
            return await Promise.race([read_file(request, abandoned.signal), deadline]);
        } finally {
            timers.clear(timer);
            reading = false;
        }
    }

    return { read };
}
