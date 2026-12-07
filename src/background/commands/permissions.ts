import { open_grant } from "../handlers/grant.ts";
import type { GrantApi } from "../handlers/grant.ts";
import { GRANTABLE_PERMISSIONS } from "../native_permission.ts";
import { needing, scoped } from "./define.ts";
import type { CommandGroup } from "./define.ts";

export const permissions: CommandGroup = {
    commands: needing("tab", {
        "permissions.grant": {
            bridge: false,
            runs_in: "background",
            needs: ["main"],
            label: "Grant a permission",
            intent: "Open a page with a Grant button for an optional permission. Thunderbird asks only after a click.",
            params: [{ name: "permission", type: "string", main: true, values: [...GRANTABLE_PERMISSIONS], strict: true, description: "Name the permission to grant." }],
            run: scoped<GrantApi>(open_grant),
        },
    }),
    normal_keys: {},
};
