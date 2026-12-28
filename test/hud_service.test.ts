import assert from "node:assert/strict";
import { test } from "node:test";
import { create_hud_service, lifting_toasts } from "../src/background/hud/service.ts";
import { mode_label_colors, resolve_theme } from "../src/background/theme/palette.ts";
import type { TreeBranch } from "../vendor/desertfox/prefix_tree.ts";
import type { Settings } from "../src/background/config/settings.ts";
import { CMDLINE_INITIAL_HEIGHT_PX, LIFT_GAP_PX, MAX_LIFT_PX } from "../src/shared/protocol.ts";
import type { HudState, KeysEvent, KeysMode } from "../src/shared/protocol.ts";
import { fake_timers, sample_root, settings_with, settle } from "./hud_fakes.ts";

const own_root = (): TreeBranch => ({ kind: "branch", children: { g: { kind: "branch", children: { y: { kind: "leaf", label: "Only on a page", steps: [{ invocation: { id: "page.top" }, runs_in: "message", count_rule: "repeat" }] } } } } });

const message_root = (): TreeBranch => ({ kind: "branch", children: { g: { kind: "branch", children: { x: { kind: "leaf", label: "Only in a message", steps: [{ invocation: { id: "message.top" }, runs_in: "message", count_rule: "repeat" }] } } } } });

function setup(overrides: Partial<Settings> = {}) {
    const log: string[] = [];
    const marks: Record<string, { path: string }> = {};
    const timers = fake_timers();
    let settings = settings_with({ mode_indicator: "off", ...overrides });
    const labels: string[] = [];
    const label_colors: unknown[] = [];
    const hud = create_hud_service({
        overlay: {
            mount: async ({ windowId, surface }) => void log.push(`mount ${surface}@${windowId}`),
            unmount: async ({ windowId, surface }) => void log.push(`unmount ${surface}@${windowId}`),
            resize: async (args) => args.height, setModeLabel: async ({ windowId, mode, indicator, style, colors }) => void (labels.push(`${windowId} ${mode} ${indicator} ${style}`), label_colors.push(colors)),
            onClosed: { addListener: () => {}, removeListener: () => {} },
        },
        read_settings: async () => settings,
        read_root: async (source) => (source === "main" ? sample_root() : source === "own" || source === "page" ? own_root() : message_root()),
        read_marks: async () => marks,
        send_changed: (window_id) => void log.push(`changed ${window_id}`),
        timers,
    });
    // The key runtimes report only for the main windows the hud tracks. Tracking shows the mode label, which the label tests read after it.
    const tracked = new Set<number>();
    const track_once = async (window_id: number) => {
        if (tracked.has(window_id)) return;
        tracked.add(window_id);
        const [log_at, labels_at, colors_at] = [log.length, labels.length, label_colors.length];
        await hud.track(window_id);
        log.splice(log_at);
        labels.splice(labels_at);
        label_colors.splice(colors_at);
    };
    const pending = async (keys: string[], window_id = 1, extra: { source?: "page" | "message"; root?: true; held?: true } = {}): Promise<void> => (await track_once(window_id), hud.on_keys_event({ command: "pending", keys, windowId: window_id, ...extra }));
    const body_pending = (keys: string[], window_id = 1, source: "message" | "own" = "message"): Promise<void> => hud.on_body_pending(window_id, keys, source);
    const state = async (window_id = 1): Promise<HudState> => (await hud.handle({ type: "hud.state", windowId: window_id }))!;
    const set_mode = async (mode: KeysMode["mode"], window_id = 1): Promise<void> => (await track_once(window_id), hud.on_keys_event({ command: "mode", mode, windowId: window_id }));
    return { hud, body_pending, log, labels, label_colors, timers, pending, state, set_mode, set_settings: (next: Partial<Settings>) => void (settings = { ...settings, ...next }) };
}

test("the panel waits for the delay: nothing mounts before it and the panel shows after it", async () => {
    const { log, timers, pending, state } = setup({ which_key_delay_ms: 300 });
    await pending(["g"]);
    timers.advance(299);
    await settle();
    assert.deepEqual(log, []);
    timers.advance(1);
    await settle();
    assert.deepEqual(log, ["mount hud@1"]);
    assert.deepEqual((await state()).which_key?.rows.map((row) => row.key), ["g", "u"]);
});

test("the sequence completing before the delay shows no panel and mounts nothing", async () => {
    const { log, timers, pending } = setup();
    await pending(["g"]);
    timers.advance(100);
    await pending([]);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
    assert.equal(timers.pending(), 0);
});

test("the sequence completing while the panel shows removes the panel and the page", async () => {
    const { log, timers, pending, state } = setup();
    await pending(["g"]);
    timers.advance(300);
    await settle();
    await pending([]);
    await settle();
    assert.deepEqual(log, ["mount hud@1", "unmount hud@1"]);
    assert.equal((await state()).which_key, null);
});

test("a cancelled sequence ends the panel the same way", async () => {
    const { log, timers, pending } = setup();
    await pending(["d"]);
    timers.advance(300);
    await settle();
    await pending([]);
    await settle();
    assert.deepEqual(log, ["mount hud@1", "unmount hud@1"]);
});

