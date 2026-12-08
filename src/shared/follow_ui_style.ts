// Links one sheet of the look the `ui_style` setting names and swaps it when the published theme record changes. The cmdline and hud pages call it after `follow_theme`. The own pages call it through `follow_ui_style_pages`.

import { hold_page_for_first_read, watch_stored_theme } from "./follow_theme.ts";
import { ui_style_folder } from "./ui_style_names.ts";

/** The link goes before the theme sheet, so the theme still wins at equal specificity. The new sheet loads before the old one leaves, and a sheet that fails to load keeps the old look. `on_switch` runs once the new sheet has replaced a loaded one, never for the first sheet. The page stays transparent until the first sheet loads or fails. `live` false links once, so a page that is open keeps its look until it is opened again. `prefix` is the path from the page to the `overlay` folder that holds `ui_style/`: empty for the overlay pages, `../overlay/` for the pages in `options` and `help`. */
export function follow_ui_style_file(file: "cmdline.css" | "panels.css" | "pages.css", live: boolean, theme_sheet: HTMLStyleElement, on_style?: (name: string) => void, prefix = "", on_switch?: () => void): void {
    const release = hold_page_for_first_read();
    // `active` is the loaded sheet. `pending` is a switch still loading, which a failed load drops.
    let active: HTMLLinkElement | undefined;
    let pending: HTMLLinkElement | undefined;
    watch_stored_theme((theme) => {
        const folder = ui_style_folder(theme?.ui_style);
        const href = `${prefix}ui_style/${folder}/${file}`;
        if ((active || pending) && !live) return;
        on_style?.(folder);
        if (pending?.getAttribute("href") === href) return;
        pending?.remove();
        pending = undefined;
        if (active?.getAttribute("href") === href) return;
        const next = document.createElement("link");
        next.rel = "stylesheet";
        next.setAttribute("href", href);
        next.onload = () => {
            if (pending !== next) return;
            const switched = active !== undefined;
            active?.remove();
            active = next;
            pending = undefined;
            release();
            if (switched) on_switch?.();
        };
        next.onerror = () => {
            if (pending === next) {
                next.remove();
                pending = undefined;
            }
            release();
        };
        pending = next;
        theme_sheet.before(next);
    });
}
