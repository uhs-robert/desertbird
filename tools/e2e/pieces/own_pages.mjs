// DesertBird's own pages: the xpi is a copy whose background page opens the Settings or help page when the helper add-on sends the page name.

import { sleep, CTRL_SHIFT, KEY_LIST_REGION, back_to, main_window_tabs, PAINT_MARGIN_MS, CHROME_TAB_MARGIN_MS, tab_count_is, active_is, last_tab_loaded } from "../predicates.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";

export const areas = ["own_pages", "theme", "message_body", "hud", "cmdline", "pages"];

// The background of the copy opens a page by name, and answers `settings` with what is stored, which the helper add-on cannot read itself.
const OWN_PAGES_SCRIPT = `messenger.runtime.onMessageExternal.addListener((name) => name === "settings" ? messenger.storage.local.get("desertbird_settings").then((stored) => stored.desertbird_settings ?? {}) : (name === "help" ? messenger.tabs.create({ url: messenger.runtime.getURL("help/home.html#/commands") }) : messenger.runtime.openOptionsPage()).then(() => true));\n`;

// The labels of the sidebar links to two Settings sections, and of the first boxes under each, read from the shots of the labels.
const KEYS_SECTION_LABEL = "al";
const LAYOUT_BOX_LABEL = "ds";
const COMPOSE_SECTION_LABEL = "ss";
const EDITOR_BOX_LABEL = "da";
// The only target of the grant page is its button.
const GRANT_BUTTON_LABEL = "a";
// Where Thunderbird draws a permission prompt, under the toolbar button.
const PROMPT_REGION = "720,40 470x150";
// The page keys drop plain keys for 1.5 s after `f`.
const PAST_THE_HOLD_MS = 2500;

async function type_label(instance, label) {
  await instance.press(["f"]);
  await sleep(1500);
  for (const letter of label) await instance.press([letter]);
  await sleep(PAST_THE_HOLD_MS);
}

// `f` must tick a box once: a second click, as from the label around it, would put the stored value back.
async function check_checkbox_picks(instance, { report, check, wait_for_state, hud_pixels }, { before, open_page }) {
  const app = instance.app;
  const kind = "own_pages";
  const stored = async () => (await instance.ask("open_own_page", 20000, { page: "settings" })).opened;
  const shot = async (name, line) => { const path = await instance.shot(`${app}_${name}`); report.shots.push({ app, kind, path, name, line }); };
  await open_page("options");
  await type_label(instance, KEYS_SECTION_LABEL);
  const unticked_from = (await stored()).layout_fallback;
  await type_label(instance, LAYOUT_BOX_LABEL);
  await shot("options_box_picked", "Settings, Keys and hints: the non-Latin keyboard layout box is now unticked");
  const unticked_to = (await stored()).layout_fallback;
  check(app, kind, "f unticks a Settings checkbox and the value is stored", unticked_from !== false && unticked_to === false, `layout_fallback ${unticked_from} then ${unticked_to}`);
  await type_label(instance, COMPOSE_SECTION_LABEL);
  const no_prompt = await hud_pixels(instance, `${app}_options_no_prompt`, PROMPT_REGION);
  await type_label(instance, EDITOR_BOX_LABEL);
  await shot("options_permission_prompt", "Settings, Compose after f on the external editor box: Thunderbird asks for the permission");
  check(app, kind, "f on a permission checkbox raises the permission prompt", (await hud_pixels(instance, `${app}_options_prompt`, PROMPT_REGION)) !== no_prompt);
  await instance.press(["-k", "Escape"]);
  await instance.ask("remove_tab", 20000, { index: before });
  await wait_for_state(instance, tab_count_is(before));
}