test("a longer prefix with the panel up redraws at once and the page asks again", async () => {
    const { log, timers, pending, state } = setup();
    await pending(["g"]);
    timers.advance(300);
    await settle();
    await pending(["g", "u"]);
    await settle();
    assert.deepEqual(log, ["mount hud@1", "changed 1"]);
    assert.deepEqual((await state()).which_key?.title, ["+Go", "+u"]);
    assert.equal(timers.pending(), 0);
});

test("keys that lead nowhere show no panel", async () => {
    const { log, timers, pending } = setup();
    await pending(["z"]);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
});

test("a delay of zero shows no panel", async () => {
    const { log, timers, pending } = setup({ which_key_delay_ms: 0 });
    await pending(["g"]);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
});

test("a skipped prefix shows no panel until a longer prefix is typed with the panel not yet up", async () => {
    const { log, timers, pending } = setup({ which_key_skip: ["g"] });
    await pending(["g"]);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
    await pending(["g", "u"]);
    timers.advance(300);
    await settle();
    assert.deepEqual(log, ["mount hud@1"]);
});

test("a tab change or a window blur closes the panel through close_which_key", async () => {
    const { hud, log, timers, pending } = setup();
    await pending(["g"]);
    timers.advance(300);
    await settle();
    hud.close_which_key();
    await settle();
    assert.deepEqual(log, ["mount hud@1", "unmount hud@1"]);
});

test("a blur that moves the focus to the window that typed the keys leaves its panel alone", async () => {
    const { hud, log, timers, pending } = setup();
    await pending(["g"]);
    timers.advance(300);
    await settle();
    hud.close_which_key(1);
    await settle();
    assert.deepEqual(log, ["mount hud@1"]);
});

test("a blur also drops a panel that is still waiting for its delay", async () => {
    const { hud, log, timers, pending } = setup();
    await pending(["g"]);
    hud.close_which_key();
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
});

test("keys typed in another window end the panel of the first", async () => {
    const { log, timers, pending, state } = setup();
    await pending(["g"], 1);
    timers.advance(300);
    await settle();
    await pending(["d"], 2);
    await settle();
    assert.equal((await state(1)).which_key, null);
    assert.deepEqual(log, ["mount hud@1", "unmount hud@1"]);
    timers.advance(300);
    await settle();
    assert.deepEqual(log.slice(2), ["mount hud@2"]);
});

test("a settings change while the panel shows redraws it with the new border", async () => {
    const { hud, log, timers, pending, state, set_settings } = setup();
    await pending(["g"]);
    timers.advance(300);
    await settle();
    assert.equal((await state()).which_key?.border, "square");
    set_settings({ which_key_border: "chamfer" });
    await hud.settings_changed();
    assert.equal((await state()).which_key?.border, "chamfer");
    assert.deepEqual(log, ["mount hud@1", "changed 1"]);
});

test("a delay change applies to the next panel, not the one already waiting", async () => {
    const { log, timers, pending, set_settings } = setup({ which_key_delay_ms: 300 });
    await pending(["g"]);
    set_settings({ which_key_delay_ms: 5000 });
    timers.advance(300);
    await settle();
    assert.deepEqual(log, ["mount hud@1"]);
});

test("the label follows the mode setting and mounts no page", async () => {
    const { hud, log, labels, set_settings } = setup({ mode_indicator: "always" });
    await hud.track(1);
    assert.deepEqual(labels, ["1 normal always classic"]);
    set_settings({ mode_indicator: "off" });
    await hud.settings_changed();
    assert.equal(labels.at(-1), "1 normal off classic");
    assert.deepEqual(log, [], "the label is no hud page");
});

test("the label follows the style setting", async () => {
    const { hud, labels, set_settings } = setup({ mode_indicator: "always", mode_indicator_style: "classic" });
    await hud.track(1);
    set_settings({ mode_indicator_style: "badge" });
    await hud.settings_changed();
    assert.deepEqual(labels, ["1 normal always classic", "1 normal always badge"]);
});

test("a mode event updates the label of its window, and the same mode twice sends one call", async () => {
    const { hud, labels, set_mode } = setup({ mode_indicator: "always" });
    await hud.track(1);
    await set_mode("visual");
    await set_mode("visual");
    await set_mode("normal");
    assert.deepEqual(labels, ["1 normal always classic", "1 visual always classic", "1 normal always classic"]);
});

test("a mode event of a window with no id changes nothing", async () => {
    const { labels, set_mode } = setup({ mode_indicator: "always" });
    await set_mode("visual", -1);
    assert.deepEqual(labels, []);
});

test("a mode event of one window leaves the label of another alone", async () => {
    const { hud, labels, set_mode } = setup({ mode_indicator: "always" });
    await hud.track(1);
    await hud.track(2);
    await set_mode("visual", 2);
    assert.deepEqual(labels, ["1 normal always classic", "2 normal always classic", "2 visual always classic"]);
});

