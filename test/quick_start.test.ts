import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { registry } from "../src/background/commands/index.ts";
import { compile_tab_keymap } from "../src/background/commands/tab_keymaps.ts";
import { compile_effective_keymap } from "../src/background/config/keymap.ts";
import type { UserKeymap } from "../src/background/config/keymap.ts";
import { BINDINGS, NOT_BOUND, bound_keys } from "../src/help/bound_keys.ts";
import type { BindingName, ScopedKeymaps } from "../src/help/bound_keys.ts";
import type { TreeBranch } from "../vendor/desertfox/prefix_tree.ts";
import { quick_start_blocks, quick_start_names, sentence } from "../src/help/quick_start.ts";

const keymaps_of = (user: UserKeymap = {}): ScopedKeymaps => {
    const mail = compile_effective_keymap(user).compiled.modes.normal as TreeBranch | undefined;
    return { mail, message: compile_tab_keymap("message", user.normal, mail).compiled.modes.normal as TreeBranch | undefined, compose: compile_tab_keymap("compose", user.normal, mail).compiled.modes.normal as TreeBranch | undefined };
};

const GLOBAL_NAMES = ["window", "document"] as const;
const original_globals = new Map(GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
afterEach(() => {
    for (const [name, descriptor] of original_globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
    }
});

test("every {name} in the text names a binding, and every binding names a real command", () => {
    const names = quick_start_names();
    assert.ok(names.length > 10);
    for (const name of names) assert.ok(name in BINDINGS, `{${name}} is not in BINDINGS`);
    for (const [name, binding] of Object.entries(BINDINGS)) assert.ok(registry.get(binding.id), `${name} names the unknown command ${binding.id}`);
});

test("every binding of the table has a default key", () => {
    const keymaps = keymaps_of();
    for (const [name, binding] of Object.entries(BINDINGS)) assert.ok(bound_keys(keymaps, binding).length > 0, `${name} has no default key`);
});

test("the default keys come from the default keymap", () => {
    const keymaps = keymaps_of();
    const key = (name: BindingName) => bound_keys(keymaps, BINDINGS[name])[0]?.join("");
    assert.equal(key("down"), "j");
    assert.equal(key("top"), "gg");
    assert.equal(key("reply"), "r");
    assert.equal(key("read_down"), "j");
    assert.equal(key("compose_send"), "gS");
    assert.equal(key("settings"), ",s");
    assert.equal(key("open_folder"), "o");
    assert.equal(key("cmdline"), ":");
});

test("a rebound key replaces the default on the page, and the shortest key wins", () => {
    const keymaps = keymaps_of({ normal: { j: null, x: { id: "motion.down" } } });
    assert.deepEqual(sentence(keymaps, "Press {down}."), [{ kind: "text", text: "Press " }, { kind: "keys", text: "x" }, { kind: "text", text: "." }]);
    assert.equal(bound_keys(keymaps_of({ normal: { zz: { id: "motion.down" } } }), BINDINGS.down)[0]?.join(""), "j");
});

test("a command with no key reads as not bound", () => {
    const keymaps = keymaps_of({ normal: { r: null } });
    assert.deepEqual(sentence(keymaps, "Press {reply}."), [{ kind: "text", text: "Press " }, { kind: "text", text: NOT_BOUND }, { kind: "text", text: "." }]);
    assert.match(NOT_BOUND, /not bound/);
});

test("a key with other args or a second step is not the command", () => {
    const keymaps = keymaps_of({ normal: { r: { id: "msg.reply", args: { to: "all" } }, a: [{ id: "msg.archive" }, { id: "msg.new" }] } });
    assert.deepEqual(bound_keys(keymaps, BINDINGS.reply), []);
    assert.equal(bound_keys(keymaps, BINDINGS.archive).some((path) => path.join("") === "a"), false);
});

test("[text] is a literal and the text has no unresolved mark", () => {
    assert.deepEqual(sentence(keymaps_of(), "Turn on [compose_send]."), [{ kind: "text", text: "Turn on " }, { kind: "code", text: "compose_send" }, { kind: "text", text: "." }]);
    const inlines = quick_start_blocks(keymaps_of()).flatMap((block) => (block.kind === "paragraph" ? block.inlines : []));
    for (const inline of inlines) assert.doesNotMatch(inline.text, /[{}]/);
    assert.ok(!inlines.some((inline) => inline.text === NOT_BOUND));
});

test("the page draws a keycap per key and a heading with an id per section", async () => {
    const dom = new JSDOM("<!doctype html><body></body>");
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    const { quick_start_page } = await import("../src/help/quick_start_view.ts");
    const nodes = quick_start_page(keymaps_of({ normal: { r: null } }));
    for (const node of nodes) dom.window.document.body.append(node);
    assert.ok(dom.window.document.querySelectorAll("h2[id^='quick-start-']").length >= 5);
    assert.ok(dom.window.document.querySelector("kbd.desertfox-keycap"));
    assert.match(dom.window.document.body.textContent ?? "", /\(not bound\)/);
    assert.equal(dom.window.document.querySelectorAll("kbd:empty").length, 0);
});

test("a user key that extends a default key drops the default from the page", () => {
    const keymaps = keymaps_of({ normal: { jx: { id: "motion.down" } } });
    assert.deepEqual(bound_keys(keymaps, BINDINGS.down), [["j", "x"]]);
    const message = keymaps_of({ normal: { jx: { id: "message.scroll_down" } } });
    assert.deepEqual(bound_keys(message, BINDINGS.read_down), [["j", "x"]]);
    assert.deepEqual(sentence(keymaps, "{down}"), [{ kind: "keys", text: "jx" }]);
});

test("a binding that leaves out a default arg matches the name that spells it", () => {
    const keymaps = keymaps_of({ normal: { r: null, x: { id: "msg.reply" } } });
    assert.deepEqual(bound_keys(keymaps, BINDINGS.reply), [["x"]]);
});

test("the key with the fewest presses wins, not the shortest text", () => {
    const keymaps = keymaps_of({ normal: { ",,": { id: "help.whichkey" } } });
    assert.deepEqual(bound_keys(keymaps, BINDINGS.whichkey)[0], ["<A-?>"]);
    const two_presses = keymaps_of({ normal: { "<A-?>": null, ",?": null, ",,": { id: "help.whichkey" } } });
    assert.deepEqual(bound_keys(two_presses, BINDINGS.whichkey)[0], [",", ","]);
});
