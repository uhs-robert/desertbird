// The `start_page` setting in the chrome: DesertBird's own page held as Thunderbird's message pane start page, the old start page given back, and the start page shown on demand.
// Two bundles share it. `experiment/overlay.js`, which loads at every start, takes only the restore, so its `onShutdown` gives the start page back even in a session that never called the `startpage` API. `experiment/startpage.js` (the `startpage` API, loaded on the first call) takes the hold and `cmd_goStartPage`.

import { tabmail_of } from "./platform.ts";
import type { MainWindow } from "./platform.ts";
import { front_about_3pane } from "./view.ts";
import type { About3PaneLike } from "./view.ts";

declare const Services: {
    prefs: {
        getStringPref(name: string, fallback: string): string;
        setStringPref(name: string, value: string): void;
        getBoolPref(name: string): boolean;
        setBoolPref(name: string, value: boolean): void;
        prefHasUserValue(name: string): boolean;
        clearUserPref(name: string): void;
    };
    wm: { getMostRecentWindow(type: string): MainWindow };
    startup: { shuttingDown: boolean };
};

const URL_PREF = "mailnews.start_page.url";
const ENABLED_PREF = "mailnews.start_page.enabled";
/** An add-on pref and not `storage.local`: the restore runs in `onShutdown`, which cannot wait for storage, and an uninstall drops storage. */
const BACKUP_PREF = "extensions.desertbird.start_page_backup";

/** The URL DesertBird wrote, then the user values the two prefs had before it, null where a pref had none (the restore clears it back to the app default). */
type StartPageBackup = [own_url: string, url: string | null, enabled: boolean | null];

const current_url = () => Services.prefs.getStringPref(URL_PREF, "");

function read_backup(): StartPageBackup | null {
    try {
        return JSON.parse(Services.prefs.getStringPref(BACKUP_PREF, ""));
    } catch {
        // No backup, or one that is not JSON.
        return null;
    }
}

/** Makes `own_url` the start page and turns the start page on, after backing up the old values. */
export function hold_start_page(own_url: string): void {
    const prefs = Services.prefs;
    const backup = read_backup();
    const url = current_url();
    // The old backup stays while the pref still holds the URL DesertBird wrote, as after a crash with no restore. Anything else there is the user's own start page, set since. A URL of DesertBird's own never goes into the backup, where it would come back as a dead moz-extension:// address.
    const old_values = backup?.[0] === url ? backup.slice(1) : [prefs.prefHasUserValue(URL_PREF) && url !== own_url ? url : null, prefs.prefHasUserValue(ENABLED_PREF) ? prefs.getBoolPref(ENABLED_PREF) : null];
    prefs.setStringPref(BACKUP_PREF, JSON.stringify([own_url, ...old_values]));
    prefs.setStringPref(URL_PREF, own_url);
    // An untick of "Show the start page" in Thunderbird's settings while DesertBird holds the page is the user's choice, as a changed URL is, so it stays off.
    if (!(backup?.[0] === url && !prefs.getBoolPref(ENABLED_PREF))) prefs.setBoolPref(ENABLED_PREF, true);
}

/** Gives back the backed-up start page and drops the backup. A start page the user set since DesertBird wrote its own stays. */
export function release_start_page(): void {
    const prefs = Services.prefs;
    const backup = read_backup();
    if (backup?.[0] === current_url()) {
        prefs.clearUserPref(URL_PREF);
        if (backup[1] !== null) prefs.setStringPref(URL_PREF, backup[1]);
        // Only a switch that still holds the value DesertBird wrote goes back. One the user turned off stays off.
        if (prefs.getBoolPref(ENABLED_PREF)) {
            prefs.clearUserPref(ENABLED_PREF);
            if (backup[2] !== null) prefs.setBoolPref(ENABLED_PREF, backup[2]);
        }
    }
    prefs.clearUserPref(BACKUP_PREF);
}

/** For `onShutdown`: a disable, an uninstall and an update give the old start page back. A quit keeps DesertBird's, because Thunderbird shows the start page at the next start before the background can hold it again. */
export function release_start_page_unless_quitting(): void {
    if (!Services.startup.shuttingDown) release_start_page();
}

interface CommandPane extends About3PaneLike {
    commandController: { isCommandEnabled(name: string): boolean; doCommand(name: string): void };
}

/** Runs `cmd_goStartPage` in the mail tab of the most recent main window. False when another tab is in front or Thunderbird has the command disabled. */
export function go_start_page(): boolean {
    const controller = front_about_3pane<CommandPane>(tabmail_of(Services.wm.getMostRecentWindow("mail:3pane")))?.commandController;
    return !!controller?.isCommandEnabled("cmd_goStartPage") && (controller.doCommand("cmd_goStartPage"), true);
}
