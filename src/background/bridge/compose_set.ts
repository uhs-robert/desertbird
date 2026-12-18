// The `compose_set` write frame: a program replaces the owner's own text in the open compose window, and optionally To, Cc and the subject, while the window still holds what a `compose` read returned. The quote, the signature and a forwarded message stay as Thunderbird wrote them. It never saves and never sends, and it asks nobody: the revision check is the guard against overwriting text typed since the read. Every refusal is a fixed text that never echoes the request.

import { keep_chain } from "../../shared/swallow.ts";
import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import { split_plain_text } from "../compose_plain_split.ts";
import { blank_paragraph, text_nodes } from "../compose_insert.ts";
import { user_part } from "../compose_markdown.ts";
import type { MarkdownNodes } from "../compose_markdown.ts";
import { COMPOSE_READ_REFUSALS, revision_of_details } from "./compose_read.ts";
import type { ComposeDetails, Snapshot } from "./compose_read.ts";
import { DRAFT_REFUSALS, check_message_fields } from "./drafts.ts";
import type { DraftSettings } from "./drafts.ts";
import { MAX_BODY_BYTES, clean_body, cut_to_bytes } from "./reads.ts";

export interface ComposeSetApi {
    compose: {
        getComposeDetails(tab_id: number): Promise<ComposeDetails>;
        setComposeDetails(tab_id: number, details: { body: string } | { plainTextBody: string } | { to?: string[]; cc?: string[]; subject?: string; body?: string; plainTextBody?: string }): Promise<unknown>;
    };
}

export interface ComposeSetDeps {
    api: ComposeSetApi;
    read_settings(): Promise<DraftSettings>;
    /** The read of `compose_read.ts`, so the target, the busy check and the split are the read's own. */
    snapshot(): Promise<Snapshot | { ok: false; message: string }>;
    /** The lean re-read just before the set: the revision and ids of the window now, with no conversion in between. */
    current(): Promise<{ ok: true; window_id: number; tab_id: number; revision: string } | { ok: false; message: string }>;
    markdown: MarkdownNodes;
    parse_html(html: string): Document;
}

type SetReply = { ok: true; revision: string; previous_own_text: string } | { ok: false; message: string };

const deny = (message: string) => ({ ok: false as const, message });

export const COMPOSE_SET_REFUSALS = {
    changed: "the draft changed since it was read",
    read_cut: "the own text is over 64 KiB, so it was read cut off and is not replaced",
    not_set: "the text could not be set",
    not_read_back: "the text was set, but the window could not be read again",
} as const;

const SET_FIELDS = new Set(["verb", "request_id", "revision", "body", "to", "cc", "subject", "format"]);
const REVISION = /^[0-9a-f]{32}$/;

interface CheckedSet {
    revision: string;
    body: string;
    to?: string[];
    cc?: string[];
    subject?: string;
    markdown: boolean;
}

/** The checks that need no API call. The recipient, subject and body rules are the draft frame's own. */
function check_fields(request: Record<string, unknown>): CheckedSet | { ok: false; message: string } {
    if (Object.keys(request).some((field) => !SET_FIELDS.has(field))) return DRAFT_REFUSALS.bad_request;
    const { revision, body, to, cc, subject, format } = request;
    if (typeof revision !== "string" || !REVISION.test(revision)) return DRAFT_REFUSALS.bad_request;
    if (format !== undefined && format !== "markdown") return DRAFT_REFUSALS.bad_request;
    const message = check_message_fields({ to, cc, subject, body }, { to_min: 0, optional: true });
    if ("ok" in message) return message;
    return { revision, ...message, markdown: format === "markdown" };
}

/** Whether a read would have cut `own_raw`. */
const is_cut = (own_raw: string): boolean => cut_to_bytes(clean_body(own_raw).trim(), MAX_BODY_BYTES).cut;

