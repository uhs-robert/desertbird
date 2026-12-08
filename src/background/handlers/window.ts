import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import { refused_as } from "../../shared/swallow.ts";
import { notify_result } from "../notify.ts";
import type { NotificationsApi } from "../notify.ts";
import { MESSAGE_WINDOW_TYPE } from "../window_types.ts";
import type { HandlerScope } from "./message.ts";

type WindowScope = HandlerScope<WindowApi>;

interface WindowInfo {
    id?: number;
    type?: string;
}

export interface WindowApi extends NotificationsApi {
    windows: {
        create(properties: { type: "normal" }): Promise<unknown>;
        getAll(): Promise<WindowInfo[]>;
        remove(window_id: number): Promise<void>;
    };
}

// `Wo` closes these two kinds. A compose window never closes here: `windows.remove` drops a changed draft with no prompt (measured), and a close has no undo.
const CLOSED_BY_CLOSE_OTHERS = new Set(["normal", MESSAGE_WINDOW_TYPE]);

const windows_word = (count: number): string => `${count} ${count === 1 ? "window" : "windows"}`;

export async function new_window(scope: WindowScope): Promise<void> {
    await scope.api.windows.create({ type: "normal" });
}

// `windows.remove` closes at once with no prompt. Closing the last window of the app, not only the last main window, quits Thunderbird: a compose or message window that stays open keeps it running.
export async function close_window(scope: WindowScope): Promise<void> {
    if (scope.window_id < 0) throw new RuntimeRefusal("This key has no window to close.");
    await scope.api.windows.remove(scope.window_id);
}

// The windows to close are fixed from one read, so a window that opens during the loop is never closed, and a window that closes meanwhile makes its own `remove` fail without stopping the others. The key's own window is never in the list, also when it is a message window.
export async function close_other_windows(scope: WindowScope): Promise<void> {
    const others = (await scope.api.windows.getAll()).filter((window) => window.id !== undefined && window.id !== scope.window_id);
    const closing = others.filter((window) => CLOSED_BY_CLOSE_OTHERS.has(window.type ?? ""));
    const kept_open_by_rule = others.length - closing.length;
    if (closing.length === 0) throw new RuntimeRefusal(kept_open_by_rule === 0 ? "No other window to close." : `No other window to close, ${windows_word(kept_open_by_rule)} stayed open.`);
    const results = await Promise.allSettled(closing.map((window) => scope.api.windows.remove(window.id as number))); // `others` kept only windows with an id
    const failed_ids = closing.filter((_window, index) => results[index]?.status === "rejected").map((window) => window.id);
    // A remove that failed because the window had already closed is no stayed-open window, so read the list again.
    const still_open = failed_ids.length === 0 ? [] : (await refused_as(scope.api.windows.getAll(), [])).filter((window) => failed_ids.includes(window.id));
    const closed = `Closed ${windows_word(closing.length - still_open.length)}`;
    // A refusal is for a window that should have closed and did not. Windows kept by the rule are the normal result, so they show as a result.
    if (still_open.length > 0) throw new RuntimeRefusal(`${closed}, ${windows_word(kept_open_by_rule + still_open.length)} stayed open.`);
    if (kept_open_by_rule > 0) await notify_result(scope.api, `${closed}, ${windows_word(kept_open_by_rule)} stayed open.`, scope.window_id);
}
