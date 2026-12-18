// The `compose` read frame: what the owner has typed so far in the open compose window, for a program that co-edits the draft. The recipients, subject and own text are the owner's. The quote and the signature are mail a third party wrote, so `quoted_text` goes out flagged `quoted_untrusted`. The settings gate lives in `reads.ts`.

import { refused_as } from "../../shared/swallow.ts";
import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import { split_plain_text, rest_of } from "../compose_plain_split.ts";
import { user_part } from "../compose_markdown.ts";
import { COMPOSE_TARGET_REFUSALS } from "./compose_target.ts";
import type { ComposeTarget } from "./compose_target.ts";
import { DRAFT_BUSY } from "./run.ts";
import { MAX_BODY_BYTES, clean_body, clean_line, cut_to_bytes } from "./reads.ts";

const MAX_RECIPIENTS = 100;

export const COMPOSE_READ_REFUSALS = {
    ...COMPOSE_TARGET_REFUSALS,
    busy: DRAFT_BUSY,
    both_sides: "text on both sides of the quote",
    unreadable: "the compose window could not be read",
} as const;

interface ComposeDetails {
    identityId?: string;
    to?: unknown[];
    cc?: unknown[];
    subject?: string;
    isPlainText?: boolean;
    body?: string;
    plainTextBody?: string;
}

export interface ComposeReadApi {
    compose: { getComposeDetails(tab_id: number): Promise<ComposeDetails> };
    identities: { get(identity_id: string): Promise<{ email?: string } | null | undefined> };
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

export type ComposeReply = { ok: true; compose: Record<string, unknown> } | { ok: false; message: string };

const refuse = (message: string): ComposeReply => ({ ok: false, message });

// A recipient of a mailing list or a contact id is an object, not an address, and has no text to show.
const addresses_of = (entries: unknown[] | undefined): string[] => (entries ?? []).filter((entry): entry is string => typeof entry === "string").slice(0, MAX_RECIPIENTS).map(clean_line);

/** A hash of everything a later replace must still find unchanged: the recipients, the subject, the format and the body as Thunderbird holds it. */
async function revision_of(parts: unknown[]): Promise<string> {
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
        const html_of = (nodes: Node[]): string => nodes.map((node) => (node.nodeType === 1 ? (node as Element).outerHTML : (node.textContent ?? ""))).join("");
        return { own_html: html_of(own_nodes), rest_html: html_of(Array.from(document.body.childNodes).filter((node) => !own.has(node))) };
    }

    async function to_text(html: string): Promise<string> {
        return html.trim() === "" ? "" : api.messengerUtilities.convertToPlainText(html);
    }

    async function read(): Promise<ComposeReply> {
        if (deps.draft_in_progress()) return refuse(COMPOSE_READ_REFUSALS.busy);
        const target = await deps.target();
        if (!target.ok) return refuse(target.message);
        // A draft may have started while the target was looked up.
        if (deps.draft_in_progress()) return refuse(COMPOSE_READ_REFUSALS.busy);
        let details: ComposeDetails;
        let own_raw: string;
        let rest_raw: string;
        try {
            const tab_id = (await api.tabs.query({ windowId: target.window_id }))[0]?.id;
            if (tab_id === undefined) return refuse(COMPOSE_READ_REFUSALS.unreadable);
            details = await api.compose.getComposeDetails(tab_id);
            if (details.isPlainText === false) {
                const split = await split_html(details.body ?? "");
                if (split === undefined) return refuse(COMPOSE_READ_REFUSALS.both_sides);
                [own_raw, rest_raw] = await Promise.all([to_text(split.own_html), to_text(split.rest_html)]);
            } else {
                const split = split_plain_text(details.plainTextBody ?? "");
                if (split === undefined) return refuse(COMPOSE_READ_REFUSALS.both_sides);
                [own_raw, rest_raw] = [split.own, rest_of(split)];
            }
        } catch {
            return refuse(COMPOSE_READ_REFUSALS.unreadable);
        }
        const is_html = details.isPlainText === false;
        const identity = details.identityId === undefined ? undefined : await refused_as(api.identities.get(details.identityId), undefined);
        const own = cut_to_bytes(clean_body(own_raw).trim(), MAX_BODY_BYTES);
        const rest = cut_to_bytes(clean_body(rest_raw).trim(), MAX_BODY_BYTES);
        const revision = await revision_of([details.to, details.cc, details.subject, is_html, is_html ? details.body : details.plainTextBody]);
        return {
            ok: true,
            compose: {
                identity: clean_line(identity?.email),
                to: addresses_of(details.to),
                cc: addresses_of(details.cc),
                subject: clean_line(details.subject),
                format: is_html ? "html" : "plain",
                own_text: own.text,
                quoted_text: rest.text,
                quoted_untrusted: true,
                truncated: own.cut || rest.cut,
                revision,
            },
        };
    }

    return { read };
}
