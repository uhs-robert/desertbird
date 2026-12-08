// The rows of the lists under the clock. The vendored card (`vendor/desertfox/newtab/tile.ts`) imports the row type from here.

import type { Settings, StartPageSettingName } from "../background/config/settings.ts";
import { refused_as, warn_and_go } from "../shared/swallow.ts";

/** What a click on a row does. A plain link row has none. `folder` shows the folder in the mail tab. `tab` switches to the tab. */
export type RowTarget = { kind: "folder"; folder: ReadFolder } | { kind: "tab"; tab_id: number; window_id: number };

/** One card: `label` is its title and `host` its second line. The start page has no favicon cache, so a row leaves `icon_url` unset and the card draws a letter tile. */
export type ListRow = { label: string; url: string; host: string; icon_url?: string; target?: RowTarget };

export type ListSection = { title: string; rows: ListRow[] };

/** The fields of a `MailFolder` that the lists read. A folder row hands the whole value back when it shows the folder, since the mail tab update takes a folder. */
export type ReadFolder = { id: string; accountId: string; path: string; name?: string; isRoot?: boolean; isVirtual?: boolean };

export type ReadTab = { id?: number; windowId?: number; index: number; title?: string; url?: string; type?: string };

export type ListSettings = Pick<Settings, Exclude<StartPageSettingName, "start_page" | "newtab_clock" | "newtab_clock_format" | "newtab_date" | "newtab_command_hint">>;

export type PageReaders = {
    favorite_folders: () => Promise<ReadFolder[]>;
    /** Newest use first. */
    recent_folders: (limit: number) => Promise<ReadFolder[]>;
    tabs: () => Promise<ReadTab[]>;
    account_names: () => Promise<ReadonlyMap<string, string>>;
};

// A list is off unless its flag is true. A max of 0 shows no rows.
const row_cap = (shown: boolean, max: number) => (shown ? max : 0);

/** The second line of a folder card: the account the folder belongs to, so two accounts with an Inbox read apart. */
const folder_row = (folder: ReadFolder, account_names: ReadonlyMap<string, string>): ListRow => ({
    label: folder.name ?? folder.path,
    url: folder.path,
    host: account_names.get(folder.accountId) ?? folder.accountId,
    target: { kind: "folder", folder },
});

// Accounts and the unified-folder root hold no messages themselves, and a search folder is not a place to show.
const is_listable_folder = (folder: ReadFolder) => folder.isRoot !== true && folder.isVirtual !== true;

export function folder_rows(folders: readonly ReadFolder[], max: number, account_names: ReadonlyMap<string, string> = new Map()): ListRow[] {
    if (max <= 0) return [];
    return folders.filter(is_listable_folder).slice(0, max).map((folder) => folder_row(folder, account_names));
}

const TAB_KIND_NAMES: Readonly<Record<string, string>> = { mail: "Mail", messageDisplay: "Message", content: "Page", addressBook: "Address book", calendar: "Calendar", tasks: "Tasks", chat: "Chat", special: "Page" };

/** Open tabs in window and tab order. Thunderbird records no time of last use for a tab, so the order is the tab strip's. */
export function open_tab_rows(tabs: readonly ReadTab[], max: number): ListRow[] {
    if (max <= 0) return [];
    return tabs
        .filter((tab): tab is ReadTab & { id: number; windowId: number } => tab.id !== undefined && tab.windowId !== undefined)
        .sort((a, b) => a.windowId - b.windowId || a.index - b.index)
        .slice(0, max)
        .map((tab) => ({
            label: tab.title ?? "",
            url: tab.url ?? "",
            host: TAB_KIND_NAMES[tab.type ?? ""] ?? tab.type ?? "Tab",
            target: { kind: "tab", tab_id: tab.id, window_id: tab.windowId },
        }));
}

