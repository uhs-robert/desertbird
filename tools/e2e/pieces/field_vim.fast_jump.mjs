// Keys typed right behind a field jump of the compose normal mode, while Thunderbird waits for the clipboard inside the focus call. The wait is staged by the helper, because a real one comes only on a busy machine: an empty clipboard, which makes the edits of `fast_keys` wait, does not make a jump wait.

import { sleep, mail_window_ready } from "../predicates.mjs";

export const areas = ["compose"];

const KEY_GAP_MS = 10;
// Long enough for every key of a case to arrive in it, also on a slow machine.
const WAIT_MS = 400;
const PATIENCE_MS = 5000;
const INSERT = "-- INSERT --";
const NORMAL = "-- NORMAL --";
// Each letter of this text runs or starts something in the compose normal mode. `q` closes the window.
const BOUND_LETTERS = "esgqi";

const ESCAPE = ["-k", "Escape"];
const type = (text) => ["-d", String(KEY_GAP_MS), text];
const CASES = [
  { name: "g s and letters that are bound", keys: type(`gs${BOUND_LETTERS}`), wanted: { subject: BOUND_LETTERS, to: "", mode_label: INSERT } },
  { name: "g t and letters that are bound", keys: type(`gt${BOUND_LETTERS}`), wanted: { subject: "", to: BOUND_LETTERS, mode_label: INSERT } },
  { name: "g s, text, Escape and a letter", keys: [...type("gsab"), ...ESCAPE, ...type("x")], wanted: { subject: "ab", to: "", mode_label: NORMAL } },
  { name: "g s, text, Escape, g t and text", keys: [...type("gsab"), ...ESCAPE, ...type("gtcd")], wanted: { subject: "ab", to: "cd", mode_label: INSERT } },
];

async function run_fast_jump(instance, ctx) {
  const { app, kind, check, close_compose, wait_for_state } = ctx;
  const probe = async (verb, ...args) => {
    const reply = await instance.ask("compose_probe", 20000, { verb, args });
    if (reply.error) throw new Error(`${verb}: ${reply.error}`);
    return reply.answer;
  };
  const fields_now = async () => {
    const { subject, to, mode_label } = await probe("read");
    return { subject: subject.text, to: to.text, mode_label };
  };
  const wait_until = async (read, is_reached) => {
    const deadline = Date.now() + PATIENCE_MS;
    let seen = await read();
    while (!is_reached(seen) && Date.now() < deadline) {
      await sleep(100);
      seen = await read();
    }
    return seen;
  };
  await wait_for_state(instance, mail_window_ready);
  for (const { name, keys, wanted } of CASES) {
    const opened = await instance.ask("begin_new", 20000, { isPlainText: true });
    if (opened.error) throw new Error(opened.error);
    await sleep(2000);
    try {
      // A new message opens with the focus in To, and a jump to the field that has it moves nothing. So each case starts in the body.
      for (const [key, label] of [[ESCAPE, NORMAL], [["gm"], INSERT], [ESCAPE, NORMAL]]) {
        await instance.press(key);
        await wait_until(fields_now, ({ mode_label }) => mode_label === label);
      }
      await probe("delay_next_paste_check", WAIT_MS);
      await instance.press(keys);
      let seen;
      let early = null;
      try {
        await wait_until(() => probe("keys_in_paste_check"), (typed) => typed !== null);
        // The keys and the wait are over, so what the fields hold is final.
        await sleep(WAIT_MS + 300);
        early = await probe("keys_in_paste_check");
        seen = await fields_now();
      } catch (error) {
        seen = { error: String(error) };
      }
      check(app, kind, `${name}: keys arrived while the jump waited`, early !== null && early.length > 0, JSON.stringify(early));
      check(app, kind, `${name}: each key took effect in the new field and in order`, JSON.stringify(seen) === JSON.stringify(wanted), JSON.stringify(seen));
    } finally {
      await probe("restore");
    }
    await close_compose(instance);
  }
  check(app, kind, "the app survived", instance.exited() === null);
}

export const piece = { kind: "field_vim", section: "fast_jump", run: run_fast_jump };
