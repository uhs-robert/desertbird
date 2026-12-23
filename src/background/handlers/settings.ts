// The handlers of `:set`, `:toggle`, `:unset` and `:bridge`. Each reads the stored overrides, plans the edit and writes the result. The write reaches `storage.onChanged`, which applies the setting as an options save does.

import { edit_overrides } from "../config/store.ts";
import type { ConfigStorage } from "../config/store.ts";
import { plan_bridge_preset, plan_set, plan_toggle, plan_unset } from "../config/settings_plan.ts";
import type { SettingPlan } from "../config/settings_plan.ts";
import type { SettingName, Settings } from "../config/settings.ts";
import { bridge_preset_values } from "../config/bridge_presets.ts";
import type { BridgePreset } from "../config/bridge_presets.ts";
import { permissions_needed } from "../native_permission.ts";
import type { PermissionsApi } from "../native_permission.ts";
import { notify_refusal, notify_result } from "../notify.ts";
import type { NotificationsApi } from "../notify.ts";
import type { HandlerScope } from "./message.ts";

export type SettingsApi = ConfigStorage & NotificationsApi;

async function apply(scope: HandlerScope<SettingsApi>, plan: (overrides: Partial<Settings>) => SettingPlan): Promise<void> {
    const { api } = scope;
    const result = await edit_overrides(api, plan);
    await (result.refused ? notify_refusal : notify_result)(api, result.toast, scope.window_id);
}

export const set_setting = (scope: HandlerScope<SettingsApi>, args: { name: string; value?: string }): Promise<void> => apply(scope, (overrides) => plan_set(overrides, args.name as SettingName, args.value === "" ? undefined : args.value));

export const toggle_setting = (scope: HandlerScope<SettingsApi>, args: { name: string }): Promise<void> => apply(scope, (overrides) => plan_toggle(overrides, args.name as SettingName));

export const unset_setting = (scope: HandlerScope<SettingsApi>, args: { name: string }): Promise<void> => apply(scope, (overrides) => plan_unset(overrides, args.name as SettingName | "all"));

/** A command line cannot ask for a permission, so the toast names the grant command of each one the preset needs and lacks. */
export async function set_bridge_preset(scope: HandlerScope<SettingsApi & PermissionsApi>, args: { preset: string }): Promise<void> {
    const { api, window_id } = scope;
    const preset = args.preset as BridgePreset;
    const { toast } = await edit_overrides(api, (overrides) => plan_bridge_preset(overrides, preset));
    const { bridge = false, bridge_share_contacts = false } = bridge_preset_values(preset);
    const commands: string[] = [];
    for (const permission of permissions_needed({ external_editor: false, bridge, bridge_share_contacts })) {
        if (!(await api.permissions.contains({ permissions: [permission] }))) commands.push(`:permissions.grant ${permission}`);
    }
    await notify_result(api, commands.length === 0 ? toast : `${toast}. Permission not granted yet, run ${commands.join(" and ")}`, window_id);
}
