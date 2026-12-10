// The bridge `run` path into the front tab of the main window: the motions and selection commands through `keys.act`, the page scrolls through `pages.act`, the last focused main window as the target, the fixed refusals for a wrong front tab, and the closed ids that answer their reason.

import { existsSync } from "node:fs";
import { sleep, main_window_tabs, tab_count_is, same } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { start_web_fixture } from "../web_fixture.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, bridge_cli, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge", "motions", "visual"];

const NOT_MAIL_TAB = "the front tab is not the mail tab";
const IS_MAIL_TAB = "the front tab is the mail tab";

const ids_of = (state) => state.selected.map((message) => message.header_id);
const focused_id = (state) => state.windows.find((window) => window.focused === true)?.id ?? null;
const main_windows = (state) => state.windows.filter((window) => window.type === "normal");
const compose_windows = (state) => state.windows.filter((window) => window.type === "messageCompose");

async function run_bridge_chrome(instance, ctx) {
  const { check, note, open_inbox, barrier, wait_for_state, piece_dir } = ctx;
  const app = instance.app;
  const kind = "bridge";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) {
    note(app, kind, "bridge chrome not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
    return;
  }
  const { desertfox, run, show, refused_with } = bridge_cli(piece_dir);
  const fixture = await start_web_fixture();
  try {
    await run_rows(instance, { check, note, open_inbox, barrier, wait_for_state, app, kind, desertfox, run, show, refused_with, fixture });
  } finally {
    await fixture.close();
  }
}

