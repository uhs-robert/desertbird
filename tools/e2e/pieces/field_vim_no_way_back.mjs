// An undo in vim mode whose history never leads back to the wanted text. The body keeps its latest text and says so, and Subject and To get the wanted text typed in. A field that refuses the wanted text keeps its latest text and says so, as the body does.
// Two things together make such an undo. The editor joins the two typed runs into one step, so the text between them never shows. And the redo steps are lost during the walk, so there is no way back either. The sections differ in what loses them:
// - `body` (plain text) and `body_html` are staged: a compose script fills the body whenever it is empty, as another add-on could.
// - `fields` is staged: a listener in the window fills Subject and To whenever they are empty. Only an add-on with an Experiment can do that. No user input was found that does it.
// `late_start` is the opposite, and nothing in it is staged: DesertBird starts while a new plain text message is open. Thunderbird's own setup step at the bottom of the history would drop the redo steps in the same way, so DesertBird has to remove it, and then the undo works.

import { sleep, mail_window_ready } from "../predicates.mjs";

export const areas = ["compose"];

const ESCAPE = ["-k", "Escape"];
const SPACE = ["-k", "space"];
const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const CTRL_R = ["-M", "ctrl", "r", "-m", "ctrl"];
const REFILL = "0";
const COULD_NOT_RETURN = "The undo went past the change and could not return";
const NOTHING_TO_UNDO = "Nothing to undo";
// Longer than the status bar holds a message.
const PATIENCE_MS = 6000;

function helpers(instance, ctx) {
  const { app, kind, check } = ctx;
  const probe = async (verb, ...args) => {
    const reply = await instance.ask("compose_probe", 20000, { verb, args });
    if (reply.error) throw new Error(`${verb}: ${reply.error}`);
    return reply.answer;
  };
  const ask = async (name, args) => {
    const reply = await instance.ask(name, 20000, args);
    if (reply.error) throw new Error(`${name}: ${reply.error}`);
  };
  const press_all = async (keys) => {
    for (const key of keys) await instance.press(Array.isArray(key) ? key : [key]);
  };
  const read_until = async (is_reached) => {
    const deadline = Date.now() + PATIENCE_MS;
    const first = await probe("read");
    let last = first;
    const messages = new Set([first.status]);
    while (!is_reached(last) && Date.now() < deadline) {
      await sleep(100);
      last = await probe("read");
      messages.add(last.status);
    }
    messages.delete("");
    return { reached: is_reached(last), first, last, messages };
  };
  const reaches = async (what, is_reached) => {
    const { reached, last } = await read_until(is_reached);
    if (!reached) throw new Error(`waited for ${what}: ${JSON.stringify(last)}`);
  };
  const seen_in = (all, place) => ({ ...all[place], status: all.status });
  const holds = (place, wanted) => (all) => Object.entries(wanted).every(([name, value]) => seen_in(all, place)[name] === value);
  // A message leaves the status bar by itself, so a failure shows the first reading beside the last.
  const place_holds = async (what, place, wanted) => {
    const { reached, first, last } = await read_until(holds(place, wanted));
    check(app, kind, what, reached, JSON.stringify({ first: seen_in(first, place), last: seen_in(last, place) }));
  };
  // Waiting for an empty status bar would pass once a message has left it, so any message seen on the way fails here. The late reading catches one that comes after the text.
  const place_holds_without_message = async (what, place, wanted) => {
    const { reached, first, messages } = await read_until(holds(place, wanted));
    await sleep(500);
    const late = await probe("read");
    if (late.status) messages.add(late.status);
    check(app, kind, what, reached && holds(place, wanted)(late) && messages.size === 0, JSON.stringify({ first: seen_in(first, place), late: seen_in(late, place), messages: [...messages] }));
  };
  const type_two_runs = async (place) => {
    await press_all([ESCAPE, ALT_N, "i", ..."Order", ESCAPE]);
    await place_holds_without_message(`${place}: the first run is typed`, place, { text: "Order" });
    await press_all(["A", SPACE, "x", "y", ESCAPE]);
    await place_holds_without_message(`${place}: the second run is typed`, place, { text: "Order xy" });
  };
  const jump = async (letter) => {
    await press_all([ESCAPE, "g", letter]);
    await sleep(700);
  };
  const vim_starts = async () => {
    await reaches("the mode label", (all) => all.mode_label !== "");
    await sleep(1000);
  };
  return { probe, ask, press_all, reaches, place_holds, place_holds_without_message, type_two_runs, jump, vim_starts };
}

// Puts back what a section staged, also after a failure. The compose script of `body_html` ends with its window.
const with_cleanup = (run) => async (instance, ctx) => {
  const { app, kind, check, close_compose, wait_for_state } = ctx;
  const tools = helpers(instance, ctx);
  try {
    await wait_for_state(instance, mail_window_ready);
    await run(tools);
  } finally {
    if (instance.exited() === null) {
      await tools.probe("restore");
      await close_compose(instance);
    }
  }
  check(app, kind, "the app survived", instance.exited() === null);
};

async function open_before_desertbird({ probe, ask, reaches, vim_starts }) {
  await probe("set_desertbird_enabled", false);
  await ask("begin_new", { isPlainText: true });
  await reaches("Thunderbird's setup step", (all) => all.body.can_undo);
  await probe("set_desertbird_enabled", true);
  await vim_starts();
}

