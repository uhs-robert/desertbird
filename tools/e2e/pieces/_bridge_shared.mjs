// The bridge host setup shared by the bridge pieces (`bridge.mjs`, `bridge.compose.mjs`).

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
