// The entry of the script on DesertBird's own pages (the help site, start and grant pages). Those pages are content tabs or the reading pane's web browser, which the window runtimes do not serve, so they run the page key script themselves, on their own tree. Keys typed in the page's inputs pass through, and the keymap editor takes its bindings as typed text in inputs.

import { start_body_script } from "./body_keys.ts";
import type { BodyRuntime, BodyStorage, BodyWindow } from "./body_keys.ts";

declare const browser: { storage: { local: Pick<BodyStorage, "get">; onChanged: BodyStorage["onChanged"] }; runtime: BodyRuntime };

start_body_script(window as unknown as BodyWindow, { get: (key) => browser.storage.local.get(key), onChanged: browser.storage.onChanged }, browser.runtime).catch((error: unknown) => console.error("desertbird page keys:", error));
