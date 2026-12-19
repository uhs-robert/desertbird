// Which windows had the focus last, per window type. `windows.getLastFocused` ignores its `windowTypes` filter in Thunderbird and Betterbird (measured: it returns the top window), so the background records the focus itself. Session storage keeps the record through a restart of the background page, and a window that closed since is skipped when the record is read.

import { ignore_refusal, keep_chain } from "../../shared/swallow.ts";
import type { SessionStore } from "../handlers/tabs.ts";

export const MAIN_WINDOW_TYPE = "normal";
export const MESSAGE_WINDOW_TYPE = "messageDisplay";
export const COMPOSE_WINDOW_TYPE = "messageCompose";
export const FOCUS_RECORD_KEY = "bridge_focus_record";
// `onFocusChanged` reports this when no window of the application has the focus.
const NO_WINDOW = -1;
// A cap per type keeps the stored record small, and a burst of one type cannot push out another.
const KEPT_PER_TYPE = 8;

interface FocusEntry {
    id: number;
    type: string;
}

export interface FocusRecordApi {
    windows: {
        get(window_id: number): Promise<{ id?: number; type?: string }>;
    };
    /** Absent on a build without session storage. Then nothing is recorded. */
    session: SessionStore | undefined;
    /** True while a bridge draft saves through a visible compose window. That window takes the focus and closes again, so the focus must not enter the record. */
    draft_takes_focus(): boolean;
}

const is_entry = (value: unknown): value is FocusEntry => typeof value === "object" && value !== null && typeof (value as FocusEntry).id === "number" && typeof (value as FocusEntry).type === "string";

export function create_focus_record(api: FocusRecordApi) {
    // Each event reads the window type before it writes, so a chain keeps the writes in event order: the last focus wins even when an older `windows.get` answers later.
    let writes: Promise<unknown> = Promise.resolve();
    const queue = (write: () => Promise<void>) => void (writes = keep_chain(writes.then(write)));

    // Most recent first. A stored value of another shape reads as empty.
    const read = async (): Promise<FocusEntry[]> => {
        const stored = (await api.session?.get(FOCUS_RECORD_KEY))?.[FOCUS_RECORD_KEY];
        return Array.isArray(stored) ? stored.filter(is_entry) : [];
    };
    const write = (entries: FocusEntry[]) => api.session?.set({ [FOCUS_RECORD_KEY]: entries });
    const open_type_of = async (id: number): Promise<string | undefined> => (await ignore_refusal(api.windows.get(id)))?.type;

    return {
        /** A focus on a window puts it first. Nothing is recorded for a compose window while a draft shows its own. */
        focus_changed(window_id: number): void {
            if (window_id === NO_WINDOW || api.session === undefined) return;
            // Read when the event arrives: the draft may end before the queued write runs.
            const drafting = api.draft_takes_focus();
            queue(async () => {
                const type = await open_type_of(window_id);
                if (type === undefined || (type === COMPOSE_WINDOW_TYPE && drafting)) return;
                const entries = (await read()).filter((entry) => entry.id !== window_id);
                const same_type = entries.filter((entry) => entry.type === type);
                const dropped = new Set(same_type.slice(KEPT_PER_TYPE - 1));
                await write([{ id: window_id, type }, ...entries.filter((entry) => !dropped.has(entry))]);
            });
        },
        removed(window_id: number): void {
            if (api.session === undefined) return;
            queue(async () => {
                const entries = await read();
                const gone = entries.find((entry) => entry.id === window_id);
                if (gone === undefined) return;
                // The newest compose window closing drops the older compose entries too: a compose command then refuses for several windows, as it always did, and never picks an older one.
                const newest_of_type = gone.type === COMPOSE_WINDOW_TYPE && entries.find((entry) => entry.type === gone.type) === gone;
                await write(entries.filter((entry) => entry.id !== window_id && !(newest_of_type && entry.type === gone.type)));
            });
        },
        /** The newest recorded window of the given types, when it is still open and of that type. An older entry never stands in for a closed newest one, so the caller falls back to its own lookup. */
        async newest(types: readonly string[]): Promise<number | undefined> {
            await writes;
            const entry = (await read()).find((each) => types.includes(each.type));
            return entry !== undefined && (await open_type_of(entry.id)) === entry.type ? entry.id : undefined;
        },
        /** The recorded windows of the given types that are still open and still of that type, the last focused first. A closed window whose removal event was missed is skipped and never throws. */
        async recent(types: readonly string[]): Promise<number[]> {
            await writes;
            const open: number[] = [];
            for (const entry of await read()) {
                if (types.includes(entry.type) && (await open_type_of(entry.id)) === entry.type) open.push(entry.id);
            }
            return open;
        },
    };
}

export type FocusRecord = ReturnType<typeof create_focus_record>;
