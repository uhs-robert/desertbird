// The sections each help page lists in the sidebar, the slugs they get, and the ids and hashes that name them.

import type { PageId } from "./help_route.ts";
import { el } from "../../vendor/desertfox/dom.ts";

export type Section = { title: string; slug: string };

export const section_anchor = (page: PageId, slug: string): string => `${page}-${slug}`;

export const section_hash = (page: PageId, slug: string): string => `#section=${page}/${encodeURIComponent(slug)}`;

// Slugs are unique within a page, because they become element ids and route values. A repeat or a title with no letters gets a number.
export function sections_from_titles(titles: string[]): Section[] {
    const seen = new Set<string>();
    return titles.map((title) => {
        const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";
        let slug = base;
        for (let count = 2; seen.has(slug); count += 1) slug = `${base}-${count}`;
        seen.add(slug);
        return { title, slug };
    });
}

/** Where each page's sections come from. A page lists none until its own piece adds them. */
export type SectionSource = (page: PageId) => Section[];

export const NO_SECTIONS: SectionSource = () => [];

export function section_heading(page: PageId, section: Section, level = 2): HTMLElement {
    const heading = el(`h${level}`, undefined, section.title);
    heading.id = section_anchor(page, section.slug);
    heading.tabIndex = -1;
    return heading;
}
