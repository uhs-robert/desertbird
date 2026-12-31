// The Settings page: the settings in their topic groups, then the Keys, Menu keys and Quick replies sections of `keys_view.ts`. Every change saves at once and the page never draws itself again for its own saves: a storage change moves the fields in place, so the focus and the text being typed stay.

import { SETTING_KINDS } from "../background/config/settings.ts";
import type { SettingName } from "../background/config/settings.ts";
import { CONFIG_VERSION } from "../background/config/migrations.ts";
import { SETTINGS_KEY, USER_KEYMAP_KEY } from "../background/config/store.ts";
import type { Config, ConfigStore } from "../background/config/store.ts";
import { QUICK_REPLY_STORAGE_KEY } from "../background/quick_reply_store.ts";
import type { QuickReplyStore } from "../background/quick_reply_store.ts";
import type { OptionsWriteAnswer, OptionsWriteRequest } from "../shared/protocol.ts";
import { NATIVE_PERMISSION, permissions_needed, request_permissions } from "../background/native_permission.ts";
import { HOST_VERSION_STORAGE_KEY, create_host_version_store } from "../background/host_version_store.ts";
import type { RecordStorageApi } from "../background/record_store.ts";
import { HOST_INSTALL_COMMAND, HOST_TARGET_VERSION, is_host_outdated } from "../shared/host_version.ts";
import type { PermissionsApi } from "../background/native_permission.ts";
import { BRIDGE_PRESETS, BRIDGE_PRESET_LABELS, bridge_preset_values, is_bridge_setting } from "../background/config/bridge_presets.ts";
import type { BridgePreset } from "../background/config/bridge_presets.ts";
import { code_block_node, el } from "../../vendor/desertfox/dom.ts";
import { KEYS_SECTIONS, create_keys_view } from "./keys_view.ts";
import { INPUT_CLASS, commit_on_enter, make, message_of, show_problem } from "./page_form.ts";
import { section_heading, sections_from_titles } from "./sections.ts";
import type { Section } from "./sections.ts";
import { GROUPS, create_settings_session, field_rows, group_of, is_changed } from "./settings_model.ts";
import type { FieldRow, SettingsSession } from "./settings_model.ts";

const HOST_SECTION_TITLE = "Native host";
const HOST_INTRO = "An optional Linux program that the external editor and the bridge use. This command installs it. Run it again to update an older host. A newer one is left as it is.";

/** The sidebar sections of the Settings page: the topic groups, the native host, then the key sections. */
export const settings_sections = (): Section[] => [...sections_from_titles([...GROUPS.map((group) => group.title), HOST_SECTION_TITLE]), ...KEYS_SECTIONS];

/** The settings that need an optional permission when set to true. */
const PERMISSION_GATED_SETTINGS = ["external_editor", "bridge", "bridge_share_contacts"] as const;
const is_gated = (name: SettingName): name is (typeof PERMISSION_GATED_SETTINGS)[number] => (PERMISSION_GATED_SETTINGS as readonly string[]).includes(name);

type PermissionEvent = { addListener(listener: (changed: { permissions?: string[] }) => void): void };
export type PermissionEventsApi = { permissions: { onAdded: PermissionEvent; onRemoved: PermissionEvent } };

export interface SettingsViewDeps {
    store: ConfigStore;
    quick_reply_store: QuickReplyStore;
    messenger: PermissionsApi & PermissionEventsApi & RecordStorageApi & { runtime: { sendMessage(message: OptionsWriteRequest): Promise<unknown> } };
}

/** What a storage change touched: the settings, the user keymap or the quick replies. */
export const touches_settings_page = (changes: Record<string, unknown>): boolean => SETTINGS_KEY in changes || USER_KEYMAP_KEY in changes || QUICK_REPLY_STORAGE_KEY in changes;

