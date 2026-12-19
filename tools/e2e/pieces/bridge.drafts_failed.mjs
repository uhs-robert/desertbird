// `mail draft` when the save goes wrong or the hidden window's life is cut short: the answer is true each time, and no window is left that would keep the application running unseen.

import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "../predicates.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { BASE_SETTINGS, SETTINGS_SCRIPT, check_compose_keys, install_bridge_host, start_draft_session } from "./_bridge_shared.mjs";

export const areas = ["bridge", "compose"];

const NOT_SAVED = "the draft could not be saved";
const MAY_EXIST = "the save did not finish in time, so a draft may exist: check Drafts before trying again";
const DISCONNECTED = "the extension disconnected";
// The 30 s of a draft, with time for the answer.
const PAST_TIMEOUT_MS = 38000;

// Added to this piece's copy of the add-on alone. `stall_body` holds a draft with its window open and nothing saved, `no_hidden_window` plays a Thunderbird that cannot hide one.
const CONTROL_SCRIPT = `${SETTINGS_SCRIPT}
const draft_control = { stall_body: false, no_hidden_window: false };
const set_details = messenger.compose.setComposeDetails.bind(messenger.compose);
messenger.compose.setComposeDetails = (tab_id, details) => (draft_control.stall_body && (details.body ?? details.plainTextBody) != null ? new Promise((resolve, reject) => (draft_control.go_on = () => set_details(tab_id, details).then(resolve, reject))) : set_details(tab_id, details));
const open_hidden = messenger.draftwin.open.bind(messenger.draftwin);
messenger.draftwin.open = (args) => (draft_control.no_hidden_window ? Promise.resolve(null) : open_hidden(args));
messenger.runtime.onMessageExternal.addListener((message) => {
  if (message?.draft_control) return Promise.resolve(Object.assign(draft_control, message.draft_control) && true);
  if (message?.go_on) return Promise.resolve((draft_control.go_on?.(), true));
  if (message?.reload) return Promise.resolve((setTimeout(() => messenger.runtime.reload(), 100), true));
  return false;
});
`;

async function open_session(instance, ctx, kind) {
  const session = await start_draft_session(instance, ctx, kind);
  if (!session) return null;
  const body_path = join(ctx.piece_dir, "body.txt");
  writeFileSync(body_path, "Hello there\n");
  const { check, wait_for } = ctx;
  const start = (subject) => session.start_draft("--subject", subject, "--to", "ann@example.org", "--body-file", body_path);
  const check_answer = (name, run, wanted) => check(instance.app, kind, `${name}: the answer is "${wanted}"`, run.answer.includes(wanted) && (run.status === 0) === (wanted === "draft saved"), JSON.stringify({ status: run.status, answer: run.answer, ms: run.ms }));
  const check_nothing_left = async (name, windows_before) => {
    const left = await wait_for(instance, "the draft's windows to close", async () => ({ compose: (await session.compose_windows()).length, shown: session.open_windows() }), (seen) => seen.compose === 0 && seen.shown === windows_before, { soft: true, timeout_ms: 4000 });
    check(instance.app, kind, `${name}: no compose window and no prompt is left`, left.compose === 0 && left.shown === windows_before, JSON.stringify({ ...left, windows_before }));
  };
  // A draft held with its window open, before any save. The window is the hidden one unless `visible` asks for the fallback.
  const start_stalled = async (subject, { visible = false } = {}) => {
    const windows_before = session.open_windows();
    await session.tell({ draft_control: { stall_body: true, no_hidden_window: visible } });
    const run = start(subject);
    await wait_for(instance, "the window of the held draft", async () => (await session.compose_windows()).some((window) => window.tabs[0]?.subject === subject), (found) => found, { timeout_ms: 10000 });
    const shown = await wait_for(instance, "the shown windows", async () => session.open_windows() - windows_before, (count) => count === Number(visible), { soft: true });
    check(instance.app, kind, `${subject}: the held draft shows ${visible ? "one compose window" : "no window"}`, shown === Number(visible), `${shown} new`);
    return run;
  };
  return { ...session, start, start_stalled, check_answer, check_nothing_left };
}

