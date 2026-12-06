// The font files the hud page loads for each look, under private family names. Reticle's `panels.css` names these families first in its stacks and declares no `@font-face`, so a face that fails to load leaves the stack to fall to the installed face and then a system one. A look with no entry draws with system faces.
// Files are relative to the overlay folder, where the build copies them (`tools/build.mjs`). A test ties each file and family to the vendored look.

import type { UiStyleName } from "./ui_style_names.ts";

export type PanelFont = { family: string; file: string; weight: string };

export const UI_STYLE_FONTS: Record<UiStyleName, readonly PanelFont[]> = {
    reticle: [
        { family: "desertfox-reticle-mono", file: "ui_style/reticle/fonts/ShareTechMono-Regular.ttf", weight: "400" },
        { family: "desertfox-reticle-sans", file: "ui_style/reticle/fonts/Jura-Variable.woff2", weight: "300 700" },
    ],
    neovim: [],
    terminal: [],
    modern: [],
};
