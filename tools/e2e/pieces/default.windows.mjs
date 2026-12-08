// The window keys: Wn opens a main window, Wc closes it, and Wo closes the other main windows but never a compose window or the window it runs from.

import { sleep, window_has_focus, window_is_closed } from "../predicates.mjs";
import { section_piece } from "./_default_shared.mjs";

export const areas = ["tabs"];

const main_ids = (state) => state.windows.filter((window) => window.type === "normal").map((window) => window.id);
const compose_ids = (state) => state.windows.filter((window) => window.type === "messageCompose").map((window) => window.id);
const main_count_is = (count) => ({ what: `${count} main window(s)`, until: (state) => main_ids(state).length === count, show: (state) => `main windows ${JSON.stringify(main_ids(state))}`, timeout_ms: 15000 });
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
}

export const piece = section_piece({ section: "windows", only: [], run: run_windows });
