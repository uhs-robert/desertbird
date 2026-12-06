# Vendored DesertFox code

This folder holds a pinned copy of part of DesertFox, the keyboard-first Firefox extension. DesertFox is the source of the key matcher, the key notation, the keymap compiler, the command registry validator, the command line parser and printer, the completion tokenizer and scorer, and the search query compiler and match stepper. The copy exists so DesertBird can build from its own repository and the store reviewer can match every file against the pin.

- Source: the DesertFox repository, folder `src/shared/` plus the style files named below
- Commit: `2291c8edc34e0b7ec1593cbaef6afd0c630f9975`, a commit on DesertFox `main` after `v1.0.0` (use the commit, since a tag can move)
- License: MPL-2.0, the same as DesertBird (see `LICENSE` at the repository root). The copied files keep their text unchanged apart from the edits listed below.

The folder mirrors `src/shared/` (the theme files are `themes.ts`, `theme_names.ts` and `theme/{roles,tokens,contrast,derive,theme_file,load,older_tables}.ts`, all copies at the same pin), except `history_cursor.ts`, which comes from `src/cmdline/`, and `find_match.ts`, which comes from `src/content/caret/`. The three style modules keep their sheets as pure text and have distinct names here, since two upstream files are called `style.ts`: `whichkey_style.ts` and `whichkey_layout.ts` come from `src/shared/whichkey/` (`style.ts`, `layout.ts`), and `cmdline_style.ts` comes from `src/cmdline/style.ts`. Those sheets hold structure only. The look comes from two CSS files of each ui style, `ui_styles/<name>/cmdline.css` and `ui_styles/<name>/panels.css`, copied from `src/ui_styles/<name>/`, for `reticle`, `neovim` and `terminal`. The Reticle folder also holds `fonts/` (Share Tech Mono and Jura with their OFL texts), copied as bytes. The `ui_style` setting picks the look, and DesertBird's overlay pages link it after the structure sheets. The `terminal` style has no fonts. Its `pages.css` is copied too, but DesertBird has no page it styles and the build does not ship it. A file marked `copy` below is byte-identical to the pin. A file marked `edited` differs only by the edits under Local edits. A file marked `stub` is not a DesertFox file: it carries a `STUB` header and stands in for a DesertFox file that is not copied.

## Commands

- `tools/vendor_desertfox.sh <desertfox-checkout>` writes the pinned files, applies `local_edits.patch` and rewrites the table below.
- `tools/vendor_desertfox.sh --verify <desertfox-checkout>` diffs this folder against the pin plus the patch. It reads the checkout with `git show`, never its working tree.
- `npm run defaults:check [<desertfox-checkout>]` compares the setting defaults with the table at the pin (see Setting defaults). It skips with a warning when no checkout is given and `DESERTFOX_DIR` is unset.
- `npm test` runs `test/vendor.test.ts`. It re-hashes each file against the table and fails on a change that has no new row, or an edit with no entry below.

## Local edits

All edits live in `local_edits.patch`. They widen the Firefox-only values of `command.ts` and `registry/define.ts` for the chrome, message and compose sides of Thunderbird.

### `command.ts`

- `RunsIn` is `"background" | "chrome" | "message" | "compose"` instead of `"background" | "content"`. `ContentCommandDef.runs_in` follows as `Exclude<RunsIn, "background">`, so its shape is unchanged.
- `Need` is `string`: an Experiment verb that must be loaded (`view.rows`), or an optional permission name. The Firefox value `"content"` has no meaning here. DesertBird also writes four tab values in it (`list`, `message`, `body`, `tab`, see `src/background/commands/define.ts`), which the router skips because they name no Experiment verb.
- `DynamicValues.from` gains `"tags"` (`"folders"` is already in the list).

### `registry/define.ts`

- The unknown-source check (line 265) accepts `"tags"`, matching the `DynamicValues` edit.
- `check_count_and_modes` accepts the four `RunsIn` values. The rule that a bundle belongs to a command outside the background now reads `(input.runs_in as string) === "background"` instead of `!== "content"`. The cast is there because the type already rules the case out. The rule that a content command has no `run` now applies to every side except `background`, since chrome, message and compose code does not live in the registry. This is the validator half of the `RunsIn` edit.

### `find_match.ts`

