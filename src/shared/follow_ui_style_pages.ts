// The look of an own page (the help site): the `pages.css` of the stored `ui_style`, live. A later own page calls it after `follow_theme`, as the help site `main.ts` does.

import { follow_ui_style_file } from "./follow_ui_style.ts";

/** The pages sit in `help/`, and the looks ship once, under `overlay/`. */
const OVERLAY_FROM_PAGE = "../overlay/";

/** Live: a style change while the page is open restyles it at once. `on_switch` runs once a new look's sheet has replaced a loaded one, so a page can replay what depends on the look. */
export function follow_ui_style_pages(theme_sheet: HTMLStyleElement, on_switch?: () => void): void {
    follow_ui_style_file("pages.css", true, theme_sheet, undefined, OVERLAY_FROM_PAGE, on_switch);
}
