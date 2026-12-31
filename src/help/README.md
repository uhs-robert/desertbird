# Help site

An extension page with a sidebar and one page at a time. It is also the `options_ui` page: the manifest points at `help/home.html#/settings`, and `options.open` (`, s`, `:options`) opens that route in a tab, or points an open help tab at it, as `help.open` does. The Commands page lists every command with the keys bound to it and its usage on the command line. `help.open` (`:help`, `g?` and `,h`) opens the site at `home.html#/commands` in a tab. A help tab that is already open is shown again and pointed at that route. `<A-?>` and `,?` run `help.whichkey`, which shows the root keys in the hud panel instead. A message document cannot close that panel, so there both keys open this page.

| File | Role |
| --- | --- |
| `home.html` | The help site, a sidebar and one page at a time by hash route (`#/`, `#/commands`, `#/settings`, `#/quick-start`). It links `page_base.css` and `page_layout.css` (copied by the build) and takes the `pages.css` of the `ui_style` look live, with the theme tokens of the `theme` setting. |
| `main.ts` | Entry of `home.html`: follows the theme and the look, reads the command rows through the config store, draws the route from `location.hash` and again on `hashchange`, redraws the Commands page when a binding is saved, hands the other storage changes to the Settings view, and lands on a `#section=` heading or a `#command=` card |
| `quick_start.ts`, `quick_start_view.ts` | The Quick Start page. The text is a list of headings and paragraphs, where `{name}` is a key from the `BINDINGS` table of `bound_keys.ts` and `[text]` is a literal. A name with no key reads "(not bound)" |
| `bound_keys.ts` | `BINDINGS` (a short name for a command and its args in the mail tab, a message or a compose window) and `bound_keys`, which reads the key with the fewest presses from the compiled trees the runtime matches against |
| `commands_view.ts` | The Commands page: a heading per group (also the sidebar sections) and one card per command (`desertfox-help-command`, keys as `desertfox-keycap`, usage as `desertfox-help-usage`) |
| `settings_view.ts` | The Settings page: a section per topic group (`GROUPS`: title, intro, then the rows of its settings), each setting a `div` row (a head with a `label for` and the `changed` badge, the name in `code`, the summary, a `More` fold with the long text, the field (a checkbox for true/false) and its message), then the Native host section (the install command with Copy, and a line when the host is outdated) and the key sections. The Bridge group starts with the preset control. It saves each change at once and follows `storage.onChanged` in place. It keeps the settings session across redraws of the page |
| `keys_view.ts` | The Keys, Menu keys and Quick replies sections (text rows, no key capture box). The user rows, the unsaved row messages and the quick reply texts live in its closure, so a redraw of the page keeps them |
| `settings_model.ts` | The logic of the Settings page without the DOM: `GROUPS` and `group_of`, `field_rows()`, the settings session (a draft per field, its check, a commit, a refresh that skips what the person is typing), `check_bindings` and the write queue. `parse_setting_text` and `setting_to_text` live in `src/background/config/settings.ts`, shared with `:set`, and this file re-exports them |
| `page_form.ts` | The element builder, the field problem line and the Enter handler the two views share |
| `help_route.ts` | The four pages and `parse_route`, shaped like DesertFox's `help_route.ts` |
| `sections.ts` | The sections a page lists in the sidebar (`SectionSource`), their slugs, heading ids and `#section=` hashes |
| `sidebar.ts` | The sidebar (page links, section lists, the "you are here" mark) and the narrow-window drawer. Copied from DesertFox without the support card and the settings filter |
| `render.ts` | Draws the topbar, the sidebar and the page body of a route, given the command rows for Commands |
| `home_view.ts` | The Home page |
| `icons.ts` | The chevron and menu icons, built with DOM calls |
| `model.ts` | The rows without the DOM: commands grouped by the part of the id before the dot, each with its keys, args, intent and usage line |

## Rules

- The page is generated at run time from the command registry and the effective keymap (defaults plus the user's bindings). A build-time file would show only the default keys, would need a generator and a drift test, and the Settings page already bundles the registry the same way. A new command or a changed binding shows with no help text to write.
- A command that runs in the mail window has no command line form, so the usage column says `keys only` for it.

## Settings

The sidebar of the Settings page lists the seven topic groups (Appearance, Start page, Command line, Keys and hints, Notices, Compose, Bridge), then Native host, Keys, Menu keys and Quick replies. A setting belongs to the first group whose prefix its name starts with. There is no catch-all group, so a new setting needs a prefix in `GROUPS` or `test/settings_model.test.ts` fails. The page has no Save button, no Reset button and no filter for changed settings. A row whose stored value differs from its default has `data-changed="true"` and shows a green `changed` badge, updated in place.

### Saving

A checkbox and a select save on change. A text field checks on each key and saves when it is left or Enter is pressed. A bad value shows under its field with `aria-invalid`, stays in the box and is not written, so the stored value stays in force. A checkbox whose save failed goes back to the stored value. The status line says what was saved or why a write failed.

The page reads `storage.local` and never writes it. It sends each change to the background (`src/background/options_requests.ts`, which accepts the help site address), which writes a setting through `edit_overrides`, the one queue of `:set`, so a `:set` made while the page is open is never overwritten. A storage change moves the stored value of every row in place. A row with an unsaved edit (a draft) goes on showing it. The page is never drawn again for a save, so the focus and the text being typed survive. `main.ts` skips the config read and the redraw for a storage change that is neither a binding nor the data of the route on screen. A change that arrives while another route shows is applied when the Settings page is drawn again.

### Bridge preset

The Bridge group starts with three buttons, Off, Read mail and Everything. The one the stored bridge settings match is pressed, so it follows a row, a `:set` or a `:bridge`, and Custom shows as plain text when none matches. They are not a select, because a closed select changes on each arrow key. The pressed button can be pressed again, which asks for a permission that is still missing. A pick sends one `options.set_bridge_preset` message, which the background writes in one edit. A pick that turns a permission-gated setting on asks for both permissions in one request before any other await, and a denial writes nothing. A later change of a row the pick writes makes a pick that still waits on its prompt give way, and the other way round.

### Native host settings

Setting `external_editor` or `bridge` to true needs `nativeMessaging`, and `bridge_share_contacts` needs `addressBooks`. The change handler of that checkbox calls `permissions.request` before any other await, because the request needs the user gesture of the change. A denial writes nothing, puts the checkbox back to the stored value and says why under the row.

### Native host section

It always shows the install command of `src/shared/host_version.ts`. The outdated line shows only when a host has replied with an older version or none, `external_editor` or `bridge` is on and `nativeMessaging` is granted. It follows a change of the settings, of the stored version or of the permission while the page is open. With `bridge` on the line asks for a restart, because a connected bridge keeps the old host; otherwise the next Ctrl+E brings the new version.

### Keys and quick replies

Defaults appear as rows with an Unbind box. A binding the user adds with the keys of a default replaces it. Args are a JSON object, or empty. A row saves when it is left and passes the check. A row that fails it shows its message in the row and stays out of the stored keymap, and the other rows still save. Menu keys save in the `menu` section of the user keymap. The tables redraw only on Add, Remove and a change from outside while no row is being edited. Each quick reply slot saves when its field is left, and Enter stays a newline. A newer-version lock on the config store disables the setting fields and the key tables and does not disable the quick replies, which have their own record.
