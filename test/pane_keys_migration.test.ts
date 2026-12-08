import assert from "node:assert/strict";
import { test } from "node:test";
import { compile_effective_keymap } from "../src/background/config/keymap.ts";
import { CONFIG_VERSION, MIGRATIONS, migrate } from "../src/background/config/migrations.ts";
import { USER_KEYMAP_KEY, VERSION_KEY, create_config_store } from "../src/background/config/store.ts";

const PANE_VERSION = 3;
const FOLDER_TOGGLE_VERSION = 4;
const run_step = (normal: Record<string, unknown>, extra: Record<string, unknown> = {}) => MIGRATIONS[PANE_VERSION - 2]!({ [USER_KEYMAP_KEY]: { normal, ...extra } })[USER_KEYMAP_KEY] as { normal: Record<string, unknown> };

const OLD_NULLS = { wh: null, wl: null, wm: null, wf: null, wr: null, gm: null };

test("the config version counts the folder toggle step", () => {
    assert.equal(CONFIG_VERSION, FOLDER_TOGGLE_VERSION);
});

test("a null on each moved default moves to its new key, and the old row goes", () => {
    const { normal } = run_step({ ...OLD_NULLS, dd: null });
    assert.deepEqual(normal, { eh: null, el: null, eM: null, eF: null, er: null, em: null, dd: null });
});

test("a moved null keeps the unbinding: the new keys are gone from the compiled tree, and gm keeps the new fetch default", () => {
    const { normal } = run_step(OLD_NULLS);
    const root = compile_effective_keymap({ normal } as never).compiled.modes.normal as { children: Record<string, { children?: Record<string, unknown> }> };
    for (const key of ["h", "l", "M", "F", "r", "m"]) assert.equal(root.children["e"]?.children?.[key], undefined, `e ${key}`);
    assert.ok(root.children["e"]?.children?.["e"], "the rest of the group stays");
    assert.ok(root.children["g"]?.children?.["m"], "gm is the fetch key");
});

test("rows that are not null stay where they are, and the menu section is untouched", () => {
    const user = { wh: { id: "tab.next" }, wr: { id: "cmdline.open", args: { text: "" } }, gm: { id: "pane.focus", args: { pane: "message" } }, e: { id: "app.get_mail" } };
    const menu = { x: null };
    const result = run_step(user, { menu }) as { normal: Record<string, unknown>; menu: unknown };
    assert.deepEqual(result.normal, user);
    assert.deepEqual(result.menu, menu);
});

test("a row the user already has on the new key wins over the moved null", () => {
    const { normal } = run_step({ wh: null, eh: { id: "tab.next" } });
    assert.deepEqual(normal, { eh: { id: "tab.next" } });
});

test("a user row on bare e stays, and the compiler keeps it and drops the pane keys under it with a warning", () => {
    const { normal } = run_step({ e: { id: "app.get_mail" } });
    assert.deepEqual(normal, { e: { id: "app.get_mail" } });
    const result = compile_effective_keymap({ normal } as never);
    const root = result.compiled.modes.normal as { children: Record<string, { kind: string }> };
    assert.equal(root.children["e"]?.kind, "leaf");
    assert.ok((result.warnings ?? []).some((warning) => /"eh": "e" is already a complete binding/.test(warning)));
});

test("a keymap with no normal section, or none at all, comes back as it was", () => {
    assert.deepEqual(MIGRATIONS[PANE_VERSION - 2]!({}), {});
    const menu_only = { [USER_KEYMAP_KEY]: { menu: { x: null } } };
    assert.deepEqual(MIGRATIONS[PANE_VERSION - 2]!(menu_only), menu_only);
    const odd = { [USER_KEYMAP_KEY]: [] };
    assert.deepEqual(MIGRATIONS[PANE_VERSION - 2]!(odd), odd);
});

test("running the step again changes nothing", () => {
    const once = MIGRATIONS[PANE_VERSION - 2]!({ [USER_KEYMAP_KEY]: { normal: { ...OLD_NULLS, e: { id: "app.get_mail" }, x: null } } });
    assert.deepEqual(MIGRATIONS[PANE_VERSION - 2]!(once), once);
    const walked = migrate(once, 2);
    assert.deepEqual(walked.stored, MIGRATIONS[FOLDER_TOGGLE_VERSION - 2]!(once));
});

test("the store migrates a version 2 keymap on read and stamps the new version", async () => {
    const stored: Record<string, unknown> = { [VERSION_KEY]: 2, [USER_KEYMAP_KEY]: { normal: { ...OLD_NULLS } } };
    const api = {
        storage: {
            local: {
                get: async (keys: string[]) => Object.fromEntries(keys.filter((key) => key in stored).map((key) => [key, structuredClone(stored[key])])),
                set: async (items: Record<string, unknown>) => void Object.assign(stored, structuredClone(items)),
            },
            onChanged: { addListener: () => undefined },
        },
    };
    const config = await create_config_store(api).read();
    assert.deepEqual(config.user_keymap.normal, { eh: null, el: null, eM: null, eE: null, er: null, em: null });
    assert.equal(stored[VERSION_KEY], CONFIG_VERSION);
    assert.deepEqual((stored[USER_KEYMAP_KEY] as { normal: unknown }).normal, config.user_keymap.normal);
});

const run_folder_step = (normal: Record<string, unknown>) => MIGRATIONS[FOLDER_TOGGLE_VERSION - 2]!({ [USER_KEYMAP_KEY]: { normal } })[USER_KEYMAP_KEY] as { normal: Record<string, unknown> };

test("a null on eF moves to eE and keeps the folder toggle unbound", () => {
    const { normal } = run_folder_step({ eF: null, dd: null });
    assert.deepEqual(normal, { eE: null, dd: null });
    const root = compile_effective_keymap({ normal } as never).compiled.modes.normal as { children: Record<string, { children?: Record<string, unknown> }> };
    assert.equal(root.children["e"]?.children?.["E"], undefined);
});

test("a user binding on eF moves to eE, whatever the spelling", () => {
    const binding = { id: "tab.next" };
    assert.deepEqual(run_folder_step({ eF: binding }).normal, { eE: binding });
    assert.deepEqual(run_folder_step({ "e<S-f>": binding }).normal, { eE: binding });
});

test("a row already on eE wins, and only a null on eF goes", () => {
    assert.deepEqual(run_folder_step({ eF: null, eE: { id: "tab.next" } }).normal, { eE: { id: "tab.next" } });
    const kept = { eF: { id: "tab.prev" }, eE: { id: "tab.next" } };
    assert.deepEqual(run_folder_step(kept).normal, kept);
});

test("the folder toggle step leaves a keymap with no eF row as it was", () => {
    const keymap = { [USER_KEYMAP_KEY]: { normal: { dd: null }, menu: { x: null } } };
    assert.deepEqual(MIGRATIONS[FOLDER_TOGGLE_VERSION - 2]!(keymap), keymap);
    assert.deepEqual(MIGRATIONS[FOLDER_TOGGLE_VERSION - 2]!({}), {});
});

test("running the folder toggle step again changes nothing", () => {
    const once = MIGRATIONS[FOLDER_TOGGLE_VERSION - 2]!({ [USER_KEYMAP_KEY]: { normal: { eF: null, dd: null } } });
    assert.deepEqual(MIGRATIONS[FOLDER_TOGGLE_VERSION - 2]!(once), once);
});
