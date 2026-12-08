# Options page

The `options_ui` page of the add-on. It opens in a tab, lists the settings, the key bindings and the nine quick reply texts and writes them to `storage.local`. The settings and bindings go through the config store, the quick replies through `quick_reply_store.ts`. The background page applies the change through `storage.onChanged`.

## Files

- `options.html`, `options.css`: the page. It is built on DesertFox's page classes (`desertfox-help`, `desertfox-help-page`, `desertfox-settings-row`, `desertfox-settings-input`, `desertfox-help-params`, `desertfox-card`), so the look comes from the sheets: `page_base.css` and `page_layout.css` (copied into the page's folder by the build), then the `pages.css` of the `ui_style` look, which `follow_ui_style_pages` links live from `../overlay/ui_style/<look>/pages.css`. Its colors are the theme tokens (`--desertfox-*`) that `follow_theme` (`src/shared/follow_theme.ts`) sets from the stored theme, so it follows the `theme` setting and Thunderbird's color scheme. `options.css` holds only the few rules that are the page's own (the binding table columns, the status line). Keep element rules and palettes out of it: they would fight the look sheets. The `theme` setting shows as a choice list built from `SETTING_KINDS`. The script and the sheets are external because extension pages allow no inline script or style.
- `options.ts`: builds the form (each setting is a `div` row: a `label for` head, the name in `code`, the summary and a `More` fold with the long text), the Menu keys table (apart from the key bindings, saved in the `menu` section of the user keymap) and the bindings table with DOM calls and saves. It reads the DOM and nothing else.
- `model.ts`: the logic without the DOM: `field_rows()` (the name, label, summary and long text of each setting row), form text to setting values, binding rows to a user keymap, and the compiler check. A binding the compiler skips blocks the save, so a typo never reaches storage. The tests drive this file.
  `parse_setting_text` and `setting_to_text` live in `src/background/config/settings.ts`, shared with `:set`, and `model.ts` re-exports them.

## Native host settings

A save that sets `external_editor` or `bridge` to true needs `nativeMessaging`, and one that sets `bridge_share_contacts` to true needs `addressBooks`. It first calls `permissions.request` once for what the save needs, before any other await, because the request needs the user gesture of the Save click. A denial stops the save and says so in the status line. Nothing else is written then.

## Quick replies

The Quick replies section has one textarea per slot and its own Save button, so a bad key binding never blocks it. The texts are free text and keep their line breaks. The command `msg.reply_with` (keys `g r 1` to `g r 9`) reads them. A newer-version lock on the config store does not disable this section, because it has its own record.

## Editing

Defaults appear as rows with an Unbind box. A binding the user adds with the keys of a default replaces it. Args are a JSON object, or empty.

The build bundles `options.ts` to `options/options.js` in the add-on. It stays out of the Experiment bundle.
