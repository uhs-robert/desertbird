// The one copy of the key matcher that `keys.js` and `pages.js` share, built as the ES module `experiment/key_matcher.sys.mjs`. The build points their imports of `keymap_tree.ts` and `keys/token.ts` at `../chrome/shared_key_matcher.ts`, which loads this module.
export { NORMAL_MODE, matcher_for_tree, is_plain_printable } from "./keymap_tree.ts";
export { event_to_token } from "../../vendor/desertfox/keys/token.ts";
