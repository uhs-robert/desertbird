// The looks of the overlay pages, the one list the `ui_style` setting, the build copy and the page loaders share. A test ties it to the folders under `vendor/desertfox/ui_styles/`.

export const UI_STYLE_NAMES = ["reticle", "neovim", "terminal", "modern"] as const;
export type UiStyleName = (typeof UI_STYLE_NAMES)[number];

export const DEFAULT_UI_STYLE: UiStyleName = "reticle";

/** The folder of a page's look. A name that is not on the list reads as the default, so a stored record can never send a page to a file that is not packaged. */
export const ui_style_folder = (name: unknown): UiStyleName => UI_STYLE_NAMES.find((known) => known === name) ?? DEFAULT_UI_STYLE;
