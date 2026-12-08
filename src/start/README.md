# Start page

An extension page that Thunderbird shows as the start page of the message pane, at `START_PAGE_PATH` (`src/shared/protocol.ts`). It carries the look and widgets of the DesertFox New Tab page. The clocks and cards come from `vendor/desertfox/newtab/`, and the `.desertfox-newtab` rules of each look's `pages.css` style them. The `start_page` setting makes it Thunderbird's start page, and the `newtab_*` settings choose what it shows.

## Files

- `start.html`: the page and its layout rules (the DesertFox ones, without the weather, IP info and footer). It links `page_base.css`, which the build copies beside it with the DSEG7 font and its license. It loads `../content/key_matcher.js` and `../content/page_keys.js` before `main.ts`, as the help page does, so DesertBird keys work on the page.
- `main.ts`: the page script. It reads the settings, draws the page, redraws on a settings change (one draw at a time) and wires the card clicks to `messenger`. It follows the `theme` and `ui_style` settings. It marks the clock, date, headings, hint and cards once after the first draw, with the vendored `page/lock_on.ts`, and each look's `pages.css` plays its own intro on the marks (under 1 s, only without `prefers-reduced-motion`). A look switch replays the intro through the `on_switch` callback of `follow_ui_style_pages`. The redraws that a switch causes join that intro through `remark_after_redraw`, which takes the time the redraw started.
- `render.ts`: draws the clock, the date, the lists and the command hint. A redraw builds the new page off screen and swaps it in.
- `lists.ts`: the row types and the readers. Favorite folders (`folders.query` with `isFavorite`), recent folders (`folders.query` with `recent`: the folders used in the last month, newest first. Thunderbird reads every folder's summary file for that and rejects the whole query when one folder has none. The reader then asks each folder alone through `folders.getFolderInfo`, drops the folders that fail and sorts by last use) and open tabs (`tabs.query`, in tab strip order, without the tab that shows the page. A mail tab is named by its folder). A reader that fails leaves only its list out. The vendored `tile.ts` imports `ListRow` from here.
- `command_key.ts`: reads the key bound to `cmdline.open` for the hint, from the stored user keymap over the defaults.

## Rules

- A folder card keeps the whole folder, because `mailTabs.update` takes a folder. A click shows it in the first mail tab of the window. A tab card switches to the tab and focuses its window.
- The hint is text, not a button, until a background request exists that opens the command line from a page.
- Thunderbird keeps the page up across folder changes, so `main.ts` redraws (after 300 ms, once per burst) on folder, favorite and tab events as well as on a settings change.
- The background gives a key from this page no message ids (`body_requests.ts`), because a message may stay selected behind the page.
