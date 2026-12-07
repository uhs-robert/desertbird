// The grant page without the DOM: which permission the address names, the words shown for it and the outcome of a request.

import { ADDRESS_BOOKS_PERMISSION, NATIVE_PERMISSION, is_grantable } from "../background/native_permission.ts";
import type { GrantablePermission } from "../background/native_permission.ts";

export interface GrantCopy {
    title: string;
    explanation: string;
}

export const COPY: Record<GrantablePermission, GrantCopy> = {
    [NATIVE_PERMISSION]: { title: "Allow the native host", explanation: "DesertBird needs this permission to talk to the native host: the external editor and the bridge." },
    [ADDRESS_BOOKS_PERMISSION]: { title: "Allow the address book", explanation: "The bridge needs this permission to read and change your address book when you share it." },
};

export type GrantOutcome = "granted" | "declined" | "failed";

export interface GrantApi {
    permissions: { request(query: { permissions: string[] }): Promise<boolean> };
}

/** The permission a page address names, or undefined for any other query. */
export function permission_of_search(search: string): GrantablePermission | undefined {
    const value = new URLSearchParams(search).get("permission");
    return is_grantable(value) ? value : undefined;
}

export const OUTCOME_TEXT: Record<GrantOutcome, string> = {
    granted: "Granted. You can close this tab.",
    declined: "Not granted. Press the button to ask again.",
    failed: "Thunderbird refused the request. Press the button to try again.",
};

/** Asks Thunderbird. Call it first in the click handler: the prompt needs the click. */
export async function ask_for_permission(api: GrantApi, permission: GrantablePermission): Promise<GrantOutcome> {
    try {
        return (await api.permissions.request({ permissions: [permission] })) ? "granted" : "declined";
    } catch {
        return "failed";
    }
}
