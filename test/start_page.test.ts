import assert from "node:assert/strict";
import { test } from "node:test";
import { fake_prefs, stub_platform } from "./chrome_stubs.ts";
import { START_PAGE_PATH } from "../src/shared/protocol.ts";

const URL_PREF = "mailnews.start_page.url";
const ENABLED_PREF = "mailnews.start_page.enabled";
const BACKUP_PREF = "extensions.desertbird.start_page_backup";
const APP_DEFAULT_URL = "https://start.example/?locale=en";
const BASE = "moz-extension://1111/";
const OWN_URL = `${BASE}${START_PAGE_PATH}`;

type Prefs = ReturnType<typeof fake_prefs>;
const globals = globalThis as unknown as { Services: { prefs: Prefs; startup: { shuttingDown: boolean } } };

/**
 * One Thunderbird profile across several add-on sessions. Each `start` loads both parents as a new add-on start does, and the pref store outlives them.
 * The overlay parent is one module for the whole file, so `start` and `stop` pair up: a session always ends with `stop`, a crash with `crash`.
 */
async function profile(user_values: Record<string, string | boolean> = {}) {
    const prefs = fake_prefs({ [URL_PREF]: APP_DEFAULT_URL, [ENABLED_PREF]: true });
    for (const [name, value] of Object.entries(user_values)) prefs.user.set(name, value);
    const overlay_parent = await import("../src/chrome/parent_overlay.ts");
    const start_parent = await import("../src/chrome/parent_start.ts");
    let platform: ReturnType<typeof stub_platform> | undefined;
    let base = BASE;
    const start = () => {
        platform = stub_platform();
        globals.Services.prefs = prefs;
        const context = { extension: { baseURI: { resolve: (path: string) => `${base}${path}` } } };
        return { ...overlay_parent.get_overlay_api(context as never).overlay, ...start_parent.get_startpage_api(context).startpage };
    };
    /** Ends the session through `onShutdown`. A quit sets `shuttingDown`. A disable, an uninstall and an update do not. */
    const stop = (how: "quit" | "disable" | "uninstall" | "update") => {
        globals.Services.startup.shuttingDown = how === "quit";
        overlay_parent.shutdown();
        start_parent.shutdown();
        platform?.restore();
    };
    /** Ends the session with no `onShutdown`, as a crash does. The listeners still go, so the next session starts clean. */
    const crash = () => {
        globals.Services.prefs = fake_prefs();
        overlay_parent.shutdown();
        platform?.restore();
    };
    const user_url = () => (prefs.user.has(URL_PREF) ? prefs.user.get(URL_PREF) : "(app default)");
    const user_enabled = () => (prefs.user.has(ENABLED_PREF) ? prefs.user.get(ENABLED_PREF) : "(app default)");
    return { prefs, start, stop, crash, user_url, user_enabled, set_base: (next: string) => void (base = next) };
}

test("hold writes the own page and turns the start page on, and a disable gives back the user's values", async () => {
    const run = await profile({ [URL_PREF]: "https://mine.example/", [ENABLED_PREF]: false });
    const api = run.start();
    await api.holdStartPage();
    assert.equal(run.user_url(), OWN_URL);
    assert.equal(run.user_enabled(), true);
    run.stop("disable");
    assert.equal(run.user_url(), "https://mine.example/");
    assert.equal(run.user_enabled(), false);
    assert.equal(run.prefs.prefHasUserValue(BACKUP_PREF), false);
});

test("prefs with no user value go back to the app default, not to a copy of it", async () => {
    const run = await profile();
    await run.start().holdStartPage();
    run.stop("uninstall");
    assert.equal(run.user_url(), "(app default)");
    assert.equal(run.user_enabled(), "(app default)");
    assert.equal(run.prefs.getStringPref(URL_PREF, ""), APP_DEFAULT_URL);
    assert.deepEqual([...run.prefs.user.keys()], []);
});

test("a crash leaves the own page in the pref, and the next start keeps the old backup", async () => {
    const run = await profile({ [URL_PREF]: "https://mine.example/" });
    await run.start().holdStartPage();
    run.crash();
    assert.equal(run.user_url(), OWN_URL);
    await run.start().holdStartPage();
    assert.equal(run.user_url(), OWN_URL);
    run.stop("uninstall");
    assert.equal(run.user_url(), "https://mine.example/");
    assert.equal(run.user_enabled(), "(app default)");
});

test("a quit keeps the own page and the backup, so the next start shows it and a later disable still restores", async () => {
    const run = await profile({ [URL_PREF]: "https://mine.example/" });
    await run.start().holdStartPage();
    run.stop("quit");
    assert.equal(run.user_url(), OWN_URL);
    assert.equal(run.prefs.prefHasUserValue(BACKUP_PREF), true);
    await run.start().holdStartPage();
    run.stop("disable");
    assert.equal(run.user_url(), "https://mine.example/");
});

