// The start page: DesertBird holds it as the message pane start page, shows the clock and the lists, takes DesertBird keys, and gives the old start page back at an uninstall but not at a quit.
// The old start page is two user prefs in user.js (`OLD_START_PAGE_PREFS`). The helper add-on cannot read prefs, so the checks read `prefs.js` of the profile, which Thunderbird writes soon after a pref changes and at a quit.

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEY_LIST_REGION, drawn_since } from "../predicates.mjs";

export const areas = ["start_page"];

// A copy of the xpi that uninstalls itself on the helper's message. The own pages kind uses the same route to open pages.
const UNINSTALL_SCRIPT = `messenger.runtime.onMessageExternal.addListener((message) => (message === "uninstall" ? messenger.management.uninstallSelf({ showConfirmDialog: false }).then(() => true) : false));\n`;

// The message pane of the 1280x720 window: the right column, right of the thread list.
const MESSAGE_PANE_REGION = "620,100 640x560";

// The command hint under the lists: static text at the bottom of the pane, so the same pixels whenever the page is up (the clock and the lists move). The pane is a column in Thunderbird and a band under the list in Betterbird, so the region spans both.
// The lists below the clock in both layouts. It starts under the clock face, and a list that appears moves the others.
const LISTS_REGION = "620,450 660x220";
// The status bar row, where the mode label gives way to the command line prompt. The page never draws there.
const PROMPT_REGION = "0,696 300x24";
const COMMAND_HINT_REGION = "560,672 520x20";

const pref_in = (profile_dir, name) => {
  const line = readFileSync(join(profile_dir, "prefs.js"), "utf8").split("\n").find((text) => text.startsWith(`user_pref(${JSON.stringify(name)},`));
  return line === undefined ? undefined : JSON.parse(line.slice(line.indexOf(",") + 1, line.lastIndexOf(")")).trim());
};

