// The start page. Thunderbird shows it in the message pane of the mail tab while the `start_page` setting is on.

import { SETTINGS_KEY, create_config_store } from "../background/config/store.ts";
import type { ConfigStorage } from "../background/config/store.ts";
import { mark_lock_on_once, remark_after_redraw, remark_lock_on } from "../../vendor/desertfox/page/lock_on.ts";
import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";
import { command_key_reader } from "./command_key.ts";
import { messenger_page_readers } from "./lists.ts";
import type { ReadFolder } from "./lists.ts";
import { render_start_page } from "./render.ts";
import type { RowActions } from "./render.ts";

type Event = { addListener(listener: () => void): void };

declare const messenger: ConfigStorage & {
    mailTabs: { query(query: object): Promise<{ id?: number }[]>; update(tab_id: number, properties: { displayedFolder: ReadFolder }): Promise<unknown>; onDisplayedFolderChanged: Event };
    tabs: { update(tab_id: number, properties: { active: true }): Promise<unknown>; getCurrent(): Promise<{ id?: number } | undefined>; onCreated: Event; onRemoved: Event; onUpdated: Event; onActivated: Event };
    folders: { onUpdated: Event; onFolderInfoChanged: Event; onCreated: Event; onDeleted: Event; onRenamed: Event };
    windows: { update(window_id: number, properties: { focused: true }): Promise<unknown> };
};

// What the look sheets animate in the intro: the Reticle brackets sit on the cards and the digital clock, and the other looks also move the clock, date, headings and hint. Document order is the order they play in. Same list as the DesertFox New Tab page, minus its weather box.
const LOCK_ON_BOXES = ".desertfox-card, .digital-clock, .desertfox-newtab .clock, .desertfox-newtab .date, .desertfox-newtab .lists h4, .desertfox-newtab .command-hint";

const actions: RowActions = {
    show_folder: async (folder) => {
        // The mail tab that shows this page, which is the first one of the window only when it is the only one.
        const own_id = (await messenger.tabs.getCurrent())?.id;
        const mail_tabs = await messenger.mailTabs.query({ currentWindow: true });
        const tab_id = mail_tabs.find((tab) => tab.id === own_id)?.id ?? mail_tabs[0]?.id;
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
    const started_at = Date.now();
    const { settings } = await store.read();
    await render_start_page(document.body, settings, messenger_page_readers, read_command_key, actions);
    if (first_draw) mark_lock_on_once(document.body, LOCK_ON_BOXES);
    else remark_after_redraw(document.body, LOCK_ON_BOXES, started_at);
    first_draw = false;
}

// One draw at a time: a change that lands while a draw runs waits for it, and the last change wins.
let queue: Promise<void> = Promise.resolve();
const redraw = () => (queue = queue.then(draw).catch(console.error));

follow_ui_style_pages(follow_theme(), () => remark_lock_on(document.body, LOCK_ON_BOXES));
messenger.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && SETTINGS_KEY in changes) void redraw();
});

// The page stays up across folder changes until a message shows, so the lists redraw on what they list. A burst of events (a folder change brings several) makes one redraw.
const REDRAW_DELAY_MS = 300;
let pending: ReturnType<typeof setTimeout> | undefined;
const redraw_soon = () => {
    clearTimeout(pending);
    pending = setTimeout(() => void redraw(), REDRAW_DELAY_MS);
};
for (const event of [messenger.mailTabs.onDisplayedFolderChanged, messenger.folders.onUpdated, messenger.folders.onFolderInfoChanged, messenger.folders.onCreated, messenger.folders.onDeleted, messenger.folders.onRenamed, messenger.tabs.onCreated, messenger.tabs.onRemoved, messenger.tabs.onUpdated, messenger.tabs.onActivated]) event.addListener(redraw_soon);
void redraw();
