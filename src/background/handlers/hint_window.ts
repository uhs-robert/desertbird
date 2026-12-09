import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import type { CheckedArgs } from "../../../vendor/desertfox/command.ts";
import type { HintAction, HintsDone } from "../../shared/protocol.ts";
import type { HandlerScope } from "./message.ts";

/** The hints Experiment as the router hands it on: the colors are filled in from the theme setting, so a command names the window and nothing else. */
export interface ThemedHints {
    pick(args: { windowId: number; action?: HintAction }): Promise<number>;
}

export interface HintWindowApi {
    hints: ThemedHints;
}

export async function pick_in_window(scope: HandlerScope<HintWindowApi>, args: CheckedArgs): Promise<void> {
    if ((await scope.api.hints.pick({ windowId: scope.window_id, action: args["action"] as HintAction })) === 0) throw new RuntimeRefusal("Nothing on screen to pick.");
}

export interface HintsDoneDeps {
    /** The held which-key panel comes back when the labels end. */
    resume(window_id: number): void;
    /** The menu of the element the window has focused. Absent when the context Experiment is. */
    open_context(window_id: number): Promise<unknown> | undefined;
}

/** The listener of `hints.onDone`. A context menu pick focused its target before the event, so the unchanged `context.open` opens the menu of the picked element. */
export const on_hints_done = (deps: HintsDoneDeps) => ({ windowId, context }: HintsDone): void => {
    deps.resume(windowId);
    if (context) deps.open_context(windowId)?.catch(console.error);
};
