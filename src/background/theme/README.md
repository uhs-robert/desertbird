# Theme

The `theme` setting picks one of the 16 Oasis themes (default `oasis_moonlight`). The theme tables are the vendored `themes.ts` (about 47 KB), so only the background imports them. Everything else gets resolved colors.

- `palette.ts`: `resolve_theme(name)` gives the dark and light role colors (light intensity 3, the vendored default; no setting for it). An unknown name gives the default theme. `mode_label_colors(theme)` gives the mode label colors for both schemes: the `mode_normal`, `mode_visual` and `mode_insert` roles and the `warn` role for resize (the `mode_caret` role misses 4.5 to 1 on the light status bar in some themes), and the badge text, which is whichever of `bg_core` and `fg_core` reads better on them. `test/theme.test.ts` checks every theme: each mode color reads at 4.5 to 1 on the status bar of the default Thunderbird dark and light themes, and the badge text reads at 4.5 to 1 on each mode color.
- `label_looks.ts`: the per-look table of the mode label and hint label shapes (font, case, letter spacing, corners, border, shadow, the terminal brackets), hand-copied from the `.desertfox-mode` and `.desertfox-hint` rules of the vendored `ui_styles/<look>/panels.css`. `test/label_looks.test.ts` fails when the sheet and the table differ. The labels draw inline with literal values, so the background turns the table into declaration strings (`hint_shape`, `mode_look`) and the bundles hold no table. The badge takes the whole look and classic text takes the font only. Only Reticle ships a font, Share Tech Mono, which `src/shared/label_font.ts` registers in each document that draws a label.
- `hint_label_colors(theme, ui_style)` gives the hint label box (the `primary` role), letters (`bg_core`) and the look's `shape` for both schemes. `themed_hints.ts` fills them into each `hints.pick` call from the current `theme` setting, with the key sequences bound to a pick. `hint_label_style` turns them, with the look, into the literal declarations that `publish.ts` stores under `desertbird_hint_style` for the own page script.
- `publish.ts`: writes the resolved theme to `desertbird_theme` in `storage.local`, only when it differs from what is stored. `main.ts` calls it at start and on a settings change.

## Who reads it

- The hud, the command line and the Settings page call `follow_theme` (`src/shared/follow_theme.ts`), which turns the stored theme into `--desertfox-*` tokens (`src/shared/theme_css.ts`) and follows `storage.onChanged`. The dark set is the base block and the light set sits under `prefers-color-scheme: light`.
- The stored theme also carries the `ui_style` name (`reticle`, `neovim`, `terminal` or `modern`, default `reticle`). The command line and the hud link `ui_style/<name>/` sheets from it (`src/shared/follow_ui_style.ts`). A change of the setting rewrites the record, and the hud swaps its sheet at once while an open command line keeps its look until the next open. An existing install switches to `reticle` with no migration.
- The hint labels of the mail window get `hint_label_colors` through `hints.pick` and the Experiment picks the scheme, as for the mode label. The hint labels of a message read `desertbird_hint_style`, which `publish.ts` writes with the theme.
- The mode label gets `mode_label_colors` through `overlay.setModeLabel` and the Experiment picks the scheme.

## Which scheme

Measured in Thunderbird 153 (headless, with Thunderbird's own theme set against the OS scheme): `prefers-color-scheme` in the main window, in the extension pages mounted in it (hud, command line) and in the Settings tab follows Thunderbird's theme. The background page follows the OS. So the pages and the label pick the scheme themselves and the background never does.

The status bar is the main window's `#status-bar`: `rgb(39, 39, 42)` under the default dark theme and `rgb(250, 250, 250)` under the default light theme. A custom Thunderbird theme can change it, and the badge style stays readable on any bar.
