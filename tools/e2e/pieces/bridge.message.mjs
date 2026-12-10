// The bridge `run` path into a shown message: the scroll and find commands through `pages.act`, in the mail tab's pane, a message tab and a message window, with the last focused window as the target, and the fixed refusals.

import { existsSync } from "node:fs";
import { sleep, main_window_tabs, tab_count_is } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, bridge_cli, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge", "message_body"];

const NO_MESSAGE = "no message is shown";
const READING = "reading-plain@fixture.invalid";
const near = (value, expected) => Math.abs(value - expected) <= 2;

const body_of = (state) => state.body ?? { scroll_y: -1, scroll_height: 0, inner_height: 0, selection: "" };
const bottom_of = (body) => body.scroll_height - body.inner_height;
const focused_id = (state) => state.windows.find((window) => window.focused === true)?.id ?? null;
const main_id = (state) => state.windows.find((window) => window.type === "normal")?.id;
const message_windows = (state) => state.windows.filter((window) => window.type === "messageDisplay");
const compose_windows = (state) => state.windows.filter((window) => window.type === "messageCompose");

// A report from a document made after `since`, which `from_target` names by the sender of the report.
const body_reports = (what, since, from_target) => ({ what: `the document of ${what} to report`, until: (state) => state.body !== null && state.body.doc_start >= since && from_target(state, state.body), show: (state) => `body of tab ${state.body?.tab_id}, window ${state.body?.window_id}, started ${state.body?.doc_start}`, timeout_ms: 10000 });
const scroll_is = (what, from_target, until) => ({ what, until: (state) => state.body !== null && from_target(state, state.body) && until(body_of(state)), show: (state) => `scrollY ${body_of(state).scroll_y} of ${body_of(state).scroll_height} (inner ${body_of(state).inner_height}), tab ${state.body?.tab_id}, window ${state.body?.window_id}, top ${state.body?.is_top}`, timeout_ms: 8000 });

// The mail tab of the first window, read once: the helper's state has no mail tab while a compose window is in front. A framed document inside the message reports too, so only the top document counts.
const pane_tab = { id: null };
const pane_document = (_state, body) => body.tab_id === pane_tab.id && body.is_top !== false;
const reading_pane_document = (state, body) => body.tab_id === (pane_tab.id ??= state.mail_tab?.id) && body.is_top !== false && (body.text_start ?? "").includes(" of reading-plain.");
const tab_document = (state, body) => body.tab_id === main_window_tabs(state).find((tab) => tab.type === "messageDisplay")?.id;
const window_document = (id) => (_state, body) => body.window_id === id;

