// The helper's Experiment, for what no WebExtension API gives in a compose window. See `compose_probe.schema.json` for the verbs.
/* global ExtensionCommon, Services, ChromeUtils, Ci, Cu */
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");

const DESERTBIRD_ID = "desertbird@uhs-robert";
const INPUT_IDS = { subject: "msgSubject", to: "toAddrInput" };

const remove_refills = new Set();
// The staged wait: `keys` holds what was typed in it, and is null until it has run. `restore` puts Thunderbird's own function back.
let paste_wait = null;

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

// Stands in for a slow clipboard. Thunderbird asks the clipboard in this check only while a header field has the focus, so no other check waits here.
function delay_paste_check(window, wait_ms) {
  paste_wait?.restore();
  const { goUpdateCommand } = window;
  const wait = {
    keys: null,
    restore() {
      wait.restore = () => {};
      if (!Cu.isDeadWrapper(window)) window.goUpdateCommand = goUpdateCommand;
    },
  };
  paste_wait = wait;
  window.goUpdateCommand = function (command) {
    if (command === "cmd_paste" && window.document.activeElement?.localName === "input") {
      wait.restore();
      wait.keys = [];
      const note_key = (event) => void wait.keys.push(event.key);
      window.windowRoot.addEventListener("keydown", note_key, true);
      try {
        const end = Date.now() + wait_ms;
        // Wakes the event loop, which sleeps while no event comes.
        window.setTimeout(() => {}, wait_ms);
        Services.tm.spinEventLoopUntil("desertbird e2e: slow clipboard", () => window.closed || Date.now() >= end);
      } finally {
        window.windowRoot?.removeEventListener("keydown", note_key, true);
      }
    }
    return goUpdateCommand.call(window, command);
  };
}

function restore_paste_check() {
  paste_wait?.restore();
  paste_wait = null;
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
    restore_paste_check();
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
        async delay_next_paste_check(wait_ms) {
          delay_paste_check(compose_window(), wait_ms);
        },
        async keys_in_paste_check() {
          return paste_wait?.keys ?? null;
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
        async open_draft(message_id) {
          const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
          const folder = MailServices.accounts.localFoldersServer.rootFolder.getFolderWithFlags(Ci.nsMsgFolderFlags.Drafts);
          const header = folder.msgDatabase.getMsgHdrForMessageID(message_id);
          MailServices.compose.OpenComposeWindow(null, header, folder.getUriForMsg(header), Ci.nsIMsgCompType.Draft, Ci.nsIMsgCompFormat.Default, null, null, null);
        },
        async security_flags() {
          const window = compose_window();
          return { signs: window.gSendSigned, encrypts: window.gSendEncrypted };
        },
        async restore() {
          clear_refills();
          restore_paste_check();
          await set_desertbird_enabled(true);
        },
      },
    };
  }
};
