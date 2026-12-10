// The bridge `run` path through the real DesertFox bridge host and its command line: a command acts on the mail window's selection, on the message a message tab shows, and the two commands that share mail data need their settings.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { sleep, main_window_tabs, active_is, tab_count_is } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { E2E_SETTINGS } from "../profile.mjs";

export const areas = ["bridge"];

export const BRIDGE_HOST = join(DESERTFOX_HOST, "..", "desertfox-bridge");
export const DESERTFOX_CLI = join(DESERTFOX_HOST, "..", "desertfox");

// Shared with the bridge compose piece. The host, the CLI and the xpi's seeded setting all live in the session's own HOME and XDG_RUNTIME_DIR, so nothing reaches the owner's bridge.
export function install_bridge_host(work_dir) {
  const manifests = join(work_dir, "home", ".mozilla", "native-messaging-hosts");
  mkdirSync(manifests, { recursive: true });
  writeFileSync(join(manifests, "desertbird_bridge.json"), JSON.stringify({ name: "desertbird_bridge", description: "DesertBird e2e bridge host", path: BRIDGE_HOST, type: "stdio", allowed_extensions: ["desertbird@uhs-robert"] }));
}

export const SETTINGS_SCRIPT = `messenger.runtime.onMessageExternal.addListener((message) => (message?.desertbird_settings ? messenger.storage.local.set({ desertbird_settings: message.desertbird_settings }).then(() => true) : false));\n`;
export const BASE_SETTINGS = { ...E2E_SETTINGS, bridge: true, bridge_share_tags: false };

const header = (name) => `${name}@fixture.invalid`;

