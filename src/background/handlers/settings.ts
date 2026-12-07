// The handlers of `:set`, `:toggle` and `:unset`. Each reads the stored overrides, plans the edit and writes the result. The write reaches `storage.onChanged`, which applies the setting as an options save does.

import { edit_overrides } from "../config/store.ts";
import type { ConfigStorage } from "../config/store.ts";
import { plan_set, plan_toggle, plan_unset } from "../config/settings_plan.ts";
import type { SettingPlan } from "../config/settings_plan.ts";
import type { SettingName, Settings } from "../config/settings.ts";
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
