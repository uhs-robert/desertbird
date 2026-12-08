# Options page

The `options_ui` page of the add-on. It opens in a tab, lists the settings, the key bindings and the nine quick reply texts and has the background write each change to `storage.local`. The settings and bindings go through the config store, the quick replies through `quick_reply_store.ts`. The background page applies the change through `storage.onChanged`.

## Files

- `options.html`, `options.css`: the page. It is built on DesertFox's page classes (`desertfox-help`, `desertfox-help-page`, `desertfox-settings-row`, `desertfox-settings-input`, `desertfox-help-params`, `desertfox-card`), so the look comes from the sheets: `page_base.css` and `page_layout.css` (copied into the page's folder by the build), then the `pages.css` of the `ui_style` look, which `follow_ui_style_pages` links live from `../overlay/ui_style/<look>/pages.css`. Its colors are the theme tokens (`--desertfox-*`) that `follow_theme` (`src/shared/follow_theme.ts`) sets from the stored theme, so it follows the `theme` setting and Thunderbird's color scheme. `options.css` holds only the few rules that are the page's own (the binding table columns, the status line). Keep element rules and palettes out of it: they would fight the look sheets. The `theme` setting shows as a choice list built from `SETTING_KINDS`. The script and the sheets are external because extension pages allow no inline script or style.
- `options.ts`: builds the form (each setting is a `div` row: a `label for` head, the name in `code`, the summary, a `More` fold with the long text, the field and the message under it), the Menu keys table (apart from the key bindings, saved in the `menu` section of the user keymap) and the bindings table with DOM calls. It saves each change at once and follows `storage.onChanged`. It reads the DOM and nothing else.
- `model.ts`: the logic without the DOM. `field_rows()` gives the name, label, summary and long text of each setting row. `create_settings_session` holds the settings form, shaped like DesertFox's `settings_model.ts`: a draft per field, its check, a commit that has one setting written, and a refresh that skips the fields the person is working on. `check_bindings` checks each binding row on its own and builds the user keymap from the valid rows. The tests drive this file and the page itself (`test/options_page.test.ts`).
  `parse_setting_text` and `setting_to_text` live in `src/background/config/settings.ts`, shared with `:set`, and `model.ts` re-exports them.

## Saving

The page has no Save button. A select saves on change. A text field checks on each key and saves when it is left or Enter is pressed. A bad value shows under its field with `aria-invalid`, stays in the box and is not written, so the stored value stays in force. The status line at the bottom says what was saved or why a write failed.

The page reads `storage.local` and never writes it. It sends each change to the background (`src/background/options_requests.ts`), which writes a setting through `edit_overrides`, the one queue of `:set`. That queue reads the stored overrides afresh and orders every writer, so a change made by `:set` while the page is open is never overwritten. A storage change moves the stored value of every row. A row with an unsaved edit (a draft) goes on showing it, and shows the stored value again once the edit is saved or typed back. Focus alone keeps nothing, so a select that keeps the focus after a change still follows a later `:toggle`.

## Native host settings

Setting `external_editor` or `bridge` to true needs `nativeMessaging`, and setting `bridge_share_contacts` to true needs `addressBooks`. The change handler of that select calls `permissions.request` before any other await, because the request needs the user gesture of the change. A denial writes nothing, puts the select back to the stored value and says why under the row.

## Quick replies

The Quick replies section has one textarea per slot. A slot saves when its field is left. Enter stays a newline. The background writes it with `write_slot`, which reads the stored texts, changes that one slot and writes them back in one step of its queue, so two quick edits never lose each other. The texts are free text and keep their line breaks. The command `msg.reply_with` (keys `g r 1` to `g r 9`) reads them. A newer-version lock on the config store does not disable this section, because it has its own record.

## Editing

Defaults appear as rows with an Unbind box. A binding the user adds with the keys of a default replaces it. Args are a JSON object, or empty. A row saves when it is left and passes the check. A row that fails it, a row the compiler skips included, shows its message in the row and stays out of the stored keymap, and the other rows still save. Add makes an empty row that is saved once it is filled. Remove and Unbind save at once. The tables redraw only on Add, Remove and a change from outside while no row is being edited, so the focus survives a save.

The build bundles `options.ts` to `options/options.js` in the add-on. It stays out of the Experiment bundle.
