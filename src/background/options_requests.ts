// The writes of the Settings page. The page sends each change here, so its setting writes and those of `:set`, `:toggle`, `:unset` and `notify.toggle` share one edit queue in one page. Two such queues, one per page, could each read the stored map before the other wrote it, and the later write would drop the other's change. The sender is checked by its page address, as for the command line and hud pages.

import type { OptionsWriteAnswer, OptionsWriteRequest } from "../shared/protocol.ts";
import { SETTING_NAMES } from "./config/settings.ts";
import type { SettingName } from "./config/settings.ts";
import type { SettingPlan } from "./config/settings_plan.ts";
import { BRIDGE_PRESETS } from "./config/bridge_presets.ts";
import type { BridgePreset } from "./config/bridge_presets.ts";
import { sanitize_user_keymap } from "./config/keymap.ts";
import type { UserKeymap } from "./config/keymap.ts";
import { QUICK_REPLY_SLOT_COUNT } from "./quick_reply_store.ts";
import { HELP_SITE } from "./handlers/help.ts";

/** The Settings page is a route of the help site, so the sender check takes the whole site. The Home and Commands routes pass it too, and they send no `options.*` message. */
export const SETTINGS_PAGE = HELP_SITE;

export interface OptionsRequestDeps {
    /** Whether the message comes from the Settings page. Only that page writes. */
    from_settings_page(sender: Sender): boolean;
    /** Plans `:set name text` on the stored overrides and writes it through the edit queue. */
    set_setting(name: SettingName, text: string): Promise<SettingPlan>;
    /** Plans a bridge preset on the stored overrides and writes it through the edit queue. */
    set_bridge_preset(preset: BridgePreset): Promise<SettingPlan>;
    set_keymap(user_keymap: UserKeymap): Promise<void>;
    set_quick_reply(slot: number, text: string): Promise<void>;
}

export type Sender = { url?: string };

const refused = (message: string): OptionsWriteAnswer => ({ ok: false, message });

/** Answers a runtime message of the Settings page, or returns undefined for a message that is not one. */
export function create_options_requests(deps: OptionsRequestDeps): (message: unknown, sender: Sender) => Promise<OptionsWriteAnswer> | undefined {
    async function write(request: OptionsWriteRequest): Promise<OptionsWriteAnswer> {
        switch (request.type) {
            case "options.set_setting": {
                if (!(SETTING_NAMES as string[]).includes(request.name) || typeof request.text !== "string") return refused("not a setting");
                const planned = await deps.set_setting(request.name as SettingName, request.text);
                return planned.refused ? refused(planned.toast) : { ok: true };
            }
            case "options.set_bridge_preset":
                if (!(BRIDGE_PRESETS as readonly string[]).includes(request.preset)) return refused("not a bridge preset");
                await deps.set_bridge_preset(request.preset as BridgePreset);
                return { ok: true };
            case "options.set_keymap":
                // The page waits for each answer before it sends the next keymap, so the writes keep the order of the changes.
                await deps.set_keymap(sanitize_user_keymap(request.user_keymap));
                return { ok: true };
            case "options.set_quick_reply":
                if (!Number.isInteger(request.slot) || request.slot < 1 || request.slot > QUICK_REPLY_SLOT_COUNT || typeof request.text !== "string") return refused("not a quick reply slot");
                await deps.set_quick_reply(request.slot, request.text);
                return { ok: true };
        }
    }

    return (message, sender) => {
        const request = message as OptionsWriteRequest | null;
        if (request?.type !== "options.set_setting" && request?.type !== "options.set_bridge_preset" && request?.type !== "options.set_keymap" && request?.type !== "options.set_quick_reply") return undefined;
        if (!deps.from_settings_page(sender)) return Promise.resolve(refused("only the settings page writes settings"));
        // A store refusal, such as the lock on settings a newer DesertBird saved, goes back to the page as its message.
        return write(request).catch((error: unknown) => refused(error instanceof Error ? error.message : String(error)));
    };
}