- The two imports (`RuntimeRefusal` from `command.ts`, `FindScanAnswer` from `messages/content.ts`) are gone, with the page-side scan they served: `Slicing`, `ScanRegex`, `describe_timeout` and `collect_matches`. DesertBird scans no page text here. What stays is the pure part: `compile_query` (smart case, the costly pattern check, the literal fallback), `nearest_match`, `step_match`, `opposite` and `describe_match`.

### Checked, not edited

- The setting kind `choice_list` in `src/background/config/settings.ts` (a list whose every item is one of `choices`) is the twin of the upstream kind `enum_list`, under a name DesertBird chose. The `statusbar_widgets` setting uses it, with the names `folder` and `position` where upstream has `url`, `scroll` and `tabs`.
- `MODES` already holds `normal`, `insert`, `visual` and `cmdline`. Narrowing it breaks `bundles.ts` and `command.ts`, which name the other DesertFox modes, so the list stays as it is.

## Setting defaults

`default_settings.ts` is a stub: the defaults of the settings DesertBird carries, with the DesertFox values. `tools/check_default_settings.ts` keeps it honest. It loads the table at the pin and fails when the stub or `SETTING_DEFAULTS` (the defaults DesertBird runs with) differs from it. Three lists in that file record the allowed differences, each with its reason:

- `DESERTBIRD_ONLY`: settings DesertBird has and DesertFox has not.
- `DEFAULT_OVERRIDES`: shared names with a deliberate DesertBird default. Today that is `statusbar_widgets`, since the widgets differ.
- `WEB_ONLY_REASONS`: DesertFox settings with a default that DesertBird does not carry, grouped by why. A new DesertFox setting must go on this list or into the stub.

The check reads the pin only. After a re-vendor to a newer pin, run it and fix what it reports.

## Not copied

`keys/prune_tree.ts`, `keys/firefox_shortcut.ts`, `keys/index.ts`, `registry/builtin.ts` (DesertBird writes its own registry), `registry/index.ts`, the binding and file files of the command line (`parse_binding`, `commands_file`) and every DesertFox test. The rest of the DesertFox command line page (`src/cmdline/`) is Firefox specific: its row sources read tabs, bookmarks and history. DesertBird writes its own completer in `src/background/cmdline/` on top of `completion/tokenize.ts` and `score.ts`.

DesertBird never imports `COMPILED_KEYMAP_STORAGE_KEY`. It stores its compiled keymap under its own key.

## Files

