# Vendored DesertFox code

This folder holds a pinned copy of part of DesertFox, the keyboard-first Firefox extension. DesertFox is the source of the key matcher, the key notation, the keymap compiler, the command registry validator, the command line parser and printer, the completion tokenizer and scorer, and the search query compiler and match stepper. The copy exists so DesertBird can build from its own repository and the store reviewer can match every file against the pin.

- Source: the DesertFox repository, folder `src/shared/` plus the style files named below
- Commit: `a31828894fa82df24655d2a932d3df830ab03658`, the commit DesertFox tags `v1.2.0` (use the commit, since a tag can move)
- License: MPL-2.0, the same as DesertBird (see `LICENSE` at the repository root). The copied files keep their text unchanged apart from the edits listed below.

The folder mirrors `src/shared/` (the theme files are `themes.ts`, `theme_names.ts` and `theme/{roles,tokens,contrast,derive,theme_file,load,older_tables}.ts`, all copies at the same pin), except `dom.ts` and `blocks.ts` (the DOM toolkit of the help site, from `src/help/`), `history_cursor.ts`, which comes from `src/cmdline/`, and `find_match.ts`, which comes from `src/content/caret/`. The three style modules keep their sheets as pure text and have distinct names here, since two upstream files are called `style.ts`: `whichkey_style.ts` and `whichkey_layout.ts` come from `src/shared/whichkey/` (`style.ts`, `layout.ts`), and `cmdline_style.ts` comes from `src/cmdline/style.ts`. Those sheets hold structure only. The look comes from three CSS files of each ui style, `ui_styles/<name>/cmdline.css`, `ui_styles/<name>/panels.css` and `ui_styles/<name>/pages.css`, copied from `src/ui_styles/<name>/`, for `reticle`, `neovim`, `terminal` and `modern`. The Reticle folder also holds `fonts/` (Share Tech Mono and Jura with their OFL texts) and the Modern folder holds `fonts/` (Geist with its OFL text), copied as bytes. The `ui_style` setting picks the look, and DesertBird's overlay pages link it after the structure sheets. The `terminal` style has no fonts. Each ui style folder also carries a `pages.css`, and `page_base.css` (the shared base they build on) is copied from `src/shared/`. They are vendored for the Settings and help pages. The build ships each `pages.css` beside the `cmdline.css` and `panels.css` of its look, and `page_base.css` into `help/`, which also link DesertBird's own `src/shared/page_layout.css` (the layout DesertFox keeps in an inline style of `help/home.html`). The pages link the look sheet as `../overlay/ui_style/<name>/pages.css`. `modern` loads Geist from `cmdline.css` only, so DesertBird lists no panel fonts for it. `ui_style_borders.ts` (the corner shape of each look and the rule behind `which_key_border: style`) is copied, and its stand-in `ui_style_names.ts` re-exports the type from `src/shared/ui_style_names.ts`. The `cmdline.html` body sets `data-placement="bottom"`, which the Modern sheet reads to put the list rule on the side that faces the line. `newtab/` holds the pure widgets of the DesertFox New Tab page, copied from `src/newtab/`: `clock.ts` (the analog clock), `digital_clock.ts` (the seven-segment clock) and `tile.ts` (one card per list row), with `fonts/` (the DSEG7 Classic font and its OFL text, copied as bytes). DesertBird's start page (`src/start/`) draws with them. The weather, IP info and list reader files stay out. `page/lock_on.ts` (from `src/shared/page/`) marks the boxes that each look's `pages.css` animates in its intro, replays it on a look switch and carries it through the redraws a switch causes. The start page calls it, and it has no imports. A file marked `copy` below is byte-identical to the pin. A file marked `edited` differs only by the edits under Local edits. A file marked `stub` is not a DesertFox file: it carries a `STUB` header and stands in for a DesertFox file that is not copied.

The vim code is also copied: `text_motion.ts`, `text_object.ts`, `vim_edit/`, `vim_session/{session,direct_adapter,own_edit,payload,vim_macro,vim_insert_record,vim_insert_replay,vim_replay_undo,vim_history}.ts` and `vim_rich/{box,edit_order,text}.ts`. The Firefox-only `vim_session/key_loop.ts` and `command_keys.ts` are not copied, nor is `vim_rich/retype.ts`, the `u` of a web page box whose history another editor holds. `vim_rich/edit_order.ts` is copied because `vim_rich/box.ts` imports it. It keeps the order in which the boxes of a web page were edited, since Firefox gives them one undo history. Here it does nothing: each field of a compose window has an undo history of its own, and every compose window shares the one module, so nothing calls its `before_edit` and `after_edit`. Its order stays empty, and an empty order refuses no step, so the build gives `fieldvim.sys.mjs` the stand-in `src/chrome/empty_edit_order.ts` in its place. `test/empty_edit_order.test.ts` fails when a new pin changes what that stand-in rests on. `test/vendor.test.ts` imports one entry of each part so that `tsc` checks it.

## Commands

