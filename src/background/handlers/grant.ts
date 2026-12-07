import type { CheckedArgs } from "../../../vendor/desertfox/command.ts";
import type { HandlerScope } from "./message.ts";
import { main_window_of } from "./tabs.ts";
import type { HelpApi } from "./help.ts";

export const GRANT_PAGE = "grant/grant.html";

/** The address of the grant page for one permission. The page reads the permission from the query. */
export const grant_page_url = (base: string, permission: string): string => `${base}?permission=${encodeURIComponent(permission)}`;

export interface GrantApi extends HelpApi {
    tabs: HelpApi["tabs"] & { update(tab_id: number, properties: { active: true; url?: string }): Promise<unknown> };
}

/** Opens the grant page for the permission, in the tab that already holds a grant page when there is one, so a second command never stacks tabs. */
export async function open_grant(scope: HandlerScope<GrantApi>, args: CheckedArgs): Promise<void> {
    const base = scope.api.runtime.getURL(GRANT_PAGE);
    const url = grant_page_url(base, args["permission"] as string);
    // The query string is part of the address a pattern matches, so the pattern ends in a wildcard.
    const open = (await scope.api.tabs.query({ url: `${base}*` }))[0];
    if (open?.id !== undefined) {
        if (open.windowId !== undefined) await scope.api.windows.update(open.windowId, { focused: true });
        return void (await scope.api.tabs.update(open.id, { active: true, url }));
    }
    const window_id = await main_window_of(scope.api, scope.window_id);
    await scope.api.tabs.create({ url, ...(window_id >= 0 && { windowId: window_id }) });
}
