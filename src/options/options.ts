// The options page. It lists the settings, the key bindings and the quick replies and writes them to `storage.local`. The background page picks the change up through `storage.onChanged`.

import { SETTING_DEFAULTS } from "../background/config/settings.ts";
import { SETTING_KINDS } from "../background/config/settings.ts";
import type { SettingName } from "../background/config/settings.ts";
import { CONFIG_VERSION } from "../background/config/migrations.ts";
import { create_config_store } from "../background/config/store.ts";
import type { ConfigStorage } from "../background/config/store.ts";
import type { RecordStorageApi } from "../background/record_store.ts";
import { create_quick_reply_store } from "../background/quick_reply_store.ts";
import { permissions_needed, request_permissions } from "../background/native_permission.ts";
import type { PermissionsApi } from "../background/native_permission.ts";
import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";
import { build_user_keymap, default_menu_rows, default_rows, edits_from_user_keymap, field_rows, menu_edits_from_user_keymap, overrides_from_texts, setting_to_text } from "./model.ts";
import type { BindingRow } from "./model.ts";

// Both stores read `storage.local`. Their `get` types differ only in the argument shape, so the page holds the intersection.
declare const messenger: ConfigStorage & RecordStorageApi & PermissionsApi;

follow_ui_style_pages(follow_theme());

