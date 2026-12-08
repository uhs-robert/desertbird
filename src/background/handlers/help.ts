import type { HandlerScope } from "./message.ts";
import { main_window_of } from "./tabs.ts";
import type { MainWindowApi } from "./tabs.ts";

/** The help site document. Its tabs are found by this path, whatever route they show. */
export const HELP_SITE = "help/home.html";
export const HELP_PAGE = `${HELP_SITE}#/commands`;

export interface HelpApi extends MainWindowApi {
    runtime: { getURL(path: string): string };
    tabs: {
        query(query: { url: string }): Promise<{ id?: number; windowId?: number }[]>;
        create(properties: { url: string; windowId?: number }): Promise<unknown>;
        update(tab_id: number, properties: { active: true; url?: string }): Promise<unknown>;
    };
}

/** Shows the tab that already holds an own page and brings its window to the front. Else opens `page_url` in a tab of the key's window, or of the main window for a key in a message window. A page that takes its input from the query passes a wider `match`, and the open tab is then pointed at `page_url`. */
export async function open_own_page(scope: HandlerScope<HelpApi>, page_url: string, match = page_url): Promise<void> {
    const open = (await scope.api.tabs.query({ url: match }))[0];
    if (open?.id !== undefined) {
        // Activating a tab does not focus its window, which can be another main window than the key's.
        if (open.windowId !== undefined) await scope.api.windows.update(open.windowId, { focused: true });
        return void (await scope.api.tabs.update(open.id, { active: true, ...(match !== page_url && { url: page_url }) }));
    }
    const window_id = await main_window_of(scope.api, scope.window_id);
    await scope.api.tabs.create({ url: page_url, ...(window_id >= 0 && { windowId: window_id }) });
}

export const open_help = (scope: HandlerScope<HelpApi>): Promise<void> => open_own_page(scope, scope.api.runtime.getURL(HELP_PAGE), scope.api.runtime.getURL(HELP_SITE));

export const SETTINGS_ROUTE = `${HELP_SITE}#/settings`;

export type OptionsApi = HelpApi;

/** Opens the Settings route of the help site, the page `options_ui` names. An open help tab is shown again and pointed at Settings, so the page never opens twice. */
export const open_options = (scope: HandlerScope<OptionsApi>): Promise<void> => open_own_page(scope, scope.api.runtime.getURL(SETTINGS_ROUTE), scope.api.runtime.getURL(HELP_SITE));

export interface WhichKeyApi {
    which_key?: { show_root(window_id: number): Promise<void> };
}

/** Lists every key bound at the top of the keymap in the window's hud panel. */
export async function show_root_keys(scope: HandlerScope<WhichKeyApi>): Promise<void> {
    await scope.api.which_key?.show_root(scope.window_id);
}
