// The `compose` read frame: what the owner has typed so far in the open compose window, for a program that co-edits the draft. The own text is the owner's. The quote, the signature and a forwarded message are mail a third party wrote, and the recipients and subject of a reply carry what the sender chose, so `untrusted_fields` lists the fields the caller must treat as sender text. The settings gate lives in `reads.ts`.

import { refused_as } from "../../shared/swallow.ts";
import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import { split_plain_text, rest_of } from "../compose_plain_split.ts";
import { user_part } from "../compose_markdown.ts";
import { COMPOSE_TARGET_REFUSALS } from "./compose_target.ts";
import type { ComposeTarget } from "./compose_target.ts";
import { DRAFT_BUSY } from "./run.ts";
import { MAX_BODY_BYTES, clean_body, clean_line, cut_to_bytes, is_encrypted } from "./reads.ts";

const MAX_RECIPIENTS = 100;
const UNTRUSTED_FIELDS = ["to", "cc", "subject", "quoted_text"];

export const COMPOSE_READ_REFUSALS = {
    ...COMPOSE_TARGET_REFUSALS,
    busy: DRAFT_BUSY,
    both_sides: "text on both sides of the quote",
    unreadable: "the compose window could not be read",
    encrypted: "the message being answered is encrypted, so its text never leaves Thunderbird",
} as const;

export interface ComposeDetails {
    identityId?: string;
    to?: unknown[];
    cc?: unknown[];
    subject?: string;
    isPlainText?: boolean;
    body?: string;
    plainTextBody?: string;
    /** The message a reply or forward answers. */
    relatedMessageId?: number;
}

export interface ComposeReadApi {
    compose: { getComposeDetails(tab_id: number): Promise<ComposeDetails> };
    messages: { getFull(id: number, options: { decrypt: false }): Promise<Parameters<typeof is_encrypted>[0]> };
    identities: { get(identity_id: string): Promise<{ email?: string; signature?: string; signatureIsPlainText?: boolean } | null | undefined> };
    tabs: { query(query: { windowId: number }): Promise<{ id?: number }[]> };
    messengerUtilities: { convertToPlainText(html: string): Promise<string> };
}

export interface ComposeReadDeps {
    api: ComposeReadApi;
    target(): Promise<ComposeTarget>;
    /** True while a `draft` frame is queued or running, when its own compose window may hold the focus. */
    draft_in_progress(): boolean;
    parse_html(html: string): Document;
}

/** What `snapshot` read of one compose window. `own_raw` and `rest_raw` are as the converter gave them, before cleaning and the byte cap. */
export interface Snapshot {
    ok: true;
    window_id: number;
    tab_id: number;
    details: ComposeDetails;
    own_raw: string;
    rest_raw: string;
    revision: string;
    /** The identity of the window, with the plain-text signature the plain split needs. Empty when unknown or not plain text. */
    identity: { email: string; signature: string };
}

export type ComposeReply = { ok: true; compose: Record<string, unknown> } | { ok: false; message: string };

const deny = (message: string) => ({ ok: false as const, message });

// A recipient of a mailing list or a contact id is an object, not an address, and has no text to show.
const addresses_of = (entries: unknown[] | undefined): string[] => (entries ?? []).filter((entry): entry is string => typeof entry === "string").slice(0, MAX_RECIPIENTS).map(clean_line);

