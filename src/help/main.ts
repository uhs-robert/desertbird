// The help site: reads the route from the hash and draws it again on every hash change. A storage change redraws the page only when it moves what the page shows, and the Settings page follows its own changes in place.

import { compile_effective_keymap, effective_keymap } from "../background/config/keymap.ts";
import { USER_KEYMAP_KEY, create_config_store } from "../background/config/store.ts";
import type { Config, ConfigStorage } from "../background/config/store.ts";
import type { PermissionsApi } from "../background/native_permission.ts";
import { create_quick_reply_store } from "../background/quick_reply_store.ts";
import type { RecordStorageApi } from "../background/record_store.ts";
import type { OptionsWriteRequest } from "../shared/protocol.ts";
import { registry } from "../background/commands/index.ts";
import { default_keymap_of, default_typing_keymap, effective_menu_keymap, compile_tab_keymap } from "../background/commands/tab_keymaps.ts";
import type { TreeBranch } from "../../vendor/desertfox/prefix_tree.ts";
import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";
import type { ScopedKeymaps } from "./bound_keys.ts";
import { command_anchor, commands_sections } from "./commands_view.ts";
import { parse_route } from "./help_route.ts";
import type { PageId } from "./help_route.ts";
import { help_groups } from "./model.ts";
import type { HelpGroup } from "./model.ts";
import { section_anchor } from "./sections.ts";
import { render_help } from "./render.ts";
import { close_drawer_on_escape, close_drawer_on_window_blur } from "./sidebar.ts";
import { quick_start_page, quick_start_sections } from "./quick_start_view.ts";
import { create_settings_view, settings_sections } from "./settings_view.ts";
import type { PermissionEventsApi } from "./settings_view.ts";

// Both stores read `storage.local`. Their `get` types differ only in the argument shape, so the page holds the intersection. The page only reads storage: every write goes to the background.
declare const messenger: ConfigStorage & RecordStorageApi & PermissionsApi & PermissionEventsApi & { runtime: { sendMessage(message: OptionsWriteRequest): Promise<unknown> } };

follow_ui_style_pages(follow_theme());

const store = create_config_store(messenger);
const root = document.getElementById("root") as HTMLElement;
const settings_view = create_settings_view({ store, quick_reply_store: create_quick_reply_store(messenger), messenger });

// Escape closes an open drawer.
document.addEventListener("keydown", close_drawer_on_escape, true);
window.addEventListener("blur", close_drawer_on_window_blur);

// The command rows and the Quick Start keys, read from the registry and the live keymap. Empty until the first read ends.
let groups: HelpGroup[] = [];
let quick_start_keymaps: ScopedKeymaps = { mail: undefined, message: undefined, compose: undefined };

function take_groups(config: Config): void {
    // The trees are compiled as the runtime compiles them, so a key the compiler dropped (a default that a longer user key extends) is not shown.
    const mail = compile_effective_keymap(config.user_keymap).compiled.modes.normal as TreeBranch | undefined;
    const tree_of = (kind: "message" | "compose") => compile_tab_keymap(kind, config.user_keymap.normal, mail).compiled.modes.normal as TreeBranch | undefined;
    quick_start_keymaps = { mail, message: tree_of("message"), compose: tree_of("compose") };
    groups = help_groups(registry, effective_keymap(config.user_keymap), default_keymap_of("message"), default_typing_keymap(), effective_menu_keymap(config.user_keymap.menu));
}

const sections_of = (page: PageId) => (page === "commands" ? commands_sections(groups) : page === "settings" ? settings_sections() : page === "quick-start" ? quick_start_sections() : []);

const draw = (route = parse_route(location.hash)): void => render_help(root, route, sections_of, groups, settings_view.page, () => quick_start_page(quick_start_keymaps));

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

// The command rows and the Quick Start keys go stale when the keymap changes. Only the Commands and Quick Start routes show them, so they are read when one of those routes is shown or while it is on screen.
let groups_stale = false;

// Each read takes a number. Reads can end in any order, so only the newest one may replace the maps.
let latest_read = 0;

async function refresh_groups(): Promise<void> {
    if (!groups_stale) return;
    groups_stale = false;
    const this_read = ++latest_read;
    try {
        const config = await store.read();
        if (this_read === latest_read) take_groups(config);
    } catch (error) {
        // A failed read leaves the rows old, so the next visit to Commands reads again. An older read that fails leaves the flag to the newer one.
        if (this_read === latest_read) groups_stale = true;
        throw error;
    }
}

const shows_keys = (): boolean => ["commands", "quick-start"].includes(parse_route(location.hash).page);
const when_groups_ready = (): Promise<void> => (shows_keys() ? refresh_groups().catch(console.error) : Promise.resolve());

window.addEventListener("hashchange", () => void when_groups_ready().then(() => show_route(false)));
// A storage change that is not a binding or the data of the route on screen needs no read and no redraw. The Settings page moves its own fields in place and reads the keymap itself. The route is checked again after the read, because the person may have moved on.
messenger.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (USER_KEYMAP_KEY in changes) {
        groups_stale = true;
        if (shows_keys()) void refresh_groups().then(() => shows_keys() && draw()).catch(console.error);
    }
    settings_view.follow(changes, parse_route(location.hash).page === "settings");
});

async function start(): Promise<void> {
    const this_read = ++latest_read;
    const config = await store.read();
    if (this_read === latest_read) take_groups(config);
    await settings_view.load(config);
}
void start().catch((error: unknown) => (console.error(error), settings_view.fail(error))).then(() => show_route(true));
