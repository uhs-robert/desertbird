// The start page. Thunderbird shows it in the message pane of the mail tab while the `start_page` setting is on.

import { SETTINGS_KEY, create_config_store } from "../background/config/store.ts";
import type { ConfigStorage } from "../background/config/store.ts";
import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";
import { command_key_reader } from "./command_key.ts";
import { messenger_page_readers } from "./lists.ts";
import type { ReadFolder } from "./lists.ts";
import { mark_lock_on_once } from "./lock_on.ts";
import { render_start_page } from "./render.ts";
import type { RowActions } from "./render.ts";

declare const messenger: ConfigStorage & {
    mailTabs: { query(query: object): Promise<{ id?: number }[]>; update(tab_id: number, properties: { displayedFolder: ReadFolder }): Promise<unknown> };
    tabs: { update(tab_id: number, properties: { active: true }): Promise<unknown> };
    windows: { update(window_id: number, properties: { focused: true }): Promise<unknown> };
};

// The boxes that the Reticle sheet draws brackets on.
const LOCK_ON_BOXES = ".desertfox-card, .digital-clock";

const actions: RowActions = {
    show_folder: async (folder) => {
        const mail_tabs = await messenger.mailTabs.query({ currentWindow: true });
        const tab_id = mail_tabs[0]?.id;
        if (tab_id === undefined) return;
        await messenger.mailTabs.update(tab_id, { displayedFolder: folder });
        await messenger.tabs.update(tab_id, { active: true });
    },
    show_tab: async (tab_id, window_id) => {
        await messenger.tabs.update(tab_id, { active: true });
        await messenger.windows.update(window_id, { focused: true });
    },
};

const store = create_config_store(messenger);
const read_command_key = command_key_reader(messenger);
let first_draw = true;

async function draw(): Promise<void> {
    const { settings } = await store.read();
    await render_start_page(document.body, settings, messenger_page_readers, read_command_key, actions);
    if (first_draw) mark_lock_on_once(document.body, LOCK_ON_BOXES);
    first_draw = false;
}

// One draw at a time: a change that lands while a draw runs waits for it, and the last change wins.
let queue: Promise<void> = Promise.resolve();
const redraw = () => (queue = queue.then(draw).catch(console.error));

follow_ui_style_pages(follow_theme());
messenger.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && SETTINGS_KEY in changes) void redraw();
});
void redraw();
