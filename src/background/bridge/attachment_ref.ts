// The `ref` of a listed attachment: a fingerprint of the message and the part a caller saw. Thunderbird numbers messages from 1 again at each start, so a kept id can name another message, and the ref tells the two apart.

import type { SessionStore } from "../handlers/tabs.ts";

export const REF_SECRET_KEY = "bridge_attachment_ref_secret";
const REF_BYTES = 16;
const REF = /^[0-9a-f]{32}$/;

export const is_attachment_ref = (value: unknown): value is string => typeof value === "string" && REF.test(value);

export interface RefHeader {
    id: number;
    headerMessageId?: string;
    author?: string;
    date?: Date | string;
    subject?: string;
}

export interface RefAttachment {
    partName: string;
    name?: string;
    size?: number;
    contentType?: string;
}

const hex_of = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Session storage ends with the application, and the secret with it, so a ref from an earlier run never matches. Without session storage the secret lives as long as the background page. */
export function create_attachment_refs(session: SessionStore | undefined) {
    let secret: Promise<string> | undefined;

    async function stored_or_new_secret(): Promise<string> {
        const stored = (await session?.get(REF_SECRET_KEY))?.[REF_SECRET_KEY];
        if (typeof stored === "string" && stored !== "") return stored;
        const created = hex_of(globalThis.crypto.getRandomValues(new Uint8Array(32)));
        await session?.set({ [REF_SECRET_KEY]: created });
        return created;
    }

    // Every caller shares one promise, so two first uses at once never store two secrets. A failed read is forgotten, so the next use tries again.
    const shared_secret = (): Promise<string> =>
        (secret ??= stored_or_new_secret().catch((error: unknown) => {
            secret = undefined;
            throw error;
        }));

    return {
        /** Takes the raw fields, before any cleaning. JSON quotes each one, so no two sets of fields give the same text. */
        async ref_of(header: RefHeader, attachment: RefAttachment): Promise<string> {
            const fields = [await shared_secret(), header.id, header.headerMessageId, header.author, header.date, header.subject, attachment.partName, attachment.name, attachment.size, attachment.contentType];
            const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(fields)));
            return hex_of(new Uint8Array(digest, 0, REF_BYTES));
        },
    };
}

export type AttachmentRefs = ReturnType<typeof create_attachment_refs>;