async function run_bridge(instance, ctx) {
  const { check, note, open_inbox, wait_for_state, piece_dir } = ctx;
  const app = instance.app;
  const kind = "bridge";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) {
    note(app, kind, "bridge not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
    return;
  }
  const env = { PATH: process.env.PATH, HOME: join(piece_dir, "home"), XDG_RUNTIME_DIR: join(piece_dir, "runtime"), LANG: "C.UTF-8" };
  const desertfox = (...words) => {
    const result = spawnSync(DESERTFOX_CLI, ["--app", "thunderbird", ...words], { env, encoding: "utf8", timeout: 60000 });
    return { status: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
  };
  const run = (...words) => desertfox("run", ...words);
  const show = (answer) => `exit ${answer.status}, ${JSON.stringify(answer.out)}`;
  const tell_settings = (settings) => instance.ask("tell_desertbird", 20000, { message: { desertbird_settings: { ...BASE_SETTINGS, ...settings } } });
  const flags_of = (state, id) => state.flags[header(id)];
  const changed = (id, name, from) => ({ what: `${name} of ${id} to leave ${from}`, until: (state) => flags_of(state, id)?.[name] !== from, show: (state) => `${name} ${flags_of(state, id)?.[name]}`, timeout_ms: 10000 });
  const select = async (...ids) => {
    await instance.ask("select_many", 60000, { header_ids: ids.map(header) });
    return wait_for_state(instance, { what: `${ids.length} selected`, until: (state) => state.selected.length === ids.length, show: (state) => `${state.selected.length} selected`, timeout_ms: 10000 });
  };

  await open_inbox(instance);

  // The host starts when the add-on connects, and the CLI reaches it through the socket.
  let connected = desertfox("state");
  for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
    await sleep(500);
    connected = desertfox("state");
  }
  check(app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected));
  if (connected.status !== 0) return;

  // 1. The mail tab selection.
  let state = await select("inbox-s3", "inbox-s4");
  const before = { s2: flags_of(state, "inbox-s2").flagged, s3: flags_of(state, "inbox-s3").flagged, s4: flags_of(state, "inbox-s4").flagged };
  let answer = run("msg.flag");
  check(app, kind, "run msg.flag with two messages selected answers ok", answer.status === 0, show(answer));
  state = await wait_for_state(instance, changed("inbox-s3", "flagged", before.s3));
  state = await wait_for_state(instance, changed("inbox-s4", "flagged", before.s4));
  check(app, kind, "run msg.flag flags exactly the two selected messages", flags_of(state, "inbox-s3").flagged !== before.s3 && flags_of(state, "inbox-s4").flagged !== before.s4 && flags_of(state, "inbox-s2").flagged === before.s2, `s2 ${flags_of(state, "inbox-s2").flagged}, s3 ${flags_of(state, "inbox-s3").flagged}, s4 ${flags_of(state, "inbox-s4").flagged}, before ${JSON.stringify(before)}`);

  state = await select("inbox-s6");
  const one_before = flags_of(state, "inbox-s6").flagged;
  answer = run("msg.flag");
  check(app, kind, "run msg.flag with one message selected answers ok", answer.status === 0, show(answer));
  state = await wait_for_state(instance, changed("inbox-s6", "flagged", one_before));
  check(app, kind, "run msg.flag flags the one selected message", flags_of(state, "inbox-s6").flagged !== one_before, `flagged ${flags_of(state, "inbox-s6").flagged}`);

  await instance.ask("deselect_all", 20000);
  state = await wait_for_state(instance, { what: "no selection", until: (now) => now.selected.length === 0, show: (now) => `${now.selected.length} selected`, timeout_ms: 10000 });
  const flags_none = JSON.stringify(state.flags);
  answer = run("msg.flag");
  check(app, kind, "run msg.flag with nothing selected answers failed", answer.status !== 0 && answer.out.includes("msg.flag failed"), show(answer));
  await sleep(1500);
  check(app, kind, "run msg.flag with nothing selected changes no flag", JSON.stringify((await instance.ask("state")).flags) === flags_none);

  // 2. A message tab in front acts on the message it shows, not on the mail tab's selection.
  state = await select("inbox-s8");
  await instance.ask("open_message_tab", 30000);
  state = await wait_for_state(instance, tab_count_is(2));
  const message_tab = main_window_tabs(state).findIndex((tab) => tab.type === "messageDisplay");
  await instance.ask("select_tab", 20000, { index: 0 });
  await select("inbox-s9");
  await instance.ask("select_tab", 20000, { index: message_tab });
  state = await wait_for_state(instance, active_is(message_tab));
  const shown_before = { s8: flags_of(state, "inbox-s8").read, s9: flags_of(state, "inbox-s9").read, s8_flag: flags_of(state, "inbox-s8").flagged, s9_flag: flags_of(state, "inbox-s9").flagged };
  answer = run("msg.flag");
  check(app, kind, "run msg.flag with a message tab in front answers ok", answer.status === 0, show(answer));
  state = await wait_for_state(instance, changed("inbox-s8", "flagged", shown_before.s8_flag));
  check(app, kind, "run msg.flag acts on the displayed message, not the mail tab selection", flags_of(state, "inbox-s8").flagged !== shown_before.s8_flag && flags_of(state, "inbox-s9").flagged === shown_before.s9_flag, `s8 ${flags_of(state, "inbox-s8").flagged} (was ${shown_before.s8_flag}), s9 ${flags_of(state, "inbox-s9").flagged} (was ${shown_before.s9_flag})`);
  const read_target = shown_before.s8;
  answer = run("msg.read", read_target ? "-u" : "-r");
  check(app, kind, "run msg.read with a message tab in front answers ok", answer.status === 0, show(answer));
  state = await wait_for_state(instance, changed("inbox-s8", "read", read_target));
  check(app, kind, "run msg.read acts on the displayed message only", flags_of(state, "inbox-s8").read !== read_target && flags_of(state, "inbox-s9").read === shown_before.s9, `s8 read ${flags_of(state, "inbox-s8").read}, s9 read ${flags_of(state, "inbox-s9").read} (was ${shown_before.s9})`);
  await instance.ask("select_tab", 20000, { index: 0 });
  await instance.ask("remove_tab", 20000, { index: message_tab });
  await wait_for_state(instance, tab_count_is(1));

  // 3. msg.tag needs bridge_share_tags.
  state = await select("inbox-s12");
  const tags_before = JSON.stringify(flags_of(state, "inbox-s12").tags ?? []);
  await tell_settings({ bridge_share_tags: false });
  answer = run("msg.tag", "Important");
  check(app, kind, "run msg.tag is refused with bridge_share_tags off", answer.status !== 0 && /bridge_share_tags/.test(answer.out), show(answer));
  await sleep(1500);
  check(app, kind, "the refused run msg.tag changed no tag", JSON.stringify(flags_of(await instance.ask("state"), "inbox-s12").tags ?? []) === tags_before, `tags before ${tags_before}`);
  await tell_settings({ bridge_share_tags: true });
  answer = run("msg.tag", "Important");
  check(app, kind, "run msg.tag answers ok with bridge_share_tags on", answer.status === 0, show(answer));
  state = await wait_for_state(instance, { what: "the tag on inbox-s12", until: (now) => JSON.stringify(flags_of(now, "inbox-s12").tags ?? []) !== tags_before, show: (now) => `tags ${JSON.stringify(flags_of(now, "inbox-s12").tags)}`, timeout_ms: 10000 });
  check(app, kind, "run msg.tag toggled the tag on the selected message", JSON.stringify(flags_of(state, "inbox-s12").tags ?? []) !== tags_before, `tags ${JSON.stringify(flags_of(state, "inbox-s12").tags)}, before ${tags_before}`);

  // 4. msg.save_attachments -a is refused, and nothing lands in the session's HOME where a download would go.
  state = await select("inbox-s12");
  answer = run("msg.save_attachments", "-a");
  check(app, kind, "run msg.save_attachments -a is refused with the bridge's text", answer.status !== 0 && answer.out.includes("msg.save_attachments saves only to Downloads through the bridge"), show(answer));
  await sleep(1500);
  const downloads = join(env.HOME, "Downloads");
  check(app, kind, "the refused run msg.save_attachments wrote no file", !existsSync(downloads) || readdirSync(downloads).length === 0);
}

export const piece = {
  kind: "bridge",
  section: "run",
  seeds: { desertbird_settings: BASE_SETTINGS },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run: (instance, ctx) => run_bridge(instance, ctx),
};
