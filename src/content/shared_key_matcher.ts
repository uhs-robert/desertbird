// What `message_display.js` and `page_keys.js` get in place of `keymap_tree.ts` and `keys/token.ts`: the build swaps the imports (tools/build.mjs), so the source and its tests keep the real files. The names come from the global that `content/key_matcher.js` sets, which the manifest and the own pages load first.
import type * as KeyMatcher from "../shared/key_matcher.ts";

declare const desertbird_key_matcher: typeof KeyMatcher | undefined;

// Without the global the read below throws and stops the whole bundle before it takes a key. Thunderbird runs a message document's scripts through `executeScript` and drops that throw unreported, so the console line is the only trace of why the keys are gone.
if (typeof desertbird_key_matcher === "undefined") console.error("desertbird: content/key_matcher.js did not load before this script");

export const { NORMAL_MODE, matcher_for_tree, is_plain_printable, report_of, event_to_token } = desertbird_key_matcher!;