test("the label of a failing Experiment call is logged and the next update still runs", async () => {
    const calls: string[] = [];
    const hud = create_hud_service({
        overlay: { mount: async () => {}, unmount: async () => {}, resize: async (args) => args.height, setModeLabel: async ({ mode }) => (calls.push(mode), Promise.reject(new Error("no such window"))), onClosed: { addListener: () => {}, removeListener: () => {} } },
        read_settings: async () => settings_with({ mode_indicator: "always" }),
        read_root: async () => sample_root(),
        read_marks: async () => ({}),
        send_changed: () => {},
        timers: fake_timers(),
    });
    const quiet = console.error;
    console.error = () => {};
    try {
        await hud.track(1);
        await hud.on_keys_event({ command: "mode", mode: "visual", windowId: 1 });
    } finally {
        console.error = quiet;
    }
    assert.deepEqual(calls, ["normal", "visual"]);
});

test("the page mounts for a panel only, whatever the mode setting says", async () => {
    const { hud, log, timers, pending } = setup({ mode_indicator: "always" });
    await hud.track(1);
    assert.deepEqual(log, []);
    await pending(["g"]);
    timers.advance(300);
    await settle();
    await pending([]);
    await settle();
    assert.deepEqual(log, ["mount hud@1", "unmount hud@1"]);
});

test("a toast mounts the page and lasts toast_error_ms for an error and toast_ms for a result", async () => {
    const { hud, log, timers, state } = setup({ toast_ms: 1000, toast_error_ms: 4000 });
    assert.equal(await hud.toast(1, "failed", true), true);
    assert.equal(await hud.toast(1, "done", false), true);
    await settle();
    assert.deepEqual((await state()).toasts.map((toast) => toast.text), ["failed", "done"]);
    assert.equal(log[0], "mount hud@1");
    timers.advance(1000);
    await settle();
    assert.deepEqual((await state()).toasts.map((toast) => toast.text), ["failed"]);
    timers.advance(3000);
    await settle();
    assert.deepEqual((await state()).toasts, []);
    assert.equal(log.at(-1), "unmount hud@1");
});

test("a toast time of zero or a missing window shows no toast, so the caller falls back to a notification", async () => {
    const { hud, log } = setup({ toast_ms: 0, toast_error_ms: 0 });
    assert.equal(await hud.toast(1, "x", true), false);
    assert.equal(await hud.toast(-1, "x", true), false);
    assert.deepEqual(log, []);
});

test("without the Experiment no toast shows", async () => {
    const hud = create_hud_service({ overlay: undefined, read_settings: async () => settings_with({}), read_root: async () => sample_root(), read_marks: async () => ({}), send_changed: () => {}, timers: fake_timers() });
    assert.equal(await hud.toast(1, "x", true), false);
});

test("a window that goes away drops its toasts and timers and mounts nothing after", async () => {
    const { hud, log, timers } = setup();
    await hud.toast(1, "x", true);
    await settle();
    hud.forget(1);
    await settle();
    assert.equal(timers.pending(), 0);
    assert.deepEqual(log.filter((line) => line.startsWith("mount") || line.startsWith("unmount")), ["mount hud@1"]);
});

test("the which-key panel, a toast and the command line page can show together: the hud keeps its own page", async () => {
    const { hud, log, timers, pending, state } = setup();
    await pending(["g"]);
    timers.advance(300);
    await settle();
    await hud.toast(1, "failed", true);
    await settle();
    const shown = await state();
    assert.deepEqual(shown.which_key?.title, ["+Go"]);
    assert.equal(shown.toasts.length, 1);
    assert.equal(log.filter((line) => line.startsWith("mount")).length, 1);
});

test("a message that is not a hud request is left to other handlers", () => {
    const { hud } = setup();
    assert.equal(hud.handle({ type: "cmdline.hello", windowId: 1 }), undefined);
    assert.equal(hud.handle({ type: "hud.state", windowId: "1" }), undefined);
    assert.equal(hud.handle(null), undefined);
});

test("events that are commands are ignored", async () => {
    const { hud, log } = setup();
    const invocation: KeysEvent = { command: "msg.archive", args: {}, count: 1, windowId: 1, messageIds: [] };
    await hud.on_keys_event(invocation);
    assert.deepEqual(log, []);
});

function failing_mount() {
    const log: string[] = [];
    const hud = create_hud_service({
        overlay: { mount: async () => Promise.reject(new Error("no such window")), unmount: async () => void log.push("unmount"), resize: async (args) => args.height, setModeLabel: async () => {}, onClosed: { addListener: () => {}, removeListener: () => {} } },
        read_settings: async () => settings_with({ mode_indicator: "off" }),
        read_root: async () => sample_root(),
        read_marks: async () => ({}),
        send_changed: () => {},
        timers: fake_timers(),
    });
    return { hud, log };
}

test("a toast whose page cannot mount reports false, so the caller sends a notification, and leaves no toast behind", async () => {
    const { hud } = failing_mount();
    const quiet = console.error;
    console.error = () => {};
    try {
        assert.equal(await hud.toast(1, "failed", true), false);
    } finally {
        console.error = quiet;
    }
    assert.deepEqual((await hud.handle({ type: "hud.state", windowId: 1 }))?.toasts, []);
});