/** A hash of everything a later replace must still find unchanged: the window and tab it was read from (so a focus move to a window with identical text is a change), the recipients, the subject, the format and the body as Thunderbird holds it. */
export async function revision_of_details(details: ComposeDetails, window_id: number, tab_id: number): Promise<string> {
    const is_html = details.isPlainText === false;
    const parts = [window_id, tab_id, details.to, details.cc, details.subject, is_html, is_html ? details.body : details.plainTextBody];
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
    return Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function create_compose_read(deps: ComposeReadDeps) {
    const { api } = deps;

    async function split_html(body: string): Promise<{ own_html: string; rest_html: string } | undefined> {
        const document = deps.parse_html(body);
        let own_nodes: ChildNode[];
        try {
            own_nodes = user_part(document.body).nodes;
        } catch (error) {
            if (error instanceof RuntimeRefusal) return undefined;
            throw error;
        }
        const own = new Set<Node>(own_nodes);
        // Through a holder element, so text is escaped again and `&lt;` stays text for the converter.
        const html_of = (nodes: Node[]): string => {
            const holder = document.createElement("div");
            holder.append(...nodes.filter((node) => node.nodeType === 1 || node.nodeType === 3).map((node) => node.cloneNode(true)));
            return holder.innerHTML;
        };
        return { own_html: html_of(own_nodes), rest_html: html_of(Array.from(document.body.childNodes).filter((node) => !own.has(node))) };
    }

    async function to_text(html: string): Promise<string> {
        return html.trim() === "" ? "" : api.messengerUtilities.convertToPlainText(html);
    }

    /** The window the target picks, read once: its details, the own text and the rest as text, and the revision. A refusal is the fixed text of the read. */
    async function snapshot(): Promise<Snapshot | { ok: false; message: string }> {
        if (deps.draft_in_progress()) return deny(COMPOSE_READ_REFUSALS.busy);
        const target = await deps.target();
        if (!target.ok) return deny(target.message);
        // A draft may have started while the target was looked up.
        if (deps.draft_in_progress()) return deny(COMPOSE_READ_REFUSALS.busy);
        try {
            const tab_id = (await api.tabs.query({ windowId: target.window_id }))[0]?.id;
            if (tab_id === undefined) return deny(COMPOSE_READ_REFUSALS.unreadable);
            const details = await api.compose.getComposeDetails(tab_id);
            // The quote of an answer to an encrypted message is decrypted text, and an encrypted body never leaves. The check is the one the other body reads make.
            if (details.relatedMessageId !== undefined && is_encrypted(await api.messages.getFull(details.relatedMessageId, { decrypt: false }))) return deny(COMPOSE_READ_REFUSALS.encrypted);
            let own_raw: string;
            let rest_raw: string;
            // Before the reads that matter: the plain split needs the signature, and the write's final re-read must have no await of this kind.
            const found = details.identityId === undefined ? undefined : await refused_as(api.identities.get(details.identityId), undefined);
            const identity = { email: found?.email ?? "", signature: found?.signatureIsPlainText === false ? "" : (found?.signature ?? "") };
            if (details.isPlainText === false) {
                const split = await split_html(details.body ?? "");
                if (split === undefined) return deny(COMPOSE_READ_REFUSALS.both_sides);
                [own_raw, rest_raw] = await Promise.all([to_text(split.own_html), to_text(split.rest_html)]);
            } else {
                const split = split_plain_text(details.plainTextBody ?? "", identity.signature);
                if (split === undefined) return deny(COMPOSE_READ_REFUSALS.both_sides);
                [own_raw, rest_raw] = [split.own, rest_of(split)];
            }
            return { ok: true, window_id: target.window_id, tab_id, details, own_raw, rest_raw, identity, revision: await revision_of_details(details, target.window_id, tab_id) };
        } catch {
            return deny(COMPOSE_READ_REFUSALS.unreadable);
        }
    }

    async function read(): Promise<ComposeReply> {
        const shot = await snapshot();
        if (!shot.ok) return shot;
        const { details } = shot;
        const is_html = details.isPlainText === false;
        const own = cut_to_bytes(clean_body(shot.own_raw).trim(), MAX_BODY_BYTES);
        const rest = cut_to_bytes(clean_body(shot.rest_raw).trim(), MAX_BODY_BYTES);
        return {
            ok: true,
            compose: {
                identity: clean_line(shot.identity.email),
                to: addresses_of(details.to),
                cc: addresses_of(details.cc),
                subject: clean_line(details.subject),
                format: is_html ? "html" : "plain",
                own_text: own.text,
                quoted_text: rest.text,
                untrusted_fields: UNTRUSTED_FIELDS,
                truncated: own.cut || rest.cut,
                revision: shot.revision,
            },
        };
    }

    /** The revision of the window the target picks now, with nothing else between the read of its details and the answer: no encryption check and no conversion. The write calls it just before it sets. */
    async function current(): Promise<{ ok: true; window_id: number; tab_id: number; revision: string } | { ok: false; message: string }> {
        if (deps.draft_in_progress()) return deny(COMPOSE_READ_REFUSALS.busy);
        const target = await deps.target();
        if (!target.ok) return deny(target.message);
        if (deps.draft_in_progress()) return deny(COMPOSE_READ_REFUSALS.busy);
        try {
            const tab_id = (await api.tabs.query({ windowId: target.window_id }))[0]?.id;
            if (tab_id === undefined) return deny(COMPOSE_READ_REFUSALS.unreadable);
            return { ok: true, window_id: target.window_id, tab_id, revision: await revision_of_details(await api.compose.getComposeDetails(tab_id), target.window_id, tab_id) };
        } catch {
            return deny(COMPOSE_READ_REFUSALS.unreadable);
        }
    }

    return { read, snapshot, current };
}
