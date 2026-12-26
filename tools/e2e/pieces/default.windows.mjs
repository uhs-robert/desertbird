// The window keys: Wn opens a main window, Wc closes it, and Wo closes the other main windows but never a compose window or the window it runs from. Both close as the window's close button does, so an unsaved event in a tab raises Thunderbird's Save Event prompt first.

import { CTRL, sleep, window_has_focus, window_is_closed } from "../predicates.mjs";
import { section_piece } from "./_default_shared.mjs";

export const areas = ["tabs"];

const main_ids = (state) => state.windows.filter((window) => window.type === "normal").map((window) => window.id);
const compose_ids = (state) => state.windows.filter((window) => window.type === "messageCompose").map((window) => window.id);
const main_count_is = (count) => ({ what: `${count} main window(s)`, until: (state) => main_ids(state).length === count, show: (state) => `main windows ${JSON.stringify(main_ids(state))}`, timeout_ms: 15000 });
const tabs_of = (state, id) => state.windows.find((window) => window.id === id)?.tabs.map((tab) => `${tab.type}:${tab.title}`) ?? null;
const event_tab_shows = (id, title) => ({ what: `an event tab titled ${title} in window ${id}`, until: (state) => (tabs_of(state, id) ?? []).some((tab) => tab.startsWith("calendarEvent:") && tab.endsWith(title)), show: (state) => `tabs ${JSON.stringify(tabs_of(state, id))}`, timeout_ms: 15000 });
// The prompt is a dialog window, which the helper's window list leaves out. While it shows, the window it asks about stays open and no main window holds the focus.
const prompt_holds = (id) => (state) => tabs_of(state, id) !== null && !state.windows.some((window) => window.type === "normal" && window.focused === true);
const PROMPT_WAIT_MS = 2500;
const compose_open = { what: "a compose window", until: (state) => compose_ids(state).length > 0, show: (state) => `windows ${JSON.stringify(state.windows.map((window) => window.type))}`, timeout_ms: 15000 };

async function run_windows(instance, ctx) {
  const { app, kind, check, wait_for_state, key_and_state } = ctx;
  const first = main_ids(await instance.ask("state"))[0];

  // Wn: a second main window opens and takes the focus.
  await instance.press(["W"]);
  let state = await key_and_state(instance, ["n"], main_count_is(2));
  const second = main_ids(state).find((id) => id !== first);
  check(app, kind, "W n opens a second main window", main_ids(state).length === 2 && second !== undefined, `main windows ${JSON.stringify(main_ids(state))}`);
  state = await wait_for_state(instance, window_has_focus(second));

  // Wc in the new window closes it and leaves the first. A window that has just opened can drop a key before its runtime is live, so the press repeats while the second window still has the focus. Once it loses the focus the close is under way, and a repeat would reach the first window, the last main window, and quit the app.
  const has_focus = (id) => (snapshot) => snapshot.windows.some((window) => window.id === id && window.focused === true);
  for (let attempt = 0; attempt < 3 && has_focus(second)(state); attempt++) {
    await sleep(1500);
    await instance.press(["W"]);
    await instance.press(["c"]);
    await sleep(1500);
    state = await instance.ask("state");
  }
  state = await wait_for_state(instance, window_is_closed(second));
  check(app, kind, "W c closes the window it runs in and leaves the other main window", main_ids(state).length === 1 && main_ids(state)[0] === first, `main windows ${JSON.stringify(main_ids(state))}`);

  // Wo from the first window, with a second main window and a compose window open: the second closes, the compose window and the first window stay.
  await wait_for_state(instance, window_has_focus(first));
  await instance.press(["W"]);
  state = await key_and_state(instance, ["n"], main_count_is(2));
  const third = main_ids(state).find((id) => id !== first);
  await wait_for_state(instance, window_has_focus(third));
  await instance.ask("focus_window", 20000, { windowId: first });
  await wait_for_state(instance, window_has_focus(first));
  await sleep(500);
  state = await key_and_state(instance, ["c"], compose_open);
  const draft = compose_ids(state)[0];
  check(app, kind, "c opens a compose window beside the two main windows", draft !== undefined && main_ids(state).length === 2, `windows ${JSON.stringify(state.windows.map((window) => [window.id, window.type]))}`);
  await instance.ask("focus_window", 20000, { windowId: first });
  await wait_for_state(instance, window_has_focus(first));
  await sleep(500);
  await instance.press(["W"]);
  await instance.press(["o"]);
  state = await wait_for_state(instance, main_count_is(1));
  await sleep(1500);
  state = await instance.ask("state");
  check(app, kind, "W o closes the other main window", !main_ids(state).includes(third), `main windows ${JSON.stringify(main_ids(state))}`);
  check(app, kind, "W o keeps the window it ran from", main_ids(state).includes(first), `main windows ${JSON.stringify(main_ids(state))}`);
  check(app, kind, "W o keeps the compose window open", compose_ids(state).includes(draft), `compose windows ${JSON.stringify(compose_ids(state))}`);
  await ctx.close_compose(instance);
  await run_event_prompt(instance, ctx, first);
}

