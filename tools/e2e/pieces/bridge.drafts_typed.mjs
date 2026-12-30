// `mail draft` while the user types in a compose window of their own: every letter stays where it is typed, no window shows, and each draft is the one an untouched run saves.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "../predicates.mjs";
import { BASE_SETTINGS, SETTINGS_SCRIPT, check_compose_keys, install_bridge_host, start_draft_session } from "./_bridge_shared.mjs";

export const areas = ["bridge", "compose"];

// A long body widens the time a key has to land in the draft.
const LONG_BODY = "- a **bold** word and a [link](https://example.org/x)\n".repeat(1100);
// Typed at 12 ms a letter, so the typing starts before the draft and ends after it.
const TYPED = "abcdefghijklmnopqrstuvwxyz".repeat(10);
const KEY_MS = 12;
// Milliseconds from the first key to the command.
const TRIALS = [150, 250, 350].flatMap((delay) => [{ kind: "new", delay }, { kind: "reply", delay }]);

// What two saves of one draft never share: the date, the id, the MIME boundary and the subject of the trial. Thunderbird adds Content-Language once its spell checker is ready, so that header follows the life of the window.
const comparable = (raw, subject) => raw.replace(/^Content-Language: .*\r?\n/gm, "").replace(/^Date: .*$/gm, "Date: X").replace(/^Message-ID: .*$/gm, "Message-ID: X").replace(/-{6,}[A-Za-z0-9]{10,}/g, "BOUNDARY").replaceAll(subject, "SUBJECT");

async function run_bridge_drafts_typed(instance, ctx) {
  const { check, note, wait_for, piece_dir } = ctx;
  const { app } = instance;
  const kind = "bridge_draft_typed";
  const session = await start_draft_session(instance, ctx, kind);
  if (!session) return;
  const body_path = join(piece_dir, "typed_body.md");
  writeFileSync(body_path, LONG_BODY);
  const reply_id = (await instance.ask("message_api_id", 20000, { header_id: "inbox-s2@fixture.invalid" })).id;
  const words_of = { new: ["--to", "ann@example.org", "--cc", "bob@example.org"], reply: ["--reply-to", String(reply_id)] };
  const start = (subject, draft_kind) => session.start_draft("--subject", subject, ...words_of[draft_kind], "--markdown", "--body-file", body_path);

  const controls = {};
  for (const draft_kind of ["new", "reply"]) {
    const subject = `E2E untouched ${draft_kind}`;
    const run = await start(subject, draft_kind).ended;
    const copies = await session.copies_of(subject);
    check(app, kind, `an untouched ${draft_kind} draft is saved once`, run.status === 0 && copies.length === 1, JSON.stringify({ answer: run.answer, copies: copies.length }));
    controls[draft_kind] = comparable(copies[0] ?? "", subject);
  }
  check(app, kind, "the reply control goes to the Reply-To address and the new one to its To and Cc", /^To:.*reply-to-s2@fixture\.invalid/m.test(controls.reply) && /^To: ann@example\.org/m.test(controls.new) && /^Cc: bob@example\.org/m.test(controls.new));

  // Opened after two hidden windows, so it also shows that those left the compose keys working.
  await instance.press(["-M", "ctrl", "n", "-m", "ctrl"]);
  const own_subject = async () => (await session.compose_windows()).map((window) => window.tabs[0]?.subject);
  await wait_for(instance, "the user's compose window", own_subject, (subjects) => subjects.length === 1 && subjects[0] !== null, { timeout_ms: 10000 });
  await sleep(1000);
  await check_compose_keys(instance, ctx, kind, "a compose window opened after hidden drafts");

  const rows = [];
  for (const [index, { kind: draft_kind, delay }] of TRIALS.entries()) {
    const subject = `E2E typed ${index} ${draft_kind}`;
    const before = (await own_subject())[0] ?? "";
    const windows_before = session.open_windows();
    let typing_ended = null;
    const typing = instance.press(["-d", String(KEY_MS), TYPED]).then(() => (typing_ended = Date.now()));
    // A failure is reported by the `await` below. Without a handler until then it would end the whole run.
    typing.catch(() => {});
    await sleep(delay);
    const run = start(subject, draft_kind);
    let most_windows = windows_before;
    while (run.status === null) {
      most_windows = Math.max(most_windows, session.open_windows());
      await sleep(5);
    }
    const run_ended = run.started + run.ms;
    await typing;
    const arrived = await wait_for(instance, "the typed letters", own_subject, ([text]) => text === before + TYPED, { soft: true, timeout_ms: 3000 });
    const copies = await session.copies_of(subject);
    rows.push({
      draft_kind,
      delay,
      status: run.status,
      answer: run.answer,
      draft_ms: run.ms,
      typed_through: typing_ended > run_ended,
      letters_kept: arrived[0] === before + TYPED,
      new_windows: most_windows - windows_before,
      copies: copies.length,
      draft_untouched: copies.length === 1 && comparable(copies[0], subject) === controls[draft_kind],
    });
  }
  const failing = (wanted) => rows.filter((row) => !wanted(row));
  const check_rows = (name, wanted) => check(app, kind, name, failing(wanted).length === 0, JSON.stringify(failing(wanted)));
  note(app, kind, "drafts saved while keys were typed", JSON.stringify(rows));
  check_rows("every draft was saved", (row) => row.status === 0 && row.answer.split("\n")[0] === "draft saved" && row.copies === 1);
  check_rows("the typing ran through every draft", (row) => row.typed_through);
  check_rows("every letter arrived in order in the window it was typed in", (row) => row.letters_kept);
  check_rows("no window showed during a draft", (row) => row.new_windows === 0);
  check_rows("every draft is the untouched one, in subject, body and recipients", (row) => row.draft_untouched);
  await instance.ask("close_compose", 20000);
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
