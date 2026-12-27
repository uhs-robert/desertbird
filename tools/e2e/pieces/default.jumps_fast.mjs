// Keys typed right behind a folder jump. They must run on the folder the jump opens, or do nothing when it fails, and never act on the folder or the pane the jump leaves. Each case reads the shown folder and the selected message: the focus alone misses a key that moved in the old list.
import http from "node:http";
import { first_selected, leaves_row, selects, sleep } from "../predicates.mjs";
import { section_piece } from "./_default_shared.mjs";

export const areas = ["folders", "panes", "mail_keys"];

// The jumps start here. A key that acts in the folder pane too early opens another folder: Trash is the one below the Inbox.
const START = "/Reading";
const START_ROW = "reading-plain@fixture.invalid";
const single = (n) => `inbox-s${n}@fixture.invalid`;
// The Inbox keeps this row selected while another folder shows, so j right behind the jump selects the next one.
const INBOX_ROW = single(5);
const NEXT_ROW = single(6);
const UNREAD_ROW = single(9);
const FEED_ITEM = "feed-1@fixture.invalid";
const ACCOUNT = "account1";
// Two folders this run has not shown yet when a mark opens them: a plain one and a virtual one.
const MARKS = { v: { account_id: ACCOUNT, path: "/Views" }, s: { account_id: ACCOUNT, path: "/Saved" } };
const NO_MARK = "z";

const GAPS_MS = [2, 40, 80, 150];
// Longer than the slowest jump measured, longer than the background waits (2 s), and longer than keys.js waits (5 s).
const PAUSES_MS = [700, 2500, 6000];

const read = (state) => ({ folder: state.mail_tab?.folder, row: first_selected(state) });
const unread_in = (state, folder) => state.folders[folder].filter((id) => state.flags[id].read === false);

let feed_server = null;
async function start_feed_server() {
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!DOCTYPE html><title>Feed page</title><p>Feed page.</p>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.E2E_FEED_PORT = String(server.address().port);
  return server;
}
function stop_feed_server() {
  feed_server?.closeAllConnections();
  feed_server?.close();
  feed_server = null;
}

