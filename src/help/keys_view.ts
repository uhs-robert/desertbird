// The Keys, Menu keys and Quick replies sections of the Settings page. The state lives here, outside the DOM, so the sections draw again from it when the page does and an unsaved row or text survives.

import type { UserKeymap } from "../background/config/keymap.ts";
import type { ConfigStore } from "../background/config/store.ts";
import type { QuickReplyStore } from "../background/quick_reply_store.ts";
import type { OptionsWriteRequest } from "../shared/protocol.ts";
import { el } from "../../vendor/desertfox/dom.ts";
import { INPUT_CLASS, commit_on_enter, make, message_of, show_problem } from "./page_form.ts";
import type { Say } from "./page_form.ts";
import { section_heading } from "./sections.ts";
import type { Section } from "./sections.ts";
import { check_bindings, create_write_queue, default_menu_rows, default_rows, edits_from_user_keymap, menu_edits_from_user_keymap } from "./settings_model.ts";
import type { BindingRow } from "./settings_model.ts";

export const KEYS_SECTIONS: Section[] = [
    { title: "Keys", slug: "keys" },
    { title: "Menu keys", slug: "menu-keys" },
    { title: "Quick replies", slug: "quick-replies" },
];

export interface KeysViewDeps {
    store: Pick<ConfigStore, "read">;
    quick_reply_store: Pick<QuickReplyStore, "read_all">;
    /** Has the background write one change. It rejects with the background's reason. */
    write: (request: OptionsWriteRequest) => Promise<void>;
    say: Say;
    /** True when a newer DesertBird saved the config: the tables then show it and change nothing. */
    is_locked: () => boolean;
}

