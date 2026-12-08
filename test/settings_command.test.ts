import assert from "node:assert/strict";
import { test } from "node:test";
import { create_completer } from "../src/background/cmdline/completion.ts";
import { create_router } from "../src/background/router.ts";
import type { RouterApi } from "../src/background/router.ts";
import { toggle_new_mail_notify } from "../src/background/new_mail_notify.ts";
import { registry } from "../src/background/commands/index.ts";
import { SETTING_DEFAULTS, SETTING_KINDS, SETTING_NAMES, expectation_of, parse_setting_text, setting_to_text } from "../src/background/config/settings.ts";
import { plan_set, plan_toggle, plan_unset } from "../src/background/config/settings_plan.ts";
import { SETTINGS_KEY } from "../src/background/config/store.ts";
import { set_setting, toggle_setting, unset_setting } from "../src/background/handlers/settings.ts";
import type { SettingsApi } from "../src/background/handlers/settings.ts";
import { check_args } from "../vendor/desertfox/registry/check_args.ts";
import { parse_command_line } from "../vendor/desertfox/registry/command_line.ts";

const parse = (text: string) => parse_command_line(registry, text);

function args_of(text: string): Record<string, unknown> | undefined {
    const parsed = parse(text);
    assert.equal(parsed.kind, "invocation", text);
    return (parsed as { invocation: { args?: Record<string, unknown> } }).invocation.args;
}

test("a list takes spaces, commas and [] on the line", () => {
    assert.deepEqual(parse_setting_text("statusbar_widgets", "position folder"), { value: ["position", "folder"] });
    assert.deepEqual(parse_setting_text("statusbar_widgets", "position, folder"), { value: ["position", "folder"] });
    assert.deepEqual(parse_setting_text("statusbar_widgets", "[]"), { value: [] });
    assert.deepEqual(parse_setting_text("which_key_skip", "gu x"), { value: ["gu", "x"] });
});

test("a line and the hint letters never split", () => {
    assert.deepEqual(parse_setting_text("cmdline_prompt", "$ "), { value: "$ " });
    assert.deepEqual(parse_setting_text("hint_letters", "asdf"), { value: "asdf" });
});

test("the three commands parse", () => {
    assert.deepEqual(args_of("set ui_style terminal"), { name: "ui_style", value: "terminal" });
    assert.deepEqual(args_of("set toast_ms 1000"), { name: "toast_ms", value: "1000" });
    assert.deepEqual(args_of("set toast_ms"), { name: "toast_ms" });
    assert.deepEqual(args_of("toggle notify_new_mail"), { name: "notify_new_mail" });
    assert.deepEqual(args_of("unset all"), { name: "all" });
    assert.deepEqual(args_of('set cmdline_prompt "$ "'), { name: "cmdline_prompt", value: "$ " });
});

test("the validator refuses an unknown name, a bad value and a toggle of a non-boolean", () => {
    const check = (id: string, args: Record<string, unknown>) => check_args(registry.get(id)!, args);
    assert.equal(check("settings.set", { name: "nope", value: "1" }).ok, false);
    assert.equal(check("settings.set", { name: "toast_ms", value: "5" }).ok, false);
    assert.equal(check("settings.set", { name: "toast_ms", value: "1000" }).ok, true);
    assert.equal(check("settings.set", { name: "ui_style" }).ok, true);
    assert.equal(check("settings.toggle", { name: "toast_ms" }).ok, false);
    assert.equal(check("settings.toggle", { name: "notify_new_mail" }).ok, true);
    assert.equal(check("settings.unset", { name: "all" }).ok, true);
    assert.equal(check("settings.unset", { name: "nope" }).ok, false);
});

test("plan_set writes a value, drops one equal to the default and shows with no value", () => {
    const set = plan_set({}, "toast_ms", "1000");
    assert.deepEqual(set.overrides, { toast_ms: 1000 });
    assert.deepEqual(plan_set({ toast_ms: 1000 }, "toast_ms", String(SETTING_DEFAULTS.toast_ms)).overrides, {});
    const shown = plan_set({ toast_ms: 1000 }, "toast_ms", undefined);
    assert.equal(shown.overrides, undefined);
    assert.match(shown.toast, /toast_ms is 1000, default/);
    assert.match(plan_set({}, "toast_ms", undefined).toast, /, the default$/);
    assert.equal(plan_set({}, "toast_ms", "5").refused, true);
});

