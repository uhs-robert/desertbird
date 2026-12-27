import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";

export interface MailFolder {
    id: string;
    accountId: string;
    path: string;
    specialUse?: string[];
    isRoot?: boolean;
    isVirtual?: boolean;
    isUnified?: boolean;
}

export interface DisplayedFolderApi {
    mailTabs: { query(query: { windowId: number; active: true }): Promise<{ displayedFolder?: MailFolder | null }[]> };
}

/** The folder shown in the active mail tab of the window the key was pressed in. The focused window can change before the handler runs, so the caller passes the window id. */
export async function displayed_folder(api: DisplayedFolderApi, window_id: number): Promise<MailFolder> {
    const [tab] = await api.mailTabs.query({ windowId: window_id, active: true });
    if (!tab?.displayedFolder) throw new RuntimeRefusal("No folder is displayed.");
    return tab.displayedFolder;
}

/** Refuses a command on the shown folder when its key was typed in another one: the keys behind it can change the folder before it runs. `outcome` ends the message. */
export function require_folder_of_key(key_folder_id: string | undefined, folder: MailFolder, outcome: string): void {
    if (key_folder_id !== undefined && key_folder_id !== folder.id) throw new RuntimeRefusal(`Another folder was shown before the command ran, so ${outcome}.`);
}
