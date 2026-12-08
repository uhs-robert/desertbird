// The rows of the lists under the clock. The vendored card (`vendor/desertfox/newtab/tile.ts`) imports the row type from here.

/** One card: `label` is its title and `host` its second line. The start page has no favicon cache, so a row leaves `icon_url` unset and the card draws a letter tile. */
export type ListRow = { label: string; url: string; host: string; icon_url?: string };
