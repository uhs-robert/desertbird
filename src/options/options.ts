// The options page. It lists the settings, the key bindings and the quick replies and saves each change at once: it sends the change to the background, which writes it to `storage.local`. The background page picks the change up through `storage.onChanged`, and so does this page, which redraws every row that holds no unsaved edit.

import { SETTING_KINDS } from "../background/config/settings.ts";
import type { SettingName } from "../background/config/settings.ts";
import { CONFIG_VERSION } from "../background/config/migrations.ts";
import { SETTINGS_KEY, USER_KEYMAP_KEY, create_config_store } from "../background/config/store.ts";
import type { ConfigStorage } from "../background/config/store.ts";
import type { UserKeymap } from "../background/config/keymap.ts";
import type { RecordStorageApi } from "../background/record_store.ts";
import { QUICK_REPLY_STORAGE_KEY, create_quick_reply_store } from "../background/quick_reply_store.ts";
import type { OptionsWriteAnswer, OptionsWriteRequest } from "../shared/protocol.ts";
import { permissions_needed, request_permissions } from "../background/native_permission.ts";
import type { PermissionsApi } from "../background/native_permission.ts";
import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";
import { check_bindings, create_settings_session, create_write_queue, default_menu_rows, default_rows, edits_from_user_keymap, field_rows, menu_edits_from_user_keymap } from "./model.ts";
import type { BindingRow, SettingsSession } from "./model.ts";

// Both stores read `storage.local`. Their `get` types differ only in the argument shape, so the page holds the intersection. The page only reads storage: every write goes to the background.
declare const messenger: ConfigStorage & RecordStorageApi & PermissionsApi & { runtime: { sendMessage(message: OptionsWriteRequest): Promise<unknown> } };

follow_ui_style_pages(follow_theme());

