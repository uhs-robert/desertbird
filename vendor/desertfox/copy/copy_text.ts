// STUB: DesertBird stand-in, not a DesertFox file. Stands in for src/shared/copy/copy_text.ts.
// `dom.ts` takes only `copy_text` from it. The rest of that file (the yank and register code) is Firefox-only.

// The clipboard is missing on a plain http page and refuses a write the browser does not allow, so a copy can fail.
export async function copy_text(clipboard: { writeText: (text: string) => Promise<void> } | undefined, text: string): Promise<boolean> {
    if (!clipboard) return false;
    try {
        await clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}
