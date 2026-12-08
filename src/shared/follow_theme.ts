// Keeps the theme tokens of an extension page current. The hud, the command line, the Settings page and the help page call it first.

import { THEME_STORAGE_KEY, theme_css } from "./theme_css.ts";
import type { StoredTheme } from "./theme_css.ts";

declare const messenger: {
    storage: {
        local: { get(key: string): Promise<Record<string, unknown>> };
        onChanged: { addListener(listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void };
    };
};

/** A hung read must not keep the page transparent for good. */
const FIRST_READ_DEADLINE_MS = 1000;

let reads_pending = 0;
let deadline: ReturnType<typeof setTimeout> | undefined;

function show_page(): void {
    clearTimeout(deadline);
    deadline = undefined;
    document.documentElement.style.opacity = "";
}

/** The page stays transparent until every read that asked for it has returned or the deadline has passed, so no color of a missing token and no frame without its look shows first. Opacity and not `visibility`: a hidden input cannot take the focus the command line asks for at load. Each call returns that read's one-shot release. */
export function hold_page_for_first_read(): () => void {
    document.documentElement.style.opacity = "0";
    deadline ??= setTimeout(show_page, FIRST_READ_DEADLINE_MS);
    reads_pending++;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        if (--reads_pending === 0) show_page();
    };
}

/** Calls `on_theme` with the stored theme (`undefined` when none is stored or the read failed) once the first read returns and again at every change. Adds one listener to the page. */
export function watch_stored_theme(on_theme: (theme: StoredTheme | undefined) => void, after_first_read: () => void = () => {}): void {
    // A change that arrives before the first read returns is newer than that read, so the read must not overwrite it.
    // Stays true after the first read, where it only means the read already has a newer change to defer to.
    let seen_change = false;
    messenger.storage.local.get(THEME_STORAGE_KEY).then((stored) => void (seen_change || on_theme(stored[THEME_STORAGE_KEY] as StoredTheme | undefined))).catch((error: unknown) => {
        console.error(error);
        // A failed read still gives the page its default look and tokens.
        if (!seen_change) on_theme(undefined);
    }).finally(after_first_read);
    messenger.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !(THEME_STORAGE_KEY in changes)) return;
        seen_change = true;
        on_theme(changes[THEME_STORAGE_KEY]!.newValue as StoredTheme | undefined);
    });
}

/** Returns the sheet that holds the tokens, so a look sheet can be placed before it. */
export function follow_theme(selector = ":root"): HTMLStyleElement {
    const sheet = document.createElement("style");
    document.head.append(sheet);
    watch_stored_theme((theme) => void (sheet.textContent = theme ? theme_css(theme, selector) : ""), hold_page_for_first_read());
    return sheet;
}