test("plan_toggle flips from the default and from an override, and refuses a non-boolean", () => {
    assert.deepEqual(plan_toggle({}, "notify_new_mail").overrides, { notify_new_mail: true });
    assert.deepEqual(plan_toggle({ notify_new_mail: true }, "notify_new_mail").overrides, {});
    assert.equal(plan_toggle({}, "toast_ms").refused, true);
});

test("plan_unset drops one override or all of them", () => {
    assert.deepEqual(plan_unset({ toast_ms: 1000, theme: "dark" }, "toast_ms").overrides, { theme: "dark" });
    assert.equal(plan_unset({}, "toast_ms").overrides, undefined);
    assert.deepEqual(plan_unset({ toast_ms: 1000, theme: "dark" }, "all"), { toast: "Cleared 2 edited settings", overrides: {} });
    assert.equal(plan_unset({}, "all").toast, "No settings are edited");
});

function handler_api(data: Record<string, unknown> = {}, options: { late_changed?: boolean } = {}) {
    const toasts: { text: string; is_error: boolean }[] = [];
    const listeners: ((changes: Record<string, unknown>, area: string) => void)[] = [];
    const api: SettingsApi = {
        storage: {
            local: {
                get: async (keys) => Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
                set: async (items) => {
                    Object.assign(data, structuredClone(items));
                    const fire = () => listeners.forEach((listener) => listener(Object.fromEntries(Object.keys(items).map((key) => [key, {}])), "local"));
                    // Thunderbird may deliver onChanged on a later task than the one that resolves the write.
                    if (options.late_changed) setTimeout(fire, 5);
                    else fire();
                },
            },
            onChanged: { addListener: (listener) => void listeners.push(listener) },
        },
        notifications: { create: async () => "id" },
        toasts: { toast: async (_window_id, text, is_error) => (toasts.push({ text, is_error }), true) },
    };
    return { api, data, toasts, scope: { api, window_id: 3 } as never };
}

test("set, toggle and unset write the override map and toast", async () => {
    const { data, toasts, scope } = handler_api();
    await set_setting(scope, { name: "ui_style", value: "terminal" });
    assert.deepEqual(data[SETTINGS_KEY], { ui_style: "terminal" });
    await toggle_setting(scope, { name: "notify_new_mail" });
    assert.deepEqual(data[SETTINGS_KEY], { ui_style: "terminal", notify_new_mail: true });
    await unset_setting(scope, { name: "ui_style" });
    assert.deepEqual(data[SETTINGS_KEY], { notify_new_mail: true });
    await unset_setting(scope, { name: "all" });
    assert.deepEqual(data[SETTINGS_KEY], {});
    assert.deepEqual(toasts.map((toast) => toast.text), ["ui_style is terminal", "notify_new_mail is true", `ui_style is back to the default, ${SETTING_DEFAULTS.ui_style}`, "Cleared 1 edited setting"]);
});

test("a refused value writes nothing and toasts as an error", async () => {
    const { data, toasts, scope } = handler_api();
    await set_setting(scope, { name: "toast_ms", value: "5" });
    assert.equal(SETTINGS_KEY in data, false);
    assert.equal(toasts[0]?.is_error, true);
});

test("completion offers the setting names, then the values of a boolean, a choice and a choice list", async () => {
    const sources = { key_trees: async () => ({}) as never, folders: async () => [], tags: async () => [], tabs: async () => [] };
    const complete = create_completer(registry, sources);
    const session = { window_id: 3, message_ids: [] };
    const names = async (text: string) => (await complete(text, text.length, session)).rows.map((row) => row.name);
    assert.ok((await names("set ")).includes("ui_style"));
    assert.deepEqual((await names("set notify_new_mail ")).sort(), ["false", "true"]);
    assert.ok((await names("set ui_style ")).includes("terminal"));
    assert.deepEqual((await names("set statusbar_widgets folder ")).sort(), ["folder", "position"]);
    assert.deepEqual(await names("set toast_ms "), []);
    assert.ok(!(await names("toggle ")).includes("toast_ms"));
    assert.ok((await names("unset ")).includes("all"));
});