export function create_keys_view(deps: KeysViewDeps) {
    const queue_keymap_save = create_write_queue();
    const removed_defaults = new Set<string>();
    let user_rows: BindingRow[] = [];
    const removed_menu_defaults = new Set<string>();
    let user_menu_rows: BindingRow[] = [];
    /** The message of each row the last save refused, kept here so a redrawn row shows it again and a refresh leaves the row alone. */
    let row_errors = new Map<BindingRow, string>();
    /** The message and fields of each user binding row on the page, so a check can mark the row without a redraw. */
    const binding_views = new Map<BindingRow, { message: HTMLElement; inputs: HTMLInputElement[] }>();
    /** The user keymap as last read or written, so the echo of the page's own write redraws nothing. */
    let known_keymap_json = "";
    /** Counts the writes and takes of the keymap. A read that began under an older count may hold a keymap older than a save that has landed since, so its result is dropped. */
    let keymap_epoch = 0;
    let bindings_table: HTMLElement | undefined;
    let menu_table: HTMLElement | undefined;

    /** The texts as stored, so a refresh can tell a slot the person changed from one they did not touch. */
    let stored_quick_replies: string[] = [];
    /** What each slot's field holds, edited or not, so a redraw of the page keeps an unsaved text. */
    let quick_reply_texts: string[] = [];
    const quick_reply_inputs: HTMLTextAreaElement[] = [];
    /** How many writes of each slot have landed, so a refresh that read storage before one landed leaves that slot alone. */
    const quick_reply_writes_landed: number[] = [];
    // Stays false when the load failed, so a commit cannot write empty slots over the stored texts.
    let quick_replies_loaded = false;

    /** Saves run one at a time, so the last change decides. Every row is checked and the valid ones are stored. */
    function save_bindings(): Promise<void> {
        return queue_keymap_save(async () => {
            const { setting_overrides } = await deps.store.read();
            const check = check_bindings({ removed: [...removed_defaults], rows: user_rows }, setting_overrides, { removed: [...removed_menu_defaults], rows: user_menu_rows });
            row_errors = check.row_errors;
            for (const [row, view] of binding_views) for (const input of view.inputs) show_problem(input, view.message, check.row_errors.get(row));
            const json = JSON.stringify(check.user_keymap);
            if (json !== known_keymap_json) {
                keymap_epoch++;
                await deps.write({ type: "options.set_keymap", user_keymap: check.user_keymap });
                known_keymap_json = json;
                keymap_epoch++;
            }
            const unsaved = check.row_errors.size === 0 ? "" : ` ${check.row_errors.size === 1 ? "One binding is" : `${check.row_errors.size} bindings are`} not saved. Its row says why.`;
            deps.say(`Saved key bindings.${unsaved}${check.messages.length > 0 ? ` ${check.messages.join(" | ")}` : ""}`, unsaved !== "");
        }).catch((error: unknown) => deps.say(`Could not save: ${message_of(error)}`, true));
    }

    function user_row(row: BindingRow, fields: (keyof BindingRow)[], remove: () => void): HTMLTableRowElement {
        const inputs = fields.map((field) => {
            const input = make("input", { className: INPUT_CLASS, type: "text", value: row[field], disabled: deps.is_locked(), oninput: () => void (row[field] = input.value), onchange: () => void save_bindings(), onkeydown: commit_on_enter(save_bindings) });
            input.setAttribute("aria-invalid", "false");
            return input;
        });
        const message = make("small", { className: "desertfox-settings-error" });
        for (const input of inputs) show_problem(input, message, row_errors.get(row));
        binding_views.set(row, { message, inputs });
        const on_remove = () => {
            binding_views.delete(row);
            row_errors.delete(row);
            remove();
            void save_bindings();
        };
        return make("tr", {}, ...inputs.map((input) => make("td", {}, input)), make("td", {}, make("button", { type: "button", textContent: "Remove", disabled: deps.is_locked(), onclick: on_remove }), message));
    }

    function unbind_cell(keys: string, removed: Set<string>): HTMLTableCellElement {
        const unbind = make("input", { type: "checkbox", checked: removed.has(keys), disabled: deps.is_locked(), onchange: () => void ((unbind.checked ? removed.add(keys) : removed.delete(keys)), save_bindings()) });
        return make("td", {}, make("label", {}, unbind, make("span", { textContent: " Unbind" })));
    }

    // The tables redraw only on Add, Remove and a refresh, so the focus and the typing in other rows survive a save.
    function render_bindings(): void {
        if (!bindings_table) return;
        bindings_table.replaceChildren(make("tr", {}, ...["Keys", "Command", "Args", ""].map((title) => make("th", { textContent: title }))));
        for (const row of default_rows()) {
            bindings_table.append(make("tr", {}, make("td", { textContent: row.keys }), make("td", { textContent: row.command }), make("td", { textContent: row.args }), unbind_cell(row.keys, removed_defaults)));
        }
        for (const row of user_rows) bindings_table.append(user_row(row, ["keys", "command", "args"], () => void ((user_rows = user_rows.filter((other) => other !== row)), render_bindings())));
    }

    function render_menu_bindings(): void {
        if (!menu_table) return;
        menu_table.replaceChildren(make("tr", {}, ...["Key", "Command", ""].map((title) => make("th", { textContent: title }))));
        for (const row of default_menu_rows()) {
            menu_table.append(make("tr", {}, make("td", { textContent: row.keys }), make("td", { textContent: row.command }), unbind_cell(row.keys, removed_menu_defaults)));
        }
        for (const row of user_menu_rows) menu_table.append(user_row(row, ["keys", "command"], () => void ((user_menu_rows = user_menu_rows.filter((other) => other !== row)), render_menu_bindings())));
    }

    function take_keymap(user_keymap: UserKeymap): void {
        known_keymap_json = JSON.stringify(user_keymap);
        keymap_epoch++;
        const edits = edits_from_user_keymap(user_keymap);
        const menu_edits = menu_edits_from_user_keymap(user_keymap);
        removed_defaults.clear();
        removed_menu_defaults.clear();
        for (const keys of edits.removed) removed_defaults.add(keys);
        for (const keys of menu_edits.removed) removed_menu_defaults.add(keys);
        user_rows = edits.rows;
        user_menu_rows = menu_edits.rows;
        row_errors = new Map();
        binding_views.clear();
        render_bindings();
        render_menu_bindings();
    }

    /** The binding tables are one editor. While the person is in them, or a row is unsaved, a change from elsewhere waits: their next save settles the keymap. */
    function bindings_busy(): boolean {
        const in_tables = [bindings_table, menu_table].some((table) => table?.contains(document.activeElement));
        const unsaved_row = [...user_rows, ...user_menu_rows].some((row) => row.keys.trim() === "" || row.command.trim() === "" || row_errors.has(row));
        return in_tables || unsaved_row;
    }

    /** Reads the keymap and takes it. A read that began while a save was in flight, or that a save or a take overtook, may hold an older keymap, so it is dropped and the read starts again. The result always comes from a read that began after the last write landed, so a keymap saved elsewhere in the meantime is not lost. */
    async function refresh_bindings(): Promise<void> {
        for (;;) {
            await queue_keymap_save(async () => {});
            const epoch = keymap_epoch;
            const { user_keymap } = await deps.store.read();
            if (epoch !== keymap_epoch) continue;
            if (JSON.stringify(user_keymap) !== known_keymap_json && !bindings_busy()) take_keymap(user_keymap);
            return;
        }
    }

    function quick_reply_row(text: string, index: number): HTMLElement {
        // Enter stays a newline, so a slot saves when the field is left.
        const input = make("textarea", {
            className: INPUT_CLASS,
            rows: 3,
            value: text,
            oninput: () => void (quick_reply_texts[index] = input.value),
            onchange: () => void commit_quick_reply(index, input.value),
        });
        quick_reply_inputs[index] = input;
        return make("label", { className: "desertfox-settings-row" }, make("span", { className: "desertfox-settings-head", textContent: `Slot ${index + 1}` }), input);
    }

    async function commit_quick_reply(index: number, text: string): Promise<void> {
        if (!quick_replies_loaded) return deps.say("The quick replies did not load, so they are not saved.", true);
        try {
            await deps.write({ type: "options.set_quick_reply", slot: index + 1, text });
            stored_quick_replies[index] = text;
            quick_reply_writes_landed[index] = (quick_reply_writes_landed[index] ?? 0) + 1;
            deps.say(`Saved quick reply ${index + 1}.`);
        } catch (error) {
            deps.say(`Could not save: ${message_of(error)}`, true);
        }
    }

    /** A slot whose text the person has not changed takes the stored text. An edited slot keeps its text, and its stored text moves on, so leaving it unchanged later still shows what is stored. */
    async function refresh_quick_replies(): Promise<void> {
        if (!quick_replies_loaded) return;
        const landed_before_read = [...quick_reply_writes_landed];
        const slots = await deps.quick_reply_store.read_all();
        slots.forEach((text, index) => {
            // A write of this slot landed after the read began, so the read is older than the slot.
            if (quick_reply_writes_landed[index] !== landed_before_read[index]) return;
            const is_edited = quick_reply_texts[index] !== stored_quick_replies[index];
            if (!is_edited) {
                quick_reply_texts[index] = text;
                const input = quick_reply_inputs[index];
                if (input?.isConnected) input.value = text;
            }
            stored_quick_replies[index] = text;
        });
    }

    function add_button(id: string, label: string, add: () => void): HTMLElement {
        return el("p", undefined, make("button", { type: "button", id, textContent: label, disabled: deps.is_locked(), onclick: add }));
    }

    /** The three sections, drawn from the state. */
    function sections(): HTMLElement[] {
        const [keys, menu, quick_replies] = KEYS_SECTIONS as [Section, Section, Section];
        bindings_table = make("table", { id: "bindings_table", className: "desertfox-help-params bindings" });
        menu_table = make("table", { id: "menu_table", className: "desertfox-help-params bindings" });
        render_bindings();
        render_menu_bindings();
        quick_reply_inputs.length = 0;
        const slots = quick_replies_loaded ? quick_reply_texts : [];
        return [
            el(
                "section",
                undefined,
                section_heading("settings", keys),
                el("p", undefined, "Your bindings are normal-mode keys. A binding with the keys of a default replaces it. Unbind removes a default."),
                el("div", "desertfox-card", bindings_table),
                add_button("add_binding", "Add binding", () => void (user_rows.push({ keys: "", command: "", args: "" }), render_bindings())),
            ),
            el(
                "section",
                undefined,
                section_heading("settings", menu),
                el("p", undefined, "Keys that move the selection of an open menu or popup, in every window. They are apart from the key bindings above, so unbinding one here leaves the thread list key alone. A key is one typed character and runs menu.down, menu.up, menu.left or menu.right."),
                el("div", "desertfox-card", menu_table),
                add_button("add_menu_binding", "Add menu key", () => void (user_menu_rows.push({ keys: "", command: "", args: "" }), render_menu_bindings())),
            ),
            el(
                "section",
                undefined,
                section_heading("settings", quick_replies),
                el("p", undefined, "Keys g r 1 to g r 9 open a reply, to the sender or to the Reply-To address when the message sets one, with the text of that slot above the quote. The reply is never sent. An empty slot shows a refusal."),
                make("form", { id: "quick_replies_form", onsubmit: (event) => event.preventDefault() }, ...slots.map(quick_reply_row)),
            ),
        ];
    }

    /** Takes the stored keymap and quick replies. A quick reply read that fails leaves the slots unsaved and says so. */
    async function load(user_keymap: UserKeymap): Promise<void> {
        take_keymap(user_keymap);
        try {
            stored_quick_replies = await deps.quick_reply_store.read_all();
            quick_reply_texts = [...stored_quick_replies];
            quick_replies_loaded = true;
        } catch (error) {
            deps.say(`Could not load the quick replies: ${message_of(error)}`, true);
        }
    }

    return { sections, load, refresh_bindings, refresh_quick_replies };
}

export type KeysView = ReturnType<typeof create_keys_view>;
