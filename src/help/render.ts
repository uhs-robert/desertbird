// Draws the help site with DOM calls only: the topbar, the sidebar and the page of the current route.

import { el } from "../../vendor/desertfox/dom.ts";
import { PAGES } from "./help_route.ts";
import type { Route } from "./help_route.ts";
import type { HelpGroup } from "./model.ts";
import { commands_page } from "./commands_view.ts";
import { home_page } from "./home_view.ts";
import { menu_icon } from "./icons.ts";
import { NO_SECTIONS } from "./sections.ts";
import type { SectionSource } from "./sections.ts";
import { SIDEBAR_ID, brand, follow_current_section, sidebar, wire_drawer } from "./sidebar.ts";

/** What a page shows when its body is not given. */
const placeholder_page = (): HTMLElement[] => [el("p", "desertfox-help-muted", "This page is coming soon.")];

function page_body(route: Route, groups: HelpGroup[], settings_body: () => HTMLElement[], quick_start_body: () => HTMLElement[]): HTMLElement[] {
    switch (route.page) {
        case "home": return home_page();
        case "commands": return commands_page(groups);
        case "settings": return settings_body();
        case "quick-start": return quick_start_body();
    }
}

export function render_help(root: HTMLElement, route: Route, sections_of: SectionSource = NO_SECTIONS, groups: HelpGroup[] = [], settings_body: () => HTMLElement[] = placeholder_page, quick_start_body: () => HTMLElement[] = placeholder_page): void {
    const title = PAGES.find((page) => page.id === route.page)?.title ?? "Home";
    const heading = el("h1", undefined, title);
    heading.tabIndex = -1;
    const page = el("main", "desertfox-help-page", heading, ...page_body(route, groups, settings_body, quick_start_body));
    // The sidebar scrolls on its own, so a fresh one starts at the top. Scroll is set after it is in the tree because a detached element ignores it.
    const old_scroll_top = root.querySelector(".desertfox-help-sidebar")?.scrollTop ?? 0;
    const sidebar_node = sidebar(route.page, sections_of);
    sidebar_node.id = SIDEBAR_ID;
    const menu_toggle = el("button", "desertfox-help-menu-toggle", menu_icon());
    menu_toggle.setAttribute("type", "button");
    menu_toggle.setAttribute("aria-label", "Menu");
    menu_toggle.setAttribute("aria-controls", SIDEBAR_ID);
    menu_toggle.setAttribute("aria-expanded", "false");
    const backdrop = el("div", "desertfox-help-backdrop");
    const top_bar = el("header", "desertfox-help-topbar", menu_toggle, brand());
    const help = el("div", "desertfox-help", top_bar, backdrop, sidebar_node, page);
    wire_drawer(help, menu_toggle, sidebar_node, backdrop, heading);
    root.replaceChildren(help);
    sidebar_node.scrollTop = old_scroll_top;
    follow_current_section(sidebar_node, page);
}
