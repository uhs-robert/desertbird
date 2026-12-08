// The help site: reads the route from the hash and draws it again on every hash change.

import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";
import { parse_route } from "./help_route.ts";
import { section_anchor } from "./sections.ts";
import { render_help } from "./render.ts";
import { close_drawer_on_escape, close_drawer_on_window_blur } from "./sidebar.ts";

follow_ui_style_pages(follow_theme());

const root = document.getElementById("root") as HTMLElement;

// Escape closes an open drawer.
document.addEventListener("keydown", close_drawer_on_escape, true);
window.addEventListener("blur", close_drawer_on_window_blur);

function show_route(landing: boolean): void {
    const route = parse_route(location.hash);
    render_help(root, route);
    if (route.section !== undefined) {
        const heading = document.getElementById(section_anchor(route.page, route.section));
        heading?.scrollIntoView();
        heading?.focus({ preventScroll: true });
        return;
    }
    // A move to another page starts at its top with the title focused. The first load keeps the browser's own focus and scroll.
    if (landing) return;
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>(".desertfox-help-page h1")?.focus({ preventScroll: true });
}

window.addEventListener("hashchange", () => show_route(false));
show_route(true);
