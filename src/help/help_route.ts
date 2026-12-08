// The help site is one document with hash routes: `#/commands`, `#/settings`, and so on. Shaped like DesertFox's `help_route.ts`, with the four pages DesertBird has.

export const PAGES = [
    { id: "home", title: "Home", hash: "#/" },
    { id: "commands", title: "Commands", hash: "#/commands" },
    { id: "settings", title: "Settings", hash: "#/settings" },
    { id: "quick-start", title: "Quick Start", hash: "#/quick-start" },
] as const;

export type PageId = (typeof PAGES)[number]["id"];

export type Route = { page: PageId; section?: string; command?: string };

// `#section=<page>/<slug>` lands on that page at that section, `#command=<id>` on the Commands page at that command's card. An unknown hash shows Home.
export function parse_route(hash: string): Route {
    let text = hash;
    try {
        text = decodeURIComponent(hash);
    } catch {
        // A malformed escape leaves the raw hash, which matches no page and shows Home.
    }
    const section = /^#section=([^/]+)\/(.+)$/.exec(text);
    const section_page = PAGES.find((candidate) => candidate.id === section?.[1]);
    if (section_page !== undefined) return { page: section_page.id, section: section![2]! };
    const command = /^#command=(.+)$/.exec(text)?.[1];
    if (command !== undefined) return { page: "commands", command };
    return { page: PAGES.find((candidate) => candidate.hash === text)?.id ?? "home" };
}
