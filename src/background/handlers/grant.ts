import type { CheckedArgs } from "../../../vendor/desertfox/command.ts";
import type { HandlerScope } from "./message.ts";
import { open_own_page } from "./help.ts";
import type { HelpApi } from "./help.ts";

export const GRANT_PAGE = "grant/grant.html";

/** The address of the grant page for one permission. The page reads the permission from the query. */
export const grant_page_url = (base: string, permission: string): string => `${base}?permission=${encodeURIComponent(permission)}`;

/** Opens the grant page for the permission, in the tab that already holds a grant page when there is one, so a second command never stacks tabs. */
export async function open_grant(scope: HandlerScope<HelpApi>, args: CheckedArgs): Promise<void> {
    const base = scope.api.runtime.getURL(GRANT_PAGE);
    // The query string is part of the address a pattern matches, so the pattern ends in a wildcard.
    await open_own_page(scope, grant_page_url(base, args["permission"] as string), `${base}*`);
}
