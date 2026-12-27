// The helper's Experiment that pauses the whole app at a key, as a busy mailbox does. See `app_pause.schema.json` for the verbs.
/* global ExtensionCommon, Services */

// The staged pause, or null: `keys` holds each key the mail window handled from the pausing key on, with the milliseconds since that key. `stop` takes the listener off.
let pause = null;

function restore() {
  pause?.stop();
  pause = null;
}

function pause_on_key(key, wait_ms) {
  restore();
  const { windowRoot, performance } = Services.wm.getMostRecentWindow("mail:3pane");
  const staged = { keys: [], stop: () => windowRoot.removeEventListener("keydown", on_key, true) };
  let began = null;
  function on_key(event) {
    if (began === null && event.key !== key) return;
    const pauses = began === null;
    began ??= performance.now();
    // Not `event.timeStamp`: its base differs from key to key here.
    staged.keys.push([event.key, Math.round(performance.now() - began)]);
    // A busy loop and not a timer: no other key and no message from another process may run meanwhile.
    while (pauses && performance.now() - began < wait_ms);
  }
  windowRoot.addEventListener("keydown", on_key, true);
  pause = staged;
}

// The pane that holds the focus, by the ids on the way from the window down to the focused element.
function focused_pane() {
  const ids = [];
  for (let node = Services.wm.getMostRecentWindow("mail:3pane").document.activeElement; node; node = node.contentDocument?.activeElement) ids.push(node.id);
  return ids.includes("folderTree") ? "folders" : ids.includes("messagepane") ? "body" : "threads";
}

this.app_pause = class extends ExtensionCommon.ExtensionAPI {
  onShutdown() {
    restore();
  }

  getAPI() {
    return {
      app_pause: {
        async pause_on_key(key, wait_ms) {
          pause_on_key(key, wait_ms);
        },
        async keys_handled() {
          return pause?.keys ?? null;
        },
        async focused_pane() {
          return focused_pane();
        },
        async restore() {
          restore();
        },
      },
    };
  }
};
