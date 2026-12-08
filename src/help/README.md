# Help site

An extension page with a sidebar and one page at a time. The Commands page lists every command with the keys bound to it and its usage on the command line. `help.open` (`:help`, `g?` and `,h`) opens the site at `home.html#/commands` in a tab. A help tab that is already open is shown again and pointed at that route. `<A-?>` and `,?` run `help.whichkey`, which shows the root keys in the hud panel instead. A message document cannot close that panel, so there both keys open this page.

| File | Role |
| --- | --- |
| `home.html` | The help site, a sidebar and one page at a time by hash route (`#/`, `#/commands`, `#/settings`, `#/quick-start`). It links `page_base.css` and `page_layout.css` (copied by the build) and takes the `pages.css` of the `ui_style` look live, with the theme tokens of the `theme` setting. Settings and Quick Start show a placeholder until their pieces land |
| `main.ts` | Entry of `home.html`: follows the theme and the look, reads the command rows through the config store, draws the route from `location.hash` and again on `hashchange`, redraws the Commands page when a binding is saved, and lands on a `#section=` heading or a `#command=` card |
| `commands_view.ts` | The Commands page: a heading per group (also the sidebar sections) and one card per command (`desertfox-help-command`, keys as `desertfox-keycap`, usage as `desertfox-help-usage`) |
| `help_route.ts` | The four pages and `parse_route`, shaped like DesertFox's `help_route.ts` |
| `sections.ts` | The sections a page lists in the sidebar (`SectionSource`), their slugs, heading ids and `#section=` hashes |
| `sidebar.ts` | The sidebar (page links, section lists, the "you are here" mark) and the narrow-window drawer. Copied from DesertFox without the support card and the settings filter |
| `render.ts` | Draws the topbar, the sidebar and the page body of a route, given the command rows for Commands |
| `home_view.ts` | The Home page |
| `icons.ts` | The chevron and menu icons, built with DOM calls |
| `model.ts` | The rows without the DOM: commands grouped by the part of the id before the dot, each with its keys, args, intent and usage line |

## Rules

- The page is generated at run time from the command registry and the effective keymap (defaults plus the user's bindings). A build-time file would show only the default keys, would need a generator and a drift test, and the options page already bundles the registry the same way. A new command or a changed binding shows with no help text to write.
- A command that runs in the mail window has no command line form, so the usage column says `keys only` for it.