async function run_bridge_message(instance, ctx) {
  pane_tab.id = null;
  const { check, note, report, open_inbox, wait_for_state, piece_dir } = ctx;
  const app = instance.app;
  const kind = "bridge";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) {
    note(app, kind, "bridge message not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
    return;
  }
  const { desertfox, run, show, refused_with } = bridge_cli(piece_dir);
  const focus_window = async (id) => {
    await instance.ask("focus_window", 20000, { windowId: id });
    return wait_for_state(instance, { what: `window ${id} to take the focus`, until: (state) => focused_id(state) === id, show: (state) => `focused ${focused_id(state)}`, timeout_ms: 10000 });
  };
  // The reading message in the pane, its document reporting. The focus stays where it was.
  const show_in_pane = async () => {
    const since = Date.now();
    await instance.ask(`select:${READING}`, 30000);
    return wait_for_state(instance, body_reports("the pane", since, reading_pane_document));
  };
  const scrolls_to = (what, from_target, position) => scroll_is(what, from_target, (body) => near(body.scroll_y, position === "bottom" ? bottom_of(body) : position));

  await open_inbox(instance);
  let connected = desertfox("state");
  for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
    await sleep(500);
    connected = desertfox("state");
  }
  check(app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected));
  if (connected.status !== 0) return;

  // 1. A page tab in front shows no message, and the scroll must not move that page. hint.pick stays refused.
  await instance.ask("open_content_tab", 20000);
  let state = await wait_for_state(instance, tab_count_is(2));
  let answer = run("message.scroll_down");
  check(app, kind, "run message.scroll_down with a page tab in front answers the fixed refusal", refused_with(answer, NO_MESSAGE), show(answer));
  answer = run("hint.pick");
  check(app, kind, "run hint.pick never runs through the bridge", refused_with(answer, "hint.pick never runs through the bridge"), show(answer));
  await instance.ask("reset_tabs", 20000);
  await wait_for_state(instance, tab_count_is(1));

  // 2. The mail tab's pane: scrolls and a find step.
  state = await show_in_pane();
  const pane_height = bottom_of(body_of(state));
  check(app, kind, "the message in the pane is taller than a screen", pane_height > 2 * body_of(state).inner_height, `scrollHeight ${body_of(state).scroll_height}, innerHeight ${body_of(state).inner_height}`);
  answer = run("message.bottom");
  check(app, kind, "run message.bottom in the pane answers ok", answer.status === 0, show(answer));
  state = await wait_for_state(instance, scrolls_to("the pane to scroll to the bottom", pane_document, "bottom"));
  check(app, kind, "run message.bottom scrolls the pane to the bottom", near(body_of(state).scroll_y, bottom_of(body_of(state))), `scrollY ${body_of(state).scroll_y}`);
  answer = run("message.top");
  state = await wait_for_state(instance, scrolls_to("the pane to scroll to the top", pane_document, 0));
  check(app, kind, "run message.top scrolls the pane back to the top", answer.status === 0 && body_of(state).scroll_y === 0, `${show(answer)}, scrollY ${body_of(state).scroll_y}`);
  answer = run("message.scroll_down");
  state = await wait_for_state(instance, scroll_is("the pane to scroll one line", pane_document, (body) => body.scroll_y > 0 && body.scroll_y < body.inner_height));
  check(app, kind, "run message.scroll_down scrolls the pane by a line", answer.status === 0 && body_of(state).scroll_y > 0, `${show(answer)}, scrollY ${body_of(state).scroll_y}`);
  run("message.top");
  await wait_for_state(instance, scrolls_to("the pane back at the top", pane_document, 0));
  // A find typed in the window, then the step from the bridge. The command line takes the keys from the body.
  await instance.press(["-k", "F6"]);
  await instance.press(["/"]);
  await sleep(1500);
  await instance.press(["marker"]);
  await instance.press(["-k", "Return"]);
  state = await wait_for_state(instance, scroll_is("the find to select the first marker", pane_document, (body) => body.selection === "marker" && body.scroll_y > body.inner_height));
  const first_match = body_of(state).scroll_y;
  answer = run("message.find_next");
  state = await wait_for_state(instance, scroll_is("the bridge step to reach the second marker", pane_document, (body) => body.selection === "marker" && body.scroll_y > first_match));
  check(app, kind, "run message.find_next steps to the next match of the find typed in the window", answer.status === 0 && body_of(state).scroll_y > first_match, `${show(answer)}, scrollY ${first_match} then ${body_of(state).scroll_y}`);
  run("message.top");
  await wait_for_state(instance, scrolls_to("the pane back at the top", pane_document, 0));

  // 3. A compose window in front: the record keeps the main window as the message target, so the pane scrolls.
  await instance.press(["-M", "shift", "-k", "F6", "-m", "shift"]);
  await instance.press(["c"]);
  state = await wait_for_state(instance, { what: "a compose window", until: (now) => compose_windows(now).length === 1, timeout_ms: 20000 });
  await sleep(1000);
  state = await instance.ask("state");
  check(app, kind, "the compose window is in front", focused_id(state) === compose_windows(state)[0]?.id, `focused ${focused_id(state)}`);
  answer = run("message.bottom");
  state = await wait_for_state(instance, scrolls_to("the pane to scroll with a compose window in front", pane_document, "bottom"));
  check(app, kind, "run message.bottom with a compose window in front scrolls the pane of the main window", answer.status === 0 && near(body_of(state).scroll_y, bottom_of(body_of(state))), `${show(answer)}, scrollY ${body_of(state).scroll_y}`);
  answer = run("step.unread");
  check(app, kind, "another run command no longer answers that no mail window is open with a compose window in front", !refused_with(answer, "no mail window is open"), show(answer));
  await instance.ask("close_compose");
  await wait_for_state(instance, { what: "no compose window", until: (now) => compose_windows(now).length === 0, timeout_ms: 10000 });
  await focus_window(main_id(await instance.ask("state")));
  run("message.top");
  await wait_for_state(instance, scrolls_to("the pane back at the top", pane_document, 0));
  await show_in_pane();

  // 4. A message tab in front.
  const tab_since = Date.now();
  await instance.ask("open_message_tab", 30000);
  state = await wait_for_state(instance, tab_count_is(2));
  const message_tab = main_window_tabs(state).findIndex((tab) => tab.type === "messageDisplay");
  await instance.ask("select_tab", 20000, { index: message_tab });
  await wait_for_state(instance, body_reports("the message tab", tab_since, tab_document));
  answer = run("message.bottom");
  state = await wait_for_state(instance, scrolls_to("the message tab to scroll to the bottom", tab_document, "bottom"));
  check(app, kind, "run message.bottom scrolls the message tab in front", answer.status === 0 && near(body_of(state).scroll_y, bottom_of(body_of(state))), `${show(answer)}, scrollY ${body_of(state).scroll_y}`);
  await instance.ask("select_tab", 20000, { index: 0 });
  await instance.ask("remove_tab", 20000, { index: message_tab });
  await wait_for_state(instance, tab_count_is(1));

  // 5. A message window, and the last focused window as the target.
  const window_since = Date.now();
  const window_id = (await instance.ask("open_message_window", 30000)).opened;
  state = await wait_for_state(instance, body_reports("the message window", window_since, window_document(window_id)));
  answer = run("message.bottom");
  state = await wait_for_state(instance, scrolls_to("the message window to scroll to the bottom", window_document(window_id), "bottom"));
  check(app, kind, "run message.bottom scrolls the message window in front", answer.status === 0 && near(body_of(state).scroll_y, bottom_of(body_of(state))), `${show(answer)}, scrollY ${body_of(state).scroll_y}`);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_bridge_message_window_bottom`), name: "bridge_message_window_bottom", line: "the message window after run message.bottom" });
  await focus_window(main_id(state));
  answer = run("message.bottom");
  state = await wait_for_state(instance, scrolls_to("the pane to scroll with the main window in front", pane_document, "bottom"));
  check(app, kind, "run message.bottom with the main window in front acts on its pane, the last focused window", answer.status === 0 && near(body_of(state).scroll_y, bottom_of(body_of(state))), `${show(answer)}, scrollY ${body_of(state).scroll_y}`);
  await focus_window(window_id);
  answer = run("message.top");
  state = await wait_for_state(instance, scrolls_to("the message window back at the top", window_document(window_id), 0));
  check(app, kind, "run message.top acts on the message window once it is the last focused", answer.status === 0 && body_of(state).scroll_y === 0, `${show(answer)}, scrollY ${body_of(state).scroll_y}`);

  // 6. The message window closes: its record is stale, and the run falls back to the pane and throws nothing.
  await instance.ask("close_message_windows");
  await wait_for_state(instance, { what: "the message window to close", until: (now) => message_windows(now).length === 0, timeout_ms: 10000 });
  await focus_window(main_id(await instance.ask("state")));
  run("message.top");
  await wait_for_state(instance, scrolls_to("the pane at the top", pane_document, 0));
  answer = run("message.bottom");
  state = await wait_for_state(instance, scrolls_to("the pane to scroll after the window closed", pane_document, "bottom"));
  check(app, kind, "run message.bottom after the message window closed acts on the pane", answer.status === 0 && near(body_of(state).scroll_y, bottom_of(body_of(state))), `${show(answer)}, scrollY ${body_of(state).scroll_y}`);

  // 7. Nothing selected: the pane shows no message.
  await instance.ask("deselect_all", 20000);
  await wait_for_state(instance, { what: "no selection", until: (now) => now.selected.length === 0, timeout_ms: 10000 });
  answer = run("message.scroll_down");
  check(app, kind, "run message.scroll_down with no message shown answers the fixed refusal", refused_with(answer, NO_MESSAGE), show(answer));
}

export const piece = {
  kind: "bridge",
  section: "message",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run: (instance, ctx) => run_bridge_message(instance, ctx),
};
