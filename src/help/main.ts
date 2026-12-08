// The help site: reads the route from the hash and draws it again on every hash change.

import { effective_keymap } from "../background/config/keymap.ts";
import { create_config_store } from "../background/config/store.ts";
import type { ConfigStorage } from "../background/config/store.ts";
import { registry } from "../background/commands/index.ts";
import { default_keymap_of, default_typing_keymap, effective_menu_keymap } from "../background/commands/tab_keymaps.ts";
import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";
import { command_anchor, commands_sections } from "./commands_view.ts";
import { parse_route } from "./help_route.ts";
import { help_groups } from "./model.ts";
import type { HelpGroup } from "./model.ts";
import { section_anchor } from "./sections.ts";
import { render_help } from "./render.ts";
import { close_drawer_on_escape, close_drawer_on_window_blur } from "./sidebar.ts";

declare const messenger: ConfigStorage;

follow_ui_style_pages(follow_theme());

const store = create_config_store(messenger);
const root = document.getElementById("root") as HTMLElement;

// Escape closes an open drawer.
document.addEventListener("keydown", close_drawer_on_escape, true);
window.addEventListener("blur", close_drawer_on_window_blur);

// The command rows, read from the registry and the live keymap. Empty until the first read ends.
let groups: HelpGroup[] = [];

async function load_groups(): Promise<void> {
    const config = await store.read();
    groups = help_groups(registry, effective_keymap(config.user_keymap), default_keymap_of("message"), default_typing_keymap(), effective_menu_keymap(config.user_keymap.menu));
}

const draw = (route = parse_route(location.hash)): void => render_help(root, route, (page) => (page === "commands" ? commands_sections(groups) : []), groups);

function show_route(landing: boolean): void {
    const route = parse_route(location.hash);
    draw(route);
    const target_id = route.section !== undefined ? section_anchor(route.page, route.section) : route.command !== undefined ? command_anchor(route.command) : undefined;
    if (target_id !== undefined) {
        const target = document.getElementById(target_id);
        target?.scrollIntoView();
        target?.focus({ preventScroll: true });
        return;
    }
    // A move to another page starts at its top with the title focused. The first load keeps the browser's own focus and scroll.
    if (landing) return;
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>(".desertfox-help-page h1")?.focus({ preventScroll: true });
}

window.addEventListener("hashchange", () => show_route(false));
// A saved binding changes the Commands page without a reload.
messenger.storage.onChanged.addListener(() => void load_groups().then(() => parse_route(location.hash).page === "commands" && draw()).catch(console.error));
void load_groups().catch(console.error).then(() => show_route(true));
