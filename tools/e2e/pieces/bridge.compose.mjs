// The bridge `run` path into compose windows: field jumps and close through `composewin.act`, save behind `bridge_allow_drafts`, the last focused compose window as the target, and the fixed refusals with no compose window and during a draft frame.

import { existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { sleep, compose_opens, mail_window_ready, selects_inbox_s2, normal_window_focused } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge", "compose"];

const NO_COMPOSE = "no compose window is open";
const DRAFT_BUSY = "a draft is being saved, try again in a moment";

const compose_windows = (state) => state.windows.filter((window) => window.type === "messageCompose");
const compose_ids = (state) => compose_windows(state).map((window) => window.id);
const focused_id = (state) => state.windows.find((window) => window.focused === true)?.id ?? null;
const compose_of = (state, id) => compose_windows(state).find((window) => window.id === id)?.tabs[0] ?? null;
const drafts_in = (state) => Object.entries(state.folders ?? {}).filter(([path]) => /Draft/i.test(path)).reduce((count, [, list]) => count + (Array.isArray(list) ? list.length : 0), 0);

async function run_bridge_compose(instance, ctx) {
  const { check, note, report, open_inbox, wait_for_state, piece_dir } = ctx;
  const app = instance.app;
  const kind = "bridge";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) {
    note(app, kind, "bridge compose not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
    return;
  }
  const env = { PATH: process.env.PATH, HOME: join(piece_dir, "home"), XDG_RUNTIME_DIR: join(piece_dir, "runtime"), LANG: "C.UTF-8" };
  const desertfox = (...words) => {
    const result = spawnSync(DESERTFOX_CLI, ["--app", "thunderbird", ...words], { env, encoding: "utf8", timeout: 60000 });
    return { status: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
  };
  // The same call without waiting, so probes can run while a draft frame is in flight.
  const desertfox_async = (words, input) =>
    new Promise((resolve) => {
      // The same 60 s limit as the sync call, so a host that never answers cannot hold the piece. A failed start settles as a failed answer, and `close` after it changes nothing.
      const child = spawn(DESERTFOX_CLI, ["--app", "thunderbird", ...words], { env, timeout: 60000 });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("error", (error) => resolve({ status: null, out: `spawn failed: ${error.message}` }));
      child.on("close", (status) => resolve({ status, out: out.trim() }));
      child.stdin.end(input ?? "");
    });
  const run = (...words) => desertfox("run", ...words);
  const show = (answer) => `exit ${answer.status}, ${JSON.stringify(answer.out)}`;
  const refused_with = (answer, text) => answer.status !== 0 && answer.out.includes(text);
  const tell_settings = (settings) => instance.ask("tell_desertbird", 20000, { message: { desertbird_settings: { ...BASE_SETTINGS, ...settings } } });
  const focus_window = async (id) => {
    await instance.ask("focus_window", 20000, { windowId: id });
    return wait_for_state(instance, { what: `window ${id} to take the focus`, until: (state) => focused_id(state) === id, show: (state) => `focused ${focused_id(state)}`, timeout_ms: 10000 });
  };
  const main_id = (state) => state.windows.find((window) => window.type === "normal")?.id;
  let opened_once = false;
  // A new compose window from a key in the thread list of the main window: `r` on inbox-s2 or `c`.
  const open_compose = async (key) => {
    const before = compose_ids(await instance.ask("state"));
    await focus_window(main_id(await instance.ask("state")));
    await wait_for_state(instance, mail_window_ready);
    // The focus comes back to the thread list after a closed compose window, where F6 would move it on to the search box, so F6 runs only for the first window.
    if (before.length === 0 && !opened_once) await instance.press(["-k", "F6"]);
    opened_once = true;
    await instance.ask("select:inbox-s2@fixture.invalid", 30000);
    await wait_for_state(instance, selects_inbox_s2);
    await instance.press([key]);
    // The bridge profile has no signature, so a reply is ready once its quote shows.
    const ready = key === "r" ? (tab) => Boolean(tab.subject) && (tab.body ?? "").includes("Body of inbox-s2.") : () => true;
    const state = await wait_for_state(instance, { ...compose_opens(ready), what: `a new compose window from ${key}`, until: (now) => compose_windows(now).some((window) => !before.includes(window.id) && window.tabs.some(ready)) });
    // The chrome runtime hooks the window a moment after it shows.
    await sleep(1000);
    return compose_windows(state).find((window) => !before.includes(window.id))?.id;
  };

  await open_inbox(instance);
  let connected = desertfox("state");
  for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
    await sleep(500);
    connected = desertfox("state");
  }
  check(app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected));
  if (connected.status !== 0) return;

  // 1. No compose window, and the commands that stay out of reach.
  let answer = run("compose.focus", "subject");
  check(app, kind, "run compose.focus with no compose window answers the fixed refusal", refused_with(answer, NO_COMPOSE), show(answer));
  answer = run("compose.close");
  check(app, kind, "run compose.close with no compose window answers the fixed refusal", refused_with(answer, NO_COMPOSE), show(answer));
  answer = run("compose.send");
  check(app, kind, "run compose.send never runs through the bridge", refused_with(answer, "compose.send never runs through the bridge"), show(answer));

  // 2. A field jump in the compose window in front, from normal mode: the jump enters insert mode, so the next letter types in that field.
  const reply_id = await open_compose("r");
  check(app, kind, "r opens a reply compose window", reply_id !== undefined);
  if (reply_id === undefined) return;
  await instance.press(["-k", "Escape"]);
  let state = await instance.ask("state");
  const subject_before = compose_of(state, reply_id)?.subject ?? "";
  answer = run("compose.focus", "subject");
  check(app, kind, "run compose.focus subject answers ok", answer.status === 0, show(answer));
  await instance.press(["x"]);
  state = await wait_for_state(instance, { what: "the typed x in the subject", until: (now) => (compose_of(now, reply_id)?.subject ?? "").length > subject_before.length, show: (now) => `subject ${JSON.stringify(compose_of(now, reply_id)?.subject)}`, timeout_ms: 8000 });
  const subject_after = compose_of(state, reply_id)?.subject ?? "";
  check(app, kind, "after run compose.focus subject from normal mode a letter types in the subject", subject_after.length === subject_before.length + 1 && subject_after.includes("x"), `subject ${JSON.stringify(subject_before)} -> ${JSON.stringify(subject_after)}`);
  const body_before = compose_of(state, reply_id)?.body ?? "";
  answer = run("compose.focus", "body");
  check(app, kind, "run compose.focus body answers ok", answer.status === 0, show(answer));
  await instance.press(["y"]);
  state = await wait_for_state(instance, { what: "the typed y in the body", until: (now) => (compose_of(now, reply_id)?.body ?? "").length > body_before.length, show: (now) => `body length ${(compose_of(now, reply_id)?.body ?? "").length}`, timeout_ms: 8000 });
  check(app, kind, "after run compose.focus body a letter types in the body", (compose_of(state, reply_id)?.body ?? "").length === body_before.length + 1, `body length ${body_before.length} -> ${(compose_of(state, reply_id)?.body ?? "").length}`);

  // 3. The main window in front: the recorded compose window is still the target. Whether the jump raises the compose window is a measurement.
  state = await focus_window(main_id(state));
  check(app, kind, "the main window has the focus before the background jump", normal_window_focused(state), `focused ${focused_id(state)}`);
  answer = run("compose.focus", "to");
  check(app, kind, "run compose.focus with the main window in front reaches the last focused compose window", answer.status === 0, show(answer));
  await sleep(1500);
  state = await instance.ask("state");
  note(app, kind, "a field jump in a background compose window", focused_id(state) === reply_id ? "raises the compose window" : `leaves the focus on window ${focused_id(state)} (main ${main_id(state)}, compose ${reply_id})`);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_bridge_compose_background_jump`), name: "bridge_compose_background_jump", line: "after run compose.focus to with the main window in front" });

  // 4. Close of a changed draft: Thunderbird's own prompt shows and the window stays.
  await focus_window(reply_id);
  answer = run("compose.close");
  check(app, kind, "run compose.close on a changed draft answers ok", answer.status === 0, show(answer));
  await sleep(2000);
  state = await instance.ask("state");
  check(app, kind, "run compose.close on a changed draft leaves the window open behind Thunderbird's prompt", compose_ids(state).includes(reply_id), `compose windows ${JSON.stringify(compose_ids(state))}`);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_bridge_compose_close_prompt`), name: "bridge_compose_close_prompt", line: "Thunderbird's save prompt after run compose.close on a changed draft" });
  // Escape is Cancel on the prompt.
  await instance.press(["-k", "Escape"]);
  await sleep(1000);
  state = await instance.ask("state");
  check(app, kind, "Cancel on the prompt keeps the changed draft open", compose_ids(state).includes(reply_id), `compose windows ${JSON.stringify(compose_ids(state))}`);
  await instance.ask("close_compose");
  await wait_for_state(instance, { what: "no compose window", until: (now) => compose_windows(now).length === 0, timeout_ms: 10000 });

  // 5. Several compose windows: the target is the one focused last, not the newest. Both are unchanged, so close needs no prompt.
  const older = await open_compose("r");
  const newer = await open_compose("c");
  check(app, kind, "two compose windows are open", older !== undefined && newer !== undefined && older !== newer, `older ${older}, newer ${newer}`);
  if (older === undefined || newer === undefined) return;
  await focus_window(older);
  await focus_window(main_id(await instance.ask("state")));
  answer = run("compose.close");
  check(app, kind, "run compose.close with two compose windows answers ok", answer.status === 0, show(answer));
  state = await wait_for_state(instance, { what: `compose window ${older} to close`, until: (now) => !compose_ids(now).includes(older), show: (now) => `compose windows ${JSON.stringify(compose_ids(now))}`, timeout_ms: 8000 });
  check(app, kind, "run compose.close closes the last focused compose window and leaves the newer one", !compose_ids(state).includes(older) && compose_ids(state).includes(newer), `compose windows ${JSON.stringify(compose_ids(state))}, older ${older}, newer ${newer}`);

  // 6. compose.save needs bridge_allow_drafts.
  await focus_window(newer);
  const drafts_before = drafts_in(await instance.ask("state"));
  answer = run("compose.save");
  check(app, kind, "run compose.save is refused with bridge_allow_drafts off", refused_with(answer, "compose.save needs bridge_allow_drafts"), show(answer));
  await tell_settings({ bridge_allow_drafts: true });
  answer = run("compose.save");
  check(app, kind, "run compose.save answers ok with bridge_allow_drafts on", answer.status === 0, show(answer));
  state = await wait_for_state(instance, { what: "a saved draft", until: (now) => drafts_in(now) > drafts_before, show: (now) => `drafts ${drafts_in(now)}`, timeout_ms: 15000 });
  check(app, kind, "run compose.save saves one draft and keeps the window open", drafts_in(state) === drafts_before + 1 && compose_ids(state).includes(newer), `drafts ${drafts_before} -> ${drafts_in(state)}`);
  await instance.ask("close_compose");
  await wait_for_state(instance, { what: "no compose window", until: (now) => compose_windows(now).length === 0, timeout_ms: 10000 });

  // 7. Draft frames in flight: a draft's own compose window holds the focus, so every compose run is refused with fixed text and none closes that window. No test-side hook can hold one draft open, so three drafts queue back to back to widen the window the probes land in.
  const draft_words = (n) => ["mail", "draft", "--to", "ann@example.org", "--subject", `Bridge compose probe ${n}`, "--body-file", "-"];
  const drafts = Promise.all([1, 2, 3].map((n) => desertfox_async(draft_words(n), "probe body\n")));
  let drafts_done = false;
  void drafts.then(() => (drafts_done = true));
  const probes = [];
  for (let tries = 0; tries < 100 && !drafts_done; tries++) {
    probes.push(desertfox_async(["run", "compose.close"]));
    await sleep(100);
  }
  const draft_answers = await drafts;
  const answers = await Promise.all(probes);
  const busy = answers.filter((each) => refused_with(each, DRAFT_BUSY)).length;
  const acted = answers.filter((each) => each.status === 0).length;
  check(app, kind, "the draft frames save while compose runs probe them", draft_answers.every((each) => each.status === 0), draft_answers.map(show).join("; "));
  check(app, kind, "no compose run acts while a draft frame runs", acted === 0, `${answers.length} probes: ${acted} ok, ${busy} busy, others ${JSON.stringify([...new Set(answers.map((each) => each.out))])}`);
  check(app, kind, "a compose run during a draft frame answers the fixed draft refusal", busy > 0, `${answers.length} probes, ${busy} busy`);
}

export const piece = {
  kind: "bridge",
  section: "compose",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run: (instance, ctx) => run_bridge_compose(instance, ctx),
};
