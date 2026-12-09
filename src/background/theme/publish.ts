// Writes the resolved theme to `storage.local`, where the pages read it. Pages cannot hold the theme tables, so they get the role colors and the name of the look.

import { THEME_STORAGE_KEY, type StoredTheme } from "../../shared/theme_css.ts";
import { HINT_STYLE_STORAGE_KEY } from "../../shared/protocol.ts";
import { ui_style_folder } from "../../shared/ui_style_names.ts";
import { hint_label_colors, hint_label_style, resolve_theme } from "./palette.ts";

export interface ThemeStorage {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
}

/** Writes only when the stored value differs, so a settings change that left the theme alone wakes no page. */
export async function publish_theme(storage: ThemeStorage, theme_name: string, ui_style: string): Promise<void> {
    const theme: StoredTheme = { ...resolve_theme(theme_name), ui_style };
    const stored = (await storage.get(THEME_STORAGE_KEY))[THEME_STORAGE_KEY];
    if (JSON.stringify(stored) !== JSON.stringify(theme)) await storage.set({ [THEME_STORAGE_KEY]: theme });
    // The own page script reads this one: it is a few bytes there where the whole theme and the look table would not be. It holds the colors and the shape of the look.
    const look = ui_style_folder(ui_style);
    const hint_style = hint_label_style(hint_label_colors(theme, look), look);
    if ((await storage.get(HINT_STYLE_STORAGE_KEY))[HINT_STYLE_STORAGE_KEY] !== hint_style) await storage.set({ [HINT_STYLE_STORAGE_KEY]: hint_style });
}