export function create_settings_view(deps: SettingsViewDeps) {
    let session: SettingsSession | undefined;
    let loaded = false;
    let locked = false;
    let status_text = "";
    let status_is_error = false;
    let status_node: HTMLElement | undefined;
    const setting_inputs = new Map<SettingName, HTMLInputElement | HTMLSelectElement>();
    const setting_messages = new Map<SettingName, HTMLElement>();
    const setting_badges = new Map<SettingName, HTMLElement>();
    /** What changed in storage while another route was showing. The next draw of the page refreshes it. */
    const stale = { settings: false, keymap: false, quick_replies: false };

    function say(message: string, is_error = false): void {
        status_text = message;
        status_is_error = is_error;
        if (!status_node) return;
        status_node.textContent = message;
        status_node.className = is_error ? "error" : "";
    }

    /** Has the background write one change, through the same queue as `:set`. It rejects with the background's reason. */
    async function ask_background_to_write(request: OptionsWriteRequest): Promise<void> {
        const answer = (await deps.messenger.runtime.sendMessage(request)) as OptionsWriteAnswer | undefined;
        if (!answer?.ok) throw new Error(answer?.message ?? "the background page did not answer");
    }

    const keys_view = create_keys_view({ store: deps.store, quick_reply_store: deps.quick_reply_store, write: ask_background_to_write, say, is_locked: () => locked });
    const report = (action: string) => (error: unknown) => say(`Could not ${action}: ${message_of(error)}`, true);

    const host_version_store = create_host_version_store(deps.messenger);
    let outdated_line: HTMLElement | undefined;
    /** Draws can overlap, and only the newest one may write the line. */
    let host_draw = 0;

    /** Why the host counts as outdated, or "" when it does not, or when no feature that is on could use it. */
    async function outdated_text(): Promise<string> {
        const { seen_version } = await host_version_store.read();
        if (seen_version === undefined || !is_host_outdated(seen_version)) return "";
        const { external_editor, bridge } = (await deps.store.read()).settings;
        if (!(external_editor || bridge) || !(await deps.messenger.permissions.contains({ permissions: [NATIVE_PERMISSION] }))) return "";
        const installed = seen_version === null ? "it sent no version" : `installed ${seen_version}`;
        // A connected bridge keeps running the old host until the app restarts.
        const after_update = bridge ? "After the update, restart Thunderbird." : "DesertBird sees the new version at the next Ctrl+E.";
        return `Your native host is outdated: ${installed}, DesertBird wants ${HOST_TARGET_VERSION}. ${after_update}`;
    }

    function draw_host(): void {
        const draw = ++host_draw;
        void outdated_text()
            .then((text) => {
                if (draw === host_draw && outdated_line) outdated_line.textContent = text;
            })
            // The command still shows, and the page claims nothing about the host.
            .catch((error: unknown) => console.warn("desertbird: the native host version could not be read", error));
    }

    const on_permission_change = ({ permissions }: { permissions?: string[] }): void => {
        if (permissions?.includes(NATIVE_PERMISSION)) draw_host();
    };
    deps.messenger.permissions.onAdded.addListener(on_permission_change);
    deps.messenger.permissions.onRemoved.addListener(on_permission_change);

    function host_section(): HTMLElement {
        outdated_line = make("p", { id: "host_outdated", role: "status", className: "desertfox-settings-error" });
        draw_host();
        const heading = section_heading("settings", settings_sections()[GROUPS.length]!);
        return el("section", undefined, heading, el("p", undefined, HOST_INTRO), outdated_line, code_block_node(HOST_INSTALL_COMMAND, undefined));
    }

    function draw_field(name: SettingName): void {
        const field = session?.field(name);
        const input = setting_inputs.get(name);
        if (!field || !input) return;
        const text = field.draft ?? field.stored_text;
        if (SETTING_KINDS[name].kind === "boolean") (input as HTMLInputElement).checked = text === "true";
        else if (input.value !== text) input.value = text;
        // The badge follows storage, not the draft: a choice that is not saved has changed nothing.
        const changed = is_changed(name, field.stored_text);
        const badge = setting_badges.get(name)!;
        badge.hidden = !changed;
        badge.closest<HTMLElement>(".desertfox-settings-row")!.dataset.changed = String(changed);
        show_problem(input, setting_messages.get(name)!, field.error);
    }

    /** The number of the last change of each setting, so a change that waited on the permission prompt gives way to a later one. */
    const setting_attempts = new Map<SettingName, number>();

    /** Asks for the permissions in one prompt. Resolves undefined when they are granted, else the reason `subject` was not saved. */
    async function permission_refusal(subject: string, wanted: string[], retry: string): Promise<string | undefined> {
        try {
            if (await request_permissions(deps.messenger, wanted)) return undefined;
            const noun = wanted.length === 1 ? "permission, and it was not granted" : "permissions, and they were not granted";
            return `Not saved. ${subject} needs the ${wanted.join(" and ")} ${noun}. ${retry}`;
        } catch (error) {
            return `Not saved. Thunderbird did not ask for the ${wanted.join(" and ")} permission: ${message_of(error)}`;
        }
    }

    let preset_buttons: [BridgePreset, HTMLButtonElement][] = [];
    let preset_custom: HTMLElement | undefined;
    let preset_group: HTMLElement | undefined;
    let preset_message: HTMLElement | undefined;
    /** The preset picked and not stored yet, which the control shows in place of what the settings match. */
    let picked_preset: BridgePreset | undefined;
    /** As `setting_attempts`, for the preset control. A later change of one bridge setting counts too. */
    let preset_attempt = 0;

    function draw_preset(): void {
        if (!session || !preset_custom) return;
        const shown = picked_preset ?? session.bridge_preset();
        for (const [preset, button] of preset_buttons) button.setAttribute("aria-pressed", String(preset === shown));
        preset_custom.hidden = shown !== "custom";
    }

    /** Ends a pick: the control goes back to what the settings match, with the reason when nothing was written. */
    function end_preset(refusal?: string): void {
        picked_preset = undefined;
        if (preset_group && preset_message) show_problem(preset_group, preset_message, refusal);
        draw_preset();
        if (refusal !== undefined) say(refusal, true);
    }

    async function commit_preset(preset: BridgePreset): Promise<void> {
        if (!session) return;
        const attempt = ++preset_attempt;
        // The last refusal goes, and the control keeps this pick until it is stored or refused.
        picked_preset = preset;
        if (preset_group && preset_message) show_problem(preset_group, preset_message, undefined);
        draw_preset();
        const values = bridge_preset_values(preset);
        const label = BRIDGE_PRESET_LABELS[preset];
        const wanted = permissions_needed({ external_editor: false, bridge: values.bridge ?? false, bridge_share_contacts: values.bridge_share_contacts ?? false });
        if (wanted.length > 0) {
            // As for one setting: the request is the first await, and one request shows one prompt.
            const refusal = await permission_refusal(label, wanted, `Pick ${label} again and allow the prompt.`);
            if (preset_attempt !== attempt) return;
            if (refusal !== undefined) return end_preset(refusal);
        }
        // A row still waiting on its own prompt gives way from here on. Not earlier: after a denied preset that row still has to end its own prompt.
        for (const name of Object.keys(values) as SettingName[]) setting_attempts.set(name, (setting_attempts.get(name) ?? 0) + 1);
        try {
            await session.commit_preset(preset);
        } catch (error) {
            if (preset_attempt === attempt) end_preset(`Not saved. ${message_of(error)}`);
            return;
        }
        if (preset_attempt !== attempt) return;
        end_preset();
        say(`Saved. Bridge preset is ${label}.`);
    }

    async function commit_setting(name: SettingName, text: string): Promise<void> {
        if (!session) return;
        // A waiting pick gives way only to a row it would write over.
        if (is_bridge_setting(name) && (picked_preset === undefined || Object.hasOwn(bridge_preset_values(picked_preset), name))) {
            preset_attempt++;
            end_preset();
        }
        const attempt = (setting_attempts.get(name) ?? 0) + 1;
        setting_attempts.set(name, attempt);
        if (is_gated(name) && text === "true") {
            // The field keeps the choice while the prompt shows, so a refresh does not flip it back.
            session.draft(name, text);
            // The request is the first await: it needs the user gesture of the change, and a stored write first can lose it.
            const wanted = permissions_needed({ external_editor: false, bridge: false, bridge_share_contacts: false, [name]: true });
            const refusal = await permission_refusal(name, wanted, "Set it to true again and allow the prompt.");
            if (setting_attempts.get(name) !== attempt) return;
            if (refusal !== undefined) {
                session.revert(name, refusal);
                return say(refusal, true);
            }
        }
        if (await session.commit(name, text)) return say(`Saved ${name}.`);
        const field = session.field(name);
        if (field.error === undefined || field.draft !== text) return;
        const reason = field.error;
        // A box has no half-typed text worth keeping, and a ticked box reads as saved.
        if (SETTING_KINDS[name].kind === "boolean") session.revert(name, reason);
        say(reason.startsWith(`${name}:`) ? `Not saved. ${reason}` : `Not saved. ${name}: ${reason}`, true);
    }

    function setting_row({ name, label, summary, long_text }: FieldRow): HTMLElement {
        const spec = SETTING_KINDS[name];
        let input: HTMLInputElement | HTMLSelectElement;
        if (spec.kind === "boolean") {
            input = make("input", { className: INPUT_CLASS, type: "checkbox", onchange: () => void commit_setting(name, String((input as HTMLInputElement).checked)) });
        } else if (spec.kind === "choice") {
            const choices = spec.choices.map(String);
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
        input.disabled = locked;
        const message = make("p", { id: `setting_${name}_message`, className: "desertfox-settings-error" });
        input.setAttribute("aria-describedby", message.id);
        setting_inputs.set(name, input);
        setting_messages.set(name, message);
        const badge = make("span", { className: "desertfox-help-badge", textContent: "changed", title: "Differs from the built-in default" });
        setting_badges.set(name, badge);
        // The badge sits beside the label, not in it, so it is no part of the field's name and a click on it toggles nothing.
        const head = make("div", { className: "desertfox-settings-head" }, make("label", { htmlFor: input.id, textContent: label }), badge);
        const more = make("details", { className: "desertfox-settings-more" }, make("summary", { textContent: "More" }), make("p", { className: "desertfox-help-muted", textContent: long_text }));
        return make("div", { className: "desertfox-settings-row" }, head, make("small", { className: "desertfox-help-muted" }, make("code", { textContent: name })), make("p", { className: "desertfox-help-muted desertfox-settings-doc", textContent: summary }), more, input, message);
    }

    // Buttons, not a select: a closed select changes on each arrow key, which would store every preset passed on the way.
    function preset_row(): HTMLElement {
        preset_buttons = BRIDGE_PRESETS.map((preset) => [preset, make("button", { id: `bridge_preset_${preset}`, type: "button", textContent: BRIDGE_PRESET_LABELS[preset], disabled: locked, onclick: () => void commit_preset(preset) })]);
        // Plain text, since no one can pick it.
        preset_custom = make("span", { id: "bridge_preset_custom", className: "desertfox-help-muted", textContent: "Custom" });
        preset_message = make("p", { id: "bridge_preset_message", className: "desertfox-settings-error" });
        const head = make("span", { id: "bridge_preset_head", className: "desertfox-settings-head", textContent: "Preset" });
        preset_group = make("div", { id: "bridge_preset", className: "desertbird-preset-choices" }, ...preset_buttons.map(([, button]) => button), preset_custom);
        preset_group.setAttribute("role", "group");
        preset_group.setAttribute("aria-labelledby", head.id);
        preset_group.setAttribute("aria-describedby", preset_message.id);
        const { off, read, all } = BRIDGE_PRESET_LABELS;
        const summary = `${off} turns the bridge off and keeps the choices below. ${read} lets programs read folders, messages and attachments and search your address book. Under ${read}, programs can still mark mail read, star it, set reminders, create folders, save attachments to Downloads and close tabs or windows. ${all} also lets them tag, save drafts, move mail and download linked documents, which can tell the sender you opened the message. No preset changes the confirm prompt. Custom means the switches match none of these.`;
        return make("div", { className: "desertfox-settings-row" }, head, make("small", { className: "desertfox-help-muted" }, make("code", { textContent: ":bridge off|read|all" })), make("p", { className: "desertfox-help-muted desertfox-settings-doc", textContent: summary }), preset_group, preset_message);
    }

    /** One section per topic group, each with its intro and the rows of its settings. */
    function group_sections(): HTMLElement[] {
        setting_inputs.clear();
        setting_messages.clear();
        setting_badges.clear();
        const rows = field_rows();
        const titles = settings_sections();
        return GROUPS.map((group, index) =>
            el("section", undefined, section_heading("settings", titles[index]!), el("p", undefined, group.intro), ...(group.title === "Bridge" ? [preset_row()] : []), ...rows.filter((row) => group_of(row.name) === group).map(setting_row)),
        );
    }

    async function refresh_stale(): Promise<void> {
        const due = { ...stale };
        stale.settings = stale.keymap = stale.quick_replies = false;
        if (due.settings) await session?.refresh(async () => (await deps.store.read()).setting_overrides);
        if (due.keymap) await keys_view.refresh_bindings();
        if (due.quick_replies) await keys_view.refresh_quick_replies();
    }

    /** The page body. A page opened before the first read ended shows only the status line. */
    function page(): HTMLElement[] {
        status_node = make("p", { id: "status", role: "status", textContent: status_text, className: status_is_error ? "error" : "" });
        if (!loaded) return [status_node];
        const form = make("form", { id: "settings_form", onsubmit: (event) => event.preventDefault() }, ...group_sections());
        const body = [form, host_section(), ...keys_view.sections(), status_node];
        for (const name of setting_inputs.keys()) draw_field(name);
        draw_preset();
        if (stale.settings || stale.keymap || stale.quick_replies) void refresh_stale().catch(report("refresh"));
        return body;
    }

    /** Takes the config the page reads once at the start and the quick replies from their store. */
    async function load(config: Config): Promise<void> {
        session = create_settings_session(config.setting_overrides, {
            write: (name, text) => ask_background_to_write({ type: "options.set_setting", name, text }),
            write_preset: (preset) => ask_background_to_write({ type: "options.set_bridge_preset", preset }),
            on_change: (name) => {
                if (name === undefined) setting_inputs.forEach((_input, each) => draw_field(each));
                else draw_field(name);
                draw_preset();
            },
        });
        // A write would put newer data in the old shape under the newer stamp, so the page only shows it.
        locked = config.stored_version > CONFIG_VERSION;
        if (locked) say("These settings were saved by a newer DesertBird. This version shows them and cannot save.", true);
        await keys_view.load(config.user_keymap);
        // A change that arrived while the load awaited sits in the stale flags, and the first draw of the page refreshes it.
        loaded = true;
    }

    /** Says why the page could not load, in the place the page shows. */
    const fail = (error: unknown): void => say(`Could not load: ${message_of(error)}`, true);

    /** Follows a storage change. While the page shows, it refreshes at once and in place. While another route shows, it only notes what is stale. */
    function follow(changes: Record<string, unknown>, is_shown: boolean): void {
        stale.settings ||= SETTINGS_KEY in changes;
        stale.keymap ||= USER_KEYMAP_KEY in changes;
        stale.quick_replies ||= QUICK_REPLY_STORAGE_KEY in changes;
        if (!is_shown || !loaded) return;
        void refresh_stale().catch(report("refresh"));
        // A route that was not shown draws the line again with the page.
        if (SETTINGS_KEY in changes || HOST_VERSION_STORAGE_KEY in changes) draw_host();
    }

    return { page, load, follow, fail };
}

export type SettingsView = ReturnType<typeof create_settings_view>;