test("the name rows of set, toggle and unset carry each expectation, and the all row and the value rows carry none", async () => {
    const sources = { key_trees: async () => ({}) as never, folders: async () => [], tags: async () => [], tabs: async () => [] };
    const complete = create_completer(registry, sources);
    const session = { window_id: 3, message_ids: [] };
    const rows_of = async (text: string) => (await complete(text, text.length, session)).rows;
    const boolean_names = SETTING_NAMES.filter((name) => SETTING_KINDS[name].kind === "boolean");
    for (const [command, names] of [["set", SETTING_NAMES], ["toggle", boolean_names], ["unset", SETTING_NAMES]] as const) {
        const rows = await rows_of(`${command} `);
        for (const name of names) assert.equal(rows.find((row) => row.name === name)?.description, expectation_of(name), `${command} ${name}`);
    }
    assert.equal((await rows_of("unset ")).find((row) => row.name === "all")?.description, "");
    assert.deepEqual((await rows_of("set notify_new_mail ")).map((row) => row.description).sort(), ["", "default"]);
});

test("a value of only spaces is set, not shown", async () => {
    assert.deepEqual(plan_set({}, "cmdline_prompt", " ").overrides, { cmdline_prompt: " " });
    assert.deepEqual(args_of('set cmdline_prompt " "'), { name: "cmdline_prompt", value: " " });
    const { data, scope } = handler_api();
    await set_setting(scope, { name: "cmdline_prompt", value: " " });
    assert.deepEqual(data[SETTINGS_KEY], { cmdline_prompt: " " });
});

test("two commands at once keep both changes", async () => {
    const { data, scope } = handler_api();
    await Promise.all([set_setting(scope, { name: "ui_style", value: "terminal" }), toggle_setting(scope, { name: "notify_new_mail" }), unset_setting(scope, { name: "theme" })]);
    assert.deepEqual(data[SETTINGS_KEY], { ui_style: "terminal", notify_new_mail: true });
});

test("a list shows as text and parses back to the same list", () => {
    const lists = SETTING_NAMES.filter((name) => ["list", "key_list", "choice_list"].includes(SETTING_KINDS[name].kind));
    assert.ok(lists.length >= 2);
    for (const name of lists) assert.deepEqual(parse_setting_text(name, setting_to_text(name, SETTING_DEFAULTS[name])), { value: SETTING_DEFAULTS[name] }, name);
    for (const sample of [["g<Space>u", "<C-w>x"], ["gu"]]) assert.deepEqual(parse_setting_text("which_key_skip", setting_to_text("which_key_skip", sample)), { value: sample });
});

test("a whitespace-only value reaches the handler through the router, and an omitted one still shows", async () => {
    const { api, data, toasts } = handler_api();
    const run = (args: Record<string, unknown>) => create_router(registry, api as unknown as RouterApi).run({ command: "settings.set", args: args as never, count: 1, windowId: 3, messageIds: [] });
    await run({ name: "cmdline_prompt", value: " " });
    assert.deepEqual(data[SETTINGS_KEY], { cmdline_prompt: " " });
    await run({ name: "cmdline_prompt" });
    assert.match(toasts.at(-1)?.text ?? "", /^cmdline_prompt is  , default/);
    assert.deepEqual(data[SETTINGS_KEY], { cmdline_prompt: " " });
});

test("a :set racing notify.toggle keeps both changes", async () => {
    const { data, scope } = handler_api();
    await Promise.all([set_setting(scope, { name: "ui_style", value: "terminal" }), toggle_new_mail_notify(scope), unset_setting(scope, { name: "theme" })]);
    assert.deepEqual(data[SETTINGS_KEY], { ui_style: "terminal", notify_new_mail: true });
});

test("queued edits keep every change when onChanged arrives after the write resolves", async () => {
    const { data, scope } = handler_api({}, { late_changed: true });
    await Promise.all([set_setting(scope, { name: "ui_style", value: "terminal" }), toggle_setting(scope, { name: "notify_new_mail" }), set_setting(scope, { name: "toast_ms", value: "1000" })]);
    assert.deepEqual(data[SETTINGS_KEY], { ui_style: "terminal", notify_new_mail: true, toast_ms: 1000 });
});
