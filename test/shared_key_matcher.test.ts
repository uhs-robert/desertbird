import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import * as key_matcher from "../src/shared/key_matcher.ts";
import { COMPILED_KEYMAP_VERSION } from "../vendor/desertfox/prefix_tree.ts";
import type * as SharedKeyMatcher from "../src/chrome/shared_key_matcher.ts";
import type * as SharedPaneFocus from "../src/chrome/shared_pane_focus.ts";
import { add_on_load as stub_add_on_load, stub_platform } from "./chrome_stubs.ts";

// Each bundle that loads the stand-in has its own copy of it, so each import here takes a URL of its own and gets a fresh module scope, as `keys.js` and `pages.js` do.
let scope_count = 0;
const bundle_scope = async (): Promise<typeof SharedKeyMatcher> => (await import(new URL(`../src/chrome/shared_key_matcher.ts?scope=${++scope_count}`, import.meta.url).href)) as typeof SharedKeyMatcher;

interface Platform {
    substitutions: [string, unknown][];
    imports: string[];
    /** The module cache of Gecko: one instance per URL, for the whole process. */
    modules: Map<string, object>;
}

let platform: Platform;
const globals = globalThis as Record<string, unknown>;
const before_globals = { ChromeUtils: globals["ChromeUtils"], Services: globals["Services"], Ci: globals["Ci"] };

beforeEach(() => {
    const state: Platform = { substitutions: [], imports: [], modules: new Map() };
    platform = state;
    globals["Ci"] = { nsIResProtocolHandler: {} };
    globals["Services"] = { io: { getProtocolHandler: () => ({ QueryInterface: () => ({ setSubstitution: (root: string, uri: unknown) => void state.substitutions.push([root, uri]) }) }) } };
    globals["ChromeUtils"] = {
        importESModule(url: string) {
            state.imports.push(url);
            if (!state.modules.has(url)) state.modules.set(url, { ...key_matcher });
            return state.modules.get(url);
        },
    };
});

afterEach(() => {
    globals["ChromeUtils"] = before_globals.ChromeUtils;
    globals["Services"] = before_globals.Services;
    globals["Ci"] = before_globals.Ci;
});

const XPI_ROOT = "jar:file:///desertbird.xpi!/";

function add_on_load() {
    const closers: { close(): void }[] = [];
    const extension: Record<string, unknown> = { rootURI: XPI_ROOT, callOnClose: (closer: { close(): void }) => void closers.push(closer) };
    return { context: { extension }, extension, close: () => closers.forEach((closer) => closer.close()), closers };
}

const tree = () => ({ version: COMPILED_KEYMAP_VERSION, root: { kind: "branch", children: { j: { kind: "leaf", steps: [{ invocation: { id: "motion.down" }, runs_in: "chrome", count_rule: "repeat" }] } } } });

test("whichever bundle loads first names the root, and the other reuses it and gets the same module", async () => {
    const now = mock.method(Date, "now", () => 1000);
    try {
        const load = add_on_load();
        const pages = await bundle_scope();
        const keys = await bundle_scope();
        pages.load_shared_key_matcher(load.context);
        now.mock.mockImplementation(() => 2000);
        keys.load_shared_key_matcher(load.context);
        assert.deepEqual(platform.substitutions, [["desertbird-keys-1000", XPI_ROOT]]);
        assert.equal(load.extension["desertbird_key_matcher_root"], "desertbird-keys-1000");
        assert.equal(load.closers.length, 1);
        assert.deepEqual(platform.imports, ["resource://desertbird-keys-1000/experiment/key_matcher.sys.mjs", "resource://desertbird-keys-1000/experiment/key_matcher.sys.mjs"]);
        assert.equal(platform.modules.size, 1);
    } finally {
        now.mock.restore();
    }
});

test("a second load in one bundle imports nothing more", async () => {
    const load = add_on_load();
    const keys = await bundle_scope();
    keys.load_shared_key_matcher(load.context);
    keys.load_shared_key_matcher(load.context);
    assert.equal(platform.imports.length, 1);
    assert.equal(platform.substitutions.length, 1);
});

test("the close of the add-on drops the root once, and the next load names a new root and loads a fresh module", async () => {
    const now = mock.method(Date, "now", () => 1000);
    try {
        const first = add_on_load();
        const keys = await bundle_scope();
        const pages = await bundle_scope();
        keys.load_shared_key_matcher(first.context);
        pages.load_shared_key_matcher(first.context);
        first.close();
        assert.deepEqual(platform.substitutions, [["desertbird-keys-1000", XPI_ROOT], ["desertbird-keys-1000", null]]);

        // A reload builds a new Extension object and evaluates the bundles again.
        now.mock.mockImplementation(() => 5000);
        const second = add_on_load();
        const keys_again = await bundle_scope();
        const pages_again = await bundle_scope();
        keys_again.load_shared_key_matcher(second.context);
        pages_again.load_shared_key_matcher(second.context);
        assert.deepEqual(platform.substitutions.slice(2), [["desertbird-keys-5000", XPI_ROOT]]);
        assert.deepEqual([...platform.modules.keys()], ["resource://desertbird-keys-1000/experiment/key_matcher.sys.mjs", "resource://desertbird-keys-5000/experiment/key_matcher.sys.mjs"]);
        assert.equal(keys_again.matcher_for_tree(tree()).feed(keys_again.NORMAL_MODE, "j").kind_, "match");
    } finally {
        now.mock.restore();
    }
});

