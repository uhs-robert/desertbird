# Start page

An extension page that Thunderbird shows as the start page of the message pane, at `START_PAGE_PATH` (`src/shared/protocol.ts`). It carries the look and widgets of the DesertFox New Tab page. The clocks and cards come from `vendor/desertfox/newtab/`, and the `.desertfox-newtab` rules of each look's `pages.css` style them. The `start_page` setting makes it Thunderbird's start page, and the `newtab_*` settings choose what it shows.

## Files

- `start.html`: the page. It links `page_base.css`, which the build copies beside it with the DSEG7 font and its license.
- `main.ts`: the page script. It follows the `theme` and `ui_style` settings.
- `lists.ts`: the rows of the lists under the clock. The vendored `tile.ts` imports its `ListRow` type.
