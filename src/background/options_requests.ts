// The writes of the options page. The page sends each change here, so its setting writes and those of `:set`, `:toggle`, `:unset` and `notify.toggle` share one edit queue in one page. Two such queues, one per page, could each read the stored map before the other wrote it, and the later write would drop the other's change. The sender is checked by its page address, as for the popup.

import { keep_chain } from "../shared/swallow.ts";
import type { OptionsWriteAnswer, OptionsWriteRequest } from "../shared/protocol.ts";
import { SETTING_NAMES } from "./config/settings.ts";
import type { SettingName } from "./config/settings.ts";
import type { SettingPlan } from "./config/settings_plan.ts";
import { sanitize_user_keymap } from "./config/keymap.ts";
import type { UserKeymap } from "./config/keymap.ts";
import { QUICK_REPLY_SLOT_COUNT } from "./quick_reply_store.ts";

export const OPTIONS_PAGE = "options/options.html";

export interface OptionsRequestDeps {
    /** The address of the options page. Only a message from that page writes. */
    options_url(): string;
    /** Plans `:set name text` on the stored overrides and writes it through the edit queue. */
    set_setting(name: SettingName, text: string): Promise<SettingPlan>;
    set_keymap(user_keymap: UserKeymap): Promise<void>;
    set_quick_reply(slot: number, text: string): Promise<void>;
}

type Sender = { url?: string };

const refused = (message: string): OptionsWriteAnswer => ({ ok: false, message });

/** Answers a runtime message of the options page, or returns undefined for a message that is not one. */
export function create_options_requests(deps: OptionsRequestDeps): (message: unknown, sender: Sender) => Promise<OptionsWriteAnswer> | undefined {
    // The page sends one whole keymap per change, so the writes keep the order of the changes and the last one stays.
    let keymap_queue: Promise<void> = Promise.resolve();
    const queue_keymap = (user_keymap: UserKeymap) => {
        const run = keymap_queue.then(() => deps.set_keymap(user_keymap));
        keymap_queue = keep_chain(run);
        return run;
    };

    async function write(request: OptionsWriteRequest): Promise<OptionsWriteAnswer> {
        switch (request.type) {
            case "options.set_setting": {
                if (!(SETTING_NAMES as string[]).includes(request.name) || typeof request.text !== "string") return refused("not a setting");
                const planned = await deps.set_setting(request.name as SettingName, request.text);
                return planned.refused ? refused(planned.toast) : { ok: true };
            }
            case "options.set_keymap":
                await queue_keymap(sanitize_user_keymap(request.user_keymap));
                return { ok: true };
            case "options.set_quick_reply":
                if (!Number.isInteger(request.slot) || request.slot < 1 || request.slot > QUICK_REPLY_SLOT_COUNT || typeof request.text !== "string") return refused("not a quick reply slot");
                await deps.set_quick_reply(request.slot, request.text);
                return { ok: true };
        }
    }

    return (message, sender) => {
        const request = message as OptionsWriteRequest | null;
        if (request?.type !== "options.set_setting" && request?.type !== "options.set_keymap" && request?.type !== "options.set_quick_reply") return undefined;
        if (sender.url?.split(/[?#]/)[0] !== deps.options_url()) return Promise.resolve(refused("only the options page writes options"));
        // A store refusal, such as the lock on settings a newer DesertBird saved, goes back to the page as its message.
        return write(request).catch((error: unknown) => refused(error instanceof Error ? error.message : String(error)));
    };
}
