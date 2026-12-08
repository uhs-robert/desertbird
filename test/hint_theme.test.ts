import assert from "node:assert/strict";
import { test } from "node:test";
import { pick_in_window } from "../src/background/handlers/hint_window.ts";
import type { HintWindowApi } from "../src/background/handlers/hint_window.ts";
import { contrast_ratio, hint_label_colors, hint_label_style, resolve_theme } from "../src/background/theme/palette.ts";
import { hint_shape } from "../src/background/theme/label_looks.ts";
import { themed_hints } from "../src/background/theme/themed_hints.ts";
import type { HintsPickArgs } from "../src/shared/protocol.ts";
import { OASIS_THEME_NAMES } from "../src/shared/theme_choice.ts";

test("the hint label is the brand color with the theme background as its letters", () => {
    const theme = resolve_theme("oasis_sol");
    assert.deepEqual(hint_label_colors(theme, "neovim"), { dark: { fill: theme.dark.primary, text: theme.dark.bg_core, shape: hint_shape("neovim", theme.dark.primary, theme.dark.bg_core) }, light: { fill: theme.light.primary, text: theme.light.bg_core, shape: hint_shape("neovim", theme.light.primary, theme.light.bg_core) } });
});

test("every Oasis theme gives a hint label whose letters can be read on its box", () => {
    for (const name of OASIS_THEME_NAMES) {
        const colors = hint_label_colors(resolve_theme(name), "reticle");
        for (const scheme of [colors.dark, colors.light]) assert.ok(contrast_ratio(scheme.fill, scheme.text) >= 3, `${name} ${scheme.fill} on ${scheme.text}`);
    }
});

test("the themed hints fill in the colors of the setting at each pick, and pass the Enter on", async () => {
    const calls: unknown[] = [];
    let name = "oasis_sol";
    const hints = themed_hints({ sendEnter: async (args) => void calls.push(["enter", args]), pick: async (args) => (calls.push(["pick", args]), 3) }, async () => name);
    assert.equal(await hints!.pick({ windowId: 4 }), 3);
    name = "oasis_moonlight";
    await hints!.pick({ windowId: 4 });
    await hints!.sendEnter({ windowId: 4 });
    await hints!.pick({ windowId: 4, action: "yank" });
    assert.deepEqual(calls, [["pick", { windowId: 4, colors: hint_label_colors(resolve_theme("oasis_sol"), "reticle"), hintKeys: [] }], ["pick", { windowId: 4, colors: hint_label_colors(resolve_theme("oasis_moonlight"), "reticle"), hintKeys: [] }], ["enter", { windowId: 4 }], ["pick", { windowId: 4, action: "yank", colors: hint_label_colors(resolve_theme("oasis_moonlight"), "reticle"), hintKeys: [] }]]);
    calls.length = 0;
    await hints!.pick({ windowId: 4, tabId: 7, place: "message" });
    assert.deepEqual(calls, [["pick", { windowId: 4, place: "message", tabId: 7, colors: hint_label_colors(resolve_theme("oasis_moonlight"), "reticle"), hintKeys: [] }]], "a message pick carries the tab of the body that asked, or the parent answers 0");
    const keyed: HintsPickArgs[] = [];
    await themed_hints({ sendEnter: async () => {}, pick: async (args) => (keyed.push(args), 1) }, async () => name, async () => [["f"], [";", "f"]])!.pick({ windowId: 4 });
    assert.deepEqual(keyed[0]?.hintKeys, [["f"], [";", "f"]], "each pick carries the keys that start one");
    const lettered: HintsPickArgs[] = [];
    await themed_hints({ sendEnter: async () => {}, pick: async (args) => (lettered.push(args), 1) }, async () => name, async () => [], async () => "JFkd")!.pick({ windowId: 4 });
    assert.equal(lettered[0]?.hintLetters, "jfkd", "each pick carries the hint alphabet setting, lowered");
    assert.equal(themed_hints(undefined, async () => name), undefined, "no Experiment, no hints");
});

test("the hint command refuses when nothing is labelled, and says nothing when something is", async () => {
    const api = (count: number): HintWindowApi => ({ hints: { sendEnter: async () => {}, pick: async () => count } });
    const scope = (count: number) => ({ api: api(count), window_id: 2 }) as never;
    await pick_in_window(scope(5), { action: "activate" });
    await assert.rejects(pick_in_window(scope(0), { action: "activate" }), /Nothing on screen/);
});

