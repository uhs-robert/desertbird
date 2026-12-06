// The corner shapes of the which-key panel: each ui style's own shape and the rule that picks one.
// Same shape as `ui_style_placement.ts`: the setting `which_key_border` wins unless it is `style`.

import type { UiStyleName } from "./ui_style_names.ts";

export const WHICH_KEY_SHAPES = ["square", "round", "chamfer"] as const;
export type WhichKeyShape = (typeof WHICH_KEY_SHAPES)[number];

// The values of the `which_key_border` setting: `style` takes the style's shape.
export const WHICH_KEY_BORDER_VALUES = ["style", ...WHICH_KEY_SHAPES] as const;

// Every style declares its shape, so a new style cannot forget it. Modern is `round`: its card frame is the rounded one.
export const STYLE_BORDERS: Record<UiStyleName, WhichKeyShape> = { reticle: "square", neovim: "square", terminal: "square", modern: "round" };

export const is_which_key_shape = (value: unknown): value is WhichKeyShape => WHICH_KEY_SHAPES.includes(value as WhichKeyShape);

// Both come from storage, so an unknown value reads as absent. The style's entry is checked too: a name such as `constructor` reaches the object's prototype.
export function resolve_which_key_border(border: unknown, style_name: unknown): WhichKeyShape {
  if (is_which_key_shape(border)) return border;
  const style_shape = Object.hasOwn(STYLE_BORDERS, style_name as string) ? STYLE_BORDERS[style_name as UiStyleName] : undefined;
  return is_which_key_shape(style_shape) ? style_shape : "square";
}
