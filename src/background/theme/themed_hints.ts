// The hints Experiment with the theme colors filled in, so a command asks for a pick and names no color.

import type { HintsApi } from "../../shared/protocol.ts";
import type { ThemedHints } from "../handlers/hint_window.ts";
import { DEFAULT_UI_STYLE } from "../../shared/ui_style_names.ts";
import type { UiStyleName } from "../../shared/ui_style_names.ts";
import { hint_label_colors, resolve_theme } from "./palette.ts";

/** The hud as a pick sees it: a held which-key panel hides while the labels show and comes back when they end (`hints.onDone`). */
export interface PickPanel {
    suspend(window_id: number): void;
    resume(window_id: number): void;
}

/** `read_theme_name` reads the setting at each pick, so a change of theme shows on the next one. `read_hint_keys` gives the key sequences bound to a pick, which the parent lets through after a typo. `read_hint_letters` gives the `hint_letters` setting for the labels. `read_ui_style` gives the look, which the colors carry as a shape. Every pick passes through here (the mail window, the page tabs, a message window and a message body), so the panel hides here and in no command. */
export function themed_hints(hints: Pick<HintsApi, "sendEnter" | "pick"> | undefined, read_theme_name: () => Promise<string>, read_hint_keys: () => Promise<string[][]> = async () => [], read_hint_letters?: () => Promise<string>, panel?: PickPanel, read_ui_style: () => Promise<UiStyleName> = async () => DEFAULT_UI_STYLE): ThemedHints | undefined {
    return (
        hints && {
            sendEnter: (args) => hints.sendEnter(args),
            pick: async ({ windowId, tabId, action, place }) => {
                panel?.suspend(windowId);
                let count = 0;
                // No labels (none on screen, or a failed call) means no `onDone`, so the panel comes back here. Below 0 the body script labels the body itself, and it hides and shows the panel with its own reports.
                try {
                    count = await hints.pick({ windowId, ...(action && { action }), ...(place && { place, tabId }), colors: hint_label_colors(resolve_theme(await read_theme_name()), await read_ui_style()), hintKeys: await read_hint_keys(), ...(read_hint_letters && { hintLetters: (await read_hint_letters()).toLowerCase() }) });
                } finally {
                    if (count === 0) panel?.resume(windowId);
                }
                return count;
            },
        }
    );
}
