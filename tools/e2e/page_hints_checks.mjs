// `f` in the page tabs: labels over the calendar, the settings and the address book, Escape, a key typed after the hold of the page keys, and a pick. Runs at the end of the `pages` kind, or alone with `E2E_ONLY=page_hints`. It takes the helpers of `run.mjs` as arguments, as `pages_checks.mjs` does.
// The routes and click positions are the ones `pages_checks.mjs` measured, copied so that file stays as it is.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CTRL_SHIFT = (key) => ["-M", "ctrl", "-M", "shift", key, "-m", "shift", "-m", "ctrl"];
const SPACES = { calendar: [22, 112], settings: [22, 653] };
// The whole window but the right edge, where an overlay scrollbar fades out on its own.
const WHOLE_WINDOW = "0,0 1264x720";
// The tab strip comes after the window's own toolbar controls, among them the global search bar, whose field sits in a shadow root. Betterbird measured; Thunderbird shows the same bar and is assumed to match.
const MAIL_TAB_LABEL = { thunderbird: "ss", betterbird: "ss" };
// The page keys drop plain keys for 1.5 s after `f`. A key typed later meets the page keys, and only the marker of the pick keeps it from running there.
const PAST_THE_HOLD_MS = 2500;
// The first pick loads the hints bundle, which can take seconds on a cold app.
const WARM_UP_CAP_MS = 8000;

