// The look of the mode label and the hint labels for each ui style, hand-copied from the `.desertfox-mode` and `.desertfox-hint` rules of `vendor/desertfox/ui_styles/<look>/panels.css` (`test/label_looks.test.ts` fails when the vendored sheet moves). The labels draw inline, so every value is a literal. The bundles that draw them hold none of this: the background builds the declarations and sends the strings.
// Colors stay theme tokens and are not here. Only Reticle ships a font (Share Tech Mono); the other looks name system stacks.

import type { UiStyleName } from "../../shared/ui_style_names.ts";

export interface LabelLook {
    /** The font stack of the mode badge and of classic text. */
    mode_family: string;
    /** The weight word in front of the badge size, empty for the normal weight. */
    mode_weight: string;
    /** The rest of the badge rule besides its colors and font. */
    mode_declarations: readonly string[];
    /** Whether the badge text sits in square brackets (a `::before` and `::after` in the sheet). */
    brackets: boolean;
    hint_family: string;
    hint_weight: string;
    /** The rest of the hint rule besides its colors and font. `{fill}` and `{text}` stand for the label colors. */
    hint_declarations: readonly string[];
}

const RETICLE_MONO = '"Share Tech Mono", ui-monospace, "DejaVu Sans Mono", Consolas, "Liberation Mono", monospace';
const TERMINAL_MONO = 'ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, "Liberation Mono", monospace';
const MODERN_SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';

export const LABEL_LOOKS: Record<UiStyleName, LabelLook> = {
    reticle: {
        mode_family: RETICLE_MONO,
        mode_weight: "",
        mode_declarations: ["text-transform: uppercase", "letter-spacing: .08em"],
        brackets: false,
        hint_family: RETICLE_MONO,
        hint_weight: "bold",
        hint_declarations: ["text-transform: uppercase", "border: 1px solid {fill}", "box-shadow: 0 1px 3px color-mix(in srgb, {text} 55%, transparent)"],
    },
    neovim: {
        mode_family: "system-ui, sans-serif",
        mode_weight: "",
        mode_declarations: ["border-radius: 6px"],
        brackets: false,
        hint_family: "ui-monospace, monospace",
        hint_weight: "bold",
        hint_declarations: ["border-radius: 3px", "text-transform: uppercase", "border: 1px solid {fill}", "box-shadow: 0 1px 3px #0008"],
    },
    terminal: {
        mode_family: TERMINAL_MONO,
        mode_weight: "",
        mode_declarations: ["text-transform: uppercase"],
        brackets: true,
        hint_family: TERMINAL_MONO,
        hint_weight: "bold",
        hint_declarations: ["text-transform: uppercase", "border: 1px solid {fill}"],
    },
    modern: {
        mode_family: MODERN_SANS,
        mode_weight: "600",
        mode_declarations: ["border-radius: 999px", "box-shadow: 0 4px 12px rgb(0 0 0 / .28)"],
        brackets: false,
        hint_family: MODERN_SANS,
        hint_weight: "700",
        hint_declarations: ["text-transform: uppercase", "border: 1px solid color-mix(in srgb, {text} 30%, {fill})", "border-radius: 999px", "box-shadow: 0 2px 6px rgb(0 0 0 / .3)"],
    },
};

export const BADGE_SIZE = "14px";
export const HINT_SIZE = "12px/1";

const MARGIN = "margin-inline: 6px;";
const as_important = (declarations: readonly string[]): string => declarations.map((declaration) => `${declaration} !important;`).join(" ");

/** The declarations of a hint label besides its two colors, for the given colors. Each is `!important`, because a message shares its document with the label. */
export function hint_shape(style: UiStyleName, fill: string, text: string): string {
    const look = LABEL_LOOKS[style];
    const font = `font: ${look.hint_weight} ${HINT_SIZE} ${look.hint_family}`;
    return as_important([font, ...look.hint_declarations.map((declaration) => declaration.replaceAll("{fill}", fill).replaceAll("{text}", text))]);
}

/** What the mode label needs of the look: the badge font and shape, the classic font, and the brackets. Classic text takes the look's font and no shape, as the owner chose. */
export function mode_look(style: UiStyleName): { badge: string; classic: string; bracketed: boolean } {
    const look = LABEL_LOOKS[style];
    const font = `font: ${look.mode_weight ? `${look.mode_weight} ` : ""}${BADGE_SIZE} ${look.mode_family};`;
    return { badge: `${font} ${look.mode_declarations.join("; ")}; padding: 0 8px; ${MARGIN}`, classic: `font-weight: bold; font-family: ${look.mode_family}; ${MARGIN}`, bracketed: look.brackets };
}
