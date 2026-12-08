// What the background resolves from the `theme` setting: the role colors the pages read, and the mode label colors the Experiment draws.

import { DEFAULT_LIGHT_INTENSITY } from "../../../vendor/desertfox/config.ts";
import { oasis_theme } from "../../../vendor/desertfox/theme/load.ts";
import type { RoleColors } from "../../../vendor/desertfox/theme/roles.ts";
import { luminance } from "../../../vendor/desertfox/theme/contrast.ts";
import type { HintLabelColors, HintLabelScheme, ModeLabelColors, ModeLabelScheme } from "../../shared/protocol.ts";
import { DEFAULT_THEME } from "../../shared/theme_choice.ts";
import type { StoredTheme } from "../../shared/theme_css.ts";
import type { UiStyleName } from "../../shared/ui_style_names.ts";
import { hint_shape } from "./label_looks.ts";

/** The theme of a name. A name the table does not know, such as one from a hand-edited setting, gives the default. */
export function resolve_theme(name: string): StoredTheme {
    // `oasis_theme` and not `load_theme`: only the latter reaches the contributed themes table, which no setting value can pick.
    const theme = oasis_theme(name) ?? oasis_theme(DEFAULT_THEME)!;
    return { dark: theme.dark, light: theme.light[DEFAULT_LIGHT_INTENSITY] };
}

export function contrast_ratio(first: string, second: string): number {
    const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
    return (lighter! + 0.05) / (darker! + 0.05);
}

// The resize color is the theme warn role: the caret role misses 4.5 to 1 on the light status bar for some themes (`test/theme.test.ts`).
// The text on a badge is whichever of the theme's own background and text color reads better on the mode colors.
function scheme_of(colors: RoleColors): ModeLabelScheme {
    const modes = [colors.mode_normal, colors.mode_visual, colors.mode_insert, colors.warn];
    const worst_on = (text: string) => Math.min(...modes.map((mode) => contrast_ratio(text, mode)));
    return {
        normal: colors.mode_normal,
        visual: colors.mode_visual,
        insert: colors.mode_insert,
        resize: colors.warn,
        on_badge: worst_on(colors.bg_core) >= worst_on(colors.fg_core) ? colors.bg_core : colors.fg_core,
    };
}

/** The label sits on Thunderbird's status bar, not on the theme background, so each scheme takes the mode roles of the matching set. `test/theme.test.ts` checks them against the status bar of both Thunderbird schemes. */
export function mode_label_colors(theme: StoredTheme): ModeLabelColors {
    return { dark: scheme_of(theme.dark), light: scheme_of(theme.light) };
}

/** The declarations of a message hint label. `light-dark()` follows the scheme the document shows, so one string serves both. Literal values, because a custom property would pass through `all: initial` and a mail could set it. The shape of the look is built from the same pairs. */
export function hint_label_style(colors: HintLabelColors, ui_style: UiStyleName): string {
    const pair = (role: "fill" | "text") => `light-dark(${colors.light[role]}, ${colors.dark[role]})`;
    return `color-scheme: light dark !important; background: ${pair("fill")} !important; color: ${pair("text")} !important; ${hint_shape(ui_style, pair("fill"), pair("text"))}`;
}

/** The hint label sits on the window it labels, so the box takes the brand color and the letters the theme background of the matching set. The shape comes with each scheme because the border and shadow of a look mix its colors. */
export function hint_label_colors(theme: StoredTheme, ui_style: UiStyleName): HintLabelColors {
    const scheme = (colors: RoleColors): HintLabelScheme => ({ fill: colors.primary, text: colors.bg_core, shape: hint_shape(ui_style, colors.primary, colors.bg_core) });
    return { dark: scheme(theme.dark), light: scheme(theme.light) };
}
