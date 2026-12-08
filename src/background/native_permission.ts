// The `nativeMessaging` and `addressBooks` permissions are optional. The Settings page asks for them when the user saves a setting that needs them, `:permissions.grant` opens a page that asks, and every native call and every contacts search checks its permission first. `addressBooks` is one grant for reading and changing contacts, which Thunderbird does not split. `test/no_address_book_write.test.ts` limits which files may name an address-book API.

export const NATIVE_PERMISSION = "nativeMessaging";
export const ADDRESS_BOOKS_PERMISSION = "addressBooks";

/** The permissions the grant page can ask for. The names live here because this file is one of the two allowed to name `addressBooks` (`test/no_address_book_write.test.ts`). */
export const GRANTABLE_PERMISSIONS = [NATIVE_PERMISSION, ADDRESS_BOOKS_PERMISSION] as const;
export type GrantablePermission = (typeof GRANTABLE_PERMISSIONS)[number];

export const is_grantable = (value: unknown): value is GrantablePermission => (GRANTABLE_PERMISSIONS as readonly unknown[]).includes(value);

export interface PermissionsApi {
    permissions: {
        contains(query: { permissions: string[] }): Promise<boolean>;
        request(query: { permissions: string[] }): Promise<boolean>;
    };
}

/** Thrown before a native call when the permission is not granted. The message says how to grant it and can be shown as it is. */
export class NativePermissionMissing extends Error {}

export const missing_permission_message = (feature: string): string => `${feature} needs the ${NATIVE_PERMISSION} permission, which is not granted. Run :permissions.grant ${NATIVE_PERMISSION} and press Grant.`;

export async function require_native_permission(api: PermissionsApi, feature: string): Promise<void> {
    if (!(await api.permissions.contains({ permissions: [NATIVE_PERMISSION] }))) throw new NativePermissionMissing(missing_permission_message(feature));
}

/** The optional permissions a save of these settings needs, in the order they are asked for. Empty when none of the settings is on. */
export function permissions_needed(settings: { external_editor: boolean; bridge: boolean; bridge_share_contacts: boolean }): string[] {
    return [...(settings.external_editor || settings.bridge ? [NATIVE_PERMISSION] : []), ...(settings.bridge_share_contacts ? [ADDRESS_BOOKS_PERMISSION] : [])];
}

/** Asks the person. It resolves true without a prompt when every permission is already granted. It needs a user gesture, so call it first in a click handler. One request for all, so the person sees one prompt. */
export function request_permissions(api: PermissionsApi, permissions: string[]): Promise<boolean> {
    return api.permissions.request({ permissions });
}