test("the message label style is literal colors for both schemes, with no custom property", () => {
    const colors = hint_label_colors(resolve_theme("oasis_sol"), "reticle");
    const style = hint_label_style(colors, "reticle");
    assert.ok(style.includes(`background: light-dark(${colors.light.fill}, ${colors.dark.fill}) !important`));
    assert.ok(style.includes(`color: light-dark(${colors.light.text}, ${colors.dark.text}) !important`));
    assert.ok(style.includes("color-scheme: light dark !important") && !style.includes("var("));
});

test("the hint command holds plain keys after it, is not replayed by `.`, and is typed as `hint`", async () => {
    const { hold_command_ids, registry, UNREPEATABLE_IDS } = await import("../src/background/commands/index.ts");
    assert.ok(hold_command_ids().includes("hint.window"), "f d d in one burst must not reach the key runtime before the labels take the keys");
    assert.ok(hold_command_ids().includes("cmdline.open"));
    assert.ok(UNREPEATABLE_IDS.has("hint.window"));
    assert.equal(registry.get("hint.window")?.name, "hint");
});

test("every argument the background passes to hints.pick is declared in the Experiment schema", async () => {
    const { readFileSync } = await import("node:fs");
    const schema = JSON.parse(readFileSync(new URL("../src/experiment/hints.schema.json", import.meta.url), "utf8")) as { namespace: string; functions: { name: string; parameters: { properties: Record<string, unknown> }[] }[] }[];
    const pick = schema.flatMap((entry) => entry.functions).find((fn) => fn.name === "pick");
    const declared = Object.keys(pick!.parameters[0]!.properties);
    const passed: string[] = [];
    const hints = themed_hints({ sendEnter: async () => {}, pick: async (args) => (passed.push(...Object.keys(args)), 1) }, async () => "oasis_sol", async () => [["f"]], async () => "jfkd")!;
    await hints.pick({ windowId: 4, tabId: 7, action: "yank", place: "message" });
    assert.ok(passed.includes("hintLetters") && passed.includes("hintKeys"));
    for (const name of passed) assert.ok(declared.includes(name), `${name} is passed to hints.pick but not declared in hints.schema.json`);
});

test("a pick hides the held panel of its window first, and shows it again itself only when no labels drew or the call failed", async () => {
    const calls: string[] = [];
    const panel = { suspend: (window_id: number) => void calls.push(`suspend ${window_id}`), resume: (window_id: number) => void calls.push(`resume ${window_id}`) };
    const picking = (answer: () => Promise<number>) => themed_hints({ sendEnter: async () => {}, pick: async () => (calls.push("pick"), answer()) }, async () => "oasis_sol", async () => [], undefined, panel)!;
    assert.equal(await picking(async () => 3).pick({ windowId: 4 }), 3);
    assert.deepEqual(calls, ["suspend 4", "pick"], "labels drew, so hints.onDone shows the panel when they end");
    calls.length = 0;
    assert.equal(await picking(async () => 0).pick({ windowId: 4 }), 0);
    assert.deepEqual(calls, ["suspend 4", "pick", "resume 4"], "nothing to pick: no labels, no onDone");
    calls.length = 0;
    await assert.rejects(picking(async () => Promise.reject(new Error("no window 4"))).pick({ windowId: 4 }), /no window 4/);
    assert.deepEqual(calls, ["suspend 4", "pick", "resume 4"], "a failed call brings the panel back and still fails");
    calls.length = 0;
    assert.equal(await picking(async () => -1).pick({ windowId: 4, tabId: 2, place: "message" }), -1);
    assert.deepEqual(calls, ["suspend 4", "pick"], "the body labels itself: the next key brings the panel back");
    calls.length = 0;
    const failing_theme = themed_hints({ sendEnter: async () => {}, pick: async () => 3 }, async () => Promise.reject(new Error("storage is gone")), async () => [], undefined, panel)!;
    await assert.rejects(failing_theme.pick({ windowId: 5 }), /storage is gone/);
    assert.deepEqual(calls, ["suspend 5", "resume 5"], "a failure before the call brings the panel back too");
});
