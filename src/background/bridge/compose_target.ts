// Which compose window a bridge compose command acts on. `windows.getLastFocused` ignores its `windowTypes` filter in Thunderbird and Betterbird (measured: it returns the top window), so the background records the last focused compose window itself.

import { ignore_refusal, keep_chain } from "../../shared/swallow.ts";
import type { SessionStore } from "../handlers/tabs.ts";

export const COMPOSE_WINDOW_TYPE = "messageCompose";
// Session storage outlives a restart of the background page, so a record made before it still counts.
export const LAST_COMPOSE_KEY = "bridge_last_compose_window";
// `onFocusChanged` reports this when no window of the application has the focus.
const NO_WINDOW = -1;

export const COMPOSE_TARGET_REFUSALS = { none: "no compose window is open", several: "several compose windows are open, focus one" } as const;

export type ComposeTarget = { ok: true; window_id: number } | { ok: false; message: string };

export interface ComposeTargetApi {
    windows: {
        get(window_id: number): Promise<{ id?: number; type?: string }>;
        getAll(query: { windowTypes: string[] }): Promise<{ id?: number; type?: string }[]>;
    };
    /** Absent on a build without session storage. Then no record is kept, and only a lone compose window is found. */
    session: SessionStore | undefined;
    /** True while a bridge draft frame runs. Its own compose window takes the focus and closes again, so its focus must not replace the record. */
    draft_in_progress(): boolean;
}

export function create_compose_target(api: ComposeTargetApi) {
    // Each event reads the window type before it writes, so a chain keeps the writes in event order: the last focus wins even when an older `windows.get` answers later.
    let writes: Promise<unknown> = Promise.resolve();
    const queue = (write: () => Promise<void>) => void (writes = keep_chain(writes.then(write)));

    const is_compose = async (window_id: number) => (await ignore_refusal(api.windows.get(window_id)))?.type === COMPOSE_WINDOW_TYPE;
    const recorded = async (): Promise<unknown> => (await api.session?.get(LAST_COMPOSE_KEY))?.[LAST_COMPOSE_KEY];

    return {
        /** A focus on a compose window replaces the record. A focus anywhere else keeps it. */
        focus_changed(window_id: number): void {
            if (window_id === NO_WINDOW || api.session === undefined || api.draft_in_progress()) return;
            queue(async () => {
                if (await is_compose(window_id)) await api.session?.set({ [LAST_COMPOSE_KEY]: window_id });
            });
        },
        removed(window_id: number): void {
            queue(async () => {
                if ((await recorded()) === window_id) await api.session?.set({ [LAST_COMPOSE_KEY]: null });
            });
        },
        /** The recorded compose window while it is open, else the only open compose window, else a fixed refusal. */
        async target(): Promise<ComposeTarget> {
            await writes;
            const last = await recorded();
            if (typeof last === "number" && (await is_compose(last))) return { ok: true, window_id: last };
            const open = (await api.windows.getAll({ windowTypes: [COMPOSE_WINDOW_TYPE] })).filter((window) => window.type === COMPOSE_WINDOW_TYPE && window.id !== undefined);
            if (open.length === 1) return { ok: true, window_id: open[0]!.id! };
            return { ok: false, message: open.length === 0 ? COMPOSE_TARGET_REFUSALS.none : COMPOSE_TARGET_REFUSALS.several };
        },
    };
}
