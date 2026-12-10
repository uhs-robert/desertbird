// Which window a bridge message command acts on: the last focused main or message window whose front tab shows one message. A scroll in a window other than the one meant is harmless, so the last focus wins and nothing refuses for several windows.

import { ignore_refusal } from "../../shared/swallow.ts";
import { MAIN_WINDOW_TYPE, MESSAGE_WINDOW_TYPE } from "./focus_record.ts";
import type { FocusRecord } from "./focus_record.ts";

const MESSAGE_CAPABLE_TYPES = [MAIN_WINDOW_TYPE, MESSAGE_WINDOW_TYPE];

export const MESSAGE_TARGET_REFUSALS = { none: "no message window is open", no_message: "no message is shown" } as const;

export type MessageTarget = { ok: true; window_id: number } | { ok: false; message: string };

export interface MessageTargetApi {
    focus: Pick<FocusRecord, "recent">;
    windows: {
        getAll(query: { windowTypes: string[] }): Promise<{ id?: number; type?: string }[]>;
    };
    /** Whether the front tab of the window shows exactly one message: a message tab, a message window, or the mail tab's pane. A thread summary or several selected messages count as none. */
    shows_one_message(window_id: number): Promise<boolean>;
}

export function create_message_target(api: MessageTargetApi) {
    return {
        async target(): Promise<MessageTarget> {
            let candidates = await api.focus.recent(MESSAGE_CAPABLE_TYPES);
            // Nothing recorded yet, as just after the application started: any open window will do.
            if (candidates.length === 0) {
                const open = await ignore_refusal(api.windows.getAll({ windowTypes: MESSAGE_CAPABLE_TYPES }));
                candidates = (open ?? []).filter((window) => window.id !== undefined && MESSAGE_CAPABLE_TYPES.includes(window.type ?? "")).map((window) => window.id!);
            }
            if (candidates.length === 0) return { ok: false, message: MESSAGE_TARGET_REFUSALS.none };
            for (const window_id of candidates) {
                if ((await ignore_refusal(api.shows_one_message(window_id))) === true) return { ok: true, window_id };
            }
            return { ok: false, message: MESSAGE_TARGET_REFUSALS.no_message };
        },
    };
}
