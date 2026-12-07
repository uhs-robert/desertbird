// The handlers of `:set`, `:toggle` and `:unset`. Each reads the stored overrides, plans the edit and writes the result. The write reaches `storage.onChanged`, which applies the setting as an options save does.

import { create_config_store } from "../config/store.ts";
import type { ConfigStorage, ConfigStore } from "../config/store.ts";
import { plan_set, plan_toggle, plan_unset } from "../config/settings_plan.ts";
import type { SettingPlan } from "../config/settings_plan.ts";
import type { SettingName, Settings } from "../config/settings.ts";
import { notify_refusal, notify_result } from "../notify.ts";
import type { NotificationsApi } from "../notify.ts";
import type { HandlerScope } from "./message.ts";

export type SettingsApi = ConfigStorage & NotificationsApi;

// One store per storage object: each store adds its own `onChanged` listener.
const stores = new WeakMap<object, ConfigStore>();

async function apply(scope: HandlerScope<SettingsApi>, plan: (overrides: Partial<Settings>) => SettingPlan): Promise<void> {
    const { api } = scope;
    let store = stores.get(api.storage);
    if (store === undefined) stores.set(api.storage, (store = create_config_store(api)));
    const result = plan((await store.read()).setting_overrides);
    if (result.overrides !== undefined) await store.write_settings(result.overrides);
    await (result.refused ? notify_refusal : notify_result)(api, result.toast, scope.window_id);
}

export const set_setting = (scope: HandlerScope<SettingsApi>, args: { name: string; value?: string }): Promise<void> => apply(scope, (overrides) => plan_set(overrides, args.name as SettingName, args.value ?? ""));

export const toggle_setting = (scope: HandlerScope<SettingsApi>, args: { name: string }): Promise<void> => apply(scope, (overrides) => plan_toggle(overrides, args.name as SettingName));

export const unset_setting = (scope: HandlerScope<SettingsApi>, args: { name: string }): Promise<void> => apply(scope, (overrides) => plan_unset(overrides, args.name as SettingName | "all"));
