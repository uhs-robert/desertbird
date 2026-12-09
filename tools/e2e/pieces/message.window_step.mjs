// J, K, ] u and [ u in a message window opened from a list: each steps the window's message, a step at either end or past the last unread message refuses with a toast and never wraps, and `] u` skips a read message. A held `[ Space u u u` keeps stepping across the message loads, and Escape ends it. The last find carries over to the next message. The window comes from `messageDisplay.open`, so its view is the Reading folder in list order (plain, html, remote, sandbox).

import { sleep } from "../predicates.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";

export const areas = ["message_body", "mail_keys", "motions"];

// The region of a message window where its toast draws, and a wait that outlasts the toast.
const WINDOW_HUD_REGION = "600,300 660x420";
const TOAST_WAIT_MS = 8000;

const SUBJECTS = { plain: "Reading plain", html: "Reading html", remote: "Reading remote content", sandbox: "Reading sandboxed html" };

const body_reports = (what, since, window_ids) => ({ what: `the document of ${what} to report`, until: (state) => state.body !== null && state.body.doc_start >= since && window_ids(state).includes(state.body.window_id), show: (state) => `body of window ${state.body?.window_id}, started ${state.body?.doc_start}`, timeout_ms: 10000 });
const message_windows = (state) => state.windows.filter((window) => window.type === "messageDisplay");
const title_of = (state, window_id) => state.windows.find((window) => window.id === window_id)?.tabs[0]?.title ?? null;

