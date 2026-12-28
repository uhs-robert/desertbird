// The record of the drafts the bridge has sent or tried to send, so that no draft goes out twice: not after a repeat, and not after a restart in the middle of a send. It lives in `storage.local` and holds ids and times, never a recipient, a subject or text.

import { create_record_store } from "../record_store.ts";
import type { RecordStorageApi } from "../record_store.ts";

export const SEND_LEDGER_KEY = "desertbird_bridge_sends";
export const MAX_LEDGER_ENTRIES = 200;

const STATES = ["sending", "sent", "unknown"] as const;
export type SendState = (typeof STATES)[number];

/** One saved version of a draft. The Message-ID is new on every save, and empty in a draft that has none. */
export interface SentDraft {
    message_id: string;
    revision: string;
}

interface LedgerEntry extends SentDraft {
    state: SendState;
    at_ms: number;
}

function is_entry(value: unknown): value is LedgerEntry {
    const entry = value as Partial<LedgerEntry> | null;
    return typeof entry === "object" && entry !== null && typeof entry.message_id === "string" && typeof entry.revision === "string" && STATES.includes(entry.state!) && typeof entry.at_ms === "number";
}

/** A record of another shape throws, and then nothing is sent: read as empty, it would forget what was sent. */
function read_stored(stored: unknown): LedgerEntry[] | undefined {
    if (stored === undefined) return undefined;
    if (!Array.isArray(stored) || !stored.every(is_entry)) throw new Error("the record of sent drafts cannot be read");
    return stored;
}

const is_same = (entry: LedgerEntry, draft: Partial<SentDraft>): boolean => entry.revision === draft.revision || (entry.message_id !== "" && entry.message_id === draft.message_id);

export function create_send_ledger(api: RecordStorageApi, now_ms: () => number) {
    const store = create_record_store<LedgerEntry[]>(api, { key: SEND_LEDGER_KEY, empty: () => [], migrate: read_stored });
    return {
        /** What is known of a draft with this Message-ID or revision. */
        state_of: async (draft: Partial<SentDraft>): Promise<SendState | undefined> => (await store.read()).find((entry) => is_same(entry, draft))?.state,
        /** Resolves once the state is stored. */
        mark: (draft: SentDraft, state: SendState): Promise<void> => store.update((entries) => ({ value: [{ message_id: draft.message_id, revision: draft.revision, state, at_ms: now_ms() }, ...entries.filter((entry) => !is_same(entry, draft))].slice(0, MAX_LEDGER_ENTRIES), result: undefined })),
        /** For a draft that surely was not sent. */
        forget: (draft: SentDraft): Promise<void> => store.update((entries) => ({ value: entries.filter((entry) => !is_same(entry, draft)), result: undefined })),
    };
}

export type SendLedger = ReturnType<typeof create_send_ledger>;
