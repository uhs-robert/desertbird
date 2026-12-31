// DesertBird's own pages: the xpi is a copy whose background page opens the Settings or help page when the helper add-on sends the page name.

import { sleep, CTRL_SHIFT, KEY_LIST_REGION, back_to, main_window_tabs, PAINT_MARGIN_MS, CHROME_TAB_MARGIN_MS, tab_count_is, active_is, last_tab_loaded, drawn_since } from "../predicates.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";

export const areas = ["own_pages", "theme", "message_body", "hud", "cmdline", "pages"];

// The background of the copy opens a page by name, and answers what is stored and what is granted, which the helper add-on cannot read itself.
const OWN_PAGES_SCRIPT = `messenger.runtime.onMessageExternal.addListener((name) => name === "stored" ? messenger.storage.local.get(["desertbird_settings", "desertbird_user_keymap"]) : name === "granted" ? messenger.permissions.getAll().then(({ permissions }) => permissions) : (name === "help" ? messenger.tabs.create({ url: messenger.runtime.getURL("help/home.html#/commands") }) : messenger.runtime.openOptionsPage()).then(() => true));\n`;

// The labels of two sidebar links to Settings sections, and of the first box under each, read from the shots of the labels.
const MENU_KEYS_SECTION_LABEL = "sh";
const UNBIND_BOX_LABEL = "da";
const COMPOSE_SECTION_LABEL = "ss";
const EDITOR_BOX_LABEL = "da";
// The only target of the grant page is its button.
const GRANT_BUTTON_LABEL = "a";
// Where labels show: the sidebar of the help site, and the button of the grant page.
const SIDEBAR_REGION = "50,170 180x150";
const GRANT_BUTTON_REGION = "400,260 200x80";
const SETTINGS_PAGE_REGION = "250,150 1000x480";
// Where Thunderbird draws a permission prompt, and its Allow button, whose height follows how the permission's words wrap.
const PROMPT_REGION = "720,40 470x150";
const ALLOW_X = 1146;
const NATIVE_ALLOW_Y = { betterbird: 171, thunderbird: 191 };
const ADDRESS_BOOKS_ALLOW_Y = { betterbird: 171, thunderbird: 173 };
// A prompt ignores a click on Allow for a moment after it shows.
const PROMPT_ARMS_MS = 1000;

function own_page_tools(instance, { report, wait_for, hud_pixels, wait_pixels }) {
  const app = instance.app;
  const ask = async (name) => (await instance.ask("open_own_page", 20000, { page: name })).opened;
  const press_all = async (keys) => { for (const key of keys) await instance.press([key]); };
  const shot = async (name, line) => { const path = await instance.shot(`${app}_${name}`); report.shots.push({ app, kind: "own_pages", path, name, line }); };
  // True when the labels drew in the region.
  const show_labels = async (name, region) => {
    const plain = await hud_pixels(instance, `${app}_${name}_plain`, region);
    await instance.press(["f"]);
    return (await wait_pixels(instance, "the labels to draw", `${app}_${name}_labels`, region, drawn_since(plain))) !== plain;
  };
  // A label of a sidebar link: the page scrolls to the section, which moves what the next labels sit on.
  const go_to_section = async (label) => {
    const unscrolled = await hud_pixels(instance, `${app}_section_before`, SETTINGS_PAGE_REGION);
    await show_labels("section", SIDEBAR_REGION);
    await press_all(label);
    await wait_pixels(instance, "the page to scroll to the section", `${app}_section_after`, SETTINGS_PAGE_REGION, drawn_since(unscrolled));
  };
  const read_until = (what, name, until) => wait_for(instance, what, () => ask(name), until, { soft: true });
  // Picks `label`, which asks for `permission`, and allows it. Returns what is granted then: the proof of which prompt it was.
  const allow_after_pick = async (label, permission, allow_y) => {
    const no_prompt = await hud_pixels(instance, `${app}_${permission}_no_prompt`, PROMPT_REGION);
    await press_all(label);
    await wait_pixels(instance, "the permission prompt to draw", `${app}_${permission}_prompt`, PROMPT_REGION, drawn_since(no_prompt));
    await shot(`${permission}_prompt`, `Thunderbird asks for ${permission} after the label`);
    await sleep(PROMPT_ARMS_MS);
    await instance.click(ALLOW_X, allow_y[app]);
    return read_until(`${permission} to be granted`, "granted", (granted) => granted.includes(permission));
  };
  return { shot, show_labels, go_to_section, press_all, read_until, allow_after_pick };
}

// `f` must tick a box once. The Unbind box sits inside its label, where a second click would take the unbinding back.
async function check_checkbox_picks(instance, ctx, { before, open_page }) {
  const { check, wait_for_state } = ctx;
  const { shot, show_labels, go_to_section, press_all, read_until, allow_after_pick } = own_page_tools(instance, ctx);
  const app = instance.app;
  const kind = "own_pages";
  await open_page("options");
  await go_to_section(MENU_KEYS_SECTION_LABEL);
  const unbound = (stored) => stored.desertbird_user_keymap?.menu?.j === null;
  const bound_before = !unbound(await read_until("what is stored", "stored", () => true));
  await show_labels("unbind", SIDEBAR_REGION);
  await press_all(UNBIND_BOX_LABEL);
  const stored = await read_until("the unbinding to be stored", "stored", unbound);
  await shot("options_box_picked", "Settings, Menu keys: the Unbind box of j is ticked");
  check(app, kind, "f ticks a Settings checkbox and the value is stored", bound_before && unbound(stored), `user keymap ${JSON.stringify(stored.desertbird_user_keymap)}`);
  await go_to_section(COMPOSE_SECTION_LABEL);
  await show_labels("editor", SIDEBAR_REGION);
  const granted = await allow_after_pick(EDITOR_BOX_LABEL, "nativeMessaging", NATIVE_ALLOW_Y);
  const saved = await read_until("the editor setting to be stored", "stored", (now) => now.desertbird_settings?.external_editor === true);
  check(app, kind, "f on the external editor box asks for nativeMessaging, and Allow saves the setting", granted.includes("nativeMessaging") && saved.desertbird_settings?.external_editor === true, `granted ${granted}, external_editor ${saved.desertbird_settings?.external_editor}`);
  await instance.ask("remove_tab", 20000, { index: before });
  await wait_for_state(instance, tab_count_is(before));
}

// The grant page takes the page keys too: the window keys cannot label a page of the add-on.
async function check_grant_page(instance, ctx, { before }) {
  const { check, wait_for_state, wait_window_focus, key_and_state } = ctx;
  const { shot, show_labels, allow_after_pick } = own_page_tools(instance, ctx);
  const app = instance.app;
  const kind = "own_pages";
  await instance.press([":"]);
  await sleep(1500);
  await instance.press(["permissions.grant addressBooks"]);
  await sleep(500);
  await instance.press(["-k", "Return"]);
  await wait_for_state(instance, last_tab_loaded(before + 1));
  await sleep(PAINT_MARGIN_MS);
  await wait_window_focus(instance);
  const labelled = await show_labels("grant", GRANT_BUTTON_REGION);
  await shot("grant_hints", "grant page after f: a label on the Grant button");
  check(app, kind, "f labels the button of the grant page", labelled);
  const granted = await allow_after_pick(GRANT_BUTTON_LABEL, "addressBooks", ADDRESS_BOOKS_ALLOW_Y);
  check(app, kind, "the label of the Grant button asks for the permission of the page", granted.includes("addressBooks"), `granted ${granted}`);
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