async function run_window_step(instance, ctx) {
  const { app, kind, report, check, note, open_inbox, wait_for_state, wait_pixels, hud_pixels } = ctx;
  const shot = async (name, line) => {
    const path = await instance.shot(`${app}_${kind}_${name}`);
    report.shots.push({ app, kind, path, name, line });
    return path;
  };
  const opened = await open_inbox(instance);
  check(app, kind, "open the Inbox with keys", opened === "/Inbox", `displayed folder ${opened}`);

  const main_window_id = (await instance.ask("state")).windows.find((window) => window.type === "normal")?.id;
  const focus = async (window_id) => {
    await instance.ask("focus_window", 20000, { windowId: window_id });
    await sleep(800);
  };
  const open_window_of = async (id) => {
    await focus(main_window_id);
    await instance.ask(`select:${id}@fixture.invalid`, 30000);
    await sleep(800);
    const since = Date.now();
    await instance.ask("open_message_window");
    const state = await wait_for_state(instance, body_reports(`the window of ${id}`, since, (current) => message_windows(current).map((window) => window.id)));
    await focus(state.body.window_id);
    return state.body.window_id;
  };
  const shows = (window_id, subject) => ({ what: `the window to show ${subject}`, until: (state) => title_of(state, window_id) === subject, show: (state) => `title ${title_of(state, window_id)}`, timeout_ms: 8000, soft: true });
  // After a step the window loads a new document, and a key before its body script is live reaches no one. So each step waits for the new document to report live.
  const live_again = (window_id, since) => ({ what: "the new document to report live", until: (state) => state.body?.window_id === window_id && state.body.doc_start >= since && state.body.live === true, show: (state) => JSON.stringify(state.body), timeout_ms: 10000, soft: true });
  // Presses each key group in turn and waits for the subject that goes with it, then for the new document to be live.
  const walk = async (window_id, groups, subjects, what) => {
    let state;
    for (const [index, keys] of groups.entries()) {
      const since = Date.now();
      for (const key of keys) await instance.press([key]);
      state = await wait_for_state(instance, shows(window_id, subjects[index]));
      await wait_for_state(instance, live_again(window_id, since));
    }
    const subject = subjects.at(-1);
    check(app, kind, `message window: ${what} shows ${subject}`, title_of(state, window_id) === subject, `title ${title_of(state, window_id)}`);
  };
  const step_to = (window_id, keys, subject, what) => walk(window_id, [keys], [subject], what);
  // A refused step shows a toast in the window and leaves the message as it was. The wait afterwards outlasts the toast, so the next one starts bare.
  const refused = async (window_id, keys, subject, what) => {
    await sleep(500);
    const bare = await hud_pixels(instance, `${app}_step_bare`, WINDOW_HUD_REGION);
    for (const key of keys) await instance.press([key]);
    const toast = await wait_pixels(instance, `the refusal toast of ${what} to draw`, `${app}_step_toast`, WINDOW_HUD_REGION, ctx.drawn_since(bare), { timeout_ms: 4000 });
    const state = await instance.ask("state");
    await shot(`step_refused_${what.replace(/[^a-z]+/gi, "_")}`, `the message window after ${what} was refused: a toast shows and the message is still ${subject}`);
    check(app, kind, `message window: ${what} shows a toast and keeps ${subject}`, toast !== bare && title_of(state, window_id) === subject && message_windows(state).length === 1, `toast ${toast !== bare}, title ${title_of(state, window_id)}`);
    await sleep(TOAST_WAIT_MS);
  };

  // Plain steps in list order, and the two ends.
  const window_id = await open_window_of("reading-html");
  check(app, kind, "message window: opened on Reading html", title_of(await instance.ask("state"), window_id) === SUBJECTS.html);
  await step_to(window_id, ["J"], SUBJECTS.remote, "J");
  await step_to(window_id, ["K"], SUBJECTS.html, "K");
  await step_to(window_id, ["K"], SUBJECTS.plain, "K");
  await refused(window_id, ["K"], SUBJECTS.plain, "K at the first message");
  await walk(window_id, [["J"], ["J"], ["J"]], [SUBJECTS.html, SUBJECTS.remote, SUBJECTS.sandbox], "J, J, J");
  await refused(window_id, ["J"], SUBJECTS.sandbox, "J at the last message");

  // Unread steps. The sandbox message is marked unread and left, then plain is marked unread, so the last message has an earlier unread one that next unread would wrap to.
  for (const key of ["m", "u"]) await instance.press([key]);
  const marked = await wait_for_state(instance, { what: "m u to mark the sandbox message unread", until: (state) => state.flags["reading-sandbox@fixture.invalid"]?.read === false, show: (state) => JSON.stringify(state.flags["reading-sandbox@fixture.invalid"]), timeout_ms: 8000, soft: true });
  check(app, kind, "message window: m u marks the shown message unread", marked.flags["reading-sandbox@fixture.invalid"]?.read === false, JSON.stringify(marked.flags["reading-sandbox@fixture.invalid"]));
  await walk(window_id, [["K"], ["K"], ["K"]], [SUBJECTS.remote, SUBJECTS.html, SUBJECTS.plain], "K, K, K");
  for (const key of ["m", "u"]) await instance.press([key]);
  await wait_for_state(instance, { what: "m u to mark the plain message unread", until: (state) => state.flags["reading-plain@fixture.invalid"]?.read === false, show: (state) => JSON.stringify(state.flags["reading-plain@fixture.invalid"]), timeout_ms: 8000, soft: true });
  await step_to(window_id, ["]", "u"], SUBJECTS.sandbox, "] u over two read messages");
  await refused(window_id, ["]", "u"], SUBJECTS.sandbox, "] u at the last unread message, with an earlier unread one to wrap to");
  await step_to(window_id, ["[", "u"], SUBJECTS.plain, "[ u");
  await refused(window_id, ["[", "u"], SUBJECTS.plain, "[ u at the first unread message");

  // A held [ across message loads. The window handler's matcher outlives each load, so [ Space u u u walks back over three unread messages. Plain, html and remote are marked unread on the way to sandbox, and sandbox gets a star, so the u after Escape has a visible undo.
  const flags_of = (id) => (state) => JSON.stringify(state.flags[`${id}@fixture.invalid`]);
  const after_keys = async (keys, id, what, until) => {
    for (const key of keys) await instance.press([key]);
    return wait_for_state(instance, { what, until: (state) => until(state.flags[`${id}@fixture.invalid`] ?? {}), show: flags_of(id), timeout_ms: 8000, soft: true });
  };
  for (const [id, subject] of [["reading-plain", SUBJECTS.html], ["reading-html", SUBJECTS.remote], ["reading-remote", SUBJECTS.sandbox]]) {
    await after_keys(["m", "u"], id, `m u to mark ${id} unread`, (flags) => flags.read === false);
    await step_to(window_id, ["J"], subject, `J after marking ${id} unread`);
  }
  const starred = await after_keys(["m", "s"], "reading-sandbox", "m s to star the sandbox message", (flags) => flags.flagged === true);
  check(app, kind, "message window: m s stars the shown message", starred.flags["reading-sandbox@fixture.invalid"]?.flagged === true, flags_of("reading-sandbox")(starred));
  // No pause after the new document reports live: the hold is still open, so the next u must step at once.
  for (const [index, subject] of [SUBJECTS.remote, SUBJECTS.html, SUBJECTS.plain].entries()) {
    const since = Date.now();
    for (const key of index === 0 ? [["["], ["-k", "space"], ["u"]] : [["u"]]) await instance.press(key);
    const state = await wait_for_state(instance, shows(window_id, subject));
    await wait_for_state(instance, live_again(window_id, since));
    check(app, kind, `message window: held [ step ${index + 1} shows ${subject}`, title_of(state, window_id) === subject, `title ${title_of(state, window_id)}`);
  }
  await shot("held_step_panel", "the message window after [ Space u u u: the plain message shows, with the held [ panel");
  await instance.press(["-k", "Escape"]);
  await sleep(500);
  const undone = await after_keys(["u"], "reading-sandbox", "u after Escape to undo the star", (flags) => flags.flagged === false);
  await sleep(1500);
  const after_undo = await instance.ask("state");
  check(app, kind, "message window: Escape ends the held [, so u undoes the star and steps no message", undone.flags["reading-sandbox@fixture.invalid"]?.flagged === false && title_of(after_undo, window_id) === SUBJECTS.plain && message_windows(after_undo).length === 1, `${flags_of("reading-sandbox")(undone)}, title ${title_of(after_undo, window_id)}, ${message_windows(after_undo).length} windows`);

  // Keys typed while the window loads the next message, with no wait for the new document. A key GAP_MS after a step key often lands in the span from the new document's start to its keys going live (measured in the note), where a key was once dropped or ran at the root. The timing is not fixed, so each check holds wherever a key lands, and it fails only when a key in the gap runs at the root.
  const GAP_MS = 50;
  const measure_since = Date.now();
  await instance.press(["J"]);
  const { body: measured } = await wait_for_state(instance, live_again(window_id, measure_since));
  note(app, kind, "message window: the load gap after J", `document start ${measured?.doc_start - measure_since} ms after the press began, helper script at ${measured?.script_ms} ms, live at ${measured?.live_ms} ms`);
  // An Escape after a held step must never close the window: pages.js cancels it under a pending hold, and in the load wait it keeps it for the new message. The run cannot tell where it landed, so this check fails only when it lands in the gap and closes the window.
  await after_keys(["m", "u"], "reading-html", "m u to mark the html message unread", (flags) => flags.read === false);
  await step_to(window_id, ["K"], SUBJECTS.plain, "K before the gap Escape");
  await after_keys(["m", "s"], "reading-plain", "m s to star the plain message", (flags) => flags.flagged === true);
  const escape_since = Date.now();
  for (const key of [["]"], ["-k", "space"], ["u"], ["-k", "Escape"]]) (await instance.press(key), await sleep(GAP_MS));
  await wait_for_state(instance, live_again(window_id, escape_since));
  await sleep(1500);
  const after_escape = await instance.ask("state");
  const escape_kept_window = message_windows(after_escape).length === 1;
  check(app, kind, "message window: an Escape typed while the next message loads leaves the window open", escape_kept_window && title_of(after_escape, window_id) === SUBJECTS.html, `${message_windows(after_escape).length} windows, title ${title_of(after_escape, window_id)}`);
  let gap_window_id = window_id;
  // k, a key outside the group, ends any hold left before the next keys. The unit tests show that an Escape kept in the load wait ends the hold.
  if (escape_kept_window) (await instance.press(["k"]), await sleep(500));
  else gap_window_id = await open_window_of("reading-html");
  // Three unread messages ahead of plain, and plain gets a star, so a gap u that ran undo shows as a lost star. Each u waits in the load wait for the message the step before it loads, so the walk reaches sandbox. The check asks only that it moved and ran no undo, and the note says where it stopped.
  // The undo log must read: the star clear, m u three times, the star. Then the first undo a gap u runs takes the star off, and so do a second and a third, which undo the m u marks. Plain keeps its star from the Escape section, so it is cleared here, before the marks.
  await step_to(gap_window_id, ["K"], SUBJECTS.plain, "K to plain to clear its star");
  if ((await instance.ask("state")).flags["reading-plain@fixture.invalid"]?.flagged === true) await after_keys(["m", "s"], "reading-plain", "m s to clear the star of the plain message", (flags) => flags.flagged === false);
  await walk(gap_window_id, [["J"], ["J"], ["J"]], [SUBJECTS.html, SUBJECTS.remote, SUBJECTS.sandbox], "J, J, J before the gap keys");
  for (const [id, subject] of [["reading-sandbox", SUBJECTS.remote], ["reading-remote", SUBJECTS.html], ["reading-html", SUBJECTS.plain]]) {
    await after_keys(["m", "u"], id, `m u to mark ${id} unread`, (flags) => flags.read === false);
    await step_to(gap_window_id, ["K"], subject, `K after marking ${id} unread`);
  }
  await after_keys(["m", "s"], "reading-plain", "m s to star the plain message as the last mark", (flags) => flags.flagged === true);
  const gap_since = Date.now();
  for (const key of [["]"], ["-k", "space"], ["u"], ["u"], ["u"]]) (await instance.press(key), await sleep(GAP_MS));
  await sleep(2000);
  await wait_for_state(instance, live_again(gap_window_id, gap_since));
  await sleep(1500);
  const after_gap = await instance.ask("state");
  const gap_title = title_of(after_gap, gap_window_id);
  note(app, kind, `message window: ] Space u u u ${GAP_MS} ms apart stopped at`, `${gap_title}`);
  check(app, kind, `message window: ] Space u u u ${GAP_MS} ms apart steps and runs no undo`, [SUBJECTS.html, SUBJECTS.remote, SUBJECTS.sandbox].includes(gap_title) && after_gap.flags["reading-plain@fixture.invalid"]?.flagged === true && message_windows(after_gap).length === 1, `title ${gap_title}, plain ${flags_of("reading-plain")(after_gap)}, ${message_windows(after_gap).length} windows`);
  // J then m s with no wait for the load: the star must land on the message J loads, never on the one before it, and never be lost in the load. The keys go GAP_MS apart. With no pause, m and s were lost on both apps, also after the wait stopped keeping DOM events, and a debug run saw them never reach the window root.
  await instance.ask("close_message_windows");
  await sleep(1000);
  const star_window_id = await open_window_of("reading-plain");
  for (const id of ["reading-plain", "reading-html"]) {
    if ((await instance.ask("state")).flags[`${id}@fixture.invalid`]?.flagged !== true) continue;
    if (id === "reading-html") await step_to(star_window_id, ["J"], SUBJECTS.html, "J to html to clear its star");
    await after_keys(["m", "s"], id, `m s to clear the star of ${id}`, (flags) => flags.flagged === false);
    if (id === "reading-html") await step_to(star_window_id, ["K"], SUBJECTS.plain, "K back to plain");
  }
  for (const key of ["J", "m", "s"]) (await instance.press([key]), await sleep(GAP_MS));
  const star_moved = await wait_for_state(instance, { what: "J m s to star the html message", until: (state) => state.flags["reading-html@fixture.invalid"]?.flagged === true, show: flags_of("reading-html"), timeout_ms: 8000, soft: true });
  check(app, kind, "message window: m s typed right after J stars the message J loads", star_moved.flags["reading-html@fixture.invalid"]?.flagged === true && star_moved.flags["reading-plain@fixture.invalid"]?.flagged !== true && title_of(star_moved, star_window_id) === SUBJECTS.html, `html ${flags_of("reading-html")(star_moved)}, plain ${flags_of("reading-plain")(star_moved)}, title ${title_of(star_moved, star_window_id)}`);
  // The last find of the window carries over to the next message. `150 of` is in every Reading message, far down, so a find scrolls to it. J and n go GAP_MS apart, so n most often waits in the load wait and runs on the message J loads.
  // `since` is the start a document must have after: the find in the document that K just loaded passes 0, since no new document follows it.
  const finds = (what, since) => ({ what, until: (state) => state.body?.window_id === star_window_id && state.body.doc_start >= since && state.body.selection === "150 of" && state.body.scroll_y > state.body.inner_height, show: (state) => `window ${state.body?.window_id}, selection ${JSON.stringify(state.body?.selection)}, scrollY ${state.body?.scroll_y}, started ${state.body?.doc_start}`, timeout_ms: 8000, soft: true });
  await step_to(star_window_id, ["K"], SUBJECTS.plain, "K back to plain before the find");
  await instance.press(["/"]);
  await sleep(1500);
  await instance.press(["150 of"]);
  await instance.press(["-k", "Return"]);
  let found = await wait_for_state(instance, finds("find 150 of to select its match in the plain message", 0));
  check(app, kind, "message window: find selects the match and scrolls to it", found.body?.selection === "150 of" && title_of(found, star_window_id) === SUBJECTS.plain, `selection ${JSON.stringify(found.body?.selection)}, title ${title_of(found, star_window_id)}`);
  const carry_since = Date.now();
  for (const key of ["J", "n"]) (await instance.press([key]), await sleep(GAP_MS));
  found = await wait_for_state(instance, finds("n typed right after J to find 150 of in the html message", carry_since));
  await shot("find_carried_over", "the message window after find 150 of, then J and n: the html message shows with 150 of selected");
  check(app, kind, "message window: n typed right after J finds the last pattern in the message J loads", found.body?.selection === "150 of" && title_of(found, star_window_id) === SUBJECTS.html, `selection ${JSON.stringify(found.body?.selection)}, title ${title_of(found, star_window_id)}, scrollY ${found.body?.scroll_y}`);
  // A threaded Inbox: the window of a reply inside a collapsed thread. The shown row is hidden, so the view check must still find the neighbors. Each body starts "Body of <id>.", which tells the messages of one thread apart.
  const shown_body = (state) => (state.body?.window_id === threaded_id ? (state.body.text_start ?? "") : "");
  const shows_body = (id) => ({ what: `the window to show ${id}`, until: (state) => shown_body(state).startsWith(`Body of ${id}.`), show: (state) => JSON.stringify(shown_body(state).slice(0, 40)), timeout_ms: 8000, soft: true });
  await instance.ask("close_message_windows");
  await sleep(1000);
  const threaded_id = await open_window_of("inbox-t0-m1");
  const threaded_step = async (keys, id, what) => {
    const since = Date.now();
    for (const key of keys) await instance.press([key]);
    const state = await wait_for_state(instance, shows_body(id));
    await wait_for_state(instance, live_again(threaded_id, since));
    check(app, kind, `message window, threaded Inbox: ${what} shows ${id}`, shown_body(state).startsWith(`Body of ${id}.`), JSON.stringify(shown_body(state).slice(0, 40)));
  };
  await wait_for_state(instance, shows_body("inbox-t0-m1"));
  await threaded_step(["J"], "inbox-t0-m2", "J from a reply in a collapsed thread");
  await threaded_step(["K"], "inbox-t0-m1", "K");
  await threaded_step(["K"], "inbox-t0-m0", "K again");
  check(app, kind, "the app survived", instance.exited() === null);
  check(app, kind, "message window: the window is still the only one", message_windows(await instance.ask("state")).length === 1);
}

export const piece = { kind: "message", section: "window_step", profile_kind: "message", deadline_s: LONG_PIECE_DEADLINE_S, run: run_window_step };
