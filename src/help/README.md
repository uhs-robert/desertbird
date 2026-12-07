# Help page

An extension page that lists every command with the keys bound to it and its usage on the command line. `help.open` (`:help`, `g?` and `,h`) opens it in a tab and shows the tab again when it is already open. `<A-?>` and `,?` run `help.whichkey`, which shows the root keys in the hud panel instead. A message document cannot close that panel, so there both keys open this page.

| File | Role |
| --- | --- |
| `help.html` | The page, on DesertFox's page classes. It links `page_base.css` and `page_layout.css` (copied by the build) and takes the `pages.css` of the `ui_style` look live, with the theme tokens of the `theme` setting. It has no sidebar, since it is one short page. No sheet of its own: the look sheets draw it |
| `help.ts` | Reads the live keymap through the config store, draws one card per command, grouped (`desertfox-help-command`, keys as `desertfox-keycap`, usage as `desertfox-help-usage`), and redraws when a binding is saved |
| `model.ts` | The rows without the DOM: commands grouped by the part of the id before the dot, each with its keys, args, intent and usage line |

## Rules

- The page is generated at run time from the command registry and the effective keymap (defaults plus the user's bindings). A build-time file would show only the default keys, would need a generator and a drift test, and the options page already bundles the registry the same way. A new command or a changed binding shows with no help text to write.
- A command that runs in the mail window has no command line form, so the usage column says `keys only` for it.
