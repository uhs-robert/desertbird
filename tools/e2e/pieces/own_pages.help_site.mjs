// The help site (`help/home.html`): it opens, the page keys run on it, and the page hints reach the sidebar links.
export const areas = ["own_pages", "hints"];

import { sleep, main_window_tabs, PAINT_MARGIN_MS, holds_twice, tab_count_is, last_tab_loaded } from "../predicates.mjs";
import { OPEN_HELP_SITE_SCRIPT } from "../seed.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";

// Settle time between closing the labels with Escape and pressing `f` again.
const LABELS_CLOSED_SETTLE_MS = 2500;
const WARM_UP_MS = 4000;
// The sidebar links, right of the window's own rail, which Thunderbird labels too.
const SIDEBAR_REGION = "50,170 180x150";
// The label of the Commands link, the second link in the sidebar (read from the shot of the labels).
const COMMANDS_LABEL = "as";
// The page beside the sidebar, which j scrolls.
const HELP_PAGE_REGION = "250,150 1000x480";

async function run_help_site(instance, ctx) {
  const { report, check, open_inbox, wait_for_state, wait_window_focus, key_and_state, hud_pixels, wait_pixels } = ctx;
  const app = instance.app;
  const kind = "own_pages";
  await open_inbox(instance);
  const before = main_window_tabs(await instance.ask("state")).length;
  const tab_url = async () => main_window_tabs(await instance.ask("state")).at(-1)?.raw?.url ?? "";
  await instance.ask("open_own_page", 20000, { page: "#/" });
  const opened = await wait_for_state(instance, last_tab_loaded(before + 1));
  await sleep(PAINT_MARGIN_MS);
  await wait_window_focus(instance);
  check(app, kind, "the help site opens in a tab", main_window_tabs(opened).length === before + 1);
  const shot = async (name, line) => { const path = await instance.shot(`${app}_${name}`); report.shots.push({ app, kind, path, name, line }); return path; };
  await shot("help_site_home", "help site Home: sidebar with four links and the DesertBird name, the Home page beside it");

  // The tab switch of #244: the keys of an add-on page died right after it. The help site is the last tab, so the mail tab and back is one switch away and one switch back.
  const switch_away_and_back = async () => {
    await instance.ask("select_tab", 20000, { index: 0 });
    // No state tells that the mail tab has settled, so this stays a fixed pause.
    await sleep(800);
    await instance.ask("select_tab", 20000, { index: before });
    await sleep(PAINT_MARGIN_MS);
    await wait_window_focus(instance);
  };
  await switch_away_and_back();

  // A page nobody clicked: f must label the sidebar links. The first f loads the hints bundle, which can take seconds on a cold app, so it runs once and Escape ends it before the checked one.
  const plain = await hud_pixels(instance, `${app}_help_site_plain`, SIDEBAR_REGION);
  await instance.press(["f"]);
  await sleep(WARM_UP_MS);
  await instance.press(["-k", "Escape"]);
  await sleep(LABELS_CLOSED_SETTLE_MS);
  await instance.press(["f"]);
  await sleep(1500);
  const labelled = (await hud_pixels(instance, `${app}_help_site_labels`, SIDEBAR_REGION)) !== plain;
  await shot("help_site_hints", "help site after f: a label on each sidebar link");
  check(app, kind, "f draws labels over the help site sidebar", labelled);
  for (const letter of COMMANDS_LABEL) await instance.press([letter]);
  await sleep(1500);
  const url = await tab_url();
  check(app, kind, `the label ${COMMANDS_LABEL} opens the Commands route`, url.endsWith("#/commands"), `url ${url}`);
  await shot("help_site_commands", "help site after picking the Commands link: the Commands page with its cards");

  // The Home page fits the window, so j scrolls the long Commands page, after a second switch.
  await switch_away_and_back();
  const page_before = await wait_pixels(instance, "the help page to hold still before j", `${app}_help_site_page_before`, HELP_PAGE_REGION, holds_twice(), { timeout_ms: 3000 });
  for (let count = 0; count < 5; count++) await instance.press(["j"]);
  await sleep(500);
  check(app, kind, "j scrolls the help site right after a tab switch", (await hud_pixels(instance, `${app}_help_site_page_after`, HELP_PAGE_REGION)) !== page_before);

  // Quick Start opens in a tab of its own, which `q` closes before the check of the help site tab.
  await instance.ask("open_own_page", 20000, { page: "#/quick-start" });
  await wait_for_state(instance, last_tab_loaded(before + 2));
  await sleep(PAINT_MARGIN_MS);
  await shot("help_site_quick_start", "help site Quick Start: a short tour with a keycap per key and no (not bound) text");
  const quick_start_closed = await key_and_state(instance, ["q"], tab_count_is(before + 1));
  check(app, kind, "q closes the Quick Start tab", main_window_tabs(quick_start_closed).length === before + 1, `tabs ${main_window_tabs(quick_start_closed).length}, expected ${before + 1}`);

  const closed = await key_and_state(instance, ["q"], tab_count_is(before));
  check(app, kind, "q closes the help site tab", main_window_tabs(closed).length === before, `tabs ${main_window_tabs(closed).length}, expected ${before}`);
}

export const piece = {
  kind: "own_pages",
  section: "help_site",
  seeds: {},
  extra_script: OPEN_HELP_SITE_SCRIPT,
  deadline_s: LONG_PIECE_DEADLINE_S,
  run: (instance, ctx) => run_help_site(instance, ctx),
};
