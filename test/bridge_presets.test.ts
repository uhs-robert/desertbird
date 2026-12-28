import assert from "node:assert/strict";
import { test } from "node:test";
import { bridge_preset_values, current_bridge_preset } from "../src/background/config/bridge_presets.ts";
import { plan_bridge_preset } from "../src/background/config/settings_plan.ts";
import { SETTING_DEFAULTS, SETTING_NAMES, settings_with_defaults } from "../src/background/config/settings.ts";
import { SETTINGS_KEY } from "../src/background/config/store.ts";
import { set_bridge_preset } from "../src/background/handlers/settings.ts";
import { check_args } from "../vendor/desertfox/registry/check_args.ts";
import { registry } from "../src/background/commands/index.ts";
import { parse_command_line } from "../vendor/desertfox/registry/command_line.ts";

const READING = ["bridge", "bridge_share_folders", "bridge_share_headers", "bridge_share_bodies", "bridge_share_attachments", "bridge_share_attachment_files", "bridge_share_contacts"];
const BEYOND_READING = ["bridge_share_tags", "bridge_allow_drafts", "bridge_allow_actions", "bridge_allow_link_downloads"];

const values_of = (names: string[], value: boolean) => Object.fromEntries(names.map((name) => [name, value]));

test("each preset writes its own settings, and none writes the confirm prompt", () => {
    assert.deepEqual(bridge_preset_values("off"), { bridge: false });
    assert.deepEqual(bridge_preset_values("read"), { ...values_of(READING, true), ...values_of(BEYOND_READING, false) });
    assert.deepEqual(bridge_preset_values("all"), values_of([...READING, ...BEYOND_READING], true));
    const unclassified = SETTING_NAMES.filter((name) => name.startsWith("bridge") && !Object.hasOwn(bridge_preset_values("all"), name));
    assert.deepEqual(unclassified, ["bridge_allow_send", "bridge_confirm_actions"]);
});

test("every preset keeps the stored confirm choice, on or off", () => {
    for (const overrides of [{}, { bridge_confirm_actions: false }]) {
        for (const preset of ["off", "read", "all"] as const) {
            const planned = plan_bridge_preset(overrides, preset).overrides!;
            assert.equal(planned.bridge_confirm_actions, (overrides as { bridge_confirm_actions?: boolean }).bridge_confirm_actions, preset);
        }
    }
});

test("the current preset is computed from the settings", () => {
    const preset_of = (overrides: object) => current_bridge_preset(settings_with_defaults(overrides));
    assert.equal(current_bridge_preset(SETTING_DEFAULTS), "off");
    assert.equal(preset_of(values_of(BEYOND_READING, true)), "off");
    assert.equal(preset_of({ bridge: true }), "custom");
    for (const preset of ["read", "all"] as const) {
        assert.equal(preset_of(plan_bridge_preset({}, preset).overrides!), preset);
        assert.equal(preset_of({ ...plan_bridge_preset({}, preset).overrides, bridge_confirm_actions: false }), preset);
    }
    assert.equal(preset_of({ ...plan_bridge_preset({}, "all").overrides, bridge_share_bodies: false }), "custom");
});

function handler_api(granted: string[]) {
    const data: Record<string, unknown> = {};
    const toasts: string[] = [];
    let writes = 0;
    const api = {
        storage: {
            local: {
                get: async (keys: string[]) => Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
                set: async (items: Record<string, unknown>) => {
                    if (SETTINGS_KEY in items) writes++;
                    Object.assign(data, structuredClone(items));
                },
            },
            onChanged: { addListener: () => {} },
        },
        permissions: { contains: async (query: { permissions: string[] }) => query.permissions.every((name) => granted.includes(name)), request: async () => assert.fail("a command cannot ask") },
        notifications: { create: async () => "id" },
        toasts: { toast: async (_window_id: number, text: string) => (toasts.push(text), true) },
    };
    return { data, toasts, writes: () => writes, scope: { api, window_id: 3 } as never };
}

test(":bridge writes once and names the grant command of each missing permission", async () => {
    const { data, toasts, writes, scope } = handler_api([]);
    await set_bridge_preset(scope, { preset: "all" });
    assert.equal(writes(), 1);
    assert.equal((data[SETTINGS_KEY] as Record<string, unknown>).bridge_allow_actions, true);
    assert.deepEqual(toasts, ["Bridge preset is Everything. Permission not granted yet, run :permissions.grant nativeMessaging and :permissions.grant addressBooks"]);
});

test(":bridge says only the result when nothing is missing", async () => {
    const granted = handler_api(["nativeMessaging", "addressBooks"]);
    await set_bridge_preset(granted.scope, { preset: "read" });
    const off = handler_api([]);
    await set_bridge_preset(off.scope, { preset: "off" });
    assert.deepEqual([...granted.toasts, ...off.toasts], ["Bridge preset is Read mail", "Bridge preset is Off"]);
});

test(":bridge takes off, read or all", () => {
    const parsed = parse_command_line(registry, "bridge read");
    assert.equal(parsed.kind, "invocation");
    assert.equal((parsed as { invocation: { id: string } }).invocation.id, "settings.bridge");
    assert.equal(check_args(registry.get("settings.bridge")!, { preset: "custom" }).ok, false);
});
