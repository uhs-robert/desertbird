// The bridge host setup shared by the bridge pieces (`bridge.mjs`, `bridge.compose.mjs`, `bridge.message.mjs`, `bridge.chrome.mjs`).

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