// The grant page takes the page keys too: the window keys cannot label a page of the add-on.
async function check_grant_page(instance, { report, check, wait_for_state, wait_window_focus, key_and_state, hud_pixels }, { before }) {
  const app = instance.app;
  const kind = "own_pages";
  const shot = async (name, line) => { const path = await instance.shot(`${app}_${name}`); report.shots.push({ app, kind, path, name, line }); };
  await instance.press([":"]);
  await sleep(1500);
  await instance.press(["permissions.grant nativeMessaging"]);
  await sleep(500);
  await instance.press(["-k", "Return"]);
  await wait_for_state(instance, last_tab_loaded(before + 1));
  await sleep(PAINT_MARGIN_MS);
  await wait_window_focus(instance);
  const plain = await hud_pixels(instance, `${app}_grant_plain`, "400,260 200x80");
  await instance.press(["f"]);
  await sleep(1500);
  await shot("grant_hints", "grant page after f: a label on the Grant button");
  check(app, kind, "f labels the button of the grant page", (await hud_pixels(instance, `${app}_grant_labels`, "400,260 200x80")) !== plain);
  const no_prompt = await hud_pixels(instance, `${app}_grant_no_prompt`, PROMPT_REGION);
  for (const letter of GRANT_BUTTON_LABEL) await instance.press([letter]);
  await sleep(PAST_THE_HOLD_MS);
  await shot("grant_prompt", "grant page after the label: Thunderbird asks for the permission");
  check(app, kind, "the label of the Grant button raises the permission prompt", (await hud_pixels(instance, `${app}_grant_prompt_region`, PROMPT_REGION)) !== no_prompt);
  await instance.press(["-k", "Escape"]);
  await sleep(1000);
  const closed = await key_and_state(instance, ["q"], tab_count_is(before));
  check(app, kind, "q closes the grant page", main_window_tabs(closed).length === before, `tabs ${main_window_tabs(closed).length}, expected ${before}`);
}

