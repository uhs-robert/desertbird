// The help page. It lists every command with its keys and usage, read from the registry and the live keymap.

import { effective_keymap } from "../background/config/keymap.ts";
import { create_config_store } from "../background/config/store.ts";
import type { ConfigStorage } from "../background/config/store.ts";
import { registry } from "../background/commands/index.ts";
import { default_keymap_of, default_typing_keymap, effective_menu_keymap } from "../background/commands/tab_keymaps.ts";
import { help_groups } from "./model.ts";
import type { HelpEntry, HelpKey } from "./model.ts";
import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";

declare const messenger: ConfigStorage;

follow_ui_style_pages(follow_theme());

const store = create_config_store(messenger);
/** The number of `data-accent` values the look sheets color. */
const COMMAND_ACCENTS = 5;
const groups_element = document.getElementById("groups") as HTMLElement;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, class_name?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (class_name !== undefined) node.className = class_name;
    return node;
}

const KEY_PLACE: Record<HelpKey["where"], string> = { message: "in a message", typing: "in a text field", menu: "in an open menu", "": "" };

function key_list(entry: HelpEntry): HTMLElement {
    const list = make("div", undefined, "desertfox-help-keys");
    if (entry.keys.length === 0) list.append(make("span", "no keys", "desertfox-help-muted"));
    for (const key of entry.keys) {
        const line = make("div", undefined, "desertfox-help-key-line");
        if (key.where !== "") line.append(make("span", KEY_PLACE[key.where], "desertfox-help-mode"));
        line.append(make("span", undefined, "desertfox-keycaps"));
        line.lastElementChild!.append(make("kbd", key.keys, "desertfox-keycap"));
        if (key.args !== "") line.append(make("span", key.args, "desertfox-help-muted"));
        list.append(line);
    }
    return list;
}

function command_card(entry: HelpEntry, group_index: number): HTMLElement {
    const head = make("div", undefined, "desertfox-help-command-head");
    head.append(make("h3", entry.label), key_list(entry));
    const card = make("section", undefined, "desertfox-help-command");
    // The number cycles over the groups, so a look can color the cards by group.
    card.dataset.accent = String(group_index % COMMAND_ACCENTS);
    card.append(head, make("p", entry.intent));
    // A command that runs in the mail window has no command line form: the keys are its only way in.
    card.append(entry.runs_in === "background" ? make("pre", entry.usage, "desertfox-help-usage") : make("p", "Keys only. It has no command line form.", "desertfox-help-muted"));
    return card;
}

async function render(): Promise<void> {
    const config = await store.read();
    groups_element.replaceChildren(
        ...help_groups(registry, effective_keymap(config.user_keymap), default_keymap_of("message"), default_typing_keymap(), effective_menu_keymap(config.user_keymap.menu)).map((group, index) => {
            const section = make("section");
            section.append(make("h2", group.name.charAt(0).toUpperCase() + group.name.slice(1)), ...group.entries.map((entry) => command_card(entry, index)));
            return section;
        }),
    );
}

// A saved binding changes the page without a reload.
messenger.storage.onChanged.addListener(() => void render().catch(console.error));
render().catch(console.error);