- `tools/vendor_desertfox.sh <desertfox-checkout>` writes the pinned files, applies `local_edits.patch` and rewrites the table below.
- `tools/vendor_desertfox.sh --verify <desertfox-checkout>` diffs this folder against the pin plus the patch. It reads the checkout with `git show`, never its working tree.
- `npm run defaults:check [<desertfox-checkout>]` compares the setting defaults with the table at the pin (see Setting defaults). It skips with a warning when no checkout is given and `DESERTFOX_DIR` is unset.
- `npm run keys:check [<desertfox-checkout>] [--ref <rev>]` compares the mail tab keys with the DesertFox normal mode keys at the pin. It skips with a warning when no checkout is given and `DESERTFOX_DIR` is unset. After a re-vendor to a newer pin, run it and update `tools/key_parity.json`.
- `npm test` runs `test/vendor.test.ts`. It re-hashes each file against the table and fails on a change that has no new row, or an edit with no entry below.

## Local edits

All edits live in `local_edits.patch`. They widen the Firefox-only values of `command.ts` and `registry/define.ts` for the chrome, message and compose sides of Thunderbird, cut `find_match.ts` to its pure part, change which failed undos put the text back in `vim_session/session.ts` and point one import of `newtab/tile.ts` at DesertBird.

### `command.ts`

- `RunsIn` is `"background" | "chrome" | "message" | "compose"` instead of `"background" | "content"`. `ContentCommandDef.runs_in` follows as `Exclude<RunsIn, "background">`, so its shape is unchanged.
- `Need` is `string`: an Experiment verb that must be loaded (`view.rows`), or an optional permission name. The Firefox value `"content"` has no meaning here. DesertBird also writes four tab values in it (`list`, `message`, `body`, `tab`, see `src/background/commands/define.ts`), which the router skips because they name no Experiment verb.
- `DynamicValues.from` gains `"tags"` (`"folders"` is already in the list).

### `registry/define.ts`

- The unknown-source check (line 265) accepts `"tags"`, matching the `DynamicValues` edit.
- `check_count_and_modes` accepts the four `RunsIn` values. The rule that a bundle belongs to a command outside the background now reads `(input.runs_in as string) === "background"` instead of `!== "content"`. The cast is there because the type already rules the case out. The rule that a content command has no `run` now applies to every side except `background`, since chrome, message and compose code does not live in the registry. This is the validator half of the `RunsIn` edit.

### `newtab/tile.ts`

- The `ListRow` type import points at `src/start/lists.ts`, since the DesertFox `lists.ts` beside it reads Firefox tabs, bookmarks and history and is not copied. The start page's row type has the fields the card reads.

### `find_match.ts`

- The two imports (`RuntimeRefusal` from `command.ts`, `FindScanAnswer` from `messages/content.ts`) are gone, with the page-side scan they served: `Slicing`, `ScanRegex`, `describe_timeout` and `collect_matches`. DesertBird scans no page text here. What stays is the pure part: `compile_query` (smart case, the costly pattern check, the literal fallback), `nearest_match`, `step_match`, `opposite` and `describe_match`.

### `dom.ts`

- The three imports that reach into `src/shared/` (`../shared/copy/copy_text.ts`, `../shared/key_caps.ts`, `../shared/page/help_route.ts`) point at the flat folder (`./copy/copy_text.ts`, `./key_caps.ts`, `./page/help_route.ts`). `copy/copy_text.ts` and `page/help_route.ts` are stand-ins: the first keeps only `copy_text`, the second re-exports `PAGES` and `PageId` from `src/help/help_route.ts`, since DesertBird has four pages.

### `vim_session/session.ts`

- `shows_own_form` is gone, and `walk` keeps a text in its place in one case only: the browser broke the undo off and the box already shows the wanted text. DesertFox keeps the text when the box shows the wanted text with only blanks, punctuation or symbols added. It needs that for web pages that format a value (`1,234` for `1234`), where a put-back would make every `u` fail. No field of a compose window is known to do that. Here the exception would only lose what the user typed (`Order xy` when another add-on writes `Order.` for `Order`), under the same message as a text that was put back. The broken-off case stays because a first row with no paragraph, used up by a counted Replace with a line break, comes back with its text but not its markup, and a put-back would type the run's rows over the recovered text (https://github.com/uhs-robert/desertfox/issues/1682). Drop this edit when DesertFox lets a host turn the exception off, or when a compose field formats its text.

### `ui_styles/terminal/panels.css`

- The change that sizes the terminal key boxes to their keys and draws a `>` on the selected which-key row is held back: `--key-min-width`, `--key-slot-width`, the `.row::before` gutter, the `.key` padding and the `.current` rule are as at the previous pin, and so is the first comment line. The which-key panel here draws no `.key-slot` wrapper, so the new rules would shrink the key boxes out of line and add an empty gutter. The vim mode badge colors come through. Drop this edit when `src/overlay/hud.ts` draws the slot and the current-row marker.

### `ui_styles/terminal/cmdline.css`

- The row gutter and the `>` marker of the selected command line row are held back for the same reason: the selected row stays a dotted `secondary` outline, as at the previous pin. The `.desertfox-cmdline-vim` rule comes through.

### Stand-ins that changed with the pin

