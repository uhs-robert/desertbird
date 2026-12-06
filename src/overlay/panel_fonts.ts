// Adds the faces of a look to the hud page's font set from the files the build copied beside it. The faces have private family names that only the look's `panels.css` uses.

import { UI_STYLE_FONTS } from "../shared/ui_style_fonts.ts";
import type { PanelFont } from "../shared/ui_style_fonts.ts";
import type { UiStyleName } from "../shared/ui_style_names.ts";

/** The loads under way, by family, so a style change during a load does not fetch a face twice. */
const loading = new Map<string, Promise<void>>();

/** The DOM lib types the font set without its set methods. */
const font_set = () => document.fonts as unknown as Set<FontFace>;
const in_font_set = (family: string) => [...font_set()].some((face) => face.family === family);

/** A face that fails to load is logged and dropped: the panel draws with the next family of its stack, and the next call tries again. Never rejects. */
async function add_face({ family, file, weight }: PanelFont): Promise<void> {
    try {
        const face = new FontFace(family, `url("${file}")`, { weight });
        await face.load();
        font_set().add(face);
    } catch (error) {
        console.warn(`desertbird: panel font ${family}`, error);
    }
}

/** Resolves when every face of the look is in the font set or has failed. The page draws without waiting for it. */
export async function load_style_fonts(style: UiStyleName): Promise<void> {
    await Promise.all(
        UI_STYLE_FONTS[style].map(async (font) => {
            if (in_font_set(font.family)) return;
            const read = loading.get(font.family) ?? add_face(font).finally(() => loading.delete(font.family));
            loading.set(font.family, read);
            await read;
        }),
    );
}