test("a start page the user sets while DesertBird holds the pref stays at a disable", async () => {
    const run = await profile({ [URL_PREF]: "https://old.example/" });
    await run.start().holdStartPage();
    run.prefs.setStringPref(URL_PREF, "https://new.example/");
    run.stop("disable");
    assert.equal(run.user_url(), "https://new.example/");
    assert.equal(run.prefs.prefHasUserValue(BACKUP_PREF), false);
});

test("a start page the user set before a restart becomes the backup at the next hold", async () => {
    const run = await profile({ [URL_PREF]: "https://old.example/" });
    await run.start().holdStartPage();
    run.prefs.setStringPref(URL_PREF, "https://new.example/");
    run.stop("quit");
    await run.start().holdStartPage();
    assert.equal(run.user_url(), OWN_URL);
    run.stop("disable");
    assert.equal(run.user_url(), "https://new.example/");
});

test("an update gives the start page back at shutdown and the new version holds it again", async () => {
    const run = await profile({ [URL_PREF]: "https://mine.example/" });
    await run.start().holdStartPage();
    run.stop("update");
    assert.equal(run.user_url(), "https://mine.example/");
    await run.start().holdStartPage();
    assert.equal(run.user_url(), OWN_URL);
    run.stop("uninstall");
    assert.equal(run.user_url(), "https://mine.example/");
});

test("no moz-extension address stays behind: the own URL never enters the backup, and a new base after a crash still restores", async () => {
    // The own URL already in the pref with no backup, as when the user pasted it by hand.
    let run = await profile({ [URL_PREF]: OWN_URL });
    await run.start().holdStartPage();
    run.stop("uninstall");
    assert.equal(run.user_url(), "(app default)");

    // A crash, then the add-on comes back under another base address.
    run = await profile({ [URL_PREF]: "https://mine.example/" });
    await run.start().holdStartPage();
    run.crash();
    run.set_base("moz-extension://2222/");
    await run.start().holdStartPage();
    assert.equal(run.user_url(), `moz-extension://2222/${START_PAGE_PATH}`);
    run.stop("uninstall");
    assert.equal(run.user_url(), "https://mine.example/");
});

test("releaseStartPage gives the start page back at once, and does nothing without a backup", async () => {
    const run = await profile({ [URL_PREF]: "https://mine.example/" });
    const api = run.start();
    await api.releaseStartPage();
    assert.equal(run.user_url(), "https://mine.example/");
    await api.holdStartPage();
    await api.releaseStartPage();
    assert.equal(run.user_url(), "https://mine.example/");
    assert.equal(run.prefs.prefHasUserValue(BACKUP_PREF), false);
    run.stop("disable");
    assert.equal(run.user_url(), "https://mine.example/");
});

test("an unreadable backup never brings back the own URL: the hold writes a fresh one", async () => {
    const run = await profile({ [URL_PREF]: "https://mine.example/", [BACKUP_PREF]: "not json" });
    await run.start().holdStartPage();
    run.stop("disable");
    assert.equal(run.user_url(), "https://mine.example/");
});

test("goStartPage runs cmd_goStartPage in the front mail tab of the most recent main window and answers whether it ran", async () => {
    const start_parent = await import("../src/chrome/parent_start.ts");
    const platform = stub_platform();
    const ran: string[] = [];
    const window_with = (mode: string, enabled: boolean) => ({
        document: { getElementById: () => ({ currentTabInfo: { mode: { name: mode }, chromeBrowser: { contentWindow: { commandController: { isCommandEnabled: () => enabled, doCommand: (name: string) => void ran.push(name) } } } } }) },
    });
    const services = globalThis as unknown as { Services: { wm: { getMostRecentWindow?(type: string): unknown } } };
    const api = start_parent.get_startpage_api({ extension: { baseURI: { resolve: (path: string) => path } } }).startpage;
    try {
        services.Services.wm.getMostRecentWindow = (type) => (type === "mail:3pane" ? window_with("mail3PaneTab", true) : null);
        assert.equal(await api.goStartPage(), true);
        assert.deepEqual(ran, ["cmd_goStartPage"]);
        services.Services.wm.getMostRecentWindow = () => window_with("mail3PaneTab", false);
        assert.equal(await api.goStartPage(), false);
        services.Services.wm.getMostRecentWindow = () => window_with("calendar", true);
        assert.equal(await api.goStartPage(), false);
        assert.deepEqual(ran, ["cmd_goStartPage"]);
    } finally {
        platform.restore();
    }
});

test("a user who unticks Thunderbird's start page switch while DesertBird holds it keeps it off at the next start and at a disable", async () => {
    const run = await profile({ [ENABLED_PREF]: false });
    await run.start().holdStartPage();
    assert.equal(run.user_enabled(), true);
    run.prefs.setBoolPref(ENABLED_PREF, false);
    run.stop("quit");
    await run.start().holdStartPage();
    assert.equal(run.user_url(), OWN_URL);
    assert.equal(run.user_enabled(), false);
    run.stop("disable");
    assert.equal(run.user_url(), "(app default)");
    assert.equal(run.user_enabled(), false);
});