test("a toast whose page is already mounted reports true", async () => {
    const { hud } = setup({ mode_indicator: "always" });
    await hud.track(1);
    assert.equal(await hud.toast(1, "failed", true), true);
});

test("the toasts lift while the command line is open in the window and drop when it closes", async () => {
    const { hud, state } = setup();
    await hud.track(1);
    assert.equal((await state()).lift_px, 0);
    hud.set_lifted(1, true);
    assert.equal((await state()).lift_px, CMDLINE_INITIAL_HEIGHT_PX + LIFT_GAP_PX);
    hud.set_lifted(1, false);
    assert.equal((await state()).lift_px, 0);
});

test("the lift follows the height the prompt page reports, restarts from the starting height on the next prompt, and ignores a height while not lifted", async () => {
    const { hud, state } = setup();
    await hud.track(1);
    hud.set_box_height(1, 300);
    assert.equal((await state()).lift_px, 0);
    hud.set_lifted(1, true);
    hud.set_box_height(1, 300);
    assert.equal((await state()).lift_px, 300 + LIFT_GAP_PX);
    hud.set_box_height(1, 350);
    assert.equal((await state()).lift_px, 350 + LIFT_GAP_PX);
    // A prompt taller than the hud box leaves room for three toasts.
    hud.set_box_height(1, 900);
    assert.equal((await state()).lift_px, MAX_LIFT_PX);
    hud.set_lifted(1, false);
    hud.set_lifted(1, true);
    assert.equal((await state()).lift_px, CMDLINE_INITIAL_HEIGHT_PX + LIFT_GAP_PX);
});

test("a prompt too tall to lift above holds back the toasts, so none covers a line of it", async () => {
    const { hud, state } = setup();
    await hud.track(1);
    await hud.toast(1, "failed", true);
    hud.set_lifted(1, true);
    hud.set_box_height(1, MAX_LIFT_PX);
    assert.deepEqual((await state()).toasts, []);
    hud.set_box_height(1, MAX_LIFT_PX - LIFT_GAP_PX);
    await settle();
    assert.equal((await state()).toasts.length, 1);
});

test("toasts held back by a tall prompt show after it for their whole time", async () => {
    const { hud, state, timers } = setup({ toast_ms: 3000, toast_error_ms: 6000 });
    await hud.track(1);
    await hud.toast(1, "before", true);
    hud.set_lifted(1, true);
    hud.set_box_height(1, MAX_LIFT_PX);
    assert.equal(await hud.toast(1, "during", false), true);
    timers.advance(30_000);
    assert.deepEqual((await state()).toasts, []);
    hud.set_lifted(1, false);
    await settle();
    const texts = async () => (await state()).toasts.map(({ text }) => text);
    assert.deepEqual(await texts(), ["before", "during"]);
    timers.advance(3000);
    assert.deepEqual(await texts(), ["before"]);
    timers.advance(3000);
    assert.deepEqual(await texts(), []);
});

test("a lifting overlay passes a height to the hud only when the Experiment applied it", async () => {
    const heights: string[] = [];
    const hud = { set_lifted() {}, set_box_height: (window_id: number, px: number) => void heights.push(`${window_id}:${px}`) };
    let applied = 300;
    const base = { mount: async () => {}, unmount: async () => {}, resize: async () => applied, setModeLabel: async () => {}, onClosed: { addListener: () => {}, removeListener: () => {} } };
    const wrapped = lifting_toasts(base, hud, false);
    assert.equal(await wrapped.resize({ windowId: 1, surface: "cmdline", mount: 2, height: 300 }), 300);
    applied = 0;
    assert.equal(await wrapped.resize({ windowId: 1, surface: "cmdline", mount: 1, height: 90 }), 0);
    // A box held inside a short window lifts by what it covers.
    applied = 240;
    await wrapped.resize({ windowId: 1, surface: "cmdline", mount: 2, height: 400 });
    assert.deepEqual(heights, ["1:300", "1:240"]);
});

test("a command line opened and closed in a window the hud does not track leaves no entry, so a later which-key prefix mounts nothing there", async () => {
    const { hud, body_pending, log, timers } = setup({ which_key_delay_ms: 300 });
    hud.set_lifted(5, true);
    hud.set_lifted(5, false);
    await body_pending(["g"], 5);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
    assert.equal(timers.pending(), 0);
});