export async function run_page_hints(instance, { check, note, shot, key_and_state, hud_pixels }) {
  const app = instance.app;
  const kind = "pages";
  const tabs_of = async () => (await instance.ask("state")).windows.find((window) => window.type === "normal")?.tabs ?? [];
  await instance.ask("select_tab", 20000, { index: 0 });
  await sleep(500);
  const before = (await tabs_of()).length;

  async function hint_tab({ name, open, leave_field = null, page_pick = null, region = WHOLE_WINDOW }) {
    const slug = name.replace(/\W+/g, "_");
    const pixels = (step) => hud_pixels(instance, `${app}_hints_${slug}_${step}`, region);
    async function open_tab() {
      await open();
      await sleep(3000);
      if ((await tabs_of()).length !== before + 1) return false;
      if (leave_field) {
        await leave_field();
        await sleep(800);
      }
      return true;
    }
    // One round of labels first: the first pick loads the bundle, and a click above leaves a hover mark that the labels end. The reference is taken once the labels show and are gone again. A tab that never shows them takes no keys at all, which a click-opened Betterbird calendar sometimes does with no `f` either, so the tab is opened once more.
    // Returns the reference pixels, or the name of the step that failed.
    async function warm_up() {
      const unlabelled = await pixels("warm_before");
      await instance.press(["f"]);
      // Two equal reads in a row: the labels are drawn in full, not a frame on the way.
      const labelled = await poll_pixels((now, last) => now !== unlabelled && now === last);
      if (labelled === null) return { failed: "f labels" };
      await instance.press(["-k", "Escape"]);
      const unlabelled_again = await poll_pixels((now, last) => now !== labelled && now === last);
      if (unlabelled_again === null) return { failed: "Escape removes the labels of" };
      // The page keys drop plain keys for 1.5 s after `f`, so the next `f` waits that out.
      await sleep(PAST_THE_HOLD_MS);
      return { plain: unlabelled_again };
    }
    const poll_pixels = async (done) => {
      let last = null;
      for (const began = Date.now(); Date.now() - began < WARM_UP_CAP_MS; await sleep(250)) {
        const now = await pixels("warm");
        if (done(now, last)) return now;
        last = now;
      }
      return null;
    };
    if (!(await open_tab())) return check(app, kind, `hints: the ${name} tab opens`, false, `tabs ${(await tabs_of()).length}`);
    let warmed = await warm_up();
    if (warmed.failed === "f labels") {
      note(app, kind, `hints: the ${name} tab showed no labels on its first f, opened again`, "the keys did not reach the tab");
      await instance.ask("remove_tab", 20000, { index: before });
      await sleep(1000);
      warmed = (await open_tab()) ? await warm_up() : { failed: "a second open shows" };
    }
    const plain = warmed.plain;
    if (plain === undefined) {
      check(app, kind, `hints: ${warmed.failed} the ${name} tab (warm-up)`, false);
      if ((await tabs_of()).length > before) await instance.ask("remove_tab", 20000, { index: before });
      return instance.ask("select_tab", 20000, { index: 0 });
    }

    await instance.press(["f"]);
    await sleep(1000);
    check(app, kind, `hints: f labels the ${name} tab`, (await pixels("labels")) !== plain);
    await shot(`hints_${slug}`, `${name} tab after f: a label on each control of the window and the page`);
    await instance.press(["-k", "Escape"]);
    await sleep(800);
    check(app, kind, `hints: Escape removes the labels of the ${name} tab`, (await pixels("escaped")) === plain);

    // `q` starts no label, so it ends the labels and is swallowed. With the page keys in charge it would close the tab.
    await instance.press(["f"]);
    await sleep(PAST_THE_HOLD_MS);
    check(app, kind, `hints: the ${name} labels still show past the hold`, (await pixels("past_hold")) !== plain);
    const after_q = await key_and_state(instance, ["q"], 1500);
    const open_tabs = (after_q.windows.find((window) => window.type === "normal")?.tabs ?? []).length;
    check(app, kind, `hints: q typed past the hold while the ${name} labels show closes no tab`, open_tabs === before + 1, `tabs ${open_tabs}, expected ${before + 1}`);
    check(app, kind, `hints: that q removes the labels of the ${name} tab`, (await pixels("q_ended")) === plain);

    if (page_pick) {
      const region_before = await hud_pixels(instance, `${app}_hints_${slug}_page_pick_before`, page_pick.region);
      await instance.press(["f"]);
      await sleep(1000);
      for (const letter of page_pick.label) await instance.press([letter]);
      await sleep(1000);
      check(app, kind, `hints: the label ${page_pick.label} in the ${name} tab ${page_pick.does}`, (await hud_pixels(instance, `${app}_hints_${slug}_page_pick_after`, page_pick.region)) !== region_before);
      await shot(`hints_${slug}_page_pick`, `${name} tab after the label ${page_pick.label}: it ${page_pick.does}`);
    }

    // `; c` and the label `ss` opens a menu where the label names a control of the page: in the address book it is a row of the book list, in about:addons a control of the page. In the calendar and settings tabs the same label names the mail tab of the strip, whose menu did not open when measured, so those two tabs are left out. The menu hangs below the tab strip, outside the small regions some tabs read, so these reads take the whole window.
    if (page_pick) {
      await sleep(PAST_THE_HOLD_MS);
      const whole = (step) => hud_pixels(instance, `${app}_hints_${slug}_${step}`, WHOLE_WINDOW);
      const whole_plain = await whole("context_plain");
      await instance.press([";"]);
      await instance.press(["c"]);
      await sleep(1000);
      for (const letter of MAIL_TAB_LABEL[app]) await instance.press([letter]);
      await sleep(1500);
      const context_open = await whole("context_open");
      await shot(`hints_${slug}_context`, `${name} tab after ; c and the label ${MAIL_TAB_LABEL[app]}: the context menu is open`);
      await instance.press(["-k", "Escape"]);
      await sleep(800);
      check(app, kind, `hints: ; c and the label ${MAIL_TAB_LABEL[app]} in the ${name} tab open a menu`, context_open !== whole_plain, "the window did not differ with the menu open");
      await sleep(PAST_THE_HOLD_MS);
    }

    // The label of the mail tab on the tab strip, read from the shots. A pick of it selects the mail tab: the act of a pick in a page tab.
    await instance.press(["f"]);
    await sleep(1000);
    for (const letter of MAIL_TAB_LABEL[app]) await instance.press([letter]);
    await sleep(1000);
    const picked = (await instance.ask("state")).windows.find((window) => window.type === "normal")?.tabs ?? [];
    check(app, kind, `hints: the label ${MAIL_TAB_LABEL[app]} in the ${name} tab selects the mail tab`, picked.length === before + 1 && picked.findIndex((tab) => tab.active) === 0, `tabs ${JSON.stringify(picked.map((tab) => `${tab.type}${tab.active ? "*" : ""}`))}`);
    await shot(`hints_${slug}_picked`, `the mail tab after the label ${MAIL_TAB_LABEL[app]} was typed in the ${name} tab, no labels left`);

    await instance.ask("select_tab", 20000, { index: before });
    await sleep(800);
    await key_and_state(instance, ["q"], 2000);
    if ((await tabs_of()).length !== before) {
      await instance.ask("remove_tab", 20000, { index: before });
      await sleep(1000);
    }
    await instance.ask("select_tab", 20000, { index: 0 });
    await sleep(500);
  }

  // The week grid draws a line at the current time, which moves each minute, so the calendar compares the part of the window above the grid.
  await hint_tab({ name: "calendar", open: () => instance.click(...SPACES.calendar), region: "0,0 1264x320" });
  // The search field of each of these two has the focus on open, and `f` typed there is text. The clicks are those of `pages_checks.mjs`.
  await hint_tab({ name: "settings", open: () => instance.click(...SPACES.settings), leave_field: async () => { await instance.click(160, 321); await sleep(500); await instance.click(1220, 450); } });
  await hint_tab({ name: "address book", open: () => instance.press(CTRL_SHIFT("b")), leave_field: () => instance.click(165, 151), page_pick: { label: "da", does: "selects the Personal Address Book row of its page", region: "45,130 240x100" } });
  // The side panel categories are `moz-page-nav-button` hosts with their button in a shadow root, so a flat scan labels none of them. The region is the three category rows, clear of the spaces bar, so it stays plain while the page labels none of them.
  await hint_tab({ name: "about:addons", open: async () => { await instance.press(["g"]); await instance.press(["p"]); await instance.press(["a"]); }, region: "50,150 280x150", page_pick: { label: "sk", does: "switches to the Themes list", region: "340,90 700x100" } });
  check(app, kind, "hints: the app survived the page hint checks", instance.exited() === null);
}
