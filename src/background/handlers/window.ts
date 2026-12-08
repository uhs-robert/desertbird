import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import type { AppApi } from "../../shared/protocol.ts";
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
    app: Pick<AppApi, "appCloseWindow">;
    windows: {
        create(properties: { type: "normal" }): Promise<unknown>;
        getAll(): Promise<WindowInfo[]>;
        update(window_id: number, properties: { focused: true }): Promise<unknown>;
    };
}

// `Wo` closes these two kinds. A compose window never closes here: a key that closes many windows at once leaves drafts alone, and `q` in the compose window closes it with its own prompt.
const CLOSED_BY_CLOSE_OTHERS = new Set(["normal", MESSAGE_WINDOW_TYPE]);

const windows_word = (count: number): string => `${count} ${count === 1 ? "window" : "windows"}`;

export async function new_window(scope: WindowScope): Promise<void> {
    await scope.api.windows.create({ type: "normal" });
}

// The Experiment closes the window as its close button does, not through `windows.remove`, which drops an edited event in a tab with no prompt (measured). Cancel in a save prompt keeps the window open and needs no toast: the person just chose it. Thunderbird quits when the last window of any kind closes, so a compose or message window left open keeps it running.
export async function close_window(scope: WindowScope): Promise<void> {
    if (scope.window_id < 0) throw new RuntimeRefusal("This key has no window to close.");
    await scope.api.app.appCloseWindow({ windowId: scope.window_id });
}

// The windows to close are fixed from one read, so a window that opens during the loop is never closed. They close one at a time: each close waits for its save prompts, so two prompts never stand on screen at once and an answer goes to the window it names. The key's own window is never in the list, also when it is a message window.
export async function close_other_windows(scope: WindowScope): Promise<void> {
    const others = (await scope.api.windows.getAll()).filter((window) => window.id !== undefined && window.id !== scope.window_id);
    const closing_ids = others.filter((window) => CLOSED_BY_CLOSE_OTHERS.has(window.type ?? "")).map((window) => window.id as number); // `others` kept only windows with an id
    const kept_open_by_rule = others.length - closing_ids.length;
    if (closing_ids.length === 0) throw new RuntimeRefusal(kept_open_by_rule === 0 ? "No other window to close." : `No other window to close, ${windows_word(kept_open_by_rule)} stayed open.`);
    let kept_open_by_prompt = 0;
    const failed_ids: number[] = [];
    for (const window_id of closing_ids) {
        try {
            if (!(await scope.api.app.appCloseWindow({ windowId: window_id }))) kept_open_by_prompt++;
        } catch {
            failed_ids.push(window_id);
        }
    }
    // Each close gave its window the focus, so it goes back to the window of the key, where the toast shows.
    await refused_as(scope.api.windows.update(scope.window_id, { focused: true }), undefined);
    // A close that failed because the window had already closed is no stayed-open window, so read the list again.
    const failed_open = failed_ids.length === 0 ? 0 : (await refused_as(scope.api.windows.getAll(), [])).filter((window) => failed_ids.includes(window.id as number)).length;
    const stayed_open = kept_open_by_rule + kept_open_by_prompt + failed_open;
    const report = `Closed ${windows_word(closing_ids.length - kept_open_by_prompt - failed_open)}, ${windows_word(stayed_open)} stayed open.`;
    // A refusal is for a window that should have closed and did not. Windows kept by the rule or by a Cancel in a save prompt are the normal result, so they show as a result.
    if (failed_open > 0) throw new RuntimeRefusal(report);
    if (stayed_open > 0) await notify_result(scope.api, report, scope.window_id);
}
