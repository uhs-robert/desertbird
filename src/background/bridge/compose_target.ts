// Which compose window a bridge compose command acts on: the last focused one from the shared focus record, else the only open one.

import { COMPOSE_WINDOW_TYPE } from "./focus_record.ts";
import type { FocusRecord } from "./focus_record.ts";

export const COMPOSE_TARGET_REFUSALS = { none: "no compose window is open", several: "several compose windows are open, focus one" } as const;

export type ComposeTarget = { ok: true; window_id: number } | { ok: false; message: string };

export interface ComposeTargetApi {
    focus: Pick<FocusRecord, "recent">;
    windows: {
        getAll(query: { windowTypes: string[] }): Promise<{ id?: number; type?: string }[]>;
    };
}

export function create_compose_target(api: ComposeTargetApi) {
    return {
        /** The recorded compose window while it is open, else the only open compose window, else a fixed refusal. */
        async target(): Promise<ComposeTarget> {
            const [last] = await api.focus.recent([COMPOSE_WINDOW_TYPE]);
            if (last !== undefined) return { ok: true, window_id: last };
            const open = (await api.windows.getAll({ windowTypes: [COMPOSE_WINDOW_TYPE] })).filter((window) => window.type === COMPOSE_WINDOW_TYPE && window.id !== undefined);
            if (open.length === 1) return { ok: true, window_id: open[0]!.id! };
            return { ok: false, message: open.length === 0 ? COMPOSE_TARGET_REFUSALS.none : COMPOSE_TARGET_REFUSALS.several };
        },
    };
}