// A new event, typed and not saved, in a tab of a second main window. Wo from the first window and Wc in the second both stop at the Save Event prompt. Cancel keeps the window and the edit, and Save closes the window.
async function run_event_prompt(instance, ctx, first) {
  const { app, kind, check, wait_for_state, key_and_state, shot } = ctx;
  await wait_for_state(instance, window_has_focus(first));
  await instance.press(["W"]);
  let state = await key_and_state(instance, ["n"], main_count_is(2));
  const editing = main_ids(state).find((id) => id !== first);
  await wait_for_state(instance, window_has_focus(editing));
  await sleep(1500);
  for (const key of ["g", "p", "l"]) await instance.press([key]);
  await sleep(2000);
  await instance.press(CTRL("i"));
  // The tab opens as "New Event: New Event" and takes this title once its form is loaded and the title field is selected. A wait for the first title can miss it, and the form cannot take text yet.
  await wait_for_state(instance, event_tab_shows(editing, "New Event: "));
  await sleep(1500);
  await instance.press(["Base edit"]);
  state = await wait_for_state(instance, event_tab_shows(editing, "Base edit"));
  check(app, kind, "the second window holds an unsaved event in a tab", tabs_of(state, editing) !== null, `tabs ${JSON.stringify(tabs_of(state, editing))}`);

  await instance.ask("focus_window", 20000, { windowId: first });
  await wait_for_state(instance, window_has_focus(first));
  await sleep(500);
  await instance.press(["W"]);
  await instance.press(["o"]);
  await sleep(PROMPT_WAIT_MS);
  state = await instance.ask("state");
  await shot("windows_close_others_prompt");
  check(app, kind, "W o stops at the Save Event prompt of the window with the unsaved event", prompt_holds(editing)(state), `windows ${JSON.stringify(state.windows.map((window) => [window.id, window.focused]))}`);
  await instance.press(["-k", "Escape"]);
  state = await wait_for_state(instance, window_has_focus(first));
  check(app, kind, "Cancel in the prompt keeps the window open with the edit, and the focus goes back to the window of W o", (tabs_of(state, editing) ?? []).some((tab) => tab.endsWith("Base edit")), `tabs ${JSON.stringify(tabs_of(state, editing))}`);

  await instance.ask("focus_window", 20000, { windowId: editing });
  await wait_for_state(instance, window_has_focus(editing));
  await sleep(500);
  // Escape leaves the title field, so W reaches the keys.
  await instance.press(["-k", "Escape"]);
  await sleep(800);
  await instance.press(["W"]);
  await instance.press(["c"]);
  await sleep(PROMPT_WAIT_MS);
  state = await instance.ask("state");
  await shot("windows_close_prompt");
  check(app, kind, "W c stops at the Save Event prompt and keeps the window", prompt_holds(editing)(state), `windows ${JSON.stringify(state.windows.map((window) => [window.id, window.focused]))}`);
  await instance.press(["-k", "Return"]);
  state = await wait_for_state(instance, window_is_closed(editing));
  check(app, kind, "Save in the prompt closes the window", tabs_of(state, editing) === null && main_ids(state).includes(first), `main windows ${JSON.stringify(main_ids(state))}`);
}

// Profile kind "windows" adds the local calendar and event editing in a tab that the Save Event checks need.
export const piece = { ...section_piece({ section: "windows", only: [], run: run_windows }), profile_kind: "windows" };
