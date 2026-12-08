// The Commands page: one card per command, grouped by the part of the id before the dot. The rows come from `model.ts`, so a new command or a changed binding shows with no text to update.

import { el } from "../../vendor/desertfox/dom.ts";
import { key_caps } from "../../vendor/desertfox/key_caps.ts";
import type { HelpEntry, HelpGroup, HelpKey } from "./model.ts";
import { section_heading, sections_from_titles } from "./sections.ts";
import type { Section } from "./sections.ts";

/** The number of `data-accent` values the look sheets color. */
const COMMAND_ACCENTS = 5;

const KEY_PLACE: Record<HelpKey["where"], string> = { message: "in a message", typing: "in a text field", menu: "in an open menu", "": "" };

export const command_anchor = (id: string): string => `command-${id}`;

const group_title = (group: HelpGroup): string => group.name.charAt(0).toUpperCase() + group.name.slice(1);

/** One sidebar section per group, titled as its heading. */
export const commands_sections = (groups: HelpGroup[]): Section[] => sections_from_titles(groups.map(group_title));

function key_list(entry: HelpEntry): HTMLElement {
    const list = el("div", "desertfox-help-keys");
    if (entry.keys.length === 0) list.append(el("span", "desertfox-help-muted", "no keys"));
    for (const key of entry.keys) {
        const line = el("div", "desertfox-help-key-line");
        if (key.where !== "") line.append(el("span", "desertfox-help-mode", KEY_PLACE[key.where]));
        line.append(key_caps(key.keys));
        if (key.args !== "") line.append(el("span", "desertfox-help-muted", key.args));
        list.append(line);
    }
    return list;
}

function command_card(entry: HelpEntry, group_index: number): HTMLElement {
    const head = el("div", "desertfox-help-command-head", el("h3", undefined, entry.label, " ", el("code", "desertfox-help-muted", entry.id)), key_list(entry));
    // A command that runs in the mail window has no command line form: the keys are its only way in.
    const usage = entry.runs_in === "background" ? el("pre", "desertfox-help-usage", entry.usage) : el("p", "desertfox-help-muted", "Keys only. It has no command line form.");
    const card = el("section", "desertfox-help-command", head, el("p", undefined, entry.intent), usage);
    card.id = command_anchor(entry.id);
    card.tabIndex = -1;
    // The number cycles over the groups, so a look can color the cards by group.
    card.dataset.accent = String(group_index % COMMAND_ACCENTS);
    return card;
}

export function commands_page(groups: HelpGroup[]): HTMLElement[] {
    const sections = commands_sections(groups);
    return [
        el("p", undefined, "Every command DesertBird has. Press ", key_caps(":"), " in the mail window to open the command line, type a command word, then Enter. Or use a key. Search this page with find."),
        ...groups.flatMap((group, index) => [section_heading("commands", sections[index]!), ...group.entries.map((entry) => command_card(entry, index))]),
    ];
}