async function run_jumps_fast(instance, ctx) {
  const { app, kind, check, note, shot, show_folder, toast_cycle, wait_for, wait_for_state, wait_message_loaded } = ctx;
  const pause = async (verb, ...args) => {
    const reply = await instance.ask("app_pause", 20000, { verb, args });
    if (reply.error) throw new Error(`${verb}: ${reply.error}`);
    return reply.answer;
  };
  const focus_reaches = (pane) => wait_for(instance, `the focus to reach the ${pane}`, () => pause("focused_pane"), (focused) => focused === pane, { show: String });
  const type = (keys, gap_ms = 40) => instance.press(["-d", String(gap_ms), keys]);
  const select = async (id) => {
    await instance.ask(`select:${id}`, 30000);
    return wait_for_state(instance, selects(id));
  };
  // Waits for the wanted folder and row, and reads them once more after a margin, so a key that acts late shows too.
  const read_after = async (wanted) => {
    await wait_for_state(instance, { what: `${JSON.stringify(wanted)} to show`, until: (state) => JSON.stringify(read(state)) === JSON.stringify(wanted), show: (state) => JSON.stringify(read(state)), soft: true, timeout_ms: 4000 });
    await sleep(300);
    return instance.ask("state");
  };
  const lands_on = async (name, wanted) => {
    const got = read(await read_after(wanted));
    return check(app, kind, name, JSON.stringify(got) === JSON.stringify(wanted), `wanted ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
  };

  // The Inbox with INBOX_ROW selected, then START with START_ROW selected and the focus in the pane.
  async function start_in(pane) {
    await select(INBOX_ROW);
    await show_folder(instance, START);
    await wait_for_state(instance, selects(START_ROW));
    await instance.press([{ threads: "ge", folders: "gf" }[pane]]);
    await focus_reaches(pane);
  }
  const start_row_stayed = async (name) => {
    await show_folder(instance, START);
    const row = first_selected(await wait_for_state(instance, { ...selects(START_ROW), soft: true }));
    check(app, kind, `${name}: the old list did not move`, row === START_ROW, `selected ${row}`);
  };

  await select(START_ROW);
  for (const pane of ["folders", "threads"]) {
    for (const gap_ms of GAPS_MS) {
      await start_in(pane);
      await type("gij", gap_ms);
      const name = `gij from the ${pane} at ${gap_ms} ms per key`;
      await lands_on(`${name}: j selects the next message of the Inbox`, { folder: "/Inbox", row: NEXT_ROW });
      await start_row_stayed(name);
    }
  }

  await start_in("folders");
  await type("gigej");
  await lands_on("gigej: j selects the next message of the Inbox", { folder: "/Inbox", row: NEXT_ROW });

  await start_in("threads");
  await type("gtgij");
  await lands_on("gtgij: j waits for the second jump", { folder: "/Inbox", row: NEXT_ROW });

  await start_in("threads");
  await type("gigfj");
  const below = read(await wait_for_state(instance, { what: "j to open the folder below the Inbox", until: (state) => state.mail_tab?.folder === "/Trash", show: (state) => JSON.stringify(read(state)), soft: true }));
  check(app, kind, "gigfj: g f moves to the folder pane after the jump, and j opens the folder below the Inbox", below.folder === "/Trash", JSON.stringify(below));
  check(app, kind, "gigfj: the focus stays in the folder pane", (await pause("focused_pane")) === "folders");

  // The jump stays in the Inbox, so only the message about dropped keys changes the strip. Such a jump ends within a few milliseconds, so a pause at i makes the keys behind it arrive before its end. The same keys with nothing behind them prove that the strip shows no more than that.
  for (const [keys, says_dropped] of [["giem", false], ["giemj", true]]) {
    await select(INBOX_ROW);
    await wait_message_loaded(instance, INBOX_ROW);
    await instance.press(["ge"]);
    await focus_reaches("threads");
    await pause("pause_on_key", "i", 500);
    const strip = await toast_cycle(instance, `${app}_${keys}`, ["-d", "2", keys], [], { expect_toast: says_dropped }).finally(() => pause("restore"));
    check(app, kind, `${keys}: the focus is in the message, and ${says_dropped ? "the message about dropped keys shows and goes" : "no message shows"}`, strip.shown === says_dropped && (!says_dropped || strip.gone) && (await pause("focused_pane")) === "body", JSON.stringify({ shown: strip.shown, gone: strip.gone }));
    check(app, kind, `${keys}: the selection stays`, first_selected(strip.state) === INBOX_ROW, `selected ${first_selected(strip.state)}`);
  }

  await start_in("threads");
  await type(`'${NO_MARK}jj`);
  await lands_on("a jump to a missing mark: j does nothing", { folder: START, row: START_ROW });
  await type("j");
  const moved = first_selected(await wait_for_state(instance, { what: "a later j to move the selection", until: (state) => first_selected(state) !== START_ROW, soft: true }));
  check(app, kind, "a jump to a missing mark: a later j works", moved !== START_ROW, `selected ${moved}`);
  await select(START_ROW);

  await start_in("threads");
  await instance.press(["-d", "40", "gi", "-k", "Escape", "-k", "j"]);
  await lands_on("g i Escape j: the folder opens, and the j behind Escape waits for it", { folder: "/Inbox", row: NEXT_ROW });

  // Neither folder has a selected message to come back to on its first display. The first j in a list with no row selected takes the first row, and Thunderbird can select a row by itself, so only the place counts.
  for (const [slot, { path }] of Object.entries(MARKS)) {
    await start_in("folders");
    await type(`'${slot}j`);
    const first = await wait_for_state(instance, { what: `'${slot}j to select a message of ${path}`, until: (state) => state.mail_tab?.folder === path && first_selected(state) !== null, show: (state) => JSON.stringify(read(state)), soft: true, timeout_ms: 6000 });
    check(app, kind, `'${slot}j on the first display of ${path}: j selects a message there`, first.mail_tab?.folder === path && first.listed.includes(first_selected(first)), JSON.stringify({ ...read(first), listed: first.listed }));
    await start_row_stayed(`'${slot}j`);
  }

  // A search fills the virtual folder, and Thunderbird selects the message that was selected there only when the search has found it. A j before that takes the first row.
  const saved = MARKS.s.path;
  await instance.press(["'s"]);
  await wait_for_state(instance, { what: `${saved} to list its messages`, until: (state) => state.mail_tab?.folder === saved && state.listed.length > 2 });
  await instance.press(["ggj"]);
  const { listed } = await wait_for_state(instance, { what: `the second message of ${saved} to be selected`, until: (state) => state.listed.length > 2 && first_selected(state) === state.listed[1], show: (state) => JSON.stringify({ ...read(state), listed: state.listed }) });
  for (const [index, gap_ms] of [2, 80].entries()) {
    await start_in("folders");
    await type("'sj", gap_ms);
    await lands_on(`'sj at ${gap_ms} ms per key: j selects the message after the one selected in ${saved} before`, { folder: saved, row: listed[2 + index] });
  }

  // A feed item's web page runs in another process, and leaving it moves the focus.
  await select(INBOX_ROW);
  await select(FEED_ITEM);
  await instance.press(["ge"]);
  await focus_reaches("threads");
  await type("gij");
  await lands_on("gij from a feed folder: j selects the next message of the Inbox", { folder: "/Inbox", row: NEXT_ROW });

  for (const pause_key of ["i", "j"]) {
    for (const pause_ms of PAUSES_MS) {
      const name = `gijj with a pause of ${pause_ms} ms at ${pause_key}`;
      await start_in("folders");
      await pause("pause_on_key", pause_key, pause_ms);
      try {
        // At this gap the jump is still on its way when a pause at j begins.
        await type("gijj", 40);
        await wait_for(instance, `the app to handle ${name}`, () => pause("keys_handled"), (all) => all?.filter(([key]) => key === "j").length === 2, { show: JSON.stringify, timeout_ms: pause_ms + 5000 });
      } finally {
        await pause("restore");
      }
      const got = read(await read_after({ folder: "/Inbox", row: single(7) }));
      const row = [INBOX_ROW, NEXT_ROW, single(7)].indexOf(got.row);
      note(app, kind, name, `${row} of 2 j ran, ${JSON.stringify(got)}`);
      // The pause at i holds the jump itself, so its keys lose no time. A pause at j past the limit drops them.
      const all_run = pause_key === "i" || pause_ms < 2000;
      check(app, kind, `${name}: ${all_run ? "both j run in the Inbox" : "each j runs in the Inbox or not at all"}`, got.folder === "/Inbox" && (all_run ? row === 2 : row >= 0), JSON.stringify(got));
      await start_row_stayed(name);
    }
  }

  // Thunderbird marks a message read when its folder shows with it selected, so j moves the selection off it.
  const mark_unread = async (id) => {
    await select(id);
    await instance.press(["ge"]);
    await instance.press(["mu"]);
    await wait_for_state(instance, { what: `m u to mark ${id} unread`, until: (state) => state.flags[id].read === false });
    await instance.press(["j"]);
    await wait_for_state(instance, leaves_row(id));
  };

  // m R has no undo and marks the whole folder.
  for (const id of [START_ROW, single(3)]) await mark_unread(id);
  await show_folder(instance, START);
  await type("gimR");
  const read_all = await wait_for_state(instance, { what: "g i m R to mark the Inbox read", until: (state) => unread_in(state, "/Inbox").length === 0, soft: true });
  check(app, kind, "gimR marks the Inbox read", unread_in(read_all, "/Inbox").length === 0, `unread ${unread_in(read_all, "/Inbox")}`);
  check(app, kind, `gimR leaves ${START} unread`, unread_in(read_all, START).includes(START_ROW), `unread ${unread_in(read_all, START)}`);

  // The delete must take the message the step selected, not the one the Inbox had selected before.
  await mark_unread(UNREAD_ROW);
  await select(START_ROW);
  await start_in("threads");
  await type("gi]udd");
  const deleted = await wait_for_state(instance, { what: "gi]udd to move a message to Trash", until: (state) => state.folders["/Trash"].length > 0, soft: true, timeout_ms: 8000 });
  await sleep(500);
  const after = await instance.ask("state");
  check(app, kind, "gi]udd moves the unread message to Trash, and nothing else", deleted.folders["/Trash"].join() === UNREAD_ROW && after.folders["/Trash"].join() === UNREAD_ROW && after.folders["/Inbox"].includes(INBOX_ROW) && after.folders[START].includes(START_ROW), `Trash ${after.folders["/Trash"]}`);
  await shot("jumps_fast_end", "the Inbox after g i ] u d d, with no error toast");
  check(app, kind, "the app survived", instance.exited() === null);
}

export const piece = {
  ...section_piece({
    section: "jumps_fast",
    run: async (instance, ctx) => {
      try {
        await run_jumps_fast(instance, ctx);
      } finally {
        stop_feed_server();
      }
    },
  }),
  profile_kind: "jumps",
  seeds: { desertbird_folder_state: { record_version: 1, marks: MARKS, history: { entries: [], cursor: -1 } } },
  before_start: async () => {
    // A piece whose app failed to start never ran its `finally`.
    stop_feed_server();
    feed_server = await start_feed_server();
    return null;
  },
  // Each case selects its start rows anew, which takes the helper about 3 s, so the piece runs longer than the other long ones.
  deadline_s: 320,
};
