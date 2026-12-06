// The key matcher that the key bundles share, built twice: as the ES module `experiment/key_matcher.sys.mjs` for `keys.js` and `pages.js`, and as the script `content/key_matcher.js` for `message_display.js` and `page_keys.js`. The build points their imports of `keymap_tree.ts` and `keys/token.ts` at `../chrome/shared_key_matcher.ts` and `../content/shared_key_matcher.ts`, which reach these copies.
export { NORMAL_MODE, matcher_for_tree, is_plain_printable, report_of } from "./keymap_tree.ts";
export { event_to_token } from "../../vendor/desertfox/keys/token.ts";
