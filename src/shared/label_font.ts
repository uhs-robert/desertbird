// Loads Share Tech Mono, the face of the Reticle look, into a document that draws a label. The file is the one the build copies for the hud page. Only Reticle ships a font, so the family name is fixed here and the other looks load nothing.

export const LABEL_FONT_FAMILY = "Share Tech Mono";
/** From the extension root. The parent resolves it, so no caller hands in an address. */
export const LABEL_FONT_PATH = "overlay/ui_style/reticle/fonts/ShareTechMono-Regular.ttf";

export interface FontWindow {
    document: object & { fonts: { add(face: unknown): unknown } };
    FontFace: new (family: string, source: string) => unknown;
}

const loaded = new WeakSet<object>();

/** Adds the face once per document, and the document fetches the file when a label first uses it. A file that fails to load leaves the stack to fall to the installed face and then a system one. */
export function load_label_font(url: string, { document, FontFace }: FontWindow): void {
    if (loaded.has(document)) return;
    loaded.add(document);
    document.fonts.add(new FontFace(LABEL_FONT_FAMILY, `url("${url}")`));
}

/** The one way the parents get the loader: the address resolves once, from a fixed path in the add-on. */
export const label_font_loader = (base: { resolve(path: string): string }): ((window: object) => void) => load_label_font.bind(null, base.resolve(LABEL_FONT_PATH)) as (window: object) => void;
