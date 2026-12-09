import assert from "node:assert/strict";
import { test } from "node:test";
import type { TreeBranch } from "../vendor/desertfox/prefix_tree.ts";
import { branch_at, may_open_by_itself, which_key_panel, without_leaf } from "../src/background/hud/which_key.ts";
import { compile_default_keymap } from "../src/background/commands/index.ts";
import { compile_tab_keymap } from "../src/background/commands/tab_keymaps.ts";
import { sample_root, settings_with } from "./hud_fakes.ts";

test("the panel lists the keys that follow the typed keys, leaves by label and groups by name or count", () => {
    const panel = which_key_panel(sample_root(), ["g"], settings_with({}));
    assert.deepEqual(panel?.rows, [
        { key: "g", label: "First row", is_group: false },
        { key: "u", label: "2 keys", is_group: true },
    ]);
    assert.deepEqual(panel?.title, ["+Go"]);
});

test("a held panel carries the held flag, and a plain one has no such field", () => {
    assert.equal(which_key_panel(sample_root(), ["g"], settings_with({}), true)?.held, true);
    assert.ok(!("held" in which_key_panel(sample_root(), ["g"], settings_with({}))!));
});

test("a group with a name shows the name", () => {
    const panel = which_key_panel({ kind: "branch", children: { g: sample_root().children["g"]! } }, [], settings_with({}));
    assert.deepEqual(panel?.rows, [{ key: "g", label: "Go", is_group: true }]);
});

test("the panel follows a longer sequence down the tree", () => {
    const panel = which_key_panel(sample_root(), ["g", "u"], settings_with({}));
    assert.deepEqual(panel?.rows.map((row) => row.key), ["a", "b"]);
    assert.deepEqual(panel?.title, ["+Go", "+u"]);
});

test("typed keys that lead to a leaf or nowhere have no panel", () => {
    assert.equal(which_key_panel(sample_root(), ["j"], settings_with({})), null);
    assert.equal(which_key_panel(sample_root(), ["z"], settings_with({})), null);
    assert.equal(branch_at(sample_root(), ["g", "g"]), null);
});

test("the border comes from the setting", () => {
    for (const border of ["square", "round", "chamfer"] as const) assert.equal(which_key_panel(sample_root(), ["d"], settings_with({ which_key_border: border }))?.border, border);
});

test("a delay of zero turns the panel off", () => {
    assert.equal(may_open_by_itself(settings_with({ which_key_delay_ms: 0 }), ["g"], false), false);
    assert.equal(may_open_by_itself(settings_with({ which_key_delay_ms: 0 }), ["g"], true), false);
});

test("a sequence in the skip list opens no panel by itself, but a panel already up redraws", () => {
    const settings = settings_with({ which_key_skip: ["g", "gu"] });
    assert.equal(may_open_by_itself(settings, ["g"], false), false);
    assert.equal(may_open_by_itself(settings, ["g", "u"], false), false);
    assert.equal(may_open_by_itself(settings, ["g", "u"], true), true);
    assert.equal(may_open_by_itself(settings, ["d"], false), true);
});

test("a skip entry covers only its exact sequence", () => {
    assert.equal(may_open_by_itself(settings_with({ which_key_skip: ["g"] }), ["g", "u"], false), true);
});

// A leaf without steps runs nothing, and the panel hides it.
const step = { invocation: { id: "x" }, runs_in: "background" as const, count_rule: "repeat" as const };

test("the root list orders letters, other keys, chords, then groups, and lists every key", () => {
    const children = Object.fromEntries(Array.from({ length: 40 }, (_, at) => [`k${at}`, { kind: "leaf" as const, label: `Key ${at}`, steps: [step] }]));
    const root = { kind: "branch" as const, children: { ...children, ...sample_root().children } };
    const panel = which_key_panel(root, [], settings_with({}));
    assert.equal(panel?.rows.length, 43);
    assert.deepEqual(panel?.rows.slice(-2).map((row) => row.is_group), [true, true]);
    assert.equal(panel?.rows.slice(0, -2).some((row) => row.is_group), false);
    const mixed = { kind: "branch" as const, children: { "<C-x>": leaf_of("a"), "1": leaf_of("b"), T: leaf_of("c"), t: leaf_of("d"), ...sample_root().children } };
    assert.deepEqual(which_key_panel(mixed, [], settings_with({}))?.rows.map((row) => row.key), ["j", "t", "T", "1", "<C-x>", "d", "g"]);
});
const leaf_of = (label: string) => ({ kind: "leaf" as const, label, steps: [step] });

test("`;` is a prefix whose panel lists f, C, c and y, and each resolves to a pick with its action", () => {
    for (const [compiled, id] of [[compile_default_keymap().compiled.modes.normal, "hint.window"], [compile_tab_keymap("message").compiled.modes.normal, "hint.pick"]] as const) {
        const root = compiled as TreeBranch;
        const keys = which_key_panel(root, [";"], settings_with({}))?.rows.map((row) => row.key).sort();
        assert.deepEqual(keys, id === "hint.window" ? [";", "C", "c", "f", "y"] : ["C", "c", "f", "y"]);
        const actions = ["f", "C", "c", "y"].map((key) => {
            const node = branch_at(root, [";"])?.children[key];
            const step = node?.kind === "leaf" ? node.steps[0] : undefined;
            return step?.runs_in === undefined ? undefined : [step.invocation.id, step.invocation.args?.["action"]];
        });
        assert.deepEqual(actions, [[id, "focus"], [id, "activate"], [id, "context_menu"], [id, "yank"]]);
    }
});

test("every panel reads in DesertFox order: letters, other keys, chords, groups by name, Escape last", () => {
    const step = { invocation: { id: "motion.down" }, runs_in: "chrome" as const, count_rule: "ignore" as const };
    const leaf = (label: string) => ({ kind: "leaf" as const, label, steps: [step] });
    const group = (label: string): TreeBranch => ({ kind: "branch", label, children: { x: leaf("x") } });
    const root: TreeBranch = {
        kind: "branch",
        children: { g: { kind: "branch", children: { "<Escape>": leaf("e"), r: group("zed"), "<C-x>": leaf("c"), B: leaf("B"), "1": leaf("1"), p: group("Alpha"), b: leaf("b"), a: leaf("a"), ".": leaf("d") } } },
    };
    assert.deepEqual(which_key_panel(root, ["g"], settings_with({}))?.rows.map((row) => row.key), ["a", "b", "B", ".", "1", "<C-x>", "p", "r", "<Escape>"]);
});

test("the compose panel lists the send key only when it is offered: without_leaf drops its row and keeps the others", () => {
    const root = compile_tab_keymap("compose", {}).compiled.modes.normal as unknown as TreeBranch;
    const settings = settings_with({});
    const keys = (tree: TreeBranch) => which_key_panel(tree, ["g"], settings)?.rows.map((row) => row.key);
    assert.ok(keys(root)?.includes("S"));
    const hidden = without_leaf(root, "compose.send");
    assert.deepEqual(keys(hidden), keys(root)?.filter((key) => key !== "S"));
    assert.ok(keys(root)?.includes("S"), "the tree it was given is left alone");
    assert.equal(which_key_panel(without_leaf(sample_root(), "no.such.id"), ["g"], settings)?.rows.length, 2);
});
