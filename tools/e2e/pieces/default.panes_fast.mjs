// Keys typed around a pane key while the app is paused. The pane key moves the focus inside its own handler, so the key behind it must act in the new pane, and the command of the key before it must still act on the pane and folder it was typed in. The helper stages the pause, because only a busy app makes the keys arrive back to back.
import { first_selected, folder_shown, selects } from "../predicates.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { section_piece } from "./_default_shared.mjs";

export const areas = ["panes", "folders", "mail_keys"];

const FOLDER = "/Reading";
// The folder below it in the tree, which j opens. Three of its messages are unread.
const NEXT_FOLDER = "/Views";
// A tall message, so j has room to scroll it.
const ROW = "reading-plain@fixture.invalid";
const KEY_GAP_MS = 150;
// The longest case takes 450 ms to type.
const PAUSE_MS = 700;

// `effect` names what the j at the end must do, and it must do nothing else.
const CASES = [
  { from: "threads", keys: "gfj", effect: "folder" },
  { from: "body", keys: "gej", effect: "row" },
  { from: "threads", keys: "emj", effect: "scroll" },
  { from: "threads", keys: "HHLj", effect: "row", why: "the H past the first pane moves nothing later" },
];

const read = (state) => ({ folder: state.mail_tab?.folder, row: first_selected(state), scroll: state.body?.scroll_y });
// Another folder brings another list and message with it, so only the folder counts then.
const effect_of = (before, after) => (before.folder !== after.folder ? "folder" : Object.keys(before).filter((name) => before[name] !== after[name]).join());
const unread_in = (state, folder) => state.folders[folder].filter((id) => state.flags[id].read === false);

async function run_panes_fast(instance, ctx) {
  const { app, kind, check, shot, show_folder, wait_for, wait_for_state } = ctx;
  const pause = async (verb, ...args) => {
    const reply = await instance.ask("app_pause", 20000, { verb, args });
    if (reply.error) throw new Error(`${verb}: ${reply.error}`);
    return reply.answer;
  };
  const focus_reaches = (pane) => wait_for(instance, `the focus to reach the ${pane}`, () => pause("focused_pane"), (focused) => focused === pane, { show: String });
  // Answers the last state read when the effect never comes, for the check to judge.
  const read_after = async (before, effect) => read(await wait_for_state(instance, { what: `the ${effect} to change alone`, until: (state) => effect_of(before, read(state)) === effect, show: (state) => JSON.stringify(read(state)), soft: true }));

  async function start_in(pane) {
    await show_folder(instance, FOLDER);
    await instance.ask(`select:${ROW}`, 30000);
    await wait_for_state(instance, selects(ROW));
    await wait_for_state(instance, { what: "the body of the message to report", until: (state) => (state.body?.text_start ?? "").includes(" of reading-plain.") && state.body.scroll_y === 0, show: (state) => JSON.stringify(state.body)?.slice(0, 200), timeout_ms: 10000 });
    await instance.press([{ threads: "ge", body: "em", folders: "gf" }[pane]]);
    await focus_reaches(pane);
    return instance.ask("state");
  }

  // Types the keys with the app paused inside `pause_key`, and checks that the keys behind it waited for the pause to end.
  async function type_paused(name, keys, pause_key = keys[0]) {
    await pause("pause_on_key", pause_key, PAUSE_MS);
    let handled;
    try {
      await instance.press(["-d", String(KEY_GAP_MS), keys]);
      handled = await wait_for(instance, `the app to handle ${keys}`, () => pause("keys_handled"), (all) => all?.at(-1)?.[0] === keys.at(-1), { show: JSON.stringify });
    } finally {
      await pause("restore");
    }
    // Keys that waited come back to back once the pause ends. A key typed later comes a typing gap or more behind the one before it. Each key is held against that one and not against the end of the pause, since a pane move ahead of it takes its own time.
    const all_waited = handled?.slice(1).every(([, at], index) => at >= PAUSE_MS && at - Math.max(PAUSE_MS, handled[index][1]) < KEY_GAP_MS);
    check(app, kind, `${name}: the keys behind the pause waited for it to end`, handled?.map(([key]) => key).join("") === keys.slice(keys.indexOf(pause_key)) && all_waited, JSON.stringify(handled));
  }

  for (const { from, keys, effect, why } of CASES) {
    const name = `${keys} from the ${from}`;
    const before = read(await start_in(from));
    await type_paused(name, keys);
    const after = await read_after(before, effect);
    check(app, kind, `${name}: j acts in the new pane alone${why ? `, since ${why}` : ""}`, effect_of(before, after) === effect, `${JSON.stringify(before)} then ${JSON.stringify(after)}`);
    await instance.press(["k"]);
    const back = await read_after(after, effect);
    check(app, kind, `${name}: the focus is still there for a later k`, effect_of(after, back) === effect, `${JSON.stringify(after)} then ${JSON.stringify(back)}`);
  }

  // h closes the parent of the folder and selects it, the account row here.
  await start_in("folders");
  await type_paused("hge from the folders", "hge");
  const folded = await wait_for_state(instance, { what: "h to select the account row", until: (state) => state.mail_tab?.folder === "/", show: (state) => `folder ${state.mail_tab?.folder}`, soft: true });
  check(app, kind, "hge from the folders: h folds in the folder pane it was typed in", folded.mail_tab?.folder === "/", `folder ${folded.mail_tab?.folder}`);
  check(app, kind, "hge from the folders: the focus ends in the thread list", (await pause("focused_pane")) === "threads");

  // Shown once, so Thunderbird has read its messages and the unread ones count.
  await show_folder(instance, NEXT_FOLDER);
  await start_in("threads");
  await instance.press(["mu"]);
  const unread_before = await wait_for_state(instance, { what: `m u to mark ${ROW} unread`, until: (state) => unread_in(state, FOLDER).length > 0, show: (state) => `${unread_in(state, FOLDER)}` });
  const next_unread = unread_in(unread_before, NEXT_FOLDER);
  await type_paused("mRgfj from the threads", "mRgfj", "R");
  await wait_for_state(instance, folder_shown(NEXT_FOLDER));
  await shot("panes_fast_read_all", "the folder below Reading, still with its unread messages, and one toast: another folder was shown, so nothing was marked read");
  // A refusal changes no state, so only the wrong outcome could end this wait early.
  const marked = await wait_for_state(instance, { what: "m R to mark a folder read", until: (state) => unread_in(state, NEXT_FOLDER).length === 0 || unread_in(state, FOLDER).length === 0, timeout_ms: 2000, soft: true });
  const left = unread_in(marked, NEXT_FOLDER);
  check(app, kind, "mRgfj from the threads: m R never marks the folder j opened", next_unread.length > 0 && left.length === next_unread.length, `unread there ${next_unread.length} then ${left.length}`);
  check(app, kind, "mRgfj from the threads: m R is refused, so its own folder stays unread too", unread_in(marked, FOLDER).length > 0, `unread in ${FOLDER} ${unread_in(marked, FOLDER)}`);
  await start_in("threads");
  await instance.press(["mR"]);
  const read_all = await wait_for_state(instance, { what: "m R with no pause to mark its folder read", until: (state) => unread_in(state, FOLDER).length === 0, soft: true });
  check(app, kind, "m R with no pause marks its own folder read", unread_in(read_all, FOLDER).length === 0, `unread ${unread_in(read_all, FOLDER)}`);
  check(app, kind, "the app survived", instance.exited() === null);
}

export const piece = { ...section_piece({ section: "panes_fast", only: ["panes"], run: run_panes_fast }), deadline_s: LONG_PIECE_DEADLINE_S };
