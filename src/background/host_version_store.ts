// The version the native host last sent, and the one notice for each newer host this add-on wants. Nothing asks the host for its version: it is read from the replies that come anyway. The Settings page reads the same record.

import { HOST_TARGET_VERSION, is_host_outdated, readable_host_version } from "../shared/host_version.ts";
import { keep_chain } from "../shared/swallow.ts";
import { create_record_store } from "./record_store.ts";
import type { RecordStorageApi, RecordStore } from "./record_store.ts";

export const HOST_VERSION_STORAGE_KEY = "desertbird_host_version";

/** Bumped when the stored record changes shape. Add a step to `migrate_host_version_record` in the same change. */
export const HOST_VERSION_RECORD_VERSION = 1;

export interface HostVersionRecord {
    record_version: number;
    /** Absent until a host has replied. Null when its reply held no readable version. */
    seen_version?: string | null;
    /** The wanted version of the last notice. */
    notified_target?: string;
}

export function migrate_host_version_record(stored: unknown): HostVersionRecord | undefined {
    const record = stored as Partial<Record<keyof HostVersionRecord, unknown>> | null | undefined;
    if (record?.record_version !== HOST_VERSION_RECORD_VERSION) return undefined;
    const { seen_version, notified_target } = record;
    return {
        record_version: HOST_VERSION_RECORD_VERSION,
        ...(seen_version !== undefined && { seen_version: readable_host_version(seen_version) }),
        ...(typeof notified_target === "string" && { notified_target }),
    };
}

export const create_host_version_store = (api: RecordStorageApi): RecordStore<HostVersionRecord> =>
    create_record_store<HostVersionRecord>(api, { key: HOST_VERSION_STORAGE_KEY, empty: () => ({ record_version: HOST_VERSION_RECORD_VERSION }), migrate: migrate_host_version_record });

export interface HostVersionWatchDeps {
    store: RecordStore<HostVersionRecord>;
    /** Shows the notice. It rejects when the notice did not go out. */
    say(text: string): Promise<void>;
}

export const HOST_OUTDATED_NOTICE = "Your native host is outdated. DesertBird's Settings page has the command that updates it.";

export function create_host_version_watch(deps: HostVersionWatchDeps) {
    // One reply at a time, so a bridge and an editor reply that arrive together give one notice.
    let turn: Promise<unknown> = Promise.resolve();

    async function record(version: string | null): Promise<void> {
        const stored = await deps.store.read();
        if (stored.seen_version !== version) await deps.store.update((value) => ({ value: { ...value, seen_version: version }, result: undefined }));
        if (!is_host_outdated(version) || stored.notified_target === HOST_TARGET_VERSION) return;
        // Stored before the notice shows, so a storage that refuses writes gives no notice on every reply.
        await deps.store.update((value) => ({ value: { ...value, notified_target: HOST_TARGET_VERSION }, result: undefined }));
        try {
            await deps.say(HOST_OUTDATED_NOTICE);
        } catch (error) {
            await deps.store.update(({ notified_target: _unsent, ...value }) => ({ value, result: undefined }));
            throw error;
        }
    }

    return {
        /** Takes the `release_version` of a host reply. It returns at once and never throws, so it cannot hold up or break the reply's own work. */
        heard(release_version: unknown): void {
            turn = keep_chain(
                turn.then(() => record(readable_host_version(release_version))).catch((error: unknown) => console.warn("desertbird: the native host version or its notice failed", error)),
            );
        },
    };
}