async function run_start_page(instance, ctx) {
  const { report, check, note, show_folder, hud_pixels, wait_pixels, close_command_line, wait_for } = ctx;
  const { app, profile_dir } = instance;
  const kind = "start_page";
  const shot = async (name, line) => { const path = await instance.shot(`${app}_${name}`); report.shots.push({ app, kind, path, name, line }); return path; };
  const wait_pref = (what, name, until) => wait_for(instance, what, async () => pref_in(profile_dir, name), until, { step_ms: 300, timeout_ms: 15000, soft: true });
  const START_URL_PREF = "mailnews.start_page.url";
  const BACKUP_PREF = "extensions.desertbird.start_page_backup";

  // The first start: the old start page is in the profile, and DesertBird writes its own at startup and backs the old one up.
  const own_url = await wait_pref("DesertBird to write its start page", START_URL_PREF, (value) => typeof value === "string" && value.endsWith("/start/start.html"));
  check(app, kind, "DesertBird writes its own start page address at startup", typeof own_url === "string" && own_url.startsWith("moz-extension://"), `url ${own_url}`);
  const backup = pref_in(profile_dir, BACKUP_PREF);
  check(app, kind, "the old start page is backed up", typeof backup === "string" && JSON.parse(backup)[1] === "about:blank" && JSON.parse(backup)[2] === false, `backup ${backup}`);

  // The old start page is gone from user.js, so after a restart the only source of the values is the backup.
  const user_js = join(profile_dir, "user.js");
  writeFileSync(user_js, readFileSync(user_js, "utf8").split("\n").filter((line) => !line.includes("mailnews.start_page.")).join("\n"));

  // The helper shows the Inbox, because the keys that open it do not reach it in Thunderbird here (the default pieces fail the same way). A folder is what makes the message pane show the start page.
  // The first read of the hint comes before any folder shows, so the page being up is a change from it.
  const hint_before = await hud_pixels(instance, `${app}_hint_before_folder`, COMMAND_HINT_REGION);
  // The fixture folders /Html, /Reading and /Views have no summary file until they show, so Thunderbird's own recent query rejects here and the page reads each folder alone. The Inbox shows below, which builds its file.
  const shown_state = await show_folder(instance, "/Inbox");
  check(app, kind, "the Inbox shows", shown_state.mail_tab?.folder === "/Inbox");
  // The hint is static text at the foot of the page, so its pixels show the page is up. Two equal reads in a row mean it stopped drawing.
  const wait_page_up = async (name) => {
    let last = null;
    return wait_pixels(instance, "the start page to draw and hold still", name, COMMAND_HINT_REGION, (hash) => { const done = hash === last && hash !== hint_before; last = hash; return done; }, { timeout_ms: 10000 });
  };
  const hint_on_folder = await wait_page_up(`${app}_hint_on_folder`);
  check(app, kind, "the start page shows when a folder shows", hint_on_folder !== hint_before);
  // The page loaded before any favorite existed and has not reloaded, so a favorite that appears now got there through an event.
  const lists_before = await hud_pixels(instance, `${app}_lists_before_favorite`, LISTS_REGION);
  note(app, kind, "set_favorite", JSON.stringify(await instance.ask("set_favorite", 20000, { path: "/Inbox" })));
  const lists_after = await wait_pixels(instance, "the favorite folders list to appear on the page", `${app}_lists_after_favorite`, LISTS_REGION, drawn_since(lists_before), { timeout_ms: 10000 });
  check(app, kind, "a new favorite folder appears on the page with no reload", lists_after !== lists_before);
  await shot("start_page_on_folder", "message pane after the Inbox shows and a favorite is set: the start page with the clock and the lists");
  // A second tab: the open tabs list takes it, and the tab strip shows how DesertBird's page named the mail tab.
  await instance.ask("open_content_tab", 20000);
  const lists_with_tab = await wait_pixels(instance, "the open tabs list to take a new tab", `${app}_lists_with_tab`, LISTS_REGION, drawn_since(lists_after), { timeout_ms: 10000 });
  check(app, kind, "a new tab appears in the open tabs list with no reload", lists_with_tab !== lists_after);
  await instance.ask("select_tab", 20000, { index: 0 });
  await wait_page_up(`${app}_hint_tab_back`);
  await shot("start_page_two_tabs_top", "mail tab with the start page and a second tab: the strip names the mail tab by its folder");
  await shot("start_page_two_tabs", "mail tab with the start page and a second tab, as the page shows it after the tab opened (the open tabs list is the third list and may sit below the fold)");
  await instance.ask("remove_tab", 20000, { index: 1 });
  // A click on a row, as a user does, puts the focus in the thread list, which the key needs. The point is on a row in both layouts: Betterbird puts the pane under a two-row list. A message replaces the page.
  await instance.click(500, 152);
  const hint_with_message = await wait_pixels(instance, "a message to replace the start page", `${app}_hint_with_message`, COMMAND_HINT_REGION, (hash) => hash !== hint_on_folder, { timeout_ms: 8000 });
  check(app, kind, "a selected message replaces the start page", hint_with_message !== hint_on_folder);
  // Two presses, as the other pieces type a prefix: one wtype call with both keys drops the second.
  await instance.press(["g"]);
  await instance.press(["h"]);
  const hint_after_gh = await wait_pixels(instance, "the start page to draw over the message", `${app}_hint_after_gh`, COMMAND_HINT_REGION, (hash) => hash === hint_on_folder, { timeout_ms: 8000 });
  check(app, kind, "g h shows the start page over the message", hint_after_gh === hint_on_folder);
  await shot("start_page_after_gh", "message pane after g h: the clock, the date, the lists and the command hint show");

  // The start page is pane 2: `L` (pane.right) and `g m` (pane.focus message) put the focus in it, so `k` reaches the page script and the page stays. In the thread list `k` selects the message above and replaces the page, which the control shows first. The page tree has no pane keys, so a click puts the focus back in the list.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));
  const page_after = async (name, steps) => {
    for (const step of steps) await instance.press(step);
    await settle();
    return hud_pixels(instance, `${app}_${name}`, COMMAND_HINT_REGION);
  };
  const back_to_page_from_list = async () => {
    await instance.click(500, 152);
    await wait_pixels(instance, "a message to replace the start page", `${app}_hint_list_click`, COMMAND_HINT_REGION, (hash) => hash !== hint_on_folder, { timeout_ms: 8000 });
    await instance.press(["g"]);
    await instance.press(["h"]);
    await wait_pixels(instance, "the start page to draw over the message", `${app}_hint_list_gh`, COMMAND_HINT_REGION, (hash) => hash === hint_on_folder, { timeout_ms: 8000 });
  };
  check(app, kind, "control: k in the thread list selects the message above and replaces the start page", (await page_after("hint_control_k", [["k"]])) !== hint_on_folder);
  await back_to_page_from_list();
  check(app, kind, "L from the thread list focuses the start page, so k reaches its script and the page stays", (await page_after("hint_after_L_k", [["L"], ["k"]])) === hint_on_folder);
  await back_to_page_from_list();
  // The which-key panel opens after `g`, and an `m` typed before it drew lost the sequence, so the keys wait.
  await instance.press(["g"]);
  await settle();
  const after_gm_k = await page_after("hint_after_gm_k", [["m"], ["k"]]);
  check(app, kind, "g m focuses the start page, so k reaches its script and the page stays", after_gm_k === hint_on_folder);
  await back_to_page_from_list();

  // A DesertBird key on the page: a click puts the focus in the page, and the colon key opens the command line. The open retries the key while nothing draws.
  await instance.click(800, 560);
  const prompt_before = await hud_pixels(instance, `${app}_start_prompt_before`, PROMPT_REGION);
  await ctx.open_command_line(instance, [":"], { attempts: 3 });
  const prompt_after = await hud_pixels(instance, `${app}_start_prompt_after`, PROMPT_REGION);
  check(app, kind, "the colon key opens the command line from the start page", prompt_after !== prompt_before);
  await shot("start_page_cmdline", "start page after the colon key: the command line shows");
  await close_command_line(instance);

  // A quit keeps the DesertBird start page: the restore reads Services.startup.shuttingDown, which is true there. A quit that restored would leave the old page in prefs.js.
  const pid = instance.app_pid();
  process.kill(-pid, "SIGTERM");
  await wait_for(instance, "the app to quit", async () => instance.exited() !== null, (gone) => gone, { step_ms: 200, timeout_ms: 20000, soft: true });
  const after_quit = pref_in(profile_dir, START_URL_PREF);
  check(app, kind, "a quit leaves the DesertBird start page in the pref (shuttingDown is true in onShutdown)", after_quit === own_url, `url after the quit ${after_quit}`);
  check(app, kind, "a quit keeps the backup", pref_in(profile_dir, BACKUP_PREF) === backup, `backup ${pref_in(profile_dir, BACKUP_PREF)}`);

  // The next start shows the start page with no key, and keeps the backup the quit left.
  await instance.restart();
  await ctx.wait_for_state(instance, { what: "DesertBird to be enabled after the restart", until: (state) => state.desertbird_enabled === true });
  check(app, kind, "a restart keeps the first backup and does not back up the DesertBird address", pref_in(profile_dir, BACKUP_PREF) === backup, `backup ${pref_in(profile_dir, BACKUP_PREF)}`);

  // An uninstall runs onShutdown with shuttingDown false, as a disable does. management.setEnabled is refused for an add-on in the profile folder.
  const sent = await instance.ask("uninstall_desertbird", 20000);
  note(app, kind, "uninstall request", JSON.stringify(sent));
  const restored = await wait_pref("the old start page to come back", START_URL_PREF, (value) => value === "about:blank");
  check(app, kind, "the uninstall gives the old start page address back", restored === "about:blank", `url ${restored}`);
  check(app, kind, "the uninstall gives the old enabled value back", pref_in(profile_dir, "mailnews.start_page.enabled") === false, `enabled ${pref_in(profile_dir, "mailnews.start_page.enabled")}`);
  check(app, kind, "the uninstall drops the backup", pref_in(profile_dir, BACKUP_PREF) === undefined, `backup ${pref_in(profile_dir, BACKUP_PREF)}`);
}

export const piece = {
  kind: "start_page",
  section: "main",
  seeds: { desertbird_settings: { start_page: true, newtab_recent_tabs: true, newtab_favorite_folders: true, newtab_recent_folders: true, newtab_recent_folders_max: 2 } },
  extra_script: UNINSTALL_SCRIPT,
  run: (instance, ctx) => run_start_page(instance, ctx),
};