test("a lifting mount lifts the toasts, a plain one sets them down, and a failed mount undoes it", async () => {
    const lifted: string[] = [];
    const base = { mount: async () => {}, unmount: async () => {}, resize: async (args: { height: number }) => args.height, setModeLabel: async () => {}, onClosed: { addListener: () => {}, removeListener: () => {} } };
    const wrapped = lifting_toasts(base, { set_lifted: (window_id, on) => void lifted.push(`${window_id}:${on}`), set_box_height() {} }, true);
    await wrapped.mount({ windowId: 1, surface: "cmdline" });
    await wrapped.mount({ windowId: 1, surface: "hud" });
    await wrapped.unmount({ windowId: 1, surface: "cmdline" });
    assert.deepEqual(lifted, ["1:true", "1:false"]);
    const refusing = lifting_toasts({ ...base, mount: async () => Promise.reject(new Error("no")) }, { set_lifted: (window_id, on) => void lifted.push(`${window_id}:${on}`), set_box_height() {} }, true);
    await assert.rejects(refusing.mount({ windowId: 2, surface: "cmdline" }));
    assert.deepEqual(lifted.slice(2), ["2:true", "2:false"]);
    // The command line mounts without the lift, so it also sets a lift down that a replaced prompt left.
    const flat = lifting_toasts(base, { set_lifted: (window_id, on) => void lifted.push(`${window_id}:${on}`), set_box_height() {} }, false);
    await flat.mount({ windowId: 3, surface: "cmdline" });
    assert.deepEqual(lifted.slice(4), ["3:false"]);
});

test("keys from a window with no id show no panel", async () => {
    const { log, timers, pending } = setup();
    await pending(["g"], -1);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
});

test("the label gets the colors of the theme setting, and a theme change sends the new ones", async () => {
    const { hud, label_colors, set_settings } = setup({ mode_indicator: "always", theme: "oasis_desert" });
    await hud.track(1);
    assert.deepEqual(label_colors.at(-1), mode_label_colors(resolve_theme("oasis_desert")));
    set_settings({ theme: "oasis_sol" });
    await hud.settings_changed();
    assert.deepEqual(label_colors.at(-1), mode_label_colors(resolve_theme("oasis_sol")));
});

test("show_root shows the root panel at once, and the next reported end removes it", async () => {
    const { hud, log, pending, state } = setup({ which_key_delay_ms: 0 });
    await hud.show_root(1);
    assert.deepEqual(log, ["mount hud@1"]);
    assert.deepEqual((await state()).which_key?.rows.map((row) => row.key), ["j", "d", "g"]);
    await pending([]);
    await settle();
    assert.deepEqual(log, ["mount hud@1", "unmount hud@1"]);
});

test("a prefix typed in a message document lists the message keys, and the redraw reads the same tree", async () => {
    const { hud, timers, body_pending, pending, state } = setup();
    await hud.track(1);
    await body_pending(["g"]);
    timers.advance(300);
    await settle();
    assert.deepEqual((await state()).which_key?.rows.map((row) => row.label), ["Only in a message"]);
    await body_pending(["g", "x"]);
    await settle();
    assert.equal((await state()).which_key, null, "a prefix with no continuations ends the panel");
    await pending(["g"]);
    timers.advance(300);
    await settle();
    assert.ok((await state()).which_key?.rows.some((row) => row.label === "First row"), "the main tree rows show");
});

test("with a panel up, a report from the other source redraws at once with its own tree", async () => {
    const { hud, timers, body_pending, pending, state } = setup();
    await hud.track(1);
    const labels = async () => (await state()).which_key?.rows.map((row) => row.label);
    await body_pending(["g"]);
    timers.advance(300);
    await settle();
    assert.deepEqual(await labels(), ["Only in a message"]);
    await pending(["g"]);
    await settle();
    assert.ok((await labels())?.includes("First row"), "main after body");
    await body_pending(["g"]);
    await settle();
    assert.deepEqual(await labels(), ["Only in a message"]);
});

test("a prefix typed on an own page lists the page keys and not the message keys", async () => {
    const { hud, timers, body_pending, state } = setup();
    await hud.track(1);
    await body_pending(["g"], 1, "own");
    timers.advance(300);
    await settle();
    assert.deepEqual((await state()).which_key?.rows.map((row) => row.label), ["Only on a page"]);
});

test("a report from a window the hud does not track mounts nothing", async () => {
    const { log, timers, body_pending } = setup();
    await body_pending(["g"], 9);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
});


test("an empty prefix from a message document removes its panel", async () => {
    const { hud, log, timers, body_pending } = setup();
    await hud.track(1);
    log.length = 0;
    await body_pending(["g"]);
    timers.advance(300);
    await settle();
    await body_pending([]);
    await settle();
    assert.deepEqual(log, ["mount hud@1", "unmount hud@1"]);
});

test("a pending report that names the page source lists the page tree, and a redraw reads it again", async () => {
    const { timers, pending, state } = setup({ which_key_delay_ms: 300 });
    await pending(["g"], 1, { source: "page" });
    timers.advance(300);
    await settle();
    assert.deepEqual((await state()).which_key?.rows.map((row) => row.key), ["y"]);
});

test("a root report shows the named tree at once, whatever the delay", async () => {
    const { log, pending, state } = setup({ which_key_delay_ms: 0 });
    await pending([], 1, { source: "message", root: true });
    assert.deepEqual(log, ["mount hud@1"]);
    assert.deepEqual((await state()).which_key?.rows.map((row) => row.key), ["g"]);
});