const store = create_config_store(messenger);
const quick_reply_store = create_quick_reply_store(messenger);
const quick_reply_inputs: HTMLTextAreaElement[] = [];
// Stays false when the load failed, so a Save cannot write nine empty slots over the stored texts.
let quick_replies_loaded = false;
/** The class of the look sheets for a field. */
const INPUT_CLASS = "desertfox-settings-input";
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Node[]): HTMLElementTagNameMap[K] {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

const setting_inputs = new Map<SettingName, HTMLInputElement | HTMLSelectElement>();
const removed_defaults = new Set<string>();
let user_rows: BindingRow[] = [];
const removed_menu_defaults = new Set<string>();
let user_menu_rows: BindingRow[] = [];

function say(message: string, is_error = false): void {
    const status = element("status");
    status.textContent = message;
    status.className = is_error ? "error" : "";
}

function render_settings(overrides: Record<string, unknown>): void {
    const form = element("settings_form");
    form.replaceChildren();
    setting_inputs.clear();
    for (const { name, label, summary, long_text } of field_rows()) {
        const spec = SETTING_KINDS[name];
        const value = setting_to_text(name, name in overrides ? overrides[name] : SETTING_DEFAULTS[name]);
        let input: HTMLInputElement | HTMLSelectElement;
        if (spec.kind === "choice") {
            input = make("select", { className: INPUT_CLASS }, ...spec.choices.map((choice) => make("option", { value: choice, textContent: choice, selected: choice === value })));
        } else if (spec.kind === "boolean") {
            input = make("select", { className: INPUT_CLASS }, ...["true", "false"].map((choice) => make("option", { value: choice, textContent: choice, selected: choice === value })));
        } else {
            input = make("input", { className: INPUT_CLASS, type: "text", value });
        }
        input.id = `setting_${name}`;
        setting_inputs.set(name, input);
        const head = make("label", { className: "desertfox-settings-head", htmlFor: input.id, textContent: label });
        const more = make("details", { className: "desertfox-settings-more" }, make("summary", { textContent: "More" }), make("p", { className: "desertfox-help-muted", textContent: long_text }));
        form.append(
            make("div", { className: "desertfox-settings-row" }, head, make("small", { className: "desertfox-help-muted" }, make("code", { textContent: name })), make("p", { className: "desertfox-help-muted desertfox-settings-doc", textContent: summary }), more, input),
        );
    }
}

function text_cell(row: BindingRow, field: keyof BindingRow): HTMLTableCellElement {
    return make("td", {}, make("input", { className: INPUT_CLASS, type: "text", value: row[field], oninput: (event) => void (row[field] = (event.target as HTMLInputElement).value) }));
}

function render_bindings(): void {
    const table = element("bindings_table");
    table.replaceChildren(make("tr", {}, ...["Keys", "Command", "Args", ""].map((title) => make("th", { textContent: title }))));
    for (const row of default_rows()) {
        const unbind = make("input", { type: "checkbox", checked: removed_defaults.has(row.keys), onchange: () => void (unbind.checked ? removed_defaults.add(row.keys) : removed_defaults.delete(row.keys)) });
        table.append(make("tr", {}, make("td", { textContent: row.keys }), make("td", { textContent: row.command }), make("td", { textContent: row.args }), make("td", {}, make("label", {}, unbind, make("span", { textContent: " Unbind" })))));
    }
    for (const row of user_rows) {
        const remove = make("button", {
            type: "button",
            textContent: "Remove",
            onclick: () => {
                user_rows = user_rows.filter((other) => other !== row);
                render_bindings();
            },
        });
        table.append(make("tr", {}, text_cell(row, "keys"), text_cell(row, "command"), text_cell(row, "args"), make("td", {}, remove)));
    }
}

function render_menu_bindings(): void {
    const table = element("menu_table");
    table.replaceChildren(make("tr", {}, ...["Key", "Command", ""].map((title) => make("th", { textContent: title }))));
    for (const row of default_menu_rows()) {
        const unbind = make("input", { type: "checkbox", checked: removed_menu_defaults.has(row.keys), onchange: () => void (unbind.checked ? removed_menu_defaults.add(row.keys) : removed_menu_defaults.delete(row.keys)) });
        table.append(make("tr", {}, make("td", { textContent: row.keys }), make("td", { textContent: row.command }), make("td", {}, make("label", {}, unbind, make("span", { textContent: " Unbind" })))));
    }
    for (const row of user_menu_rows) {
        const remove = make("button", { type: "button", textContent: "Remove", onclick: () => void ((user_menu_rows = user_menu_rows.filter((other) => other !== row)), render_menu_bindings()) });
        table.append(make("tr", {}, text_cell(row, "keys"), text_cell(row, "command"), make("td", {}, remove)));
    }
}

async function save(): Promise<void> {
    const texts = Object.fromEntries([...setting_inputs].map(([name, input]) => [name, input.value])) as Record<SettingName, string>;
    const { overrides, errors } = overrides_from_texts(texts, SETTING_DEFAULTS);
    const first_error = Object.entries(errors)[0];
    if (first_error) return say(`${first_error[0]}: ${first_error[1]}`, true);
    const build = build_user_keymap({ removed: [...removed_defaults], rows: user_rows }, overrides, { removed: [...removed_menu_defaults], rows: user_menu_rows });
    if ("error" in build) return say(build.error, true);
    if (build.blocked) return say(build.messages.join(" | "), true);
    // The request comes before any other await: it needs the user gesture of the Save click, and a stored write first can lose it.
    const is_on = (name: SettingName) => (overrides[name] ?? SETTING_DEFAULTS[name]) === true;
    const wanted = permissions_needed({ external_editor: is_on("external_editor"), bridge: is_on("bridge"), bridge_share_contacts: is_on("bridge_share_contacts") });
    // One request for all, so one prompt and the one gesture cover them.
    if (wanted.length > 0 && !(await request_permissions(messenger, wanted))) {
        const settings_named = (["external_editor", "bridge", "bridge_share_contacts"] as const).filter(is_on).join(" and ");
        return say(`Not saved. ${settings_named} needs the ${wanted.join(" and ")} permission, and it was not granted. Press Save again and allow the prompt, or set ${settings_named} to false.`, true);
    }
    await store.write_settings(overrides);
    await store.write_user_keymap(build.user_keymap);
    say(build.messages.length > 0 ? `Saved. ${build.messages.join(" | ")}` : "Saved.");
}

function render_quick_replies(slots: string[]): void {
    const form = element("quick_replies_form");
    form.replaceChildren();
    quick_reply_inputs.length = 0;
    slots.forEach((text, index) => {
        const input = make("textarea", { className: INPUT_CLASS, rows: 3, value: text });
        quick_reply_inputs.push(input);
        form.append(make("label", { className: "desertfox-settings-row" }, make("span", { className: "desertfox-settings-head", textContent: `Slot ${index + 1}` }), input));
    });
}

async function save_quick_replies(): Promise<void> {
    if (!quick_replies_loaded) return say("The quick replies did not load, so they are not saved.", true);
    await quick_reply_store.write_all(quick_reply_inputs.map((input) => input.value));
    say("Saved quick replies.");
}

async function start(): Promise<void> {
    render_quick_replies(await quick_reply_store.read_all());
    quick_replies_loaded = true;
    const config = await store.read();
    const edits = edits_from_user_keymap(config.user_keymap);
    for (const keys of edits.removed) removed_defaults.add(keys);
    user_rows = edits.rows;
    const menu_edits = menu_edits_from_user_keymap(config.user_keymap);
    for (const keys of menu_edits.removed) removed_menu_defaults.add(keys);
    user_menu_rows = menu_edits.rows;
    render_menu_bindings();
    render_settings(config.setting_overrides);
    render_bindings();
    if (config.stored_version > CONFIG_VERSION) {
        // Saving would rewrite newer data in the old shape under the newer stamp, so the page only shows it.
        Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")).forEach((control) => void (control.disabled = true));
        say("These settings were saved by a newer DesertBird. This version shows them and cannot save.", true);
    }
}

element("add_binding").onclick = () => {
    user_rows.push({ keys: "", command: "", args: "" });
    render_bindings();
};
element("add_menu_binding").onclick = () => {
    user_menu_rows.push({ keys: "", command: "", args: "" });
    render_menu_bindings();
};
element("save").onclick = () => void save().catch((error: unknown) => say(`Could not save: ${error instanceof Error ? error.message : String(error)}`, true));
element("save_quick_replies").onclick = () => void save_quick_replies().catch((error: unknown) => say(`Could not save: ${error instanceof Error ? error.message : String(error)}`, true));
start().catch((error: unknown) => say(`Could not load: ${error instanceof Error ? error.message : String(error)}`, true));
