// The helper's Experiment, for what no WebExtension API gives in a compose window. See `compose_probe.schema.json` for the verbs.
/* global ExtensionCommon, Services, ChromeUtils */
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");

const DESERTBIRD_ID = "desertbird@uhs-robert";
const INPUT_IDS = { subject: "msgSubject", to: "toAddrInput" };

const remove_refills = new Set();

function compose_window() {
  const window = Services.wm.getMostRecentWindow("msgcompose");
  if (!window) throw new ExtensionCommon.ExtensionError("no compose window is open");
  return window;
}

async function set_desertbird_enabled(on) {
  const addon = await AddonManager.getAddonByID(DESERTBIRD_ID);
  await (on ? addon.enable() : addon.disable());
}

function clear_refills() {
  for (const remove of remove_refills) remove();
  remove_refills.clear();
}

function read_input(window, field) {
  const input = window.document.getElementById(INPUT_IDS[field]);
  return { text: input.value, caret: input.selectionStart };
}

function read_body(window) {
  const editor = window.GetCurrentEditor();
  const { body } = editor.document;
  const selection = editor.document.getSelection();
  let caret = null;
  if (selection.rangeCount) {
    const up_to_caret = selection.getRangeAt(0).cloneRange();
    up_to_caret.setStart(body, 0);
    caret = up_to_caret.toString().length;
  }
  return { text: body.textContent, caret, can_undo: editor.canUndo };
}

this.compose_probe = class extends ExtensionCommon.ExtensionAPI {
  onShutdown() {
    clear_refills();
  }

  getAPI() {
    return {
      compose_probe: {
        set_desertbird_enabled,
        async refill_field_when_empty(field, text) {
          const input = compose_window().document.getElementById(INPUT_IDS[field]);
          const refill = () => {
            if (!input.value) input.value = text;
          };
          input.addEventListener("input", refill);
          remove_refills.add(() => input.removeEventListener("input", refill));
        },
        async read() {
          const window = compose_window();
          const { document } = window;
          return {
            subject: read_input(window, "subject"),
            to: read_input(window, "to"),
            body: read_body(window),
            status: document.getElementById("statusText").textContent,
            mode_label: document.getElementById("desertbird-compose-mode")?.textContent ?? "",
          };
        },
        async restore() {
          clear_refills();
          await set_desertbird_enabled(true);
        },
      },
    };
  }
};
