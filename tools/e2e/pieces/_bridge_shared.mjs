// The bridge host setup shared by the bridge pieces (`bridge.mjs`, `bridge.compose.mjs`, `bridge.message.mjs`, `bridge.chrome.mjs`).

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { mail_window_ready, sleep } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { E2E_SETTINGS } from "../profile.mjs";

export const BRIDGE_HOST = join(DESERTFOX_HOST, "..", "desertfox-bridge");
export const DESERTFOX_CLI = join(DESERTFOX_HOST, "..", "desertfox");

// The host, the CLI and the xpi's seeded setting all live in the session's own HOME and XDG_RUNTIME_DIR, so nothing reaches the owner's bridge.
export function install_bridge_host(work_dir) {
  const manifests = join(work_dir, "home", ".mozilla", "native-messaging-hosts");
  mkdirSync(manifests, { recursive: true });
  writeFileSync(join(manifests, "desertbird_bridge.json"), JSON.stringify({ name: "desertbird_bridge", description: "DesertBird e2e bridge host", path: BRIDGE_HOST, type: "stdio", allowed_extensions: ["desertbird@uhs-robert"] }));
}

export const SETTINGS_SCRIPT = `messenger.runtime.onMessageExternal.addListener((message) => (message?.desertbird_settings ? messenger.storage.local.set({ desertbird_settings: message.desertbird_settings }).then(() => true) : false));\n`;
export const BASE_SETTINGS = { ...E2E_SETTINGS, bridge: true, bridge_share_tags: false };

// The `desertfox` CLI of one piece, in the session's own HOME and XDG_RUNTIME_DIR.
export function bridge_cli(piece_dir) {
  const env = { PATH: process.env.PATH, HOME: join(piece_dir, "home"), XDG_RUNTIME_DIR: join(piece_dir, "runtime"), LANG: "C.UTF-8" };
  const desertfox = (...words) => {
    const result = spawnSync(DESERTFOX_CLI, ["--app", "thunderbird", ...words], { env, encoding: "utf8", timeout: 60000 });
    return { status: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
  };
  return {
    desertfox,
    run: (...words) => desertfox("run", ...words),
    show: (answer) => `exit ${answer.status}, ${JSON.stringify(answer.out)}`,
    refused_with: (answer, text) => answer.status !== 0 && answer.out.includes(text),
  };
}

// One request on the bridge socket of the piece and the reply as the host passes it on. The CLI never prints some replies, such as the address it is about to fetch.
export function ask_bridge(piece_dir, request) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(join(piece_dir, "runtime", "desertbird", "bridge.sock"));
    let received = "";
    socket.setEncoding("utf8");
    socket.setTimeout(20000, () => socket.destroy(new Error("the bridge did not answer in time")));
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (data) => {
      received += data;
      if (!received.includes("\n")) return;
      socket.destroy();
      resolve(JSON.parse(received.split("\n")[0]));
    });
    socket.on("error", reject);
    socket.on("close", () => reject(new Error("the bridge closed the connection without an answer")));
  });
}

// wlrctl segfaulted now and then (2026-12-18). The count runs synchronously inside loops that watch for a window, so a failed run is repeated at once, with no pause that could hide the window appearing or closing.
const WLRCTL_TRIES = 5;
const WLRCTL_TIMEOUT_MS = 1000;

function count_toplevels(env) {
  let last_failure = "";
  for (let attempt = 1; attempt <= WLRCTL_TRIES; attempt++) {
    try {
      return execFileSync("wlrctl", ["toplevel", "list"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: WLRCTL_TIMEOUT_MS, killSignal: "SIGKILL" }).trim().split("\n").length;
    } catch (error) {
      last_failure = error.code === "ETIMEDOUT" ? `no answer in ${WLRCTL_TIMEOUT_MS} ms` : error.signal ? `signal ${error.signal}` : error.status != null ? `exit code ${error.status}` : String(error.message);
      const said = String(error.stderr ?? "").trim();
      if (said) last_failure += `, stderr: ${said}`;
    }
  }
  throw new Error(`wlrctl toplevel list failed on all ${WLRCTL_TRIES} tries; last failure: ${last_failure}`);
}