const store = create_config_store(messenger);
const quick_reply_store = create_quick_reply_store(messenger);
const queue_keymap_save = create_write_queue();
const quick_reply_inputs: HTMLTextAreaElement[] = [];
/** The texts as stored, so a refresh can tell a slot the person changed from one they did not touch. */
let stored_quick_replies: string[] = [];
/** How many writes of each slot have landed, so a refresh that read storage before one landed leaves that slot alone. */
const quick_reply_writes_landed: number[] = [];
// Stays false when the load failed, so a commit cannot write empty slots over the stored texts.
let quick_replies_loaded = false;
/** The class of the look sheets for a field. */
const INPUT_CLASS = "desertfox-settings-input";
/** The settings that need an optional permission when set to true. */
const PERMISSION_GATED_SETTINGS = ["external_editor", "bridge", "bridge_share_contacts"] as const;
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Node[]): HTMLElementTagNameMap[K] {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

let session: SettingsSession | undefined;
const setting_inputs = new Map<SettingName, HTMLInputElement | HTMLSelectElement>();
const setting_messages = new Map<SettingName, HTMLElement>();
const removed_defaults = new Set<string>();
let user_rows: BindingRow[] = [];
const removed_menu_defaults = new Set<string>();
let user_menu_rows: BindingRow[] = [];
/** The message and fields of each user binding row, so a check can mark the row without a redraw. */
const binding_views = new Map<BindingRow, { message: HTMLElement; inputs: HTMLInputElement[] }>();
/** The user keymap as last read or written, so the echo of the page's own write redraws nothing. */
let known_keymap_json = "";

function say(message: string, is_error = false): void {
    const status = element("status");
    status.textContent = message;
    status.className = is_error ? "error" : "";
}

const message_of = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Has the background write one change, through the same queue as `:set`. It rejects with the background's reason. */
async function ask_background_to_write(request: OptionsWriteRequest): Promise<void> {
    const answer = (await messenger.runtime.sendMessage(request)) as OptionsWriteAnswer | undefined;
    if (!answer?.ok) throw new Error(answer?.message ?? "the background page did not answer");
}

function show_problem(input: HTMLElement, message: HTMLElement, problem: string | undefined): void {
    message.textContent = problem ?? "";
    input.setAttribute("aria-invalid", String(problem !== undefined));
}

function draw_field(name: SettingName): void {
    const field = session?.field(name);
    const input = setting_inputs.get(name);
    if (!field || !input) return;
    const text = field.draft ?? field.stored_text;
    if (input.value !== text) input.value = text;
    show_problem(input, setting_messages.get(name)!, field.error);
}

const is_gated = (name: SettingName): name is (typeof PERMISSION_GATED_SETTINGS)[number] => (PERMISSION_GATED_SETTINGS as readonly string[]).includes(name);

/** The number of the last change of each setting, so a change that waited on the permission prompt gives way to a later one. */
const setting_attempts = new Map<SettingName, number>();

/** Asks for the permission a gated setting needs. Resolves undefined when it is granted, else the reason it is not. */
async function permission_refusal(name: (typeof PERMISSION_GATED_SETTINGS)[number]): Promise<string | undefined> {
    const wanted = permissions_needed({ external_editor: false, bridge: false, bridge_share_contacts: false, [name]: true });
    try {
        if (await request_permissions(messenger, wanted)) return undefined;
        return `Not saved. ${name} needs the ${wanted.join(" and ")} permission, and it was not granted. Set it to true again and allow the prompt.`;
    } catch (error) {
        return `Not saved. Thunderbird did not ask for the ${wanted.join(" and ")} permission: ${message_of(error)}`;
    }
}

async function commit_setting(name: SettingName, text: string): Promise<void> {
    if (!session) return;
    const attempt = (setting_attempts.get(name) ?? 0) + 1;
    setting_attempts.set(name, attempt);
    if (is_gated(name) && text === "true") {
        // The field keeps the choice while the prompt shows, so a refresh does not flip it back.
        session.draft(name, text);
        // The request is the first await: it needs the user gesture of the change, and a stored write first can lose it.
        const refusal = await permission_refusal(name);
        if (setting_attempts.get(name) !== attempt) return;
        if (refusal !== undefined) {
            session.revert(name, refusal);
            return say(refusal, true);
        }
    }
    if (await session.commit(name, text)) return say(`Saved ${name}.`);
    const field = session.field(name);
    if (field.error === undefined || field.draft !== text) return;
    say(field.error.startsWith(`${name}:`) ? `Not saved. ${field.error}` : `Not saved. ${name}: ${field.error}`, true);
}

const commit_on_enter = (commit: () => unknown) => (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    commit();
};

function render_settings(): void {
    const form = element("settings_form");
    form.replaceChildren();
    setting_inputs.clear();
    setting_messages.clear();
    for (const { name, label, summary, long_text } of field_rows()) {
        const spec = SETTING_KINDS[name];
        let input: HTMLInputElement | HTMLSelectElement;
        if (spec.kind === "choice" || spec.kind === "boolean") {
            const choices = spec.kind === "choice" ? spec.choices.map(String) : ["true", "false"];
            input = make("select", { className: INPUT_CLASS, onchange: () => void commit_setting(name, input.value) }, ...choices.map((choice) => make("option", { value: choice, textContent: choice })));
        } else {
            // Typing only checks. The value is saved when the field is left or Enter is pressed.
            input = make("input", {
                className: INPUT_CLASS,
                type: "text",
                oninput: () => void session?.draft(name, input.value),
                onchange: () => void commit_setting(name, input.value),
                onkeydown: commit_on_enter(() => commit_setting(name, input.value)),
            });
        }
        input.id = `setting_${name}`;
        const message = make("p", { id: `setting_${name}_message`, className: "desertfox-settings-error" });
        input.setAttribute("aria-describedby", message.id);
        setting_inputs.set(name, input);
        setting_messages.set(name, message);
        const head = make("label", { className: "desertfox-settings-head", htmlFor: input.id, textContent: label });
        const more = make("details", { className: "desertfox-settings-more" }, make("summary", { textContent: "More" }), make("p", { className: "desertfox-help-muted", textContent: long_text }));
        form.append(
            make("div", { className: "desertfox-settings-row" }, head, make("small", { className: "desertfox-help-muted" }, make("code", { textContent: name })), make("p", { className: "desertfox-help-muted desertfox-settings-doc", textContent: summary }), more, input, message),
        );
        draw_field(name);
    }
}

/** Checks every binding row and stores the valid ones. Saves run one at a time, so the last change decides. */
function save_bindings(): Promise<void> {
    return queue_keymap_save(async () => {
        const { setting_overrides } = await store.read();
        const check = check_bindings({ removed: [...removed_defaults], rows: user_rows }, setting_overrides, { removed: [...removed_menu_defaults], rows: user_menu_rows });
        for (const [row, view] of binding_views) for (const input of view.inputs) show_problem(input, view.message, check.row_errors.get(row));
        const json = JSON.stringify(check.user_keymap);
        if (json !== known_keymap_json) {
            await ask_background_to_write({ type: "options.set_keymap", user_keymap: check.user_keymap });
            known_keymap_json = json;
        }
        const unsaved = check.row_errors.size === 0 ? "" : ` ${check.row_errors.size === 1 ? "One binding is" : `${check.row_errors.size} bindings are`} not saved. Its row says why.`;
        say(`Saved key bindings.${unsaved}${check.messages.length > 0 ? ` ${check.messages.join(" | ")}` : ""}`, unsaved !== "");
    }).catch((error: unknown) => say(`Could not save: ${message_of(error)}`, true));
}

function user_row(row: BindingRow, fields: (keyof BindingRow)[], remove: () => void): HTMLTableRowElement {
    const inputs = fields.map((field) => {
        const input = make("input", { className: INPUT_CLASS, type: "text", value: row[field], oninput: () => void (row[field] = input.value), onchange: () => void save_bindings(), onkeydown: commit_on_enter(save_bindings) });
        input.setAttribute("aria-invalid", "false");
        return input;
    });
    const message = make("small", { className: "desertfox-settings-error" });
    binding_views.set(row, { message, inputs });
    const on_remove = () => {
        binding_views.delete(row);
        remove();
        void save_bindings();
    };
    return make("tr", {}, ...inputs.map((input) => make("td", {}, input)), make("td", {}, make("button", { type: "button", textContent: "Remove", onclick: on_remove }), message));
}

function unbind_cell(keys: string, removed: Set<string>): HTMLTableCellElement {
    const unbind = make("input", { type: "checkbox", checked: removed.has(keys), onchange: () => void ((unbind.checked ? removed.add(keys) : removed.delete(keys)), save_bindings()) });
    return make("td", {}, make("label", {}, unbind, make("span", { textContent: " Unbind" })));
}

// The tables redraw only on Add, Remove and a refresh, so the focus and the typing in other rows survive a save.
function render_bindings(): void {
    const table = element("bindings_table");
    table.replaceChildren(make("tr", {}, ...["Keys", "Command", "Args", ""].map((title) => make("th", { textContent: title }))));
    for (const row of default_rows()) {
        table.append(make("tr", {}, make("td", { textContent: row.keys }), make("td", { textContent: row.command }), make("td", { textContent: row.args }), unbind_cell(row.keys, removed_defaults)));
    }
    for (const row of user_rows) table.append(user_row(row, ["keys", "command", "args"], () => void ((user_rows = user_rows.filter((other) => other !== row)), render_bindings())));
}

function render_menu_bindings(): void {
    const table = element("menu_table");
    table.replaceChildren(make("tr", {}, ...["Key", "Command", ""].map((title) => make("th", { textContent: title }))));
    for (const row of default_menu_rows()) {
        table.append(make("tr", {}, make("td", { textContent: row.keys }), make("td", { textContent: row.command }), unbind_cell(row.keys, removed_menu_defaults)));
    }
    for (const row of user_menu_rows) table.append(user_row(row, ["keys", "command"], () => void ((user_menu_rows = user_menu_rows.filter((other) => other !== row)), render_menu_bindings())));
}

function take_keymap(user_keymap: UserKeymap): void {
    known_keymap_json = JSON.stringify(user_keymap);
    const edits = edits_from_user_keymap(user_keymap);
    const menu_edits = menu_edits_from_user_keymap(user_keymap);
    removed_defaults.clear();
    removed_menu_defaults.clear();
    for (const keys of edits.removed) removed_defaults.add(keys);
    for (const keys of menu_edits.removed) removed_menu_defaults.add(keys);
    user_rows = edits.rows;
    user_menu_rows = menu_edits.rows;
    binding_views.clear();
    render_bindings();
    render_menu_bindings();
}

/** The binding tables are one editor. While the person is in them, or a row is unsaved, a change from elsewhere waits: their next save settles the keymap. */
function bindings_busy(): boolean {
    const in_tables = ["bindings_table", "menu_table"].some((id) => element(id).contains(document.activeElement));
    const unsaved_row = [...user_rows, ...user_menu_rows].some((row) => row.keys.trim() === "" || row.command.trim() === "" || binding_views.get(row)?.message.textContent !== "");
    return in_tables || unsaved_row;
}

async function refresh_bindings(): Promise<void> {
    const { user_keymap } = await store.read();
    if (JSON.stringify(user_keymap) === known_keymap_json || bindings_busy()) return;
    take_keymap(user_keymap);
}

function render_quick_replies(slots: string[]): void {
    const form = element("quick_replies_form");
    form.replaceChildren();
    quick_reply_inputs.length = 0;
    slots.forEach((text, index) => {
        // Enter stays a newline, so a slot saves when the field is left.
        const input = make("textarea", { className: INPUT_CLASS, rows: 3, value: text, onchange: () => void commit_quick_reply(index, input.value) });
        quick_reply_inputs.push(input);
        form.append(make("label", { className: "desertfox-settings-row" }, make("span", { className: "desertfox-settings-head", textContent: `Slot ${index + 1}` }), input));
    });
}

async function commit_quick_reply(index: number, text: string): Promise<void> {
    if (!quick_replies_loaded) return say("The quick replies did not load, so they are not saved.", true);
    try {
        await ask_background_to_write({ type: "options.set_quick_reply", slot: index + 1, text });
        stored_quick_replies[index] = text;
        quick_reply_writes_landed[index] = (quick_reply_writes_landed[index] ?? 0) + 1;
        say(`Saved quick reply ${index + 1}.`);
    } catch (error) {
        say(`Could not save: ${message_of(error)}`, true);
    }
}

/** A slot whose text the person has not changed takes the stored text. An edited slot keeps its text, and its stored text moves on, so leaving it unchanged later still shows what is stored. */
async function refresh_quick_replies(): Promise<void> {
    const landed_before_read = [...quick_reply_writes_landed];
    const slots = await quick_reply_store.read_all();
    slots.forEach((text, index) => {
        // A write of this slot landed after the read began, so the read is older than the slot.
        if (quick_reply_writes_landed[index] !== landed_before_read[index]) return;
        const input = quick_reply_inputs[index];
        const is_edited = input !== undefined && input.value !== stored_quick_replies[index];
        if (input && !is_edited) input.value = text;
        stored_quick_replies[index] = text;
    });
}

function follow_storage(): void {
    const refresh = (step: () => Promise<void>) => void step().catch((error: unknown) => say(`Could not refresh: ${message_of(error)}`, true));
    messenger.storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        if (SETTINGS_KEY in changes) refresh(async () => session?.refresh(async () => (await store.read()).setting_overrides));
        if (USER_KEYMAP_KEY in changes) refresh(refresh_bindings);
        if (QUICK_REPLY_STORAGE_KEY in changes && quick_replies_loaded) refresh(refresh_quick_replies);
    });
}

async function start(): Promise<void> {
    stored_quick_replies = await quick_reply_store.read_all();
    render_quick_replies(stored_quick_replies);
    quick_replies_loaded = true;
    const config = await store.read();
    session = create_settings_session(config.setting_overrides, {
        write: (name, text) => ask_background_to_write({ type: "options.set_setting", name, text }),
        on_change: (name) => (name === undefined ? setting_inputs.forEach((_input, each) => draw_field(each)) : draw_field(name)),
    });
    render_settings();
    take_keymap(config.user_keymap);
    follow_storage();
    if (config.stored_version > CONFIG_VERSION) {
        // A write would put newer data in the old shape under the newer stamp, so the page only shows it.
        Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")).forEach((control) => void (control.disabled = true));
        say("These settings were saved by a newer DesertBird. This version shows them and cannot save.", true);
    }
}

element("settings_form").onsubmit = (event) => event.preventDefault();
element("add_binding").onclick = () => {
    user_rows.push({ keys: "", command: "", args: "" });
    render_bindings();
};
element("add_menu_binding").onclick = () => {
    user_menu_rows.push({ keys: "", command: "", args: "" });
    render_menu_bindings();
};
start().catch((error: unknown) => say(`Could not load: ${message_of(error)}`, true));