const open_with_refilled_body = (isPlainText) => async ({ ask, vim_starts }) => {
  await ask("begin_new", { isPlainText });
  await vim_starts();
  await ask("refill_body_when_empty", { text: REFILL });
};

const run_body = (open_message, run_replace = async () => {}) => async (tools) => {
  const { press_all, place_holds, type_two_runs, jump } = tools;
  await open_message(tools);
  await jump("m");
  await type_two_runs("body");
  await press_all(["u"]);
  await place_holds("body: the first u keeps the latest text and says that it could not return", "body", { text: "Order xy", caret: 0, status: COULD_NOT_RETURN });
  await press_all(["u"]);
  await place_holds("body: the second u has nothing to undo, and the text stays", "body", { text: "Order xy", caret: 0, status: NOTHING_TO_UNDO });
  await press_all(["A", "!", ESCAPE]);
  await place_holds("body: typing goes on after the text", "body", { text: "Order xy!" });
  await press_all(["u"]);
  await place_holds("body: u takes back the new typing alone", "body", { text: "Order xy" });
  await run_replace(tools);
};

// The body still refills. The editor makes one step of the two Enters, so the count of the run's keys is one more than its steps.
async function replace_runs_in_html({ press_all, reaches, place_holds_without_message }) {
  await reaches("the message to leave the status bar", (all) => all.status === "");
  await press_all(["0", "R", "a", ["-k", "Return"], ["-k", "Return"], "b", ESCAPE]);
  await place_holds_without_message("body: a Replace run with two Enters is typed", "body", { text: "abder xy" });
  await press_all(["u"]);
  await place_holds_without_message("body: u takes back the run and nothing before it", "body", { text: "Order xy" });
}

// The two typed runs are one step of the editor, so one u takes both, as in a message opened after DesertBird started.
async function run_late_start(tools) {
  const { press_all, place_holds, place_holds_without_message, type_two_runs, jump } = tools;
  await open_before_desertbird(tools);
  await place_holds("late start: the setup step is gone", "body", { text: "", can_undo: false });
  await jump("m");
  await type_two_runs("body");
  await press_all(["u"]);
  await place_holds_without_message("late start: u undoes, with no message", "body", { text: "" });
  await press_all(["u"]);
  await place_holds("late start: the second u has nothing to undo", "body", { text: "", status: NOTHING_TO_UNDO });
  await press_all([CTRL_R]);
  await place_holds("late start: Ctrl+R brings the text back", "body", { text: "Order xy" });
}

async function run_fields({ probe, ask, press_all, reaches, place_holds, place_holds_without_message, type_two_runs, jump, vim_starts }) {
  await ask("begin_new", { isPlainText: true });
  await vim_starts();
  for (const [place, letter] of [["subject", "s"], ["to", "t"]]) {
    await probe("refill_field_when_empty", place, REFILL);
    await jump(letter);
    await type_two_runs(place);
    await press_all(["u"]);
    await place_holds_without_message(`${place}: u types the wanted text, with no message`, place, { text: "Order", caret: 0 });
    await press_all(["u"]);
    await place_holds(`${place}: the second u stops there`, place, { text: "Order", caret: 0, status: NOTHING_TO_UNDO });
    // The next field expects a status bar with no message.
    await reaches("the message to leave the status bar", (all) => all.status === "");
    // The wanted text is the empty field itself, which the listener refuses, so the text from before the u goes back.
    await probe("restore");
    await press_all(["d", "d"]);
    await place_holds_without_message(`${place}: the field is empty again`, place, { text: "" });
    await probe("refill_field_when_empty", place, REFILL);
    await press_all(["i", ..."Later", ESCAPE, "u"]);
    await place_holds(`${place}: u keeps the latest text when the field refuses the wanted one, and says so`, place, { text: "Later", caret: 0, status: COULD_NOT_RETURN });
    await press_all(["u"]);
    await place_holds(`${place}: the second u keeps it too`, place, { text: "Later", caret: 0, status: NOTHING_TO_UNDO });
    await reaches("the message to leave the status bar", (all) => all.status === "");
    await probe("restore");
    await press_all(["d", "d"]);
    await place_holds_without_message(`${place}: the field is empty for a Replace run`, place, { text: "" });
    await probe("refill_field_when_empty", place, REFILL);
    await press_all(["R", ..."Over", ESCAPE, "u"]);
    await place_holds(`${place}: u of a Replace run keeps the latest text and says that it could not return`, place, { text: "Over", caret: 0, status: COULD_NOT_RETURN });
    await reaches("the message to leave the status bar", (all) => all.status === "");
  }
}

// The profile of `field_vim`: no signature, so a new message starts empty.
const no_way_back = { kind: "field_vim_no_way_back", profile_kind: "field_vim" };
export const pieces = [
  { ...no_way_back, section: "body", run: with_cleanup(run_body(open_with_refilled_body(true))) },
  { ...no_way_back, section: "body_html", run: with_cleanup(run_body(open_with_refilled_body(false), replace_runs_in_html)) },
  { ...no_way_back, section: "late_start", run: with_cleanup(run_late_start) },
  { ...no_way_back, section: "fields", run: with_cleanup(run_fields) },
];