test("the names fail before the load and answer as the shared module does after it", async () => {
    const keys = await bundle_scope();
    const event = { key: "j", code: "KeyJ", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false };
    assert.throws(() => keys.event_to_token(event as never), /not loaded/);
    assert.throws(() => keys.matcher_for_tree(tree()), /not loaded/);
    keys.load_shared_key_matcher(add_on_load().context);
    assert.equal(keys.NORMAL_MODE, key_matcher.NORMAL_MODE);
    assert.equal(keys.event_to_token(event as never), key_matcher.event_to_token(event as never));
    assert.equal(keys.is_plain_printable("j"), true);
    assert.equal(keys.is_plain_printable("<Esc>"), false);
    const matcher = keys.matcher_for_tree(tree());
    assert.equal(matcher.feed(keys.NORMAL_MODE, "j").kind_, "match");
});

test("report_of and the repeat argument of feed reach the shared module", async () => {
    const keys = await bundle_scope();
    assert.throws(() => keys.report_of({ kind_: "no_match" }), /not loaded/);
    keys.load_shared_key_matcher(add_on_load().context);
    const zoom = { kind: "branch", hold: true, children: { i: { kind: "leaf", steps: [{ invocation: { id: "zoom.by" }, runs_in: "background", count_rule: "repeat" }] } } };
    const matcher = keys.matcher_for_tree({ version: COMPILED_KEYMAP_VERSION, root: { kind: "branch", children: { z: zoom } } });
    matcher.feed(keys.NORMAL_MODE, "z");
    const opened = matcher.feed(keys.NORMAL_MODE, "<Space>");
    assert.deepEqual(keys.report_of(opened), { keys: ["z"], held: true });
    assert.equal(matcher.feed(keys.NORMAL_MODE, "<Space>", true), opened, "the repeat of the hold Space keeps the hold");
    assert.deepEqual(keys.report_of(matcher.feed(keys.NORMAL_MODE, "i")), { keys: ["z"], held: true });
    assert.deepEqual(keys.report_of(matcher.feed(keys.NORMAL_MODE, "<Space>")), { keys: [] });
});

// A load that fails must fail the install with its reason before any window is hooked: a runtime hooked without its matcher would throw on every key.
test("a failed load fails keys.install and pages.install with the reason and hooks no window, and the next install loads", async () => {
    const platform_stub = stub_platform([]);
    const stub_import = (globals["ChromeUtils"] as { importESModule(url: string): unknown }).importESModule;
    let module_missing = true;
    globals["ChromeUtils"] = {
        importESModule(url: string) {
            if (module_missing && url.startsWith("resource://desertbird-keys-")) throw new Error("module not found");
            return stub_import(url);
        },
    };
    try {
        const keys_parent = await import("../src/chrome/parent_keys.ts");
        const pages_parent = await import("../src/chrome/parent_pages.ts");
        const context = { extension: { ...stub_add_on_load(), id: "desertbird@uhs-robert", windowManager: { getWrapper: () => null }, messageManager: { convert: () => null } } };
        const page_tree = { version: COMPILED_KEYMAP_VERSION, root: { kind: "branch", children: {} } };
        const install_keys = () => keys_parent.get_keys_api(context).keys.install({ tree: tree(), settings: {}, holdCommands: [] } as never);
        const install_pages = () => pages_parent.get_pages_api(context).pages.install({ pageTree: page_tree, messageTree: page_tree, windowTree: page_tree, typingTree: page_tree, holdCommands: [] } as never);
        await assert.rejects(install_keys(), /keys\.install: module not found/);
        await assert.rejects(install_pages(), /pages\.install: module not found/);
        assert.equal(platform_stub.register_calls, 0);
        module_missing = false;
        await install_keys();
        await install_pages();
        assert.equal(platform_stub.register_calls, 2);
        keys_parent.shutdown();
        pages_parent.shutdown();
    } finally {
        platform_stub.restore();
    }
});

test("the pane focus module shares the root of the matcher: one root per load, gone with the add-on, and a fresh module after a reload", async () => {
    const now = mock.method(Date, "now", () => 1000);
    const pane_scope = async () => (await import(new URL(`../src/chrome/shared_pane_focus.ts?scope=${++scope_count}`, import.meta.url).href)) as typeof SharedPaneFocus;
    try {
        for (const time of [1000, 5000]) {
            now.mock.mockImplementation(() => time);
            platform.substitutions.length = platform.imports.length = 0;
            const load = add_on_load();
            const [app, pages, matcher] = [await pane_scope(), await pane_scope(), await bundle_scope()];
            assert.throws(() => app.run_pane_key({} as never, "pane.left", {}), TypeError);
            // `app.js` loads on its first call, which can come before or after the key bundles.
            app.load_shared_pane_focus(load.context);
            matcher.load_shared_key_matcher(load.context);
            pages.load_shared_pane_focus(load.context);
            pages.load_shared_pane_focus(load.context);
            const root = `desertbird-keys-${time}`;
            assert.deepEqual(platform.imports, ["pane_focus", "key_matcher", "pane_focus"].map((name) => `resource://${root}/experiment/${name}.sys.mjs`));
            load.close();
            assert.deepEqual(platform.substitutions, [[root, XPI_ROOT], [root, null]]);
        }
    } finally {
        now.mock.restore();
    }
});