// DesertBird's own pages run the message keys themselves: q closes the page tab, and q typed in an option input stays text.
async function run_own_pages(instance, ctx) {
  const { report, check, open_inbox, wait_for_state, wait_window_focus, open_key_list, key_and_state, hud_pixels, wait_pixels, close_command_line } = ctx;
  const app = instance.app;
  const kind = "own_pages";
  await open_inbox(instance);
  const shot = async (name, line) => { const path = await instance.shot(`${app}_${name}`); report.shots.push({ app, kind, path, name, line }); return path; };
  const tab_count = async () => main_window_tabs(await instance.ask("state")).length;
  const before = await tab_count();
  const open_page = async (page) => {
    const reply = await instance.ask("open_own_page", 20000, { page });
    const opened = await wait_for_state(instance, last_tab_loaded(before + 1));
    await sleep(PAINT_MARGIN_MS);
    await wait_window_focus(instance);
    check(app, kind, `the ${page} page opens in a tab`, main_window_tabs(opened).length === before + 1, `reply ${JSON.stringify(reply)}`);
  };
  // A page nobody clicked yet: its first keys must work, so j scrolls it and q closes it.
  for (const page of ["options", "help"]) {
    await open_page(page);
    const page_region = "0,150 1260x480";
    const page_before = await hud_pixels(instance, `${app}_${page}_unclicked_before`, page_region);
    for (let count = 0; count < 5; count++) await instance.press(["j"]);
    await sleep(500);
    check(app, kind, `j scrolls the ${page} page with no click first`, (await hud_pixels(instance, `${app}_${page}_unclicked_after`, page_region)) !== page_before);
    const closed = await key_and_state(instance, ["q"], tab_count_is(before));
    check(app, kind, `q closes the ${page} page with no click first`, main_window_tabs(closed).length === before, `tabs ${main_window_tabs(closed).length}, expected ${before}`);
    if (main_window_tabs(closed).length !== before) await instance.ask("remove_tab", 20000, { index: before });
  }
  for (const page of ["options", "help"]) {
    await open_page(page);
    // A click on empty page area puts the focus in the page document, as a user's first click does.
    await instance.click(1150, 450);
    await sleep(500);
    const closed = await key_and_state(instance, ["q"], tab_count_is(before));
    check(app, kind, `q closes the ${page} page`, main_window_tabs(closed).length === before, `tabs ${main_window_tabs(closed).length}, expected ${before}`);
  }
  // `/` sends the find to the page through tabs.sendMessage. A refusal shows a toast in the strip below the page, so the strip staying unchanged and the selection on screen show the page took the find.
  await open_page("options");
  await instance.click(1150, 450);
  await sleep(500);
  // The page scrolls to the match and draws under the strip, so a first find moves it and the compared find starts from the scrolled page, after any toast of the first has gone.
  const find_menu_keys = async () => {
    await instance.press(["/"]);
    await sleep(1500);
    await instance.press(["Keys that move the selection"]);
    await sleep(400);
    await instance.press(["-k", "Return"]);
    await sleep(1500);
  };
  await find_menu_keys();
  await sleep(7000);
  const strip_before_find = await hud_pixels(instance, `${app}_own_find_before`);
  await find_menu_keys();
  await shot("options_find", "Settings page after / and Keys that move the selection: the Menu keys text is selected");
  check(app, kind, "/ finds text on the Settings page with no refusal toast", (await hud_pixels(instance, `${app}_own_find_after`)) === strip_before_find);
  await instance.ask("remove_tab", 20000, { index: before });
  await wait_for_state(instance, tab_count_is(before));
  // A click on the first setting (which_key_delay_ms), a text input, under the intro of the first group.
  await open_page("options");
  await instance.click(590, 424);
  await sleep(500);
  await shot("options_input_focused", "Settings page with the first control focused");
  const typed = await key_and_state(instance, ["q"], 1500);
  check(app, kind, "q in an options input does not close the tab", main_window_tabs(typed).length === before + 1, `tabs ${main_window_tabs(typed).length}`);
  // Step 0 of the page keys: a keydown aimed at a remote page reaches the main-window listener. Alt+q closes the Settings tab with an input focused, and the page itself cannot have done it.
  const chord_closed = await key_and_state(instance, ["-M", "alt", "q", "-m", "alt"], tab_count_is(before));
  check(app, kind, "Alt+q closes a remote page tab, input focused", main_window_tabs(chord_closed).length === before, `tabs ${main_window_tabs(chord_closed).length}, expected ${before}`);
  await instance.ask("select_tab", 20000, { index: 0 });
  await wait_for_state(instance, active_is(0));
  await check_checkbox_picks(instance, ctx, { before, open_page });
  await check_grant_page(instance, ctx, { before });
  // The readable tabs take q, : and g? (help) through the main-window runtime. Each opens by its Thunderbird shortcut.
  // The address book focuses its search field, which keeps q as text, so a click on the folder list or the grid first puts the focus in the tab as a user's click does. g ? shows the root key list, and the next key removes it.
  for (const [name, open, click_at] of [["address book", () => instance.press(CTRL_SHIFT("b")), [165, 151]], ["calendar", () => instance.click(22, 112), [700, 400]]]) {
    await open();
    const opened = await wait_for_state(instance, last_tab_loaded(before + 1));
    await sleep(CHROME_TAB_MARGIN_MS);
    await wait_window_focus(instance);
    check(app, kind, `the ${name} tab opens`, main_window_tabs(opened).length === before + 1, `tabs ${main_window_tabs(opened).length}`);
    await instance.click(...click_at);
    await sleep(500);
    await shot(`${name.replace(" ", "_")}_tab`, `${name} tab before the keys`);
    const list_before = await hud_pixels(instance, `${app}_${name}_list_before`, KEY_LIST_REGION);
    const { helped, list_shown } = await open_key_list(instance, { slug: name.replace(" ", "_"), list_before });
    check(app, kind, `Alt+? opens no tab from the ${name} tab`, main_window_tabs(helped).length === before + 1, `tabs ${main_window_tabs(helped).length}, expected ${before + 1}`);
    check(app, kind, `Alt+? shows the key list in the ${name} tab`, list_shown !== list_before);
    await shot(`${name.replace(" ", "_")}_key_list`, `${name} tab after Alt+?: the root key list shows`);
    await instance.press(["-k", "Escape"]);
    const list_gone = await wait_pixels(instance, `the key list of the ${name} tab to go`, `${app}_${name}_list_gone`, KEY_LIST_REGION, back_to(list_before), { timeout_ms: 3000 });
    check(app, kind, `the next key removes the key list in the ${name} tab`, list_gone === list_before);
    await instance.press([":"]);
    await sleep(1500);
    await shot(`${name.replace(" ", "_")}_cmdline`, `${name} tab after the colon key: the command line shows`);
    await close_command_line(instance);
    const closed_here = await key_and_state(instance, ["q"], tab_count_is(before));
    check(app, kind, `q closes the ${name} tab`, main_window_tabs(closed_here).length === before, `tabs ${main_window_tabs(closed_here).length}, expected ${before}`);
  }
}

export const piece = {
  kind: "own_pages",
  section: "main",
  seeds: {},
  extra_script: OWN_PAGES_SCRIPT,
  deadline_s: LONG_PIECE_DEADLINE_S,
  run: (instance, ctx) => run_own_pages(instance, ctx),
};
