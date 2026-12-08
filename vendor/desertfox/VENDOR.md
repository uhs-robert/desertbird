# Vendored DesertFox code

This folder holds a pinned copy of part of DesertFox, the keyboard-first Firefox extension. DesertFox is the source of the key matcher, the key notation, the keymap compiler, the command registry validator, the command line parser and printer, the completion tokenizer and scorer, and the search query compiler and match stepper. The copy exists so DesertBird can build from its own repository and the store reviewer can match every file against the pin.

- Source: the DesertFox repository, folder `src/shared/` plus the style files named below
- Commit: `7e6b5d7ff64eb01602ded513e634a34245f03e4c`, a commit on DesertFox `main` after `v1.0.0` (use the commit, since a tag can move)
- License: MPL-2.0, the same as DesertBird (see `LICENSE` at the repository root). The copied files keep their text unchanged apart from the edits listed below.

The folder mirrors `src/shared/` (the theme files are `themes.ts`, `theme_names.ts` and `theme/{roles,tokens,contrast,derive,theme_file,load,older_tables}.ts`, all copies at the same pin), except `dom.ts` and `blocks.ts` (the DOM toolkit of the help site, from `src/help/`), `history_cursor.ts`, which comes from `src/cmdline/`, and `find_match.ts`, which comes from `src/content/caret/`. The three style modules keep their sheets as pure text and have distinct names here, since two upstream files are called `style.ts`: `whichkey_style.ts` and `whichkey_layout.ts` come from `src/shared/whichkey/` (`style.ts`, `layout.ts`), and `cmdline_style.ts` comes from `src/cmdline/style.ts`. Those sheets hold structure only. The look comes from three CSS files of each ui style, `ui_styles/<name>/cmdline.css`, `ui_styles/<name>/panels.css` and `ui_styles/<name>/pages.css`, copied from `src/ui_styles/<name>/`, for `reticle`, `neovim`, `terminal` and `modern`. The Reticle folder also holds `fonts/` (Share Tech Mono and Jura with their OFL texts) and the Modern folder holds `fonts/` (Geist with its OFL text), copied as bytes. The `ui_style` setting picks the look, and DesertBird's overlay pages link it after the structure sheets. The `terminal` style has no fonts. Each ui style folder also carries a `pages.css`, and `page_base.css` (the shared base they build on) is copied from `src/shared/`. They are vendored for the Settings and help pages. The build ships each `pages.css` beside the `cmdline.css` and `panels.css` of its look, and `page_base.css` into `help/`, which also link DesertBird's own `src/shared/page_layout.css` (the layout DesertFox keeps in an inline style of `help/home.html`). The pages link the look sheet as `../overlay/ui_style/<name>/pages.css`. `modern` loads Geist from `cmdline.css` only, so DesertBird lists no panel fonts for it. `ui_style_borders.ts` (the corner shape of each look and the rule behind `which_key_border: style`) is copied, and its stand-in `ui_style_names.ts` re-exports the type from `src/shared/ui_style_names.ts`. The `cmdline.html` body sets `data-placement="bottom"`, which the Modern sheet reads to put the list rule on the side that faces the line. `newtab/` holds the pure widgets of the DesertFox New Tab page, copied from `src/newtab/`: `clock.ts` (the analog clock), `digital_clock.ts` (the seven-segment clock) and `tile.ts` (one card per list row), with `fonts/` (the DSEG7 Classic font and its OFL text, copied as bytes). DesertBird's start page (`src/start/`) draws with them. The weather, IP info and list reader files stay out. `page/lock_on.ts` (from `src/shared/page/`) marks the boxes that each look's `pages.css` animates in its intro, replays it on a look switch and carries it through the redraws a switch causes. The start page calls it, and it has no imports. A file marked `copy` below is byte-identical to the pin. A file marked `edited` differs only by the edits under Local edits. A file marked `stub` is not a DesertFox file: it carries a `STUB` header and stands in for a DesertFox file that is not copied.

## Commands