export function create_compose_set(deps: ComposeSetDeps) {
    const { api } = deps;
    // One replace at a time, so two frames never compare against the same read.
    let queue: Promise<unknown> = Promise.resolve();

    /** The body or plain body that holds `checked.body` in place of the own text. Throws a RuntimeRefusal when the window has text on both sides of the quote. */
    function replaced_body(shot: Snapshot, checked: CheckedSet): { body: string } | { plainTextBody: string } {
        const was_empty = shot.own_raw.trim() === "";
        if (shot.details.isPlainText !== false) {
            const split = split_plain_text(shot.details.plainTextBody ?? "", shot.identity.signature);
            if (split === undefined) throw new RuntimeRefusal(COMPOSE_READ_REFUSALS.both_sides);
            if (!was_empty) return { plainTextBody: split.before + checked.body + split.after };
            // The cursor line: a blank line between the new text and what follows, and between the quote above and the text.
            const gap_above = split.before === "" || split.before.endsWith("\n\n") ? "" : "\n";
            const rest = split.after.replace(/^\n+/, "");
            return { plainTextBody: `${split.before}${gap_above}${checked.body}${rest === "" ? "" : `\n\n${rest}`}` };
        }
        const document = deps.parse_html(shot.details.body ?? "");
        const part = user_part(document.body);
        const options = { link_urls: true, ...(checked.markdown && { markdown_nodes: (target: Document) => deps.markdown.nodes_of(checked.body, target) }) };
        const nodes = text_nodes(document, checked.body, options);
        if (was_empty) nodes.push(blank_paragraph(document));
        if (part.insert_before === null) document.body.append(...nodes);
        else for (const node of nodes) document.body.insertBefore(node, part.insert_before);
        for (const node of part.nodes) node.remove();
        return { body: document.documentElement.outerHTML };
    }

    async function replace(request: Record<string, unknown>): Promise<SetReply> {
        const settings = await deps.read_settings();
        if (!settings.bridge || !settings.bridge_allow_drafts) return DRAFT_REFUSALS.off;
        const checked = check_fields(request);
        if ("ok" in checked) return checked;
        const shot = await deps.snapshot();
        if (!shot.ok) return shot;
        if (shot.revision !== checked.revision) return deny(COMPOSE_SET_REFUSALS.changed);
        if (is_cut(shot.own_raw)) return deny(COMPOSE_SET_REFUSALS.read_cut);
        let next: { body: string } | { plainTextBody: string };
        try {
            next = replaced_body(shot, checked);
        } catch {
            // A split that the read just made cannot fail here, so what is left is the Markdown libraries or the parse.
            return deny(COMPOSE_SET_REFUSALS.not_set);
        }
        // The re-read just before the set: the owner may have typed, a draft may have started, or the focus may have moved to another compose window since the first read.
        const again = await deps.current();
        if (!again.ok) return again;
        if (again.revision !== checked.revision || again.window_id !== shot.window_id || again.tab_id !== shot.tab_id) return deny(COMPOSE_SET_REFUSALS.changed);
        try {
            await api.compose.setComposeDetails(shot.tab_id, { ...next, ...(checked.to && { to: checked.to }), ...(checked.cc && { cc: checked.cc }), ...(checked.subject !== undefined && { subject: checked.subject }) });
        } catch {
            return deny(COMPOSE_SET_REFUSALS.not_set);
        }
        // Setting a body and reading it back is not the identity, so the new revision comes from the window and not from what was sent.
        try {
            return { ok: true, revision: await revision_of_details(await api.compose.getComposeDetails(shot.tab_id), shot.window_id, shot.tab_id), previous_own_text: clean_body(shot.own_raw).trim() };
        } catch {
            return deny(COMPOSE_SET_REFUSALS.not_read_back);
        }
    }

    /** Answers one `compose_set` frame. The settings are read from storage now. */
    function compose_set(request: Record<string, unknown>): Promise<SetReply> {
        const answer = queue.then(() => replace(request));
        queue = keep_chain(answer);
        return answer;
    }

    return { compose_set };
}