<!-- hash table begin -->
| File | Role | Pinned sha256 | Local sha256 |
| --- | --- | --- | --- |
| `bundles.ts` | copy | `fef4e2b577453d30eaa58f7ef31225548e20c3538adac3c9641e0a646ba0198d` | `fef4e2b577453d30eaa58f7ef31225548e20c3538adac3c9641e0a646ba0198d` |
| `cmdline_style.ts` | copy | `2b34f8d63d9acbc4380f14cb32b2103b631a64cc9c0dad07c30e439495d43c84` | `2b34f8d63d9acbc4380f14cb32b2103b631a64cc9c0dad07c30e439495d43c84` |
| `command.ts` | edited | `888e53a8409aeadd4e8f51c2920dfd9fa326fd0e332e73a412fa8de4f34c8347` | `9293db0a61ad559a1d8c5602aacf4ebb8f7483baf1d0d50991715d999152a9ba` |
| `completion/keys.ts` | copy | `5844a5c177682bacb0966aa17064e7211739d3ff7ba0e6ef1207afde1021b4ff` | `5844a5c177682bacb0966aa17064e7211739d3ff7ba0e6ef1207afde1021b4ff` |
| `completion/tokenize.ts` | copy | `7aecb1d4d90234e56f830cb669288fb2495fee5d26ffb4f6aa56d0d5b59731db` | `7aecb1d4d90234e56f830cb669288fb2495fee5d26ffb4f6aa56d0d5b59731db` |
| `config.ts` | stub | `-` | `782044001ffb548804beac17fbae8f01eafa4c800181b555729418a27cb7f41e` |
| `default_settings.ts` | stub | `-` | `d52fae25d23c768b51e4d1d7409400b6dfa88a9886c6d11b8ec78f8848ea5f21` |
| `find_match.ts` | edited | `5498b1552b757414166e60ddf4144121922e73f0ae8df55f74e41899fb85c09e` | `f320289d274b638326562913c43ad2c9a83087df77de5952b4ab486fd2c8e31a` |
| `history_cursor.ts` | copy | `281922828ff8ce21aa527ce550f439f990102ba9ff3b4667ab6c2aff481d3f84` | `281922828ff8ce21aa527ce550f439f990102ba9ff3b4667ab6c2aff481d3f84` |
| `invocation.ts` | copy | `c7417bf1998040a648634014061d2be531670f09aafb1836c3549aca94fca0da` | `c7417bf1998040a648634014061d2be531670f09aafb1836c3549aca94fca0da` |
| `keymap.ts` | copy | `84966104f1bbfcc0a22d30325eb8f4b9f541835cb3455170ed21803405b7fa71` | `84966104f1bbfcc0a22d30325eb8f4b9f541835cb3455170ed21803405b7fa71` |
| `keys/compiler.ts` | copy | `352e6694bb7e18438d0118c3b7adbe24e0ab9bd332a0b5c0503ba1cec78f3fd5` | `352e6694bb7e18438d0118c3b7adbe24e0ab9bd332a0b5c0503ba1cec78f3fd5` |
| `keys/matcher.ts` | copy | `acd875f7eea7ccade7ec3ea1a2b7addc6dde1a63d0e4386bfdbecfe56185a400` | `acd875f7eea7ccade7ec3ea1a2b7addc6dde1a63d0e4386bfdbecfe56185a400` |
| `keys/notation.ts` | copy | `09556b643ff85cd62cf5839084b6e3117c699084ca6bee0efe70084a030dac4d` | `09556b643ff85cd62cf5839084b6e3117c699084ca6bee0efe70084a030dac4d` |
| `keys/token.ts` | copy | `51e51b0a508e26fa80d3ec3d44eb34ff87c756f1032c6d981546c18bb48f34c3` | `51e51b0a508e26fa80d3ec3d44eb34ff87c756f1032c6d981546c18bb48f34c3` |
| `match_pattern.ts` | stub | `-` | `62e020d8ea6dfd92b2bb992163c361dfcfbbf5ea4b808f5ff1c2fb831066f3be` |
| `messages/content.ts` | stub | `-` | `240adea837d6a8c6f4d6fdb1e366bd813044856263d9ed37ba63f61618ce9350` |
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
| `settings_schema.ts` | stub | `-` | `376fcfdfe3c389f1451d5b291db23effc5ef77d6445ddae3627a4ee92d2a93aa` |
| `settings_table.ts` | stub | `-` | `bae884acd649e00d5c46f549870c1130c314f94aa7fa1374c4d1c1fb3e640860` |
| `table_constants.ts` | stub | `-` | `8e953d6ed720a6477e3c3ff9b76fe8627b177dad5c978ac7336046d2c197ffc2` |
| `theme/contrast.ts` | copy | `1456a9a3746efac46dc9f19e47c13c06896b4d52cc1349fbd0aab679e99838ce` | `1456a9a3746efac46dc9f19e47c13c06896b4d52cc1349fbd0aab679e99838ce` |
| `theme/derive.ts` | copy | `ed0d14d078f15ecd87fe5fe4a7a86cbade00cc263c65a139cad5163e05df03fe` | `ed0d14d078f15ecd87fe5fe4a7a86cbade00cc263c65a139cad5163e05df03fe` |
| `theme/load.ts` | copy | `fc94badbe88466e0ecdf33cbd70d56d726cacf490ff245f49e8401f6e1e5a757` | `fc94badbe88466e0ecdf33cbd70d56d726cacf490ff245f49e8401f6e1e5a757` |
| `theme_names.ts` | copy | `6ba4364ee4593f357c9b735e05add0d4844b45610dbfdb4d741e79d232d42a0e` | `6ba4364ee4593f357c9b735e05add0d4844b45610dbfdb4d741e79d232d42a0e` |
| `theme/older_tables.ts` | copy | `b6f857f2aa3d096cfed09f859a31d0377fe70230fa40926c6f0ec7105a4f8a11` | `b6f857f2aa3d096cfed09f859a31d0377fe70230fa40926c6f0ec7105a4f8a11` |
| `theme/roles.ts` | copy | `c682daf9a6f282723394f83c39d3b2a9611813a191eb234bd167700c53f67211` | `c682daf9a6f282723394f83c39d3b2a9611813a191eb234bd167700c53f67211` |
| `themes.ts` | copy | `7cecc9b9afb596e23790ec924d278883d5504e203b887e645eaf889a3608eaf2` | `7cecc9b9afb596e23790ec924d278883d5504e203b887e645eaf889a3608eaf2` |
| `theme/theme_file.ts` | copy | `260f325a675df05e4f513056f4dc495e8fb4c901aba0b7e1c92b19927a69ab94` | `260f325a675df05e4f513056f4dc495e8fb4c901aba0b7e1c92b19927a69ab94` |
| `theme/tokens.ts` | copy | `96d1fa86ac7fac8a4a60ccc0c34a8af8de0afaf927a4067783c043d0bd365c30` | `96d1fa86ac7fac8a4a60ccc0c34a8af8de0afaf927a4067783c043d0bd365c30` |
| `ui_styles/neovim/cmdline.css` | copy | `1c15b627c00a16f22900765d7d484014e16d782b29ec99d91a08bb49d1bbd689` | `1c15b627c00a16f22900765d7d484014e16d782b29ec99d91a08bb49d1bbd689` |
| `ui_styles/neovim/panels.css` | copy | `043041f3f301d94f738342509f53c9adb93b53f8b91cdba8caa8f7bfdfd76024` | `043041f3f301d94f738342509f53c9adb93b53f8b91cdba8caa8f7bfdfd76024` |
| `ui_styles/reticle/cmdline.css` | copy | `f4946807966bda7bc101eee52af49ceb622b8277a870356aea4896addd6a237e` | `f4946807966bda7bc101eee52af49ceb622b8277a870356aea4896addd6a237e` |
| `ui_styles/reticle/fonts/Jura-Variable.woff2` | copy | `87afe372d7eccf83ad87a9b37f972196371d22f5a9cbec463ee9319bdc51bb01` | `87afe372d7eccf83ad87a9b37f972196371d22f5a9cbec463ee9319bdc51bb01` |
| `ui_styles/reticle/fonts/OFL-Jura.txt` | copy | `54d85ef76f1fcf89671e196a9bca6b02683c68277caa89d89ff1b63a5fe9c421` | `54d85ef76f1fcf89671e196a9bca6b02683c68277caa89d89ff1b63a5fe9c421` |
| `ui_styles/reticle/fonts/OFL-ShareTechMono.txt` | copy | `9d96f445b6e9c701428811d0177f894874f8d6f07ecc30d568c506542368f3ff` | `9d96f445b6e9c701428811d0177f894874f8d6f07ecc30d568c506542368f3ff` |
| `ui_styles/reticle/fonts/ShareTechMono-Regular.ttf` | copy | `9ceab1f87414829af259c0f537573ae03ef7dd3147c0b27a36a1a0beb6732677` | `9ceab1f87414829af259c0f537573ae03ef7dd3147c0b27a36a1a0beb6732677` |
| `ui_styles/reticle/panels.css` | copy | `c73fce53c1ea3ab2f04342d64625075ebbda1cf3d80257575ee24342cea06345` | `c73fce53c1ea3ab2f04342d64625075ebbda1cf3d80257575ee24342cea06345` |
| `ui_styles/terminal/cmdline.css` | copy | `5597a2b0c4be8455453e99e9dc2764bddf2fec332aafe228668431c73ea286ac` | `5597a2b0c4be8455453e99e9dc2764bddf2fec332aafe228668431c73ea286ac` |
| `ui_styles/terminal/pages.css` | copy | `874cfd5316d1d9420bd7c853bb76ec504f48c084e4615f68f7aa7b5247460fa0` | `874cfd5316d1d9420bd7c853bb76ec504f48c084e4615f68f7aa7b5247460fa0` |
| `ui_styles/terminal/panels.css` | copy | `b5c606aa696729a278606440cdc3d5aaab88d55cbe73e85f926a406d59f8c946` | `b5c606aa696729a278606440cdc3d5aaab88d55cbe73e85f926a406d59f8c946` |
| `whichkey_layout.ts` | copy | `e5e187e5fdacedda2cd1f281af2b88e2dbd44d249fb3aa9c6bbf07afd7b8b3fe` | `e5e187e5fdacedda2cd1f281af2b88e2dbd44d249fb3aa9c6bbf07afd7b8b3fe` |
| `whichkey_style.ts` | copy | `a5d5ea1d1153cc3be3eaa0b20f36094bd8d1e188bc246bbdb42b1629c21f84cb` | `a5d5ea1d1153cc3be3eaa0b20f36094bd8d1e188bc246bbdb42b1629c21f84cb` |
<!-- hash table end -->