- `tools/vendor_desertfox.sh <desertfox-checkout>` writes the pinned files, applies `local_edits.patch` and rewrites the table below.
- `tools/vendor_desertfox.sh --verify <desertfox-checkout>` diffs this folder against the pin plus the patch. It reads the checkout with `git show`, never its working tree.
- `npm run defaults:check [<desertfox-checkout>]` compares the setting defaults with the table at the pin (see Setting defaults). It skips with a warning when no checkout is given and `DESERTFOX_DIR` is unset.
- `npm run keys:check [<desertfox-checkout>] [--ref <rev>]` compares the mail tab keys with the DesertFox normal mode keys at the pin. It skips with a warning when no checkout is given and `DESERTFOX_DIR` is unset. After a re-vendor to a newer pin, run it and update `tools/key_parity.json`.
- `npm test` runs `test/vendor.test.ts`. It re-hashes each file against the table and fails on a change that has no new row, or an edit with no entry below.

## Local edits

All edits live in `local_edits.patch`. They widen the Firefox-only values of `command.ts` and `registry/define.ts` for the chrome, message and compose sides of Thunderbird, cut `find_match.ts` to its pure part and point one import of `newtab/tile.ts` at DesertBird.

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

### Checked, not edited

- The setting kind `choice_list` in `src/background/config/settings.ts` (a list whose every item is one of `choices`) is the twin of the upstream kind `enum_list`, under a name DesertBird chose. The `statusbar_widgets` setting uses it, with the names `folder` and `position` where upstream has `url`, `scroll` and `tabs`.
- `MODES` already holds `normal`, `insert`, `visual` and `cmdline`. Narrowing it breaks `bundles.ts` and `command.ts`, which name the other DesertFox modes, so the list stays as it is.

## Setting defaults

`default_settings.ts` is a stub: the defaults of the settings DesertBird carries, with the DesertFox values. `tools/check_default_settings.ts` keeps it honest. It loads the table at the pin and fails when the stub or `SETTING_DEFAULTS` (the defaults DesertBird runs with) differs from it. Three lists in that file record the allowed differences, each with its reason:

