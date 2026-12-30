# Shared

Code that the background page, the chrome runtimes, the own page script and the overlay all use. `protocol.ts` holds the message and Experiment call shapes.

## Files

- `swallow.ts`: one helper per reason a rejected promise is dropped (`ignore_refusal`, `best_effort`, `keep_chain`, `refused_as`, `warn_and_go`). The lint rule `no-restricted-syntax` in `eslint.config.mjs` bans a silent `.catch` or `.then` handler written inline, so use a helper and the name says why. The helpers are plain functions, because the own page script bundle has a size guard. A handler passed as an identifier is not checked.
- `follow_theme.ts`: keeps the theme tokens of an extension page current from `storage.local` and returns the sheet that holds them. A change that arrives before the first read returns wins over that read. The page stays transparent until every first read has returned (the theme, and the look sheet for pages that follow one) or one second passes.
- `follow_ui_style.ts`: links one sheet of the look the `ui_style` setting names (`ui_style/<name>/<file>`) before the theme sheet and swaps it when the published theme changes: the new sheet loads before the old one leaves, and a failed load keeps the old look. `live` false links once, for the command line. `prefix` is the path to the `overlay` folder, empty for the overlay pages.
- `follow_ui_style_pages.ts`: `follow_ui_style_pages(theme_sheet)`, the live `pages.css` link for the help site in `help/` (`../overlay/ui_style/<name>/pages.css`). Call it after `follow_theme`. A later own page reuses it, and must link `page_base.css` and `page_layout.css` too (the build copies both into `help/`; a new page folder needs a line in `tools/build.mjs`). Do not import it into `content/page_keys.js`: that bundle has no room.
- `page_layout.css`: the layout DesertFox keeps in the inline style of its `help/home.html` (page column, headings, command cards, params table, settings rows, form controls, and the help site's sidebar, topbar and drawer). The look sheets set only colors, borders and fonts, so the own pages link this beside `page_base.css`.
- `ui_style_names.ts`: the looks (`reticle`, `neovim`, `terminal`, `modern`), the default, and the folder lookup that maps an unknown name to the default.
- `ui_style_fonts.ts`: the font files each look has the hud load, under private family names.
- `hint_labels.ts`: the hint alphabet and the generator of equal-length labels, so no label starts another.
- `find.ts`: the finder of a message body or an own page (`window.find`, and `n` and `N` with a wrap done by the script). It reads no global. The own page script and the `pages` bundle share it, one finder per window in `pages.js`.
- `hint_hold.ts`: the rule of the hold after a hint typo: what counts as a plain key, and the key sequences of a compiled tree that start a pick. The pick, the page keys of `pages.js` and the background share it.
- `label_font.ts`: registers Share Tech Mono (the Reticle font, shipped under `overlay/ui_style/reticle/fonts/`) in the document of a label, once per document, through `label_font_loader`. The mode label, the compose label and the hint labels of chrome documents use it. A web page or a message body cannot load the file, so labels there use the system monospace face.
- `hint_view.ts`: the document shapes the hint modes need, and the check that finds where a target is on screen. The own page script and the `hints` Experiment share it.
- `keymap_tree.ts`: turns the compiled keymap tree into a matcher for the chrome runtimes and the own page script, and makes Backspace undo the last typed key. It keeps the group hold of the matcher only in a group the background flagged `hold` (`HOLD_GROUPS`), ignores the auto-repeat of the Space that opened or ended a hold, and `report_of` gives the keys and the held flag a runtime reports to the hud.
- `key_matcher.ts`: the entry of the shared key module `experiment/key_matcher.sys.mjs`, the one matcher copy that `keys.js` and `pages.js` load, and of `content/key_matcher.js`, the copy that `page_keys.js` reads. It re-exports the names of `keymap_tree.ts` and the key token reader that the two runtimes call.
- `theme_choice.ts`: the theme names the `theme` setting accepts (the Oasis themes) and the default.
- `theme_css.ts`: the stored theme shape, its `storage.local` key and the CSS that puts the tokens on a page.