- `messages/content.ts` holds the real `Outcome` type, which `command.ts` and `vim_session/session.ts` import.
- `default_settings.ts` and `settings_table.ts` carry `vim_on_escape`, `timeout`, `timeoutlen`, `shiftwidth` and `expandtab`, which the compiler (`timeoutlen` in the compiled keymap), `prefix_tree.ts` (`vim_on_escape` in the per-site lists) and `vim_edit/block.ts` (`DEFAULT_SHIFTWIDTH`, `DEFAULT_EXPANDTAB`) name. No DesertBird setting list shows them yet.

### Checked, not edited

- `walk_history` in `vim_rich/box.ts` tells an undo that the editor broke off only after the key press it sends first. The body box calls the editor's undo itself, so `src/chrome/field_body.ts` holds a copy of the detection. DesertFox does not export it, so the copy stays: compare it with `walk_history` at each pin move. At this pin the condition for a broken-off undo is the same, and three things around it are left out. `is_same` is a name for a value that the copy already reads once. `keep_broken_step` marks a step in the order of `edit_order.ts`, which is empty here. The loop takes the next step when one changed nothing because a script took its row out of the document. No ordinary way to that was found in a compose body, and there `u` says that there is nothing to undo, as before.
- The setting kind `choice_list` in `src/background/config/settings.ts` (a list whose every item is one of `choices`) is the twin of the upstream kind `enum_list`, under a name DesertBird chose. The `statusbar_widgets` setting uses it, with the names `folder` and `position` where upstream has `url`, `scroll` and `tabs`.
- `MODES` already holds `normal`, `insert`, `visual` and `cmdline`. Narrowing it breaks `bundles.ts` and `command.ts`, which name the other DesertFox modes, so the list stays as it is.

## Setting defaults

`default_settings.ts` is a stub: the defaults of the settings DesertBird carries, with the DesertFox values. `tools/check_default_settings.ts` keeps it honest. It loads the table at the pin and fails when the stub or `SETTING_DEFAULTS` (the defaults DesertBird runs with) differs from it. Three lists in that file record the allowed differences, each with its reason:

- `DESERTBIRD_ONLY`: settings DesertBird has and DesertFox has not.
- `DEFAULT_OVERRIDES`: shared names with a deliberate DesertBird default. Today that is `statusbar_widgets`, since the widgets differ. `which_key_border` is not one: it defaults to `style`, as in DesertFox, and the stub's `WhichKeyBorder` carries that value.
- `NOT_CARRIED_REASONS`: DesertFox settings with a default that DesertBird does not carry, grouped by why. A new DesertFox setting must go on this list or into the stub.

The check reads the pin only. After a re-vendor to a newer pin, run it and fix what it reports.

## Not copied

`keys/prune_tree.ts`, `keys/firefox_shortcut.ts`, `keys/index.ts`, `registry/builtin.ts` (DesertBird writes its own registry), `registry/index.ts`, the binding and file files of the command line (`parse_binding`, `commands_file`) and every DesertFox test. The rest of the DesertFox command line page (`src/cmdline/`) is Firefox specific: its row sources read tabs, bookmarks and history. DesertBird writes its own completer in `src/background/cmdline/` on top of `completion/tokenize.ts` and `score.ts`.

DesertBird never imports `COMPILED_KEYMAP_STORAGE_KEY`. It stores its compiled keymap under its own key.

`settings_schema.ts` is a stub that reads `src/background/config/settings.ts`: `is_setting_name` and `parse_setting_text` answer for the DesertBird settings, so `define` accepts a `value_of` param (`:set`) and `check_args` checks the value in the one validator. `tools/vendor_desertfox.sh` leaves it alone.

## Files