- `DESERTBIRD_ONLY`: settings DesertBird has and DesertFox has not.
- `DEFAULT_OVERRIDES`: shared names with a deliberate DesertBird default. Today that is `statusbar_widgets`, since the widgets differ. `which_key_border` is not one: it defaults to `style`, as in DesertFox, and the stub's `WhichKeyBorder` carries that value.
- `WEB_ONLY_REASONS`: DesertFox settings with a default that DesertBird does not carry, grouped by why. A new DesertFox setting must go on this list or into the stub.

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
| `bundles.ts` | copy | `fef4e2b577453d30eaa58f7ef31225548e20c3538adac3c9641e0a646ba0198d` | `fef4e2b577453d30eaa58f7ef31225548e20c3538adac3c9641e0a646ba0198d` |
| `cmdline_style.ts` | copy | `2b34f8d63d9acbc4380f14cb32b2103b631a64cc9c0dad07c30e439495d43c84` | `2b34f8d63d9acbc4380f14cb32b2103b631a64cc9c0dad07c30e439495d43c84` |
| `command.ts` | edited | `888e53a8409aeadd4e8f51c2920dfd9fa326fd0e332e73a412fa8de4f34c8347` | `9293db0a61ad559a1d8c5602aacf4ebb8f7483baf1d0d50991715d999152a9ba` |
| `completion/keys.ts` | copy | `5844a5c177682bacb0966aa17064e7211739d3ff7ba0e6ef1207afde1021b4ff` | `5844a5c177682bacb0966aa17064e7211739d3ff7ba0e6ef1207afde1021b4ff` |
| `completion/tokenize.ts` | copy | `7aecb1d4d90234e56f830cb669288fb2495fee5d26ffb4f6aa56d0d5b59731db` | `7aecb1d4d90234e56f830cb669288fb2495fee5d26ffb4f6aa56d0d5b59731db` |
| `config.ts` | stub | `-` | `782044001ffb548804beac17fbae8f01eafa4c800181b555729418a27cb7f41e` |
| `copy/copy_text.ts` | stub | `-` | `2c85199da21ab238e03844c9d0914d4650c6744d042651b2bcb8fd8204554432` |
| `default_settings.ts` | stub | `-` | `a8abb48fcfcec797ca661d3f210d296f42bb48015d1900c370a6e982c7a4f4ca` |
| `dom.ts` | edited | `6ccc4bb92fea33159cff0a96d3beca5852c9f8aa4ed5228983927d936d3ea2e8` | `4bb6628f8f05d0c7326ae96660b694b868c5887225584fb81389c0a096e07685` |
| `find_match.ts` | edited | `5498b1552b757414166e60ddf4144121922e73f0ae8df55f74e41899fb85c09e` | `f320289d274b638326562913c43ad2c9a83087df77de5952b4ab486fd2c8e31a` |
| `history_cursor.ts` | copy | `281922828ff8ce21aa527ce550f439f990102ba9ff3b4667ab6c2aff481d3f84` | `281922828ff8ce21aa527ce550f439f990102ba9ff3b4667ab6c2aff481d3f84` |
| `invocation.ts` | copy | `c7417bf1998040a648634014061d2be531670f09aafb1836c3549aca94fca0da` | `c7417bf1998040a648634014061d2be531670f09aafb1836c3549aca94fca0da` |
| `key_caps.ts` | copy | `9f9bbc4b014ccc7b304fd0af90791076e50e2fc028edf33516fe433a7d91f035` | `9f9bbc4b014ccc7b304fd0af90791076e50e2fc028edf33516fe433a7d91f035` |
| `keymap.ts` | copy | `84966104f1bbfcc0a22d30325eb8f4b9f541835cb3455170ed21803405b7fa71` | `84966104f1bbfcc0a22d30325eb8f4b9f541835cb3455170ed21803405b7fa71` |
| `keys/compiler.ts` | copy | `3150ad3e62c56693fe09d5ba8dfbe755e4f970a4946e2e0080e1ae1b12dd337f` | `3150ad3e62c56693fe09d5ba8dfbe755e4f970a4946e2e0080e1ae1b12dd337f` |
| `keys/matcher.ts` | copy | `acd875f7eea7ccade7ec3ea1a2b7addc6dde1a63d0e4386bfdbecfe56185a400` | `acd875f7eea7ccade7ec3ea1a2b7addc6dde1a63d0e4386bfdbecfe56185a400` |
| `keys/notation.ts` | copy | `09556b643ff85cd62cf5839084b6e3117c699084ca6bee0efe70084a030dac4d` | `09556b643ff85cd62cf5839084b6e3117c699084ca6bee0efe70084a030dac4d` |
| `keys/token.ts` | copy | `51e51b0a508e26fa80d3ec3d44eb34ff87c756f1032c6d981546c18bb48f34c3` | `51e51b0a508e26fa80d3ec3d44eb34ff87c756f1032c6d981546c18bb48f34c3` |
| `match_pattern.ts` | stub | `-` | `62e020d8ea6dfd92b2bb992163c361dfcfbbf5ea4b808f5ff1c2fb831066f3be` |
| `messages/content.ts` | stub | `-` | `240adea837d6a8c6f4d6fdb1e366bd813044856263d9ed37ba63f61618ce9350` |
| `newtab/clock.ts` | copy | `a56278440c613f2d7eefc1f94a4ce6343cd87c1462844c66b916c7cae988f592` | `a56278440c613f2d7eefc1f94a4ce6343cd87c1462844c66b916c7cae988f592` |
| `newtab/digital_clock.ts` | copy | `5fad34aa19de8a3eeb5a5e7010673715f816a00ebe51e12cc5a16eff7d35a03e` | `5fad34aa19de8a3eeb5a5e7010673715f816a00ebe51e12cc5a16eff7d35a03e` |
| `newtab/fonts/DSEG7Classic-Regular.ttf` | copy | `e3270928ced68082f32d3b62877a6741426116335ac0832919326341a8b5cfaf` | `e3270928ced68082f32d3b62877a6741426116335ac0832919326341a8b5cfaf` |
| `newtab/fonts/OFL-DSEG.txt` | copy | `1d661fc5a6babab3883f297a4706cbaa4ea645530ac151c80234a56d4e3fb0ee` | `1d661fc5a6babab3883f297a4706cbaa4ea645530ac151c80234a56d4e3fb0ee` |
| `newtab/tile.ts` | edited | `e15bc729bdf965debc5ea6a63ddef116be467280daae4c7fc5ec7f6f8f68cb12` | `d51584aad96e0c6fe3deb123d0badcbb2224a68098218ade9965428be7c28471` |
| `page_base.css` | copy | `e69e265fc54b77ae8de0dbdfe5c9724a0a87744d5e348b87aa573969d0ae4a99` | `e69e265fc54b77ae8de0dbdfe5c9724a0a87744d5e348b87aa573969d0ae4a99` |
| `page/help_route.ts` | stub | `-` | `8bd24e3a992a63b6a63e8e6e99d9fdf43038c5d3c44860230d4b5e26135f11c4` |
| `page/lock_on.ts` | copy | `bd5255c248bd99aee976350be0cdc3d677cd58025b14730d7c2a0a118c14914e` | `bd5255c248bd99aee976350be0cdc3d677cd58025b14730d7c2a0a118c14914e` |
| `prefix_tree.ts` | copy | `65d7102deffa40473fea18190a9c5fa92b94ab63c817c15b726ef0c472be17da` | `65d7102deffa40473fea18190a9c5fa92b94ab63c817c15b726ef0c472be17da` |
| `register_names.ts` | copy | `354013a347e722fc9b53af2d51c1ed6f2e5eafdf0b2ebda53a7496b000ea1613` | `354013a347e722fc9b53af2d51c1ed6f2e5eafdf0b2ebda53a7496b000ea1613` |
| `registry/check_args.ts` | copy | `a9656151caf562f85a3ef7c3d6c639cb5f97b9fe6cd3a9e80cb8cc6aa14dcbf0` | `a9656151caf562f85a3ef7c3d6c639cb5f97b9fe6cd3a9e80cb8cc6aa14dcbf0` |
| `registry/check_shape.ts` | copy | `9cb67d6c974188e922df50e379d66238de473d094f5665d2949a248b5ac5c15f` | `9cb67d6c974188e922df50e379d66238de473d094f5665d2949a248b5ac5c15f` |
| `registry/command_line.ts` | copy | `3f4a603c09673fdc53535b5147203031e1ef7a3b3b1242f08feccea8dfcbad3b` | `3f4a603c09673fdc53535b5147203031e1ef7a3b3b1242f08feccea8dfcbad3b` |
| `registry/define.ts` | edited | `e9f1f9b87c8d5488c64005fd84ca153831af82dfa939df673d1233f9b120bcac` | `93fb923438cdcba0ba3a6fc1519d7eaf09574941e06e544b7313a59fa2081945` |
| `registry/params.ts` | copy | `62137e99703e3ab8ec7cb7a04933a78b92fbeeb47bb8908808092d0c728bd9b8` | `62137e99703e3ab8ec7cb7a04933a78b92fbeeb47bb8908808092d0c728bd9b8` |
| `registry/print_command.ts` | copy | `a9eec28b974b7e2b965b832b6ddd594163109cd031da167ffdfe62a8079281ba` | `a9eec28b974b7e2b965b832b6ddd594163109cd031da167ffdfe62a8079281ba` |
| `registry/single_quote.ts` | copy | `69108762c4226d0040ca8c53532b00013e1f7ca2ff9581d90da373ea90d233b9` | `69108762c4226d0040ca8c53532b00013e1f7ca2ff9581d90da373ea90d233b9` |
| `registry/summary.ts` | copy | `3ec30b815417c7f27c2b1dd685f48b033870f21ef2504c505be2606899acb78e` | `3ec30b815417c7f27c2b1dd685f48b033870f21ef2504c505be2606899acb78e` |
| `registry/usage.ts` | copy | `76ee0dab6e7ae055caa44bbd2a80f148ece2fc270ea59cbe8f1e273ec44156c5` | `76ee0dab6e7ae055caa44bbd2a80f148ece2fc270ea59cbe8f1e273ec44156c5` |
| `score.ts` | copy | `30841c73642a307befde7b4019b2df70d322d7b357155c4ffe092515c3afa1ef` | `30841c73642a307befde7b4019b2df70d322d7b357155c4ffe092515c3afa1ef` |
| `settings_schema.ts` | stub | `-` | `2887d8db67612f60d7219c8e17d9549b26700e3f27aff43371ef9d2cd77fca4a` |
| `settings_table.ts` | stub | `-` | `775131f0a892b5c1ed8bdee2b51a54004456a40a2e69f4de5c5ccd1e5d094ef3` |
| `table_constants.ts` | stub | `-` | `8e953d6ed720a6477e3c3ff9b76fe8627b177dad5c978ac7336046d2c197ffc2` |
| `theme/contrast.ts` | copy | `1456a9a3746efac46dc9f19e47c13c06896b4d52cc1349fbd0aab679e99838ce` | `1456a9a3746efac46dc9f19e47c13c06896b4d52cc1349fbd0aab679e99838ce` |
| `theme/derive.ts` | copy | `ed0d14d078f15ecd87fe5fe4a7a86cbade00cc263c65a139cad5163e05df03fe` | `ed0d14d078f15ecd87fe5fe4a7a86cbade00cc263c65a139cad5163e05df03fe` |
| `theme/load.ts` | copy | `fc94badbe88466e0ecdf33cbd70d56d726cacf490ff245f49e8401f6e1e5a757` | `fc94badbe88466e0ecdf33cbd70d56d726cacf490ff245f49e8401f6e1e5a757` |
| `theme_names.ts` | copy | `6ba4364ee4593f357c9b735e05add0d4844b45610dbfdb4d741e79d232d42a0e` | `6ba4364ee4593f357c9b735e05add0d4844b45610dbfdb4d741e79d232d42a0e` |
| `theme/older_tables.ts` | copy | `b6f857f2aa3d096cfed09f859a31d0377fe70230fa40926c6f0ec7105a4f8a11` | `b6f857f2aa3d096cfed09f859a31d0377fe70230fa40926c6f0ec7105a4f8a11` |
| `theme/roles.ts` | copy | `c682daf9a6f282723394f83c39d3b2a9611813a191eb234bd167700c53f67211` | `c682daf9a6f282723394f83c39d3b2a9611813a191eb234bd167700c53f67211` |
| `themes.ts` | copy | `acd49784fd073b6a41e597e8f1dcff4385cb5a8ec51d9cc316d10190b52f8cca` | `acd49784fd073b6a41e597e8f1dcff4385cb5a8ec51d9cc316d10190b52f8cca` |
| `theme/theme_file.ts` | copy | `260f325a675df05e4f513056f4dc495e8fb4c901aba0b7e1c92b19927a69ab94` | `260f325a675df05e4f513056f4dc495e8fb4c901aba0b7e1c92b19927a69ab94` |
| `theme/tokens.ts` | copy | `96d1fa86ac7fac8a4a60ccc0c34a8af8de0afaf927a4067783c043d0bd365c30` | `96d1fa86ac7fac8a4a60ccc0c34a8af8de0afaf927a4067783c043d0bd365c30` |
| `ui_style_borders.ts` | copy | `c32d37cc522e8e7c96f8fe5b780d0aa01faf20f4d8b3421d7233ff111d0697d3` | `c32d37cc522e8e7c96f8fe5b780d0aa01faf20f4d8b3421d7233ff111d0697d3` |
| `ui_style_names.ts` | stub | `-` | `69f271cf30cf85de3badb201e34214ece3ec88250b573f81f27e5b29f735bf4f` |
| `ui_styles/modern/cmdline.css` | copy | `096f2c96db54650c889bf5f06a887a6fb488cea686adffb971177cfdf2c97e9d` | `096f2c96db54650c889bf5f06a887a6fb488cea686adffb971177cfdf2c97e9d` |
| `ui_styles/modern/fonts/Geist-Variable.woff2` | copy | `3626eba547294501c8a4d662c7d9ea3b49734409a4c5a1ccf12fa86429b1687e` | `3626eba547294501c8a4d662c7d9ea3b49734409a4c5a1ccf12fa86429b1687e` |
| `ui_styles/modern/fonts/OFL-Geist.txt` | copy | `930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137` | `930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137` |
| `ui_styles/modern/pages.css` | copy | `5aea5c59d6332103ddb8c156e5e463406b1ae3e753bfa7ff11a96aea795a4177` | `5aea5c59d6332103ddb8c156e5e463406b1ae3e753bfa7ff11a96aea795a4177` |
| `ui_styles/modern/panels.css` | copy | `9d08756492a9d45cb9411a892176b7cf70ee8e47a2f46cba4a50343048c1d695` | `9d08756492a9d45cb9411a892176b7cf70ee8e47a2f46cba4a50343048c1d695` |
| `ui_styles/neovim/cmdline.css` | copy | `1c15b627c00a16f22900765d7d484014e16d782b29ec99d91a08bb49d1bbd689` | `1c15b627c00a16f22900765d7d484014e16d782b29ec99d91a08bb49d1bbd689` |
| `ui_styles/neovim/pages.css` | copy | `58c9a9095332f527e85e8f7299fc924ba3dc55dc084d6186208b4c40e0a05150` | `58c9a9095332f527e85e8f7299fc924ba3dc55dc084d6186208b4c40e0a05150` |
| `ui_styles/neovim/panels.css` | copy | `b456ff319b777afb1796320af0ca9039ced29c1a93eba41e8fecb797e2005fa6` | `b456ff319b777afb1796320af0ca9039ced29c1a93eba41e8fecb797e2005fa6` |
| `ui_styles/reticle/cmdline.css` | copy | `f4946807966bda7bc101eee52af49ceb622b8277a870356aea4896addd6a237e` | `f4946807966bda7bc101eee52af49ceb622b8277a870356aea4896addd6a237e` |
| `ui_styles/reticle/fonts/Jura-Variable.woff2` | copy | `87afe372d7eccf83ad87a9b37f972196371d22f5a9cbec463ee9319bdc51bb01` | `87afe372d7eccf83ad87a9b37f972196371d22f5a9cbec463ee9319bdc51bb01` |
| `ui_styles/reticle/fonts/OFL-Jura.txt` | copy | `54d85ef76f1fcf89671e196a9bca6b02683c68277caa89d89ff1b63a5fe9c421` | `54d85ef76f1fcf89671e196a9bca6b02683c68277caa89d89ff1b63a5fe9c421` |
| `ui_styles/reticle/fonts/OFL-ShareTechMono.txt` | copy | `9d96f445b6e9c701428811d0177f894874f8d6f07ecc30d568c506542368f3ff` | `9d96f445b6e9c701428811d0177f894874f8d6f07ecc30d568c506542368f3ff` |
| `ui_styles/reticle/fonts/ShareTechMono-Regular.ttf` | copy | `9ceab1f87414829af259c0f537573ae03ef7dd3147c0b27a36a1a0beb6732677` | `9ceab1f87414829af259c0f537573ae03ef7dd3147c0b27a36a1a0beb6732677` |
| `ui_styles/reticle/pages.css` | copy | `b444f2d75c6e6ad97640965a29c4e6f6cb2f139f378ae55497bd8b885640f8bb` | `b444f2d75c6e6ad97640965a29c4e6f6cb2f139f378ae55497bd8b885640f8bb` |
| `ui_styles/reticle/panels.css` | copy | `7817e1aa29c638a99a0f70c06123c0a3820547870310e7bb1cc135acdf9843bb` | `7817e1aa29c638a99a0f70c06123c0a3820547870310e7bb1cc135acdf9843bb` |
| `ui_styles/terminal/cmdline.css` | copy | `e2eae9241f86e0d88ef380e03b7826c12feba7fba42df61f00955e8ee55233ab` | `e2eae9241f86e0d88ef380e03b7826c12feba7fba42df61f00955e8ee55233ab` |
| `ui_styles/terminal/pages.css` | copy | `f5e0ec2a52356d91345beda2687c4ce1153542c5564e01f85c8944f9421d88af` | `f5e0ec2a52356d91345beda2687c4ce1153542c5564e01f85c8944f9421d88af` |
| `ui_styles/terminal/panels.css` | copy | `b868e7f299077a669ed6952fb37f871efba33618946a4c24538349be0464c747` | `b868e7f299077a669ed6952fb37f871efba33618946a4c24538349be0464c747` |
| `whichkey_layout.ts` | copy | `e5e187e5fdacedda2cd1f281af2b88e2dbd44d249fb3aa9c6bbf07afd7b8b3fe` | `e5e187e5fdacedda2cd1f281af2b88e2dbd44d249fb3aa9c6bbf07afd7b8b3fe` |
| `whichkey_style.ts` | copy | `a5d5ea1d1153cc3be3eaa0b20f36094bd8d1e188bc246bbdb42b1629c21f84cb` | `a5d5ea1d1153cc3be3eaa0b20f36094bd8d1e188bc246bbdb42b1629c21f84cb` |
<!-- hash table end -->