// A Drafts file that cannot be written makes Thunderbird ask "Save / Don't Save / Retry" in a window of its own.
async function run_failed_saves(instance, ctx) {
  const { check, wait_for } = ctx;
  const { app } = instance;
  const kind = "bridge_draft_failed";
  const session = await open_session(instance, ctx, kind);
  if (!session) return;
  const windows_before = session.open_windows();
  let run = await session.start("E2E makes Drafts").ended;
  session.check_answer("a first draft", run, "draft saved");
  const drafts_file = join(instance.profile_dir, "Mail", "Local Folders", "Drafts");
  // Thunderbird 153.7 ESR reports one failed copy twice and stacks two prompts, so the key is sent until none is left.
  const press_until_closed = async (...key) => {
    for (let tries = 0; tries < 5 && session.open_windows() > windows_before; tries++) {
      await instance.press(key);
      await sleep(900);
    }
  };
  const alt = (letter) => press_until_closed("-M", "alt", "-k", letter, "-m", "alt");
  const while_unwritable = async (name, subject, answer_prompt) => {
    chmodSync(drafts_file, 0o444);
    try {
      run = session.start(subject);
      const prompted = await wait_for(instance, `the save prompt (${name})`, async () => session.open_windows(), (count) => count > windows_before, { timeout_ms: 10000 });
      check(app, kind, `${name}: Thunderbird's prompt is the only window that shows`, prompted === windows_before + 1, `${prompted} of ${windows_before}`);
      await sleep(500);
      await answer_prompt();
      await run.ended;
    } finally {
      chmodSync(drafts_file, 0o600);
    }
    await session.check_nothing_left(name, windows_before);
    return (await session.copies_of(subject)).length;
  };

  let copies = await while_unwritable("Don't Save", "E2E refused", () => alt("n"));
  session.check_answer("Don't Save", run, NOT_SAVED);
  check(app, kind, "Don't Save: no draft exists", copies === 0, `${copies} copies`);
  copies = await while_unwritable("Retry", "E2E retried", async () => {
    chmodSync(drafts_file, 0o600);
    await alt("r");
    // That ESR saves nothing on a Retry, also behind a visible window, and then shows an alert that only OK closes (docs/thunderbird-behavior.md).
    await press_until_closed("-k", "Return");
  });
  const retry_saves = app !== "thunderbird";
  session.check_answer("Retry", run, retry_saves ? "draft saved" : MAY_EXIST);
  check(app, kind, `Retry: ${retry_saves ? "one draft" : "no draft"} exists`, copies === Number(retry_saves), `${copies} copies`);
  await while_unwritable("an unanswered prompt", "E2E unanswered", () => {});
  session.check_answer("an unanswered prompt", run, MAY_EXIST);
  run = await session.start("E2E after a failure").ended;
  session.check_answer("the next draft", run, "draft saved");
  await while_unwritable("an add-on reload behind the prompt", "E2E reloaded in the prompt", () => session.tell({ reload: true }));
  session.check_answer("an add-on reload behind the prompt", run, DISCONNECTED);
  await session.connect();

  // Held with its recipients already read, so the added one is always in the window before the save.
  const saves_before = instance.folder_message_ids("Drafts").length;
  run = await session.start_stalled("E2E corrected");
  const { added } = await instance.ask("add_recipient_when_open", 20000, { subject: "E2E corrected", address: "stray@example.org" });
  await session.tell({ go_on: true });
  await run.ended;
  session.check_answer("a forced correction", run, "draft saved");
  const saves = instance.folder_message_ids("Drafts").length - saves_before;
  const recipients = (await session.copies_of("E2E corrected")).map((raw) => /^To: .*$/m.exec(raw)?.[0]);
  check(app, kind, "a forced correction saves twice and leaves one draft with the asked recipient", added && saves === 2 && recipients.length === 1 && recipients[0] === "To: ann@example.org", JSON.stringify({ added, saves, recipients }));
  await session.check_nothing_left("a forced correction", windows_before);
  check(app, kind, "the app survived the failed saves", instance.exited() === null);
}

// The ways a hidden window's life ends from outside, each while a draft is held before its save.
async function run_cut_short(instance, ctx) {
  const { check, wait_for } = ctx;
  const { app } = instance;
  const kind = "bridge_draft_failed";
  const session = await open_session(instance, ctx, kind);
  if (!session) return;
  const windows_before = session.open_windows();
  const wait_exit = (timeout_ms) => wait_for(instance, "the application to exit", async () => instance.exited(), (exit) => exit !== null, { soft: true, timeout_ms });

  const exited_cleanly = (exit) => exit?.code === 0 && exit.signal === null;

  let run = await session.start_stalled("E2E reloaded");
  await session.tell({ reload: true });
  await run.ended;
  session.check_answer("an add-on reload", run, DISCONNECTED);
  await session.check_nothing_left("an add-on reload", windows_before);
  await session.connect();
  run = await session.start("E2E after a reload").ended;
  session.check_answer("a draft after the reload", run, "draft saved");

  // The fallback, with its window up long enough to use.
  run = await session.start_stalled("E2E visible", { visible: true });
  await sleep(800);
  await check_compose_keys(instance, ctx, kind, "the visible window of a draft");
  await session.tell({ go_on: true });
  await run.ended;
  session.check_answer("the visible window", run, "draft saved");
  await session.check_nothing_left("the visible window", windows_before);

  run = await session.start_stalled("E2E quit");
  await instance.press(["-M", "ctrl", "q", "-m", "ctrl"]);
  let exit = await wait_exit(10000);
  check(app, kind, "a quit during a draft ends the application cleanly with no question", exited_cleanly(exit), exit === null ? `windows shown: ${session.open_windows()}` : JSON.stringify(exit));
  await run.ended;
  session.check_answer("a quit", run, DISCONNECTED);
  await instance.restart();
  await session.connect();

  run = await session.start_stalled("E2E main window closed");
  const main = (await instance.ask("state")).windows.find((window) => window.type === "normal");
  await instance.ask("close_normal_window", 20000, { id: main.id }).catch(() => {});
  exit = await wait_exit(PAST_TIMEOUT_MS);
  check(app, kind, "with the main window closed during a draft, the application exits cleanly once the draft ended", exited_cleanly(exit), JSON.stringify({ exit }));
  await run.ended;
  // The draft times out and then the application exits, so either text can reach the CLI first.
  check(app, kind, "with the main window closed, the held draft is not reported as saved", run.status !== 0 && ["timed out", DISCONNECTED].some((text) => run.answer.includes(text)), JSON.stringify({ status: run.status, answer: run.answer }));
}

const failed_piece = (section, run, deadline) => ({
  kind: "bridge_draft_failed",
  section,
  profile_kind: "bridge_draft_html",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: CONTROL_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run,
  ...deadline,
});

export const pieces = [failed_piece("failed_saves", run_failed_saves, { deadline_s: LONG_PIECE_DEADLINE_S }), failed_piece("cut_short", run_cut_short, { deadline_s: LONG_PIECE_DEADLINE_S })];