<!-- hash table begin -->
| File | Role | Pinned sha256 | Local sha256 |
| --- | --- | --- | --- |
| `blocks.ts` | copy | `1509946240b28d9638efcde7c82f653ce4ff718de1e0bb237e2cfa3f98a1a65a` | `1509946240b28d9638efcde7c82f653ce4ff718de1e0bb237e2cfa3f98a1a65a` |
| `bundles.ts` | copy | `f719173036e0e9b7d9a0992470678012e1404aefd57cf85ab99d87463954ff91` | `f719173036e0e9b7d9a0992470678012e1404aefd57cf85ab99d87463954ff91` |
| `cmdline_style.ts` | copy | `bb37d5e4f61e45fb0d533c72c91a3bba427cadd4d66d054fa866db7f24322165` | `bb37d5e4f61e45fb0d533c72c91a3bba427cadd4d66d054fa866db7f24322165` |
| `command.ts` | edited | `b707d440c9f36de0e5d87fa9a5765deab72bef2aef556218f6c213885091e421` | `6292b0c3c9256463b530b340ba288c742b970c448fd6d7cfc683757617a8ae00` |
| `completion/keys.ts` | copy | `5844a5c177682bacb0966aa17064e7211739d3ff7ba0e6ef1207afde1021b4ff` | `5844a5c177682bacb0966aa17064e7211739d3ff7ba0e6ef1207afde1021b4ff` |
| `completion/tokenize.ts` | copy | `7aecb1d4d90234e56f830cb669288fb2495fee5d26ffb4f6aa56d0d5b59731db` | `7aecb1d4d90234e56f830cb669288fb2495fee5d26ffb4f6aa56d0d5b59731db` |
| `config.ts` | stub | `-` | `782044001ffb548804beac17fbae8f01eafa4c800181b555729418a27cb7f41e` |
| `copy/copy_text.ts` | stub | `-` | `2c85199da21ab238e03844c9d0914d4650c6744d042651b2bcb8fd8204554432` |
| `default_settings.ts` | stub | `-` | `4d767506eafb690c48110a6289d6067001563bdcc08c26aedbe6751020dd2249` |
| `dom.ts` | edited | `6ccc4bb92fea33159cff0a96d3beca5852c9f8aa4ed5228983927d936d3ea2e8` | `4bb6628f8f05d0c7326ae96660b694b868c5887225584fb81389c0a096e07685` |
| `find_match.ts` | edited | `791b3b5c1cfa24ad82769c3a50165c190715461b18a29812272a6e398026c523` | `e1084aa47646df155f76abf2cbf9b65c716792b48aaa43e73b53b0dd530ed968` |
| `history_cursor.ts` | copy | `281922828ff8ce21aa527ce550f439f990102ba9ff3b4667ab6c2aff481d3f84` | `281922828ff8ce21aa527ce550f439f990102ba9ff3b4667ab6c2aff481d3f84` |
| `invocation.ts` | copy | `c7417bf1998040a648634014061d2be531670f09aafb1836c3549aca94fca0da` | `c7417bf1998040a648634014061d2be531670f09aafb1836c3549aca94fca0da` |
| `key_caps.ts` | copy | `9f9bbc4b014ccc7b304fd0af90791076e50e2fc028edf33516fe433a7d91f035` | `9f9bbc4b014ccc7b304fd0af90791076e50e2fc028edf33516fe433a7d91f035` |
| `keymap.ts` | copy | `c52ef31e7ed6690222075545de0a5740046f8e9694f95658f3f058e9bd959a12` | `c52ef31e7ed6690222075545de0a5740046f8e9694f95658f3f058e9bd959a12` |
| `keys/compiler.ts` | copy | `0e16deef63123c04ff0efa270dca95070000f424931287d06722d492630b1551` | `0e16deef63123c04ff0efa270dca95070000f424931287d06722d492630b1551` |
| `keys/matcher.ts` | copy | `afb80881a528bc0dc53a5f643c96034030c8b1d53858c8163c21fcb7bc101f87` | `afb80881a528bc0dc53a5f643c96034030c8b1d53858c8163c21fcb7bc101f87` |
| `keys/notation.ts` | copy | `09556b643ff85cd62cf5839084b6e3117c699084ca6bee0efe70084a030dac4d` | `09556b643ff85cd62cf5839084b6e3117c699084ca6bee0efe70084a030dac4d` |
| `keys/token.ts` | copy | `3a688922baa9d02c57bac48737cd604727267b1fc5f5e195e1b63e637b41201a` | `3a688922baa9d02c57bac48737cd604727267b1fc5f5e195e1b63e637b41201a` |
| `match_pattern.ts` | stub | `-` | `62e020d8ea6dfd92b2bb992163c361dfcfbbf5ea4b808f5ff1c2fb831066f3be` |
| `messages/content.ts` | stub | `-` | `a07c4d12076705b653227f48aef7ab6936321fa94931341899c00429dbb02f6c` |
| `newtab/clock.ts` | copy | `a56278440c613f2d7eefc1f94a4ce6343cd87c1462844c66b916c7cae988f592` | `a56278440c613f2d7eefc1f94a4ce6343cd87c1462844c66b916c7cae988f592` |
| `newtab/digital_clock.ts` | copy | `5fad34aa19de8a3eeb5a5e7010673715f816a00ebe51e12cc5a16eff7d35a03e` | `5fad34aa19de8a3eeb5a5e7010673715f816a00ebe51e12cc5a16eff7d35a03e` |
| `newtab/fonts/DSEG7Classic-Regular.ttf` | copy | `e3270928ced68082f32d3b62877a6741426116335ac0832919326341a8b5cfaf` | `e3270928ced68082f32d3b62877a6741426116335ac0832919326341a8b5cfaf` |
| `newtab/fonts/OFL-DSEG.txt` | copy | `1d661fc5a6babab3883f297a4706cbaa4ea645530ac151c80234a56d4e3fb0ee` | `1d661fc5a6babab3883f297a4706cbaa4ea645530ac151c80234a56d4e3fb0ee` |
| `newtab/tile.ts` | edited | `e15bc729bdf965debc5ea6a63ddef116be467280daae4c7fc5ec7f6f8f68cb12` | `d51584aad96e0c6fe3deb123d0badcbb2224a68098218ade9965428be7c28471` |
| `page_base.css` | copy | `e69e265fc54b77ae8de0dbdfe5c9724a0a87744d5e348b87aa573969d0ae4a99` | `e69e265fc54b77ae8de0dbdfe5c9724a0a87744d5e348b87aa573969d0ae4a99` |
| `page/help_route.ts` | stub | `-` | `8bd24e3a992a63b6a63e8e6e99d9fdf43038c5d3c44860230d4b5e26135f11c4` |
| `page/lock_on.ts` | copy | `bd5255c248bd99aee976350be0cdc3d677cd58025b14730d7c2a0a118c14914e` | `bd5255c248bd99aee976350be0cdc3d677cd58025b14730d7c2a0a118c14914e` |
| `prefix_tree.ts` | copy | `b2b6249a84422e41446841ba239ad23f735913d5281d17443d1ac5a470fea314` | `b2b6249a84422e41446841ba239ad23f735913d5281d17443d1ac5a470fea314` |
| `register_names.ts` | copy | `e87ebe41e124a508098ef282a23086b18d7128ad03e9064b06a94769e726c2d4` | `e87ebe41e124a508098ef282a23086b18d7128ad03e9064b06a94769e726c2d4` |
| `registry/check_args.ts` | copy | `a9656151caf562f85a3ef7c3d6c639cb5f97b9fe6cd3a9e80cb8cc6aa14dcbf0` | `a9656151caf562f85a3ef7c3d6c639cb5f97b9fe6cd3a9e80cb8cc6aa14dcbf0` |
| `registry/check_shape.ts` | copy | `1f17da609cd4a53e5e6fe701d06897fb245c32036ecb7725c12759c0021efb1f` | `1f17da609cd4a53e5e6fe701d06897fb245c32036ecb7725c12759c0021efb1f` |
| `registry/command_line.ts` | copy | `3f4a603c09673fdc53535b5147203031e1ef7a3b3b1242f08feccea8dfcbad3b` | `3f4a603c09673fdc53535b5147203031e1ef7a3b3b1242f08feccea8dfcbad3b` |
| `registry/define.ts` | edited | `de1206b83f394220ced519e8b7fa89188e024b8530e4277e4bde07e429d51ade` | `6edfe3150fdecaa6ae0dd2ea8d836e4ff99b49724a2cad4185566c476ab0c9bd` |
| `registry/params.ts` | copy | `62137e99703e3ab8ec7cb7a04933a78b92fbeeb47bb8908808092d0c728bd9b8` | `62137e99703e3ab8ec7cb7a04933a78b92fbeeb47bb8908808092d0c728bd9b8` |
| `registry/print_command.ts` | copy | `a9eec28b974b7e2b965b832b6ddd594163109cd031da167ffdfe62a8079281ba` | `a9eec28b974b7e2b965b832b6ddd594163109cd031da167ffdfe62a8079281ba` |
| `registry/single_quote.ts` | copy | `69108762c4226d0040ca8c53532b00013e1f7ca2ff9581d90da373ea90d233b9` | `69108762c4226d0040ca8c53532b00013e1f7ca2ff9581d90da373ea90d233b9` |
| `registry/summary.ts` | copy | `3ec30b815417c7f27c2b1dd685f48b033870f21ef2504c505be2606899acb78e` | `3ec30b815417c7f27c2b1dd685f48b033870f21ef2504c505be2606899acb78e` |
| `registry/usage.ts` | copy | `76ee0dab6e7ae055caa44bbd2a80f148ece2fc270ea59cbe8f1e273ec44156c5` | `76ee0dab6e7ae055caa44bbd2a80f148ece2fc270ea59cbe8f1e273ec44156c5` |
| `score.ts` | copy | `30841c73642a307befde7b4019b2df70d322d7b357155c4ffe092515c3afa1ef` | `30841c73642a307befde7b4019b2df70d322d7b357155c4ffe092515c3afa1ef` |
| `settings_schema.ts` | stub | `-` | `2887d8db67612f60d7219c8e17d9549b26700e3f27aff43371ef9d2cd77fca4a` |
| `settings_table.ts` | stub | `-` | `8fd5ce575ec196f3543b2ab1511eb3f87841b023c8349a8d3164b9e3cf0bbb6a` |
| `table_constants.ts` | stub | `-` | `8e953d6ed720a6477e3c3ff9b76fe8627b177dad5c978ac7336046d2c197ffc2` |
| `text_motion.ts` | copy | `52edaa361ba924fa7328096f07e98228095195c16f5d18463e1c09bfb1184891` | `52edaa361ba924fa7328096f07e98228095195c16f5d18463e1c09bfb1184891` |
| `text_object.ts` | copy | `e62f5321fc2981b36fb96dcfd27ef7f1ba1beb36767f95ae5e805e20561dd1cc` | `e62f5321fc2981b36fb96dcfd27ef7f1ba1beb36767f95ae5e805e20561dd1cc` |
| `theme/contrast.ts` | copy | `1456a9a3746efac46dc9f19e47c13c06896b4d52cc1349fbd0aab679e99838ce` | `1456a9a3746efac46dc9f19e47c13c06896b4d52cc1349fbd0aab679e99838ce` |
| `theme/derive.ts` | copy | `ed0d14d078f15ecd87fe5fe4a7a86cbade00cc263c65a139cad5163e05df03fe` | `ed0d14d078f15ecd87fe5fe4a7a86cbade00cc263c65a139cad5163e05df03fe` |
| `theme/load.ts` | copy | `fc94badbe88466e0ecdf33cbd70d56d726cacf490ff245f49e8401f6e1e5a757` | `fc94badbe88466e0ecdf33cbd70d56d726cacf490ff245f49e8401f6e1e5a757` |
| `theme_names.ts` | copy | `6ba4364ee4593f357c9b735e05add0d4844b45610dbfdb4d741e79d232d42a0e` | `6ba4364ee4593f357c9b735e05add0d4844b45610dbfdb4d741e79d232d42a0e` |
| `theme/older_tables.ts` | copy | `b6f857f2aa3d096cfed09f859a31d0377fe70230fa40926c6f0ec7105a4f8a11` | `b6f857f2aa3d096cfed09f859a31d0377fe70230fa40926c6f0ec7105a4f8a11` |
| `theme/roles.ts` | copy | `c682daf9a6f282723394f83c39d3b2a9611813a191eb234bd167700c53f67211` | `c682daf9a6f282723394f83c39d3b2a9611813a191eb234bd167700c53f67211` |
| `themes.ts` | copy | `ffaead4002f02829643020818299d222a8455a73325d7b2563fb3ebb7c7d55a8` | `ffaead4002f02829643020818299d222a8455a73325d7b2563fb3ebb7c7d55a8` |
| `theme/theme_file.ts` | copy | `260f325a675df05e4f513056f4dc495e8fb4c901aba0b7e1c92b19927a69ab94` | `260f325a675df05e4f513056f4dc495e8fb4c901aba0b7e1c92b19927a69ab94` |
| `theme/tokens.ts` | copy | `96d1fa86ac7fac8a4a60ccc0c34a8af8de0afaf927a4067783c043d0bd365c30` | `96d1fa86ac7fac8a4a60ccc0c34a8af8de0afaf927a4067783c043d0bd365c30` |
| `ui_style_borders.ts` | copy | `c32d37cc522e8e7c96f8fe5b780d0aa01faf20f4d8b3421d7233ff111d0697d3` | `c32d37cc522e8e7c96f8fe5b780d0aa01faf20f4d8b3421d7233ff111d0697d3` |
| `ui_style_names.ts` | stub | `-` | `69f271cf30cf85de3badb201e34214ece3ec88250b573f81f27e5b29f735bf4f` |
| `ui_styles/modern/cmdline.css` | copy | `0c9a460a9d78e070b36fc0b5eba6cef7566bfca4724164279071037daf492618` | `0c9a460a9d78e070b36fc0b5eba6cef7566bfca4724164279071037daf492618` |
| `ui_styles/modern/fonts/Geist-Variable.woff2` | copy | `3626eba547294501c8a4d662c7d9ea3b49734409a4c5a1ccf12fa86429b1687e` | `3626eba547294501c8a4d662c7d9ea3b49734409a4c5a1ccf12fa86429b1687e` |
| `ui_styles/modern/fonts/OFL-Geist.txt` | copy | `930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137` | `930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137` |
| `ui_styles/modern/pages.css` | copy | `5aea5c59d6332103ddb8c156e5e463406b1ae3e753bfa7ff11a96aea795a4177` | `5aea5c59d6332103ddb8c156e5e463406b1ae3e753bfa7ff11a96aea795a4177` |
| `ui_styles/modern/panels.css` | copy | `71eeacde232f2e8c5becdcf5cbc654e323bed3ed91a11e0c4fc2616955e4547c` | `71eeacde232f2e8c5becdcf5cbc654e323bed3ed91a11e0c4fc2616955e4547c` |
| `ui_styles/neovim/cmdline.css` | copy | `b48f695d94ee37b42d7af0dc2352810b04c64f3e8da4086feb49a52caaed4015` | `b48f695d94ee37b42d7af0dc2352810b04c64f3e8da4086feb49a52caaed4015` |
| `ui_styles/neovim/pages.css` | copy | `58c9a9095332f527e85e8f7299fc924ba3dc55dc084d6186208b4c40e0a05150` | `58c9a9095332f527e85e8f7299fc924ba3dc55dc084d6186208b4c40e0a05150` |
| `ui_styles/neovim/panels.css` | copy | `a1bde3ab7312bde49ac8f5d0ea9b2e758a406b434f68a5b341c6e3409fcc7614` | `a1bde3ab7312bde49ac8f5d0ea9b2e758a406b434f68a5b341c6e3409fcc7614` |
| `ui_styles/reticle/cmdline.css` | copy | `5cd3bcdea57fe3d42293daf40c5ce505e03443b77005058eb29d90f1dee08e76` | `5cd3bcdea57fe3d42293daf40c5ce505e03443b77005058eb29d90f1dee08e76` |
| `ui_styles/reticle/fonts/Jura-Variable.woff2` | copy | `87afe372d7eccf83ad87a9b37f972196371d22f5a9cbec463ee9319bdc51bb01` | `87afe372d7eccf83ad87a9b37f972196371d22f5a9cbec463ee9319bdc51bb01` |
| `ui_styles/reticle/fonts/OFL-Jura.txt` | copy | `54d85ef76f1fcf89671e196a9bca6b02683c68277caa89d89ff1b63a5fe9c421` | `54d85ef76f1fcf89671e196a9bca6b02683c68277caa89d89ff1b63a5fe9c421` |
| `ui_styles/reticle/fonts/OFL-ShareTechMono.txt` | copy | `9d96f445b6e9c701428811d0177f894874f8d6f07ecc30d568c506542368f3ff` | `9d96f445b6e9c701428811d0177f894874f8d6f07ecc30d568c506542368f3ff` |
| `ui_styles/reticle/fonts/ShareTechMono-Regular.ttf` | copy | `9ceab1f87414829af259c0f537573ae03ef7dd3147c0b27a36a1a0beb6732677` | `9ceab1f87414829af259c0f537573ae03ef7dd3147c0b27a36a1a0beb6732677` |
| `ui_styles/reticle/pages.css` | copy | `b444f2d75c6e6ad97640965a29c4e6f6cb2f139f378ae55497bd8b885640f8bb` | `b444f2d75c6e6ad97640965a29c4e6f6cb2f139f378ae55497bd8b885640f8bb` |
| `ui_styles/reticle/panels.css` | copy | `6268ef8b46bfa80786cfed19807c4d0e7e29ad437980359685bc73ba7f15fc2d` | `6268ef8b46bfa80786cfed19807c4d0e7e29ad437980359685bc73ba7f15fc2d` |
| `ui_styles/terminal/cmdline.css` | edited | `483aa8938fce251210b3dc1145a44f041b7b2d6330545afcdd3db950cac178bd` | `4462d41a946f9f0853f10f9486830fc6e83bac45abc7b7d3a21c76fb90b4968c` |
| `ui_styles/terminal/pages.css` | copy | `f5e0ec2a52356d91345beda2687c4ce1153542c5564e01f85c8944f9421d88af` | `f5e0ec2a52356d91345beda2687c4ce1153542c5564e01f85c8944f9421d88af` |
| `ui_styles/terminal/panels.css` | edited | `55d2ea7c9d7aaeb9f11e934460d30e5174a47e003ac2edaa3f8096dd5d5362bb` | `b1aac3873ab2c7b5e9c485f23c7a5bcf51f65ce23335e6ccea8eb76674e29ab0` |
| `vim_edit/block_draw.ts` | copy | `25a308bf6b031ccc40d8a2b4e239640ba2dca60369c6fe096d5df3f7fcf1a6db` | `25a308bf6b031ccc40d8a2b4e239640ba2dca60369c6fe096d5df3f7fcf1a6db` |
| `vim_edit/block.ts` | copy | `c061b0f94fcad23c04f6efcadd7837419dc344abb0cbb3524359e99555f6fb51` | `c061b0f94fcad23c04f6efcadd7837419dc344abb0cbb3524359e99555f6fb51` |
| `vim_edit/edits.ts` | copy | `e9b1b2dbded2af86bc793080c4a7c1d69d613b14b7619c63b6b0974294fcf63d` | `e9b1b2dbded2af86bc793080c4a7c1d69d613b14b7619c63b6b0974294fcf63d` |
| `vim_edit/grammar.ts` | copy | `3fa723ff8255ff5f5391997269f003073db40c0e1d3c98501aa43d8aa0651729` | `3fa723ff8255ff5f5391997269f003073db40c0e1d3c98501aa43d8aa0651729` |
| `vim_edit/index.ts` | copy | `44ff398704337f0dcd1305182a1f97ce16a6802537a7e42a67c9b2c6454842fa` | `44ff398704337f0dcd1305182a1f97ce16a6802537a7e42a67c9b2c6454842fa` |
| `vim_edit/lines.ts` | copy | `02a5b5598f793c5977ea38b01be0b02cd26c5d63d7ac07a169be154952a851fa` | `02a5b5598f793c5977ea38b01be0b02cd26c5d63d7ac07a169be154952a851fa` |
| `vim_edit/motion.ts` | copy | `6c90e75921d31ffefb64698b72c0fdb67ece3290eddf88ce39b0f42dc8a66e7c` | `6c90e75921d31ffefb64698b72c0fdb67ece3290eddf88ce39b0f42dc8a66e7c` |
| `vim_edit/operator.ts` | copy | `b9bbf3b994e09688ecf72b22efaadb92e4a20de5d3708e048c90467c6fb52a84` | `b9bbf3b994e09688ecf72b22efaadb92e4a20de5d3708e048c90467c6fb52a84` |
| `vim_edit/pair_object.ts` | copy | `95d8067eab8888f8da218d65d1b92f7e7ecb7815fe6bd135ff1511327cc7ed87` | `95d8067eab8888f8da218d65d1b92f7e7ecb7815fe6bd135ff1511327cc7ed87` |
| `vim_edit/put.ts` | copy | `b65f5ddfd842c269d236b0dfca5308aa729eb9a6c648557b872f02a27ad61e60` | `b65f5ddfd842c269d236b0dfca5308aa729eb9a6c648557b872f02a27ad61e60` |
| `vim_edit/registers.ts` | copy | `2edebb4f5c3f6460e5a8157401ca3172d3d8f603958afd8ff6cd33de58523771` | `2edebb4f5c3f6460e5a8157401ca3172d3d8f603958afd8ff6cd33de58523771` |
| `vim_edit/replace.ts` | copy | `38e8b5ec4387b578d8a089f1f29374f34450244dfb72f3d310fa34b458081cbc` | `38e8b5ec4387b578d8a089f1f29374f34450244dfb72f3d310fa34b458081cbc` |
| `vim_edit/screen_rows.ts` | copy | `dfb865d2f83f0d89bd9d3f6d34cef98da246a2d958ca552f396bddbe97d9bf69` | `dfb865d2f83f0d89bd9d3f6d34cef98da246a2d958ca552f396bddbe97d9bf69` |
| `vim_edit/separator_object.ts` | copy | `deea78e4625baa805f93194e0866130a91848584da6f9e7a13f65dd0a5988a0b` | `deea78e4625baa805f93194e0866130a91848584da6f9e7a13f65dd0a5988a0b` |
| `vim_edit/types.ts` | copy | `fd4962d478e524480e073692480ff96c7277774622b0f935e6130e63b08a59d6` | `fd4962d478e524480e073692480ff96c7277774622b0f935e6130e63b08a59d6` |
| `vim_edit/visual.ts` | copy | `763788a1e56c599c9b35c82095107af805012faf4cdbf59be2dfefdcfe8f574b` | `763788a1e56c599c9b35c82095107af805012faf4cdbf59be2dfefdcfe8f574b` |
| `vim_edit/word_object.ts` | copy | `62b8c9e0d0ad12c7d7935e0dac3dcc25e66b03e90c47bfecedcc7e9411bbef79` | `62b8c9e0d0ad12c7d7935e0dac3dcc25e66b03e90c47bfecedcc7e9411bbef79` |
| `vim_rich/box.ts` | copy | `ab472b8745c46f7e0239cfebb173ee709a3a6f1991b8a015ecce69f4332165d8` | `ab472b8745c46f7e0239cfebb173ee709a3a6f1991b8a015ecce69f4332165d8` |
| `vim_rich/edit_order.ts` | copy | `6fe9d4c39698549e9ba198b2e83b661e959bb7a8a1a1b15489af20f957630183` | `6fe9d4c39698549e9ba198b2e83b661e959bb7a8a1a1b15489af20f957630183` |
| `vim_rich/text.ts` | copy | `22c7cff77aff3c10561916d697e79810ef29e5b555215faccce7cb454d9a4c85` | `22c7cff77aff3c10561916d697e79810ef29e5b555215faccce7cb454d9a4c85` |
| `vim_session/direct_adapter.ts` | copy | `9964f58db79196bf80a1661e7aa2a515d3a2e8ec097b7feeb3ba69ac50e21e50` | `9964f58db79196bf80a1661e7aa2a515d3a2e8ec097b7feeb3ba69ac50e21e50` |
| `vim_session/own_edit.ts` | copy | `640473dcaf090dfa3b6bda3b8704b3a18d412de1e9ab4e1d16dc3e0f99443cf7` | `640473dcaf090dfa3b6bda3b8704b3a18d412de1e9ab4e1d16dc3e0f99443cf7` |
| `vim_session/payload.ts` | copy | `e0dc20b4b0f787cb4cae73b7f4ed872bc120bcf67a517d4da7325ad075adaf03` | `e0dc20b4b0f787cb4cae73b7f4ed872bc120bcf67a517d4da7325ad075adaf03` |
| `vim_session/session.ts` | edited | `b6b0304e37a62a275f358b544b16a297236e02e2169aabc6580bd908a9fa8aeb` | `60becd21ab55c9349569d54b97366f5e8048482dbcac749ece2f4a4123007c0b` |
| `vim_session/vim_history.ts` | copy | `931b75c97cff2cffce50103c6b53f3c89d8afe33da9492ba87902f6872cf66c6` | `931b75c97cff2cffce50103c6b53f3c89d8afe33da9492ba87902f6872cf66c6` |
| `vim_session/vim_insert_record.ts` | copy | `752afc6f4eed27f69b5a19b256084a214ae9e37a9e9019a8d8a35c705030c1e8` | `752afc6f4eed27f69b5a19b256084a214ae9e37a9e9019a8d8a35c705030c1e8` |
| `vim_session/vim_insert_replay.ts` | copy | `0cdd9d346dd8e3b380ebed53c9f5040b0c0f3a4399390564b9a0dea051d569c3` | `0cdd9d346dd8e3b380ebed53c9f5040b0c0f3a4399390564b9a0dea051d569c3` |
| `vim_session/vim_macro.ts` | copy | `f5a980efd196b6d88967afd5cd5300b269f845050bfdf730d4b730ec4bf0a703` | `f5a980efd196b6d88967afd5cd5300b269f845050bfdf730d4b730ec4bf0a703` |
| `vim_session/vim_replay_undo.ts` | copy | `3c221f3ae8e16bde5e16fb492240cc7d13f46030dbf784a4158aa392ac296b3d` | `3c221f3ae8e16bde5e16fb492240cc7d13f46030dbf784a4158aa392ac296b3d` |
| `whichkey_layout.ts` | copy | `e5e187e5fdacedda2cd1f281af2b88e2dbd44d249fb3aa9c6bbf07afd7b8b3fe` | `e5e187e5fdacedda2cd1f281af2b88e2dbd44d249fb3aa9c6bbf07afd7b8b3fe` |
| `whichkey_style.ts` | copy | `135cc042c836d05d2e10b76595ff5a2ffeedfa58671d8d62f1e78a085dfcc05b` | `135cc042c836d05d2e10b76595ff5a2ffeedfa58671d8d62f1e78a085dfcc05b` |
<!-- hash table end -->