test("a tracked message window shows the panel, the toasts and the mode label, also on a mode event and a settings change", async () => {
    const { hud, log, labels, timers, state, body_pending } = setup({ mode_indicator: "always", which_key_delay_ms: 300 });
    await hud.track(7, "message");
    assert.deepEqual(labels, ["7 normal always classic"]);
    await body_pending(["g"], 7);
    timers.advance(300);
    await settle();
    assert.deepEqual(log, ["mount hud@7"]);
    assert.deepEqual((await state(7)).which_key?.rows.map((row) => row.label), ["Only in a message"]);
    assert.equal(await hud.toast(7, "Archived", false), true);
    await hud.on_keys_event({ command: "mode", mode: "insert", windowId: 7 });
    await hud.settings_changed();
    assert.deepEqual(labels, ["7 normal always classic", "7 insert always classic", "7 insert always classic"]);
    hud.forget(7);
    assert.equal((await state(7)).which_key, null);
});

test("a pending or mode event of a window the hud does not track mounts nothing and sets no label", async () => {
    const { hud, log, labels, timers } = setup({ mode_indicator: "always" });
    await hud.on_keys_event({ command: "pending", keys: ["g"], windowId: 9, source: "window" });
    await hud.on_keys_event({ command: "pending", keys: [], windowId: 9, source: "window", root: true });
    await hud.on_keys_event({ command: "mode", mode: "insert", windowId: 9 });
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, []);
    assert.deepEqual(labels, []);
    assert.equal((await hud.handle({ type: "hud.state", windowId: 9 }))?.which_key, null);
});

test("a refusal toast in a window where no hud page can mount leaves the window untracked, so its later prefixes try no mount", async () => {
    const mounts: number[] = [];
    const timers = fake_timers();
    const hud = create_hud_service({
        overlay: { mount: async ({ windowId }) => (mounts.push(windowId), Promise.reject(new Error(`no main window has id ${windowId}`))), unmount: async () => {}, resize: async (args) => args.height, setModeLabel: async () => {}, onClosed: { addListener: () => {}, removeListener: () => {} } },
        read_settings: async () => settings_with({ mode_indicator: "off" }),
        read_root: async () => message_root(),
        read_marks: async () => ({}),
        send_changed: () => {},
        timers,
    });
    const quiet = console.error;
    console.error = () => {};
    try {
        assert.equal(await hud.toast(9, "Thunderbird cannot open a conversation", true), false);
        mounts.length = 0;
        await hud.on_keys_event({ command: "pending", keys: ["g"], windowId: 9, source: "window" });
        timers.advance(1000);
        await settle();
    } finally {
        console.error = quiet;
    }
    assert.deepEqual(mounts, []);
});

test("a main window tracked while a toast of the still untracked window mounts stays tracked when that mount fails", async () => {
    const mounts: number[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const timers = fake_timers();
    const hud = create_hud_service({
        overlay: { mount: async ({ windowId }) => (mounts.push(windowId), await gate, Promise.reject(new Error("not ready yet"))), unmount: async () => {}, resize: async (args) => args.height, setModeLabel: async () => {}, onClosed: { addListener: () => {}, removeListener: () => {} } },
        read_settings: async () => settings_with({ mode_indicator: "off" }),
        read_root: async () => sample_root(),
        read_marks: async () => ({}),
        send_changed: () => {},
        timers,
    });
    const quiet = console.error;
    console.error = () => {};
    try {
        const toasted = hud.toast(3, "failed", true);
        await settle();
        const tracked = hud.track(3);
        release();
        assert.equal(await toasted, false);
        await tracked;
        mounts.length = 0;
        await hud.on_keys_event({ command: "pending", keys: ["g"], windowId: 3 });
        timers.advance(1000);
        await settle();
    } finally {
        console.error = quiet;
    }
    assert.deepEqual(mounts, [3], "the which-key panel of the tracked window still tries to show");
});

// A compose window: the panel lists the compose tree, and the toasts stay system notifications.
function compose_setup(overrides: Partial<Settings> = {}) {
    const log: string[] = [];
    const timers = fake_timers();
    const sources: string[] = [];
    const hud = create_hud_service({
        overlay: {
            mount: async ({ windowId, surface }) => void log.push(`mount ${surface}@${windowId}`),
            unmount: async ({ windowId, surface }) => void log.push(`unmount ${surface}@${windowId}`),
            resize: async (args) => args.height, setModeLabel: async () => void log.push("label"),
            onClosed: { addListener: () => {}, removeListener: () => {} },
        },
        read_settings: async () => settings_with({ mode_indicator: "always", which_key_delay_ms: 200, ...overrides }),
        read_root: async (source) => (sources.push(source), source === "compose" ? own_root() : sample_root()),
        read_marks: async () => ({}),
        send_changed: (window_id) => void log.push(`changed ${window_id}`),
        timers,
    });
    const pending = (keys: string[], window_id: number) => hud.on_keys_event({ command: "pending", keys, windowId: window_id, source: "compose" });
    const state = async (window_id: number): Promise<HudState> => (await hud.handle({ type: "hud.state", windowId: window_id }))!;
    return { hud, log, timers, sources, pending, state };
}

test("a tracked compose window shows the panel of the compose tree after the delay, and makes no label call", async () => {
    const { hud, log, timers, sources, pending, state } = compose_setup();
    await hud.track(9, "compose");
    assert.deepEqual(log, []);
    await pending(["g"], 9);
    timers.advance(199);
    await settle();
    assert.deepEqual(log, []);
    timers.advance(1);
    await settle();
    assert.deepEqual(log, ["mount hud@9"]);
    assert.equal(sources.at(-1), "compose");
    assert.deepEqual((await state(9)).which_key?.rows.map((row) => row.key), ["y"]);
});

test("a compose window that is not tracked, or is gone, shows nothing", async () => {
    const { hud, log, timers, pending } = compose_setup();
    await pending(["g"], 9);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, [], "an untracked window");
    await hud.track(9, "compose");
    await pending(["g"], 9);
    hud.forget(9);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, [], "a window that closed during the delay mounts nothing");
    await pending([], 9);
    await pending(["g"], 9);
    timers.advance(1000);
    await settle();
    assert.deepEqual(log, [], "a late report of the closed window is dropped");
});

