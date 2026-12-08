// The look of an own page (options, help): the `pages.css` of the stored `ui_style`, live. A later own page calls it after `follow_theme`, as `options.ts` and the help site `main.ts` do.

import { follow_ui_style_file } from "./follow_ui_style.ts";

/** The pages sit in `options/` and `help/`, and the looks ship once, under `overlay/`. */
const OVERLAY_FROM_PAGE = "../overlay/";

/** Live: a style change while the page is open restyles it at once. */
export function follow_ui_style_pages(theme_sheet: HTMLStyleElement): void {
    follow_ui_style_file("pages.css", true, theme_sheet, undefined, OVERLAY_FROM_PAGE);
}