// What the draft pieces share: the settings on, the bridge connected, and the `mail` verbs as child processes, so keys can be typed while it runs. Answers null, with a note or a failed check, when the piece cannot run.
export async function start_draft_session(instance, ctx, kind, settings = {}) {
  const { check, note, wait_for_state, piece_dir } = ctx;
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) {
    note(instance.app, kind, "drafts not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
    return null;
  }
  const { desertfox, show } = bridge_cli(piece_dir);
  const tell = async (message) => (await instance.ask("tell_desertbird", 20000, { message })).answer;
  // Again after each restart or reload of the add-on.
  const connect = async () => {
    await wait_for_state(instance, mail_window_ready);
    await tell({ desertbird_settings: { ...BASE_SETTINGS, bridge_allow_drafts: true, ...settings } });
    let connected = desertfox("state");
    for (let tries = 0; tries < 60 && connected.status !== 0; tries++) {
      await sleep(250);
      connected = desertfox("state");
    }
    return connected;
  };
  const connected = await connect();
  if (!check(instance.app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected))) return null;

  const runtime = join(piece_dir, "runtime");
  const env = { PATH: process.env.PATH, HOME: join(piece_dir, "home"), XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: readdirSync(runtime).find((entry) => /^wayland-\d+$/.test(entry)), LANG: "C.UTF-8" };
  const start_mail = (...words) => {
    const child = spawn(DESERTFOX_CLI, ["--app", "thunderbird", "mail", ...words], { env });
    const run = { status: null, answer: "", started: Date.now(), ms: null };
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (run.answer += data));
    run.kill = () => child.kill("SIGKILL");
    run.ended = new Promise((resolve) => child.on("close", (code) => {
      Object.assign(run, { status: code ?? -1, answer: run.answer.trim(), ms: Date.now() - run.started });
      resolve(run);
    }));
    return run;
  };
  return {
    connect,
    tell,
    start_mail,
    start_draft: (...words) => start_mail("draft", ...words),
    open_windows: () => count_toplevels(env),
    // The helper lists a hidden compose window as it lists a shown one.
    compose_windows: async () => (await instance.ask("state")).windows.filter((window) => window.type === "messageCompose"),
    copies_of: async (subject) => (await instance.ask("drafts_raw", 30000, { subject })).raw,
  };
}

// A compose window the user opens with a key: its keys run and its mode label changes. A window whose load failed in our code has neither.
export const COMPOSE_LABEL_REGION = "980,696 90x22";
export async function check_compose_keys(instance, ctx, kind, name) {
  const { check, hud_pixels, wait_pixels, wait_for } = ctx;
  const { app } = instance;
  const insert_pixels = await hud_pixels(instance, `${app}_${kind}_label_insert`, COMPOSE_LABEL_REGION);
  await instance.press(["-k", "Escape"]);
  const normal_pixels = await wait_pixels(instance, "the compose label to read NORMAL", `${app}_${kind}_label_normal`, COMPOSE_LABEL_REGION, (hash) => hash !== insert_pixels, { timeout_ms: 5000 });
  check(app, kind, `${name}: Escape changes the mode label`, normal_pixels !== insert_pixels);
  // `g s` jumps to the subject only where the compose keys run. Without them the letters are typed.
  await instance.press(["g"]);
  await instance.press(["s"]);
  await instance.press(["jumped"]);
  const subject = () => instance.ask("state").then((state) => state.windows.filter((window) => window.type === "messageCompose").map((window) => window.tabs[0]?.subject ?? ""));
  const seen = await wait_for(instance, "the subject to hold the typed word", subject, (subjects) => subjects.some((text) => text.includes("jumped")), { soft: true });
  check(app, kind, `${name}: g s jumps to the subject`, seen.some((text) => text.includes("jumped") && !text.includes("gs")), JSON.stringify(seen));
}