test("a compose window that closes with its panel up leaves nothing behind: no timer, no later mount", async () => {
    const { hud, log, timers, pending } = compose_setup();
    await hud.track(9, "compose");
    await pending(["g"], 9);
    timers.advance(200);
    await settle();
    assert.deepEqual(log, ["mount hud@9"]);
    hud.forget(9);
    await pending([], 9);
    timers.advance(10000);
    await settle();
    assert.equal(timers.pending(), 0);
    assert.deepEqual(log, ["mount hud@9"]);
});

test("the panel of a compose window ends on its own end report, a blur of the window and a prefix in another window", async () => {
    const { hud, log, timers, pending } = compose_setup();
    await hud.track(9, "compose");
    await hud.track(10, "compose");
    await pending(["g"], 9);
    timers.advance(200);
    await settle();
    await pending([], 9);
    await settle();
    assert.deepEqual(log, ["mount hud@9", "unmount hud@9"]);
    log.length = 0;
    await pending(["g"], 9);
    timers.advance(200);
    await settle();
    hud.close_which_key(10);
    await settle();
    assert.deepEqual(log, ["mount hud@9", "unmount hud@9"], "another window took the focus");
    log.length = 0;
    await pending(["g"], 9);
    timers.advance(200);
    await settle();
    await pending(["g"], 10);
    timers.advance(200);
    await settle();
    assert.deepEqual(log, ["mount hud@9", "unmount hud@9", "mount hud@10"]);
});

test("the panel stays when the window itself keeps the focus, as a draft save does: only a blur of the window or a report ends it", async () => {
    const { hud, log, timers, pending } = compose_setup();
    await hud.track(9, "compose");
    await pending(["g"], 9);
    timers.advance(200);
    await settle();
    hud.close_which_key(9);
    await settle();
    assert.deepEqual(log, ["mount hud@9"]);
});

test("which_key_skip and a zero delay hold back the panel of a compose window as in the mail tab", async () => {
    const skipped = compose_setup({ which_key_skip: ["g"] });
    await skipped.hud.track(9, "compose");
    await skipped.pending(["g"], 9);
    skipped.timers.advance(5000);
    await settle();
    assert.deepEqual(skipped.log, []);
    const off = compose_setup({ which_key_delay_ms: 0 });
    await off.hud.track(9, "compose");
    await off.pending(["g"], 9);
    off.timers.advance(5000);
    await settle();
    assert.deepEqual(off.log, []);
});

test("a toast for a compose window shows nowhere and reports it, so the caller sends a system notification", async () => {
    const { hud, log, timers, pending } = compose_setup({ toast_ms: 1000, toast_error_ms: 4000 });
    await hud.track(9, "compose");
    assert.equal(await hud.toast(9, "saved", false), false);
    assert.equal(await hud.toast(9, "failed", true), false);
    assert.deepEqual(log, []);
    await pending(["g"], 9);
    timers.advance(200);
    await settle();
    assert.equal(await hud.toast(9, "saved", false), false);
    assert.deepEqual(log, ["mount hud@9"]);
});

test("a late end report of one window leaves the panel of another window up", async () => {
    const { hud, log, timers, pending } = compose_setup();
    await hud.track(9, "compose");
    await hud.track(10, "compose");
    await pending(["g"], 10);
    timers.advance(200);
    await settle();
    await pending([], 9);
    await settle();
    assert.deepEqual(log, ["mount hud@10"]);
});

test("a root report of a compose window shows the compose root at once and the next end report removes it", async () => {
    const { hud, log, sources, pending, state } = compose_setup();
    await hud.track(9, "compose");
    await hud.on_keys_event({ command: "pending", keys: [], root: true, windowId: 9, source: "compose" });
    await settle();
    assert.deepEqual(log, ["mount hud@9"]);
    assert.deepEqual((await state(9)).which_key?.rows.map((row) => row.key), ["g"]);
    assert.equal(sources.at(-1), "compose");
    await pending([], 9);
    await settle();
    assert.deepEqual(log, ["mount hud@9", "unmount hud@9"]);
});