/** The lists in the order favorite folders, recent folders, open tabs. A reader that fails leaves its list out, so the clock still draws. */
export async function read_sections(settings: ListSettings, readers: PageReaders): Promise<ListSection[]> {
    const favorite_cap = row_cap(settings.newtab_favorite_folders, settings.newtab_favorite_folders_max);
    const recent_cap = row_cap(settings.newtab_recent_folders, settings.newtab_recent_folders_max);
    const tab_cap = row_cap(settings.newtab_recent_tabs, settings.newtab_recent_tabs_max);
    const names = favorite_cap > 0 || recent_cap > 0 ? await refused_as(readers.account_names(), new Map<string, string>()) : new Map<string, string>();
    const [favorites, recents, tabs] = await Promise.all([
        favorite_cap > 0 ? readers.favorite_folders().then((found) => folder_rows(found, favorite_cap, names)).catch(warn_and_go("start page favorite folders read", [])) : [],
        // Asks for more than the cap, because the roots and search folders it may return drop out of the list.
        recent_cap > 0 ? readers.recent_folders(recent_cap * 2).then((found) => folder_rows(found, recent_cap, names)).catch(warn_and_go("start page recent folders read", [])) : [],
        tab_cap > 0 ? readers.tabs().then((found) => open_tab_rows(found, tab_cap)).catch(warn_and_go("start page open tabs read", [])) : [],
    ]);
    const sections: ListSection[] = [];
    if (favorites.length > 0) sections.push({ title: "Favorite folders", rows: favorites });
    if (recents.length > 0) sections.push({ title: "Recent folders", rows: recents });
    if (tabs.length > 0) sections.push({ title: "Open tabs", rows: tabs });
    return sections;
}

declare const messenger: {
    folders: { query(query: { isFavorite?: boolean; recent?: true; limit?: number }): Promise<ReadFolder[]>; getFolderInfo(folder: ReadFolder): Promise<{ lastUsed?: Date }> };
    tabs: { query(query: object): Promise<ReadTab[]>; getCurrent(): Promise<{ id?: number } | undefined> };
    mailTabs: { query(query: object): Promise<{ id?: number; displayedFolder?: ReadFolder }[]> };
    accounts: { list(): Promise<{ id: string; name: string }[]> };
};

/**
 * The folders last used, newest first, when Thunderbird's own recent query cannot answer. That query reads every folder's summary file and rejects when one folder has none (a folder never opened). Here each folder is asked alone, and one that fails drops out.
 * `last_used` answers the date of a folder's last use, or undefined for one never used.
 */
export async function recent_one_by_one(folders: readonly ReadFolder[], last_used: (folder: ReadFolder) => Promise<Date | undefined>, limit: number): Promise<ReadFolder[]> {
    const used = await Promise.all(folders.filter(is_listable_folder).map((folder) => last_used(folder).then((date) => ({ folder, time: date?.getTime() ?? 0 }), () => ({ folder, time: 0 }))));
    return used.filter((entry) => entry.time > 0).sort((a, b) => b.time - a.time).slice(0, limit).map((entry) => entry.folder);
}

async function read_recent_folders(limit: number): Promise<ReadFolder[]> {
    try {
        return await messenger.folders.query({ recent: true, limit });
    } catch {
        // The native query failed on a folder with no summary file.
        return recent_one_by_one(await messenger.folders.query({}), async (folder) => (await messenger.folders.getFolderInfo(folder)).lastUsed, limit);
    }
}

/** The tabs without the one that shows this page, whose title is the page's own. A mail tab takes the name of its folder, because every mail tab would read "Mail" otherwise. */
async function read_open_tabs(): Promise<ReadTab[]> {
    const [tabs, mail_tabs, current] = await Promise.all([messenger.tabs.query({}), messenger.mailTabs.query({}), messenger.tabs.getCurrent()]);
    const folder_of = new Map(mail_tabs.map((tab) => [tab.id, tab.displayedFolder]));
    return tabs.filter((tab) => tab.id !== current?.id).map((tab) => {
        const folder = folder_of.get(tab.id);
        return folder === undefined ? tab : { ...tab, title: folder.name ?? folder.path };
    });
}

export const messenger_page_readers: PageReaders = {
    favorite_folders: () => messenger.folders.query({ isFavorite: true }),
    recent_folders: read_recent_folders,
    tabs: read_open_tabs,
    account_names: async () => new Map((await messenger.accounts.list()).map((account) => [account.id, account.name])),
};
