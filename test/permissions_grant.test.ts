import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { registry } from "../src/background/commands/index.ts";
import { create_router } from "../src/background/router.ts";
import type { RouterApi } from "../src/background/router.ts";
import { COPY, OUTCOME_TEXT, ask_for_permission, permission_of_search } from "../src/grant/model.ts";
import { GRANTABLE_PERMISSIONS } from "../src/background/native_permission.ts";

const fake_api = (calls: string[], open: { id: number; windowId: number }[] = []) => ({
    runtime: { getURL: (path: string) => `moz-extension://x/${path}` },
    tabs: {
        query: async (query: object) => (calls.push(`query ${JSON.stringify(query)}`), open),
        create: async (properties: object) => void calls.push(`create ${JSON.stringify(properties)}`),
        update: async (id: number, properties: object) => void calls.push(`update ${id} ${JSON.stringify(properties)}`),
    },
    windows: {
        get: async (window_id: number) => ({ type: window_id === 6 ? "messageDisplay" : "normal" }),
        getAll: async () => [{ id: 2 }],
        update: async (window_id: number) => void calls.push(`focus ${window_id}`),
    },
    notifications: { create: async () => "n" },
    keys: undefined,
});

const run = (api: object, args: Record<string, string>, window_id = 4) => create_router(registry, api as unknown as RouterApi).run({ command: "permissions.grant", args, count: 1, windowId: window_id, messageIds: [] });

test("permissions.grant opens the grant page with the permission in the query", async () => {
    const calls: string[] = [];
    await run(fake_api(calls), { permission: "nativeMessaging" });
    assert.deepEqual(calls, ['query {"url":"moz-extension://x/grant/grant.html*"}', 'create {"url":"moz-extension://x/grant/grant.html?permission=nativeMessaging","windowId":4}']);
});

test("permissions.grant reuses an open grant tab: it focuses the window and points the tab at the new permission", async () => {
    const calls: string[] = [];
    await run(fake_api(calls, [{ id: 9, windowId: 5 }]), { permission: "addressBooks" });
    assert.deepEqual(calls.slice(1), ["focus 5", 'update 9 {"active":true,"url":"moz-extension://x/grant/grant.html?permission=addressBooks"}']);
});

test("permissions.grant from a message window opens in the first main window", async () => {
    const calls: string[] = [];
    await run(fake_api(calls), { permission: "addressBooks" }, 6);
    assert.deepEqual(calls.slice(1), ["focus 2", 'create {"url":"moz-extension://x/grant/grant.html?permission=addressBooks","windowId":2}']);
});

test("the permission param is a strict string over the two grantable permissions, so the validator rejects any other name", () => {
    const param = registry.get("permissions.grant")?.params?.[0];
    assert.deepEqual(param?.type === "string" && param.strict === true ? param.values : undefined, ["nativeMessaging", "addressBooks"]);
    assert.deepEqual([...GRANTABLE_PERMISSIONS], ["nativeMessaging", "addressBooks"]);
});

test("the page reads the permission from its address and ignores any other value", () => {
    assert.equal(permission_of_search("?permission=addressBooks"), "addressBooks");
    assert.equal(permission_of_search("?permission=tabs"), undefined);
    assert.equal(permission_of_search(""), undefined);
    for (const permission of GRANTABLE_PERMISSIONS) assert.ok(COPY[permission].title.length > 0 && COPY[permission].explanation.length > 0);
});

test("a request answers granted, declined or failed, and asks for the one permission", async () => {
    const asked: string[][] = [];
    const api = (answer: boolean | Error) => ({ permissions: { request: async (query: { permissions: string[] }) => (asked.push(query.permissions), answer instanceof Error ? Promise.reject(answer) : answer) } });
    assert.equal(await ask_for_permission(api(true), "nativeMessaging"), "granted");
    assert.equal(await ask_for_permission(api(false), "addressBooks"), "declined");
    assert.equal(await ask_for_permission(api(new Error("no gesture")), "addressBooks"), "failed");
    assert.deepEqual(asked, [["nativeMessaging"], ["addressBooks"], ["addressBooks"]]);
    assert.equal(Object.keys(OUTCOME_TEXT).length, 3);
});

// The window runtimes cannot label a remote add-on page or run keys in it, so without the page script `f` and every other key is dead on the grant page.
test("the grant page loads the page key script, after the matcher it reads", () => {
    const scripts = [...readFileSync("src/grant/grant.html", "utf8").matchAll(/<script src="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(scripts, ["../content/key_matcher.js", "../content/page_keys.js", "grant.js"]);
});
