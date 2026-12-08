import { close_other_windows, close_window, new_window } from "../handlers/window.ts";
import type { WindowApi } from "../handlers/window.ts";
import { scoped } from "./define.ts";
import type { CommandGroup } from "./define.ts";

// The `W` keys. A compose window gets none of them: `COMPOSE_COMMANDS` leaves them out, so `q` there keeps Thunderbird's save prompt. A message window gets `Wn` and `Wc` but no `Wo`, which needs the tab bar.
export const window_commands: CommandGroup = {
    commands: {
        "window.new": { bridge: false, runs_in: "background", needs: ["main"], label: "New window", intent: "Open a new main window, as Thunderbird shows it by default.", repeatable: false, run: scoped<WindowApi>(new_window) },
        "window.close": {
            bridge: false,
            runs_in: "background",
            needs: ["main", "app.appCloseWindow"],
            label: "Close window",
            intent: "Close this window, with Thunderbird's save prompts. It closes as its close button does, so an unsaved change, such as an edited event in a tab, asks first. Thunderbird quits when this is the last window of any kind, so a compose or message window left open keeps it running.",
            repeatable: false,
            run: scoped<WindowApi>(close_window),
        },
        "window.close_others": {
            bridge: false,
            runs_in: "background",
            needs: ["main", "tab", "app.appCloseWindow"],
            label: "Close other windows",
            intent: "Close the other main and message windows, one at a time. Each closes as its close button does, so an unsaved change asks first. Compose windows stay open, and so does this window and any window whose prompt was cancelled. It says how many windows stayed open.",
            repeatable: false,
            run: scoped<WindowApi>(close_other_windows),
        },
    },
    normal_keys: {
        Wn: { id: "window.new", label: "New window" },
        Wc: { id: "window.close", label: "Close window" },
        Wo: { id: "window.close_others", label: "Only this window" },
    },
};
