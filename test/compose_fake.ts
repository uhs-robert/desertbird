// A compose window that keeps its details, so a later read sees what an earlier set or a typed change left. `type_in` stands for the owner typing between two reads.

import { JSDOM } from "jsdom";

const dom = new JSDOM("").window;

export interface FakeComposeDetails {
    relatedMessageId?: number;
    identityId: string;
    to: unknown[];
    cc: unknown[];
    subject: string;
    isPlainText: boolean;
    body: string;
    plainTextBody: string;
}

export function fake_compose_windows(windows: Record<number, { tab_id: number; details: FakeComposeDetails }>, messages: Record<number, object> = {}, hooks: { before_get?: (count: number) => void; fail_set?: boolean; before_set?: () => void; signature?: string } = {}) {
    const calls: string[] = [];
    const sets: object[] = [];
    let gets = 0;
    const by_tab = new Map(Object.values(windows).map((entry) => [entry.tab_id, entry.details]));
    const api = {
        compose: {
            getComposeDetails: async (tab_id: number) => {
                calls.push(`get ${tab_id}`);
                hooks.before_get?.(++gets);
                const details = by_tab.get(tab_id);
                if (details === undefined) throw new Error("no such tab");
                return structuredClone(details);
            },
            // Like Thunderbird, a plain window ignores `body` and an HTML window ignores `plainTextBody`.
            setComposeDetails: async (tab_id: number, change: Partial<FakeComposeDetails>) => {
                calls.push(`set ${tab_id}`);
                hooks.before_set?.();
                if (hooks.fail_set) throw new Error("window closed");
                sets.push(change);
                const details = by_tab.get(tab_id)!;
                const { body, plainTextBody, ...rest } = change;
                Object.assign(details, rest);
                if (details.isPlainText && plainTextBody !== undefined) details.plainTextBody = plainTextBody;
                if (!details.isPlainText && body !== undefined) details.body = body;
            },
        },
        messages: { getFull: async (id: number) => (calls.push(`getFull ${id}`), messages[id] ?? { contentType: "message/rfc822", parts: [{ contentType: "text/plain", body: "x" }] }) },
        identities: { get: async (id: string) => (calls.push(`identity ${id}`), id === "id1" ? { email: "me@work.example", ...(hooks.signature !== undefined && { signature: hooks.signature, signatureIsPlainText: true }) } : undefined) },
        tabs: { query: async ({ windowId }: { windowId: number }) => (calls.push(`tabs ${windowId}`), windows[windowId] === undefined ? [] : [{ id: windows[windowId].tab_id }]) },
        // Like the real converter it parses the HTML, so an entity comes back as its character and an unescaped tag is lost.
        messengerUtilities: {
            convertToPlainText: async (html: string) => {
                const document = new dom.DOMParser().parseFromString(html, "text/html");
                document.querySelectorAll("script, style").forEach((node) => node.remove());
                document.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
                document.querySelectorAll("p, div, pre").forEach((node) => node.append("\n"));
                return document.body.textContent ?? "";
            },
        },
    };
    return { api, calls, sets, type_in: (window_id: number, change: Partial<FakeComposeDetails>) => Object.assign(windows[window_id]!.details, change) };
}

export const plain_details = (plain_text_body: string, extra: Partial<FakeComposeDetails> = {}): FakeComposeDetails => ({ identityId: "id1", to: ["ann@x.invalid"], cc: [], subject: "Re: hi", isPlainText: true, body: "", plainTextBody: plain_text_body, ...extra });
export const html_details = (body: string, extra: Partial<FakeComposeDetails> = {}): FakeComposeDetails => ({ identityId: "id1", to: ["ann@x.invalid"], cc: [], subject: "Re: hi", isPlainText: false, body, plainTextBody: "", ...extra });