async function run_rows(instance, { check, note, open_inbox, barrier, wait_for_state, app, kind, desertfox, run, show, refused_with, fixture }) {
  const focus_window = async (id) => {
    await instance.ask("focus_window", 20000, { windowId: id });
    return wait_for_state(instance, { what: `window ${id} to take the focus`, until: (state) => focused_id(state) === id, show: (state) => `focused ${focused_id(state)}`, timeout_ms: 10000 });
  };
  const selects = (what, rows) => ({ what: `the selection to be ${what}`, until: (state) => same(ids_of(state), rows), show: (state) => `selected ${ids_of(state).join(" ")}`, timeout_ms: 8000 });

  await open_inbox(instance);
  // z R opens every thread, so each row is one message.
  await instance.press(["z"]);
  await instance.press(["R"]);
  await barrier(instance);
  let connected = desertfox("state");
  for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
    await sleep(500);
    connected = desertfox("state");
  }
  check(app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected));
  if (connected.status !== 0) return;

  // 1. Motions in the mail tab, from the top.
  let state = await instance.ask("state");
  const rows = state.listed;
  check(app, kind, "the Inbox lists enough rows for the motions", rows.length >= 6, `${rows.length} rows`);
  let answer = run("motion.top");
  state = await wait_for_state(instance, selects("the first row", [rows[0]]));
  check(app, kind, "run motion.top selects the first row", answer.status === 0 && same(ids_of(state), [rows[0]]), `${show(answer)}, selected ${ids_of(state).join(" ")}`);
  answer = run("motion.down");
  state = await wait_for_state(instance, selects("the second row", [rows[1]]));
  check(app, kind, "run motion.down moves to the next row", answer.status === 0 && same(ids_of(state), [rows[1]]), `${show(answer)}, selected ${ids_of(state).join(" ")}`);
  answer = run("motion.up");
  state = await wait_for_state(instance, selects("the first row again", [rows[0]]));
  check(app, kind, "run motion.up moves to the row above", answer.status === 0 && same(ids_of(state), [rows[0]]), `${show(answer)}, selected ${ids_of(state).join(" ")}`);
  answer = run("motion.bottom");
  state = await wait_for_state(instance, selects("the last row", [rows.at(-1)]));
  check(app, kind, "run motion.bottom selects the last row", answer.status === 0 && same(ids_of(state), [rows.at(-1)]), `${show(answer)}, selected ${ids_of(state).join(" ")}`);
  run("motion.top");
  await wait_for_state(instance, selects("the first row", [rows[0]]));

  // 2. Visual mode: a run starts it, runs and keys extend the one range, and a run ends it.
  answer = run("visual.toggle");
  check(app, kind, "run visual.toggle answers ok", answer.status === 0, show(answer));
  run("motion.down");
  state = await wait_for_state(instance, selects("two rows", rows.slice(0, 2)));
  await instance.press(["j"]);
  state = await wait_for_state(instance, selects("three rows after a key j in the mode a run started", rows.slice(0, 3)));
  check(app, kind, "a run and a key share one visual range", same(ids_of(state), rows.slice(0, 3)), `selected ${ids_of(state).join(" ")}`);
  run("motion.down");
  state = await wait_for_state(instance, selects("four rows", rows.slice(0, 4)));
  answer = run("visual.toggle");
  check(app, kind, "run visual.toggle ends the mode and keeps the range", answer.status === 0 && same(ids_of(state), rows.slice(0, 4)), `${show(answer)}, selected ${ids_of(state).join(" ")}`);
  run("motion.down");
  await sleep(1200);
  state = await instance.ask("state");
  check(app, kind, "after the mode ended a motion moves only the cursor and the range stays", same(ids_of(state), rows.slice(0, 4)), `selected ${ids_of(state).join(" ")}`);
  answer = run("select.toggle");
  state = await wait_for_state(instance, selects("five rows after select.toggle", rows.slice(0, 5)));
  check(app, kind, "run select.toggle adds the row under the cursor to the pick", answer.status === 0 && same(ids_of(state), rows.slice(0, 5)), `${show(answer)}, selected ${ids_of(state).join(" ")}`);
  await instance.press(["-k", "Escape"]);
  state = await wait_for_state(instance, { what: "Escape to drop the pick to one row", until: (current) => current.selected.length === 1, show: (current) => `selected ${ids_of(current).join(" ")}`, timeout_ms: 8000 });
  run("motion.top");
  await wait_for_state(instance, selects("the first row", [rows[0]]));

  // 3. A compose window in front: the run reaches the main window behind.
  await instance.press(["c"]);
  state = await wait_for_state(instance, { what: "a compose window", until: (now) => compose_windows(now).length === 1, timeout_ms: 20000 });
  await sleep(1000);
  state = await instance.ask("state");
  check(app, kind, "the compose window is in front", focused_id(state) === compose_windows(state)[0]?.id, `focused ${focused_id(state)}`);
  // The helper reads no mail tab while a compose window is in front, so the selection is read once the main window is back.
  answer = run("motion.down");
  await sleep(1500);
  await instance.ask("close_compose");
  await wait_for_state(instance, { what: "no compose window", until: (now) => compose_windows(now).length === 0, timeout_ms: 10000 });
  const first_main = main_windows(await instance.ask("state"))[0]?.id;
  await focus_window(first_main);
  state = await wait_for_state(instance, selects("the second row after a run with a compose window in front", [rows[1]]));
  check(app, kind, "run motion.down with a compose window in front moved the list of the main window behind", answer.status === 0 && same(ids_of(state), [rows[1]]), `${show(answer)}, selected ${ids_of(state).join(" ")}`);
  run("motion.top");
  await wait_for_state(instance, selects("the first row", [rows[0]]));

  // 4. Two main windows: the last focused one is the target, so the first window's list stays where it was.
  const second_main = (await instance.ask("open_normal_window", 20000)).opened;
  await wait_for_state(instance, { what: "a second main window", until: (now) => main_windows(now).length === 2, timeout_ms: 20000 });
  await focus_window(second_main);
  await sleep(1500);
  const second_answer = run("motion.down");
  await sleep(1500);
  note(app, kind, "run motion.down with a second main window in front", show(second_answer));
  await instance.ask("close_normal_window", 20000, { id: second_main });
  await wait_for_state(instance, { what: "the second main window to close", until: (now) => main_windows(now).length === 1, timeout_ms: 10000 });
  await focus_window(first_main);
  await sleep(1500);
  state = await instance.ask("state");
  check(app, kind, "run motion.down with the second window in front answered ok and left the first window's selection alone", second_answer.status === 0 && same(ids_of(state), [rows[0]]), `selected ${ids_of(state).join(" ")}`);
  answer = run("motion.down");
  state = await wait_for_state(instance, selects("the second row in the first window", [rows[1]]));
  check(app, kind, "with the first window the last focused again, run motion.down moves its list", answer.status === 0 && same(ids_of(state), [rows[1]]), `${show(answer)}, selected ${ids_of(state).join(" ")}`);

  // 5. The mail tab in front refuses a page scroll.
  answer = run("page.scroll_down");
  check(app, kind, "run page.scroll_down with the mail tab in front answers the fixed refusal", refused_with(answer, IS_MAIL_TAB), show(answer));

  // 6. Another add-on's page in a tab: page scrolls reach it, and a motion is refused.
  const shown_from = fixture.log.length;
  await instance.ask("open_helper_page", 20000, { log: fixture.port });
  await wait_for_state(instance, tab_count_is(2));
  for (let waited = 0; waited < 8000 && !fixture.log.slice(shown_from).some((entry) => entry.kind === "pageshow"); waited += 200) await sleep(200);
  await sleep(1500);
  const scroll_y = () => fixture.log.filter((entry) => entry.kind === "scroll").at(-1)?.scroll_y ?? 0;
  const scroll_reaches = async (wanted) => {
    for (let waited = 0; waited < 8000 && !wanted(scroll_y()); waited += 200) await sleep(200);
    return scroll_y();
  };
  answer = run("page.bottom");
  const at_bottom = await scroll_reaches((y) => y > 0);
  check(app, kind, "run page.bottom scrolls the page of the tab in front", answer.status === 0 && at_bottom > 0, `${show(answer)}, scrollY ${at_bottom}`);
  answer = run("page.top");
  const at_top = await scroll_reaches((y) => y === 0);
  check(app, kind, "run page.top scrolls the page back to the top", answer.status === 0 && at_top === 0, `${show(answer)}, scrollY ${at_top}`);
  answer = run("page.scroll_down");
  const one_line = await scroll_reaches((y) => y > 0);
  check(app, kind, "run page.scroll_down scrolls the page by a line", answer.status === 0 && one_line > 0, `${show(answer)}, scrollY ${one_line}`);
  const before_refused = ids_of(await instance.ask("state"));
  answer = run("motion.down");
  check(app, kind, "run motion.down with a page tab in front answers the fixed refusal", refused_with(answer, NOT_MAIL_TAB), show(answer));
  answer = run("visual.toggle");
  check(app, kind, "run visual.toggle with a page tab in front answers the fixed refusal", refused_with(answer, NOT_MAIL_TAB), show(answer));
  check(app, kind, "the refused motion moved no row", same(ids_of(await instance.ask("state")), before_refused), `selected ${before_refused.join(" ")}`);
  await instance.ask("reset_tabs", 20000);
  await wait_for_state(instance, tab_count_is(1));

  // 7. The closed commands answer their written reason.
  for (const id of ["pane.resize_mode", "mode.insert", "mode.escape", "menu.down"]) {
    answer = run(id);
    check(app, kind, `run ${id} answers its closed reason`, refused_with(answer, `${id} is closed to the bridge:`), show(answer));
  }
  answer = run("repeat.last");
  check(app, kind, "run repeat.last stays on the never-list", refused_with(answer, "repeat.last never runs through the bridge"), show(answer));
  check(app, kind, "the mail tab is still the front tab after the refusals", main_window_tabs(await instance.ask("state")).length === 1);
}

export const piece = {
  kind: "bridge",
  section: "chrome",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run: (instance, ctx) => run_bridge_chrome(instance, ctx),
};
