// The Quick Start page: the guide text as blocks, with the level-2 headings given the ids the sidebar links to.

import type { Block } from "../../vendor/desertfox/blocks.ts";
import { block_node } from "../../vendor/desertfox/dom.ts";
import type { ScopedKeymaps } from "./bound_keys.ts";
import { quick_start_blocks, quick_start_titles } from "./quick_start.ts";
import { section_heading, sections_from_titles } from "./sections.ts";
import type { Section } from "./sections.ts";

export const quick_start_sections = (): Section[] => sections_from_titles(quick_start_titles());

export function quick_start_page(keymaps: ScopedKeymaps): HTMLElement[] {
    const sections = quick_start_sections();
    let next = 0;
    return quick_start_blocks(keymaps).map((block: Block) => (block.kind === "heading" && block.level === 2 ? section_heading("quick-start", sections[next++]!) : block_node(block)));
}
