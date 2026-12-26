// Keys typed right behind a pane key while the app is paused. The pane key moves the focus inside its own handler, so the next key must act in the new pane. The helper stages the pause, because only a busy app makes the keys arrive back to back.
import { first_selected, folder_shown, pane_is, selects, sleep } from "../predicates.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { section_piece } from "./_default_shared.mjs";

export const areas = ["panes"];

const FOLDER = "/Reading";
// A tall message, so j has room to scroll it.
const ROW = "reading-plain@fixture.invalid";
const KEY_GAP_MS = 100;
// The longest case takes 300 ms to type.
const PAUSE_MS = 500;

// `effect` names what the j at the end must do, and it must do nothing else.
const CASES = [
  { from: "threads", keys: "gfj", effect: "folder" },
  { from: "body", keys: "gfj", effect: "folder" },
  { from: "body", keys: "gej", effect: "row" },
  { from: "folders", keys: "Lj", effect: "row" },
  { from: "threads", keys: "emj", effect: "scroll" },
  { from: "threads", keys: "HHLj", effect: "row", why: "the H past the first pane moves nothing later" },
  { from: "threads", keys: "gfj", effect: "row", hidden_folder_pane: true, why: "the refused g f leaves the focus in the list" },
];

const read = (state) => ({ folder: state.mail_tab?.folder, row: first_selected(state), scroll: state.body?.scroll_y });
// Another folder brings another list and message with it, so only the folder counts then.
const effect_of = (before, after) => (before.folder !== after.folder ? "folder" : Object.keys(before).filter((name) => before[name] !== after[name]).join());

async function run_panes_fast(instance, ctx) {
  const { app, kind, check, shot, key_and_state, wait_for_state } = ctx;
  const pause = async (verb, ...args) => {
    const reply = await instance.ask("app_pause", 20000, { verb, args });
    if (reply.error) throw new Error(`${verb}: ${reply.error}`);
    return reply.answer;
  };
  const press_and_read = async (args) => {
    await instance.press(args);
    // The body reports a scroll a moment after it ends, and a pane move that came late would land within this wait too.
    await sleep(1500);
    return read(await instance.ask("state"));
  };
  // No reader tells which pane has the focus, and with no pause staged this is far longer than a pane move takes.
  const focus_with = async (keys) => {
    await instance.press([keys]);
    await sleep(400);
  };
  const toggle_folder_pane = async (shown) => {
    await instance.press(["e"]);
    await key_and_state(instance, ["E"], pane_is("folder", shown));
  };

  for (const { from, keys, effect, hidden_folder_pane = false, why } of CASES) {
    const name = `${keys} from the ${from}${hidden_folder_pane ? " with the folder pane hidden" : ""}`;
    await instance.ask("show_folder", 20000, { path: FOLDER });
    await wait_for_state(instance, folder_shown(FOLDER));
    await instance.ask(`select:${ROW}`, 30000);
    await wait_for_state(instance, selects(ROW));
    await wait_for_state(instance, { what: "the body of the message to report", until: (state) => (state.body?.text_start ?? "").includes(" of reading-plain.") && state.body.scroll_y === 0, show: (state) => JSON.stringify(state.body)?.slice(0, 200), timeout_ms: 10000 });
    await focus_with("ge");
    if (hidden_folder_pane) await toggle_folder_pane(false);
    if (from !== "threads") await focus_with(from === "body" ? "em" : "gf");
    const before = read(await instance.ask("state"));
    await pause("pause_on_key", keys[0], PAUSE_MS);
    let handled;
    let after;
    try {
      after = await press_and_read(["-d", String(KEY_GAP_MS), keys]);
      handled = await pause("keys_handled");
    } finally {
      await pause("restore");
    }
    // A key that waited for the end of the pause is handled right after it. One typed later comes about a typing gap or more behind.
    const all_waited = handled?.slice(1).every(([, at]) => at >= PAUSE_MS && at < PAUSE_MS + KEY_GAP_MS);
    check(app, kind, `${name}: the keys behind the first waited for the pause to end`, handled?.map(([key]) => key).join("") === keys && all_waited, JSON.stringify(handled));
    check(app, kind, `${name}: j acts in the new pane alone${why ? `, since ${why}` : ""}`, effect_of(before, after) === effect, `${JSON.stringify(before)} then ${JSON.stringify(after)}`);
    if (hidden_folder_pane) await shot("panes_fast_refused", "the thread list after g f with the folder pane hidden: one toast says the pane is hidden");
    const back = await press_and_read(["k"]);
    check(app, kind, `${name}: the focus is still there for a later k`, effect_of(after, back) === effect, `${JSON.stringify(after)} then ${JSON.stringify(back)}`);
    if (hidden_folder_pane) await toggle_folder_pane(true);
  }
  check(app, kind, "the app survived", instance.exited() === null);
}

export const piece = { ...section_piece({ section: "panes_fast", only: ["panes"], run: run_panes_fast }), deadline_s: LONG_PIECE_DEADLINE_S };