test("a held report opens the panel at once, with a delay of zero and with its prefix in which_key_skip, and the panel says held", async () => {
    const { log, pending, state } = setup({ which_key_delay_ms: 0, which_key_skip: ["g"] });
    await pending(["g"], 1, { held: true });
    await settle();
    assert.deepEqual(log, ["mount hud@1"]);
    const panel = (await state()).which_key;
    assert.equal(panel?.held, true);
    assert.deepEqual(panel?.title, ["+Go"]);
    await pending(["g"]);
    await settle();
    assert.equal((await state()).which_key, null, "the same keys with no hold follow the settings again");
});

test("a held report counts as a key event: a delayed panel of the plain prefix cannot draw over it", async () => {
    const { timers, pending, state } = setup({ which_key_delay_ms: 300 });
    await pending(["g"]);
    await pending(["g"], 1, { held: true });
    await settle();
    timers.advance(1000);
    await settle();
    assert.equal((await state()).which_key?.held, true);
    assert.equal(timers.pending(), 0);
});

test("a pick hides a held panel and the end of its labels shows it again, and a later key report shows it too", async () => {
    const { hud, log, pending, state } = setup();
    await pending(["g"], 1, { held: true });
    await settle();
    hud.suspend(1);
    await settle();
    assert.equal((await state()).which_key, null);
    assert.deepEqual(log, ["mount hud@1", "changed 1"], "the page stays mounted and draws no panel");
    hud.resume(1);
    await settle();
    assert.equal((await state()).which_key?.held, true);
    hud.suspend(1);
    await pending(["g"], 1, { held: true });
    await settle();
    assert.equal((await state()).which_key?.held, true, "a key after the pick began clears the hide");
    hud.resume(1);
    hud.resume(1);
    await settle();
    assert.equal((await state()).which_key?.held, true);
});

test("an end of labels after a tab change, a blur or an end report draws nothing", async () => {
    for (const leave of [(hud: ReturnType<typeof setup>["hud"]) => hud.close_which_key(), (hud: ReturnType<typeof setup>["hud"]) => hud.close_which_key(2)]) {
        const { hud, pending, state } = setup();
        await pending(["g"], 1, { held: true });
        await settle();
        hud.suspend(1);
        leave(hud);
        hud.resume(1);
        await settle();
        assert.equal((await state()).which_key, null);
    }
    const { hud, pending, state } = setup();
    await pending(["g"], 1, { held: true });
    await settle();
    hud.suspend(1);
    await pending([]);
    hud.resume(1);
    await settle();
    assert.equal((await state()).which_key, null);
});

test("the end of labels in one window leaves the hidden panel of another hidden", async () => {
    const { hud, pending, state } = setup();
    await pending(["g"], 2);
    await pending(["g"], 1, { held: true });
    await settle();
    hud.suspend(1);
    hud.suspend(2);
    hud.resume(2);
    await settle();
    assert.equal((await state(1)).which_key, null);
    assert.equal((await state(2)).which_key, null, "window 2 had no panel to show");
    hud.resume(1);
    await settle();
    assert.equal((await state(1)).which_key?.held, true);
});

test("a message load ends the panel of the start page's keys and keeps the mail tab's and the reading pane's", async () => {
    const { hud, pending, state } = setup();
    await pending(["g"], 1, { held: true });
    await settle();
    hud.message_loaded(1);
    await settle();
    assert.equal((await state()).which_key?.held, true, "stepping through messages in a mail tab hold loads one with each key");
    await hud.on_body_pending(1, ["g"], "message", true);
    await settle();
    hud.message_loaded(1);
    await settle();
    assert.equal((await state()).which_key?.held, true, "a reading pane hold steps through messages too, and pages.js ends the panels no hold keeps");
    await hud.on_body_pending(1, ["g"], "own", true);
    await settle();
    hud.suspend(1);
    hud.message_loaded(1);
    hud.resume(1);
    await settle();
    assert.equal((await state()).which_key, null, "a message replaced the start page, so the labels' end shows nothing");
});

test("a message load stops the delayed panel of the start page's prefix, and leaves the mail tab's and the reading pane's delayed panels", async () => {
    const { hud, timers, pending, state } = setup({ which_key_delay_ms: 300 });
    await pending(["j"]);
    await hud.on_body_pending(1, ["g"], "own");
    hud.message_loaded(1);
    timers.advance(1000);
    await settle();
    assert.equal((await state()).which_key, null, "the start page's prefix opens no panel over the message");
    await pending(["g"]);
    hud.message_loaded(1);
    timers.advance(1000);
    await settle();
    assert.deepEqual((await state()).which_key?.title, ["+Go"], "a mail tab hold steps through messages, so its prefix survives a load");
    await hud.on_body_pending(1, ["g"], "message");
    hud.message_loaded(1);
    timers.advance(1000);
    await settle();
    assert.ok((await state()).which_key !== null, "the reading pane's prefix survives a load too");
});
