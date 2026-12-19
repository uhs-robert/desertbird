// `mail draft` while the user types: the keys reach the To field of the window it opens, and the save turns them into a recipient. No draft may answer ok with a recipient nobody asked for. Whether a key lands in time is a race, so the piece reports how many drafts were corrected and fails only on a wrong outcome.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep, mail_window_ready } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, bridge_cli, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge", "compose"];

// A long body widens the time between the open and the save, when a key can land.
const LONG_BODY = "- a **bold** word and a [link](https://example.org/x)\n".repeat(1100);
// The start of the contacts that `make_contacts` adds, so autocomplete has a match.
const TYPED = "ali";
// Milliseconds from the window showing to the first key. The last of each pair keeps typing until the command ends, so keys land during the correction too.
const TRIALS = [70, 100, 130, 160].flatMap((delay) => [{ delay, keep_typing: false }, { delay, keep_typing: true }]);

// wlrctl segfaulted now and then (2026-12-18). The count runs synchronously inside a loop that watches for the compose window, so a failed run is repeated at once, with no pause that could hide the window appearing or closing.
const WLRCTL_TRIES = 5;

function count_toplevels(env) {
  let last_failure = "";
  for (let attempt = 1; attempt <= WLRCTL_TRIES; attempt++) {
    try {
      return execFileSync("wlrctl", ["toplevel", "list"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim().split("\n").length;
    } catch (error) {
      last_failure = error.signal ? `signal ${error.signal}` : error.status != null ? `exit code ${error.status}` : String(error.message);
      const said = String(error.stderr ?? "").trim();
      if (said) last_failure += `, stderr: ${said}`;
    }
  }
  throw new Error(`wlrctl toplevel list failed on all ${WLRCTL_TRIES} tries; last failure: ${last_failure}`);
}

async function run_bridge_drafts_typed(instance, ctx) {
  const { check, note, wait_for_state, piece_dir } = ctx;
  const app = instance.app;
  const kind = "bridge_draft_typed";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) {
    note(app, kind, "typed drafts not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
    return;
  }
  const { desertfox, show } = bridge_cli(piece_dir);
  await wait_for_state(instance, mail_window_ready);
  await instance.ask("tell_desertbird", 20000, { message: { desertbird_settings: { ...BASE_SETTINGS, bridge_allow_drafts: true } } });
  let connected = desertfox("state");
  for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
    await sleep(500);
    connected = desertfox("state");
  }
  check(app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected));
  if (connected.status !== 0) return;
  await instance.ask("make_contacts", 20000);

  const body_path = join(piece_dir, "typed_body.md");
  writeFileSync(body_path, LONG_BODY);
  const runtime = join(piece_dir, "runtime");
  const env = { PATH: process.env.PATH, HOME: join(piece_dir, "home"), XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: readdirSync(runtime).find((entry) => /^wayland-\d+$/.test(entry)), LANG: "C.UTF-8" };
  const open_windows = () => count_toplevels(env);
  // A local folder keeps a replaced draft in its file until it is compacted, so the file counts the saves.
  const saves_so_far = () => instance.folder_message_ids("Drafts").length;

  async function draft_while_typing(subject, recipient_words, expected, typing) {
    const windows_before = open_windows();
    const saves_before = saves_so_far();
    const child = spawn(DESERTFOX_CLI, ["--app", "thunderbird", "mail", "draft", ...recipient_words, "--subject", subject, "--markdown", "--body-file", body_path], { env });
    let answer = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (answer += data));
    let status = null;
    const ended = new Promise((resolve) => child.on("close", (code) => resolve((status = code ?? -1))));
    if (typing) {
      for (let waited = 0; waited < 8000 && status === null && open_windows() <= windows_before; waited += 10) await sleep(10);
      await sleep(typing.delay);
      do await instance.press([TYPED]);
      while (typing.keep_typing && status === null);
    }
    await ended;
    const copies = (await instance.ask("drafts_raw", 30000, { subject })).raw;
    const headers = copies.map((raw) => raw.split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, " "));
    const right = headers.every((header) => {
      const to = /^To: (.*)$/im.exec(header)?.[1] ?? "";
      return to.split(",").length === 1 && to.includes(expected) && !/^b?cc: ./im.test(header);
    });
    const saves = saves_so_far() - saves_before;
    const outcome = status !== 0 ? "refused" : !right ? "wrong" : saves > 1 ? "corrected" : "clean";
    return { subject, outcome, saves, copies: copies.length, answer: answer.trim(), to: headers.map((header) => /^To: .*$/im.exec(header)?.[0]) };
  }

  const reply_id = (await instance.ask("message_api_id", 20000, { header_id: "inbox-s2@fixture.invalid" })).id;
  const new_message = ["--to", "ann@example.org"];
  const untouched = [await draft_while_typing("E2E untouched", new_message, "ann@example.org"), await draft_while_typing("E2E untouched reply", ["--reply-to", String(reply_id)], "reply-to-s2@fixture.invalid")];
  check(app, kind, "a draft with no typing is saved once with its own recipient, a reply too", untouched.every((trial) => trial.outcome === "clean" && trial.copies === 1), JSON.stringify(untouched));

  // New messages only: a reply opens with the focus in the body, so the keys would not reach To.
  const typed = [];
  for (const [index, trial] of TRIALS.entries()) typed.push(await draft_while_typing(`E2E typed ${index}`, new_message, "ann@example.org", trial));
  const with_outcome = (outcome) => typed.filter((trial) => trial.outcome === outcome);
  note(app, kind, "drafts saved while keys were typed", `${typed.length} trials: ${["clean", "corrected", "refused", "wrong"].map((outcome) => `${with_outcome(outcome).length} ${outcome}`).join(", ")}; ${JSON.stringify(typed)}`);
  check(app, kind, "no draft answers ok with a recipient nobody asked for", with_outcome("wrong").length === 0, JSON.stringify(with_outcome("wrong")));
  check(app, kind, "a corrected draft replaces the first one in Drafts", typed.every((trial) => trial.copies === 1), JSON.stringify(typed.filter((trial) => trial.copies !== 1)));
  check(app, kind, "a refused draft says its recipients are not confirmed", with_outcome("refused").every((trial) => trial.answer.includes("recipients could not be confirmed")), JSON.stringify(with_outcome("refused")));
  check(app, kind, "the app survived the drafts", instance.exited() === null);
}

export const piece = {
  kind: "bridge_draft_typed",
  section: "main",
  // The profile with an HTML identity, so the Markdown body takes the longer path to the save.
  profile_kind: "bridge_draft_html",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run: (instance, ctx) => run_bridge_drafts_typed(instance, ctx),
};
