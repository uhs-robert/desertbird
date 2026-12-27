import assert from "node:assert/strict";
import { test } from "node:test";
import { is_typing_element } from "../src/chrome/focus.ts";
import { OVERLAY_BROWSER_ID, OVERLAY_LOADING_ID } from "../src/chrome/overlay_id.ts";
import { create_runtime } from "../src/chrome/runtime.ts";
import type { KeydownEvent, KeyTarget, RuntimeDeps, WindowListener } from "../src/chrome/runtime.ts";
import { compile_default_keymap } from "../src/background/commands/index.ts";
import { mark_steps } from "../src/background/config/keymap.ts";
import { create_list_port } from "../src/chrome/view.ts";
import type { About3PaneLike, ListPort } from "../src/chrome/view.ts";
import { COMPILED_KEYMAP_VERSION } from "../src/shared/protocol.ts";
import type { KeyPosition, KeysInvocation, KeysMode, KeysPending } from "../src/shared/protocol.ts";
import { StubExtensionError, add_on_load, stub_platform } from "./chrome_stubs.ts";

class FakeWindow implements KeyTarget {
    listeners = new Set<(event: KeydownEvent) => void>();
    /** The bubble-phase keydown listeners, which run after Thunderbird's own handlers. */
    bubble_listeners = new Set<(event: KeydownEvent) => void>();
    tab_listeners = new Set<() => void>();
    blur_listeners = new Set<() => void>();
    pane_focus_listeners = new Set<() => void>();
    /** The mode `mark` last put on the window. */
    marked_mode = "";
    adds = 0;
    in_mail_tab = true;
    in_reading_pane = false;
    /** The folder tree rows and selection while the folder pane has the focus, or null. */
    folder: { rows: number; selected: number } | null = null;
    body_script_live = false;
    /** The focus sits in the overlay's browser and its page is not ready. */
    overlay_loading = false;
    /** What `run_pane_key` does and answers. By default no command is a pane move. */
    run_pane_key: (id: string) => boolean | null = () => null;
    /** What `key_position` answers, read at each call. By default the fake names no pane and no folder. */
    key_position: () => KeyPosition = () => ({});
    /** The keys the open menu takes, or null with no menu open. */
    menu_keys: string[] | null = null;
    has_focus = true;
    /** The focus sits in a text field. */
    text_field = false;
    /** The count of ended hint picks the runtime reads through `hints_done_of`. */
    hints_done = 0;
    document = { getElementById: () => ({ tabInfo: [], currentTabInfo: null }), hasFocus: () => this.has_focus };
    /** The current row (Thunderbird's `currentIndex`). */
    cursor = 0;
    /** The selected rows, in ascending order. */
    chosen: number[] = [0];
    /** How many times the fake fired Thunderbird's `select` event: a change of the selection, never a move of the cursor alone. */
    select_events = 0;
    /** Called inside each `select` event, as Thunderbird's own listeners run inside the call that changes the selection. */
    on_select: () => void = () => {};
    /** The current row. Setting it from a test stands for a click: that row alone is selected. */
    get selected(): number {
        return this.cursor;
    }
    set selected(index: number) {
        this.cursor = index;
        this.chosen = [index];
    }
    rows = 10;
    addEventListener(type: "keydown", listener: (event: KeydownEvent) => void, capture: boolean): void;
    addEventListener(type: "TabSelect", listener: () => void, capture: boolean): void;
    addEventListener(type: "blur", listener: () => void, capture: boolean): void;
    addEventListener(type: "focusin", listener: () => void, capture: boolean): void;
    addEventListener(type: string, listener: (event?: any) => void, capture?: boolean) {
        if (type === "focusin") return;
        if (type === "blur") return void this.blur_listeners.add(listener);
        if (type === "TabSelect") return void this.tab_listeners.add(listener as () => void);
        if (capture === false) return void this.bubble_listeners.add(listener);
        this.adds++;
        this.listeners.add(listener);
    }
    removeEventListener(type: "keydown", listener: (event: KeydownEvent) => void, capture: boolean): void;
    removeEventListener(type: "TabSelect", listener: () => void, capture: boolean): void;
    removeEventListener(type: "blur", listener: () => void, capture: boolean): void;
    removeEventListener(type: "focusin", listener: () => void, capture: boolean): void;
    removeEventListener(type: string, listener: (event?: any) => void, capture?: boolean) {
        if (type === "focusin") return;
        if (type === "blur") return void this.blur_listeners.delete(listener);
        if (type === "TabSelect") return void this.tab_listeners.delete(listener as () => void);
        (capture === false ? this.bubble_listeners : this.listeners).delete(listener);
    }
    /** A tab switch with no key: a click on the tab bar. */
    select_tab() {
        for (const listener of [...this.tab_listeners]) listener();
    }
    /** Focus moves into the reading pane with no key (a click or `<A-l>`), or back out of it. Only the move in is reported, as the real listener does. */
    move_focus(to_reading_pane: boolean) {
        const entered = to_reading_pane && !this.in_reading_pane;
        this.in_reading_pane = to_reading_pane;
        if (entered) for (const listener of [...this.pane_focus_listeners]) listener();
    }
    /** A blur event. `window_lost_focus` is whether the whole window deactivated (an alt-tab) or focus only moved between elements inside it. */
    blur(window_lost_focus = true) {
        this.has_focus = !window_lost_focus;
        for (const listener of [...this.blur_listeners]) listener();
    }
    /** The first and last selected rows, or null when one row or none is selected. Setting it selects that run of rows, and null selects the current row alone. */
    get range(): [number, number] | null {
        return this.chosen.length > 1 ? [this.chosen[0]!, this.chosen.at(-1)!] : null;
    }
    set range(span: [number, number] | null) {
        this.chosen = span ? Array.from({ length: span[1] - span[0] + 1 }, (_, offset) => span[0] + offset) : [this.cursor];
    }
    private choose(rows: number[]) {
        this.chosen = [...rows].sort((a, b) => a - b);
        this.select_events++;
        this.on_select();
    }
    /** What the list is showing: a new object stands for another folder, a rebuilt view. */
    view = {};
    /** The message key at a row where a test has inserted or removed a message. Other rows have their index as key. */
    key_overrides: Record<number, number> = {};
    port(): ListPort {
        const key_at = (index: number) => this.key_overrides[index] ?? index;
        return {
            marks: (rows) => [this.view, ...rows.map(key_at)],
            row_count: () => this.rows,
            selected_index: () => this.cursor,
            select: (index) => void ((this.cursor = index), this.choose([index])),
            selected_rows: () => [...this.chosen],
            select_rows: (rows, current) => {
                assert.equal(new Set(rows).size, rows.length, "a row listed twice would be toggled off again");
                this.choose(rows);
                this.cursor = current;
            },
            // Thunderbird moves the current row to the toggled row and fires `select` inside the call.
            toggle: (index) => void ((this.cursor = index), this.choose(this.chosen.includes(index) ? this.chosen.filter((row) => row !== index) : [...this.chosen, index])),
            move_cursor: (index) => void (this.cursor = index),
            selected_message_ids: () => this.chosen.map((row) => 100 + row),
        };
    }
}

interface KeyResult {
    cancelled: boolean;
    stopped: boolean;
}

function press(window: FakeWindow, key: string, options: Partial<KeydownEvent> = {}): KeyResult {
    const result = { cancelled: false, stopped: false };
    const event: KeydownEvent = {
        key,
        code: "",
        ctrlKey: false,
        altKey: false,
        shiftKey: key.length === 1 && key !== key.toLowerCase(),
        metaKey: false,
        target: { localName: "tbody" },
        preventDefault: () => void (result.cancelled = true),
        stopPropagation: () => void (result.stopped = true),
        ...options,
    };
    // The loading id on the target stands for a focus in the overlay browser whose page is not ready.
    window.overlay_loading = (event.target as { id?: string }).id === OVERLAY_LOADING_ID;
    for (const listener of [...window.listeners]) listener(event);
    // A test sets `defaultPrevented` in the options for an Escape that Thunderbird's own handler used.
    if (!result.stopped) for (const listener of [...window.bubble_listeners]) listener(event);
    return result;
}

const step = (id: string, runs_in: "chrome" | "background") => ({ invocation: { id }, runs_in, count_rule: "repeat" as const });
const leaf = (id: string, runs_in: "chrome" | "background") => ({ kind: "leaf" as const, steps: [step(id, runs_in)] });
const unrepeatable = (id: string) => ({ kind: "leaf" as const, steps: [{ ...step(id, "background"), repeatable: false }] });
const unrepeatable_chrome = (id: string) => ({ kind: "leaf" as const, steps: [{ ...step(id, "chrome"), repeatable: false }] });
const keeps_selection = (id: string) => ({ kind: "leaf" as const, steps: [{ ...step(id, "background"), keeps_selection: true }] });
const tree = () => ({
    version: COMPILED_KEYMAP_VERSION as typeof COMPILED_KEYMAP_VERSION,
    root: {
        kind: "branch",
        children: {
            j: leaf("motion.down", "chrome"),
            k: leaf("motion.up", "chrome"),
            x: leaf("msg.archive", "background"),
            f: leaf("hint.window", "background"),
            q: leaf("motion.sideways", "chrome"),
            ":": leaf("cmdline.open", "background"),
            ".": leaf("repeat.last", "chrome"),
            v: leaf("visual.toggle", "chrome"),
            i: leaf("mode.insert", "chrome"),
            "<C-i>": leaf("mode.insert", "chrome"),
            "<Space>": unrepeatable_chrome("select.toggle"),
            e: { kind: "branch", children: { r: leaf("pane.resize_mode", "chrome") } },
            "<C-b>": { kind: "branch", children: { y: leaf("msg.read", "background") } },
            r: leaf("msg.read", "background"),
            "=": leaf("msg.sort", "background"),
            s: keeps_selection("msg.flag"),
            D: unrepeatable("msg.delete"),
            g: { kind: "branch", children: { g: leaf("motion.top", "chrome") } },
            d: { kind: "branch", children: { d: leaf("msg.delete", "background") } },
        },
    },
});

function setup(list_port_of?: (window: FakeWindow) => ListPort) {
    const windows = [new FakeWindow()];
    const emitted: KeysInvocation[] = [];
    // The `pending` events, kept apart so a test of a command reads only the commands.
    const pending: KeysPending[] = [];
    // The visual mode changes the runtime told the background.
    const modes: KeysMode["mode"][] = [];
    const mode_windows: number[] = [];
    let time = 0;
    let window_listener: WindowListener<FakeWindow> | null = null;
    let registers = 0;
    let unregisters = 0;
    const deps: RuntimeDeps<FakeWindow> = {
        register_window_listener(listener) {
            registers++;
            window_listener = listener;
        },
        unregister_window_listener: () => void unregisters++,
        open_windows: () => windows,
        tab_kind_of: (window) => (window.in_mail_tab ? 0 : 1),
        list_port_of: (window) => (window.in_mail_tab ? (list_port_of ?? ((inner) => inner.port()))(window) : null),
        folder_port_of: ({ folder }) => folder && { row_count: () => folder.rows, selected_index: () => folder.selected, select: (index) => void (folder.selected = index) },
        is_typing_target: (window, event) => is_typing_element(event.target as { localName: string }) || window.body_script_live,
        menu_takes_key: (window, key) => window.menu_keys && window.menu_keys.includes(key.toLowerCase()),
        overlay_is_loading: (window) => window.overlay_loading,
        hints_done_of: (window) => window.hints_done,
        in_reading_pane: (window) => window.in_reading_pane,
        in_text_field: (window) => window.text_field,
        on_tab_select: (window, listener) => {
            window.tab_listeners.add(listener);
            return () => void window.tab_listeners.delete(listener);
        },
        on_reading_pane_focus: (window, listener) => {
            window.pane_focus_listeners.add(listener);
            return () => void window.pane_focus_listeners.delete(listener);
        },
        on_window_blur: (window, listener) => {
            window.blur_listeners.add(listener);
            return () => void window.blur_listeners.delete(listener);
        },
        mark: (window, mode) => void (window.marked_mode = mode),
        run_pane_key: (window, id) => window.run_pane_key(id),
        key_position: (window) => window.key_position(),
        window_id_of: (window) => 7 + windows.indexOf(window),
        now: () => time,
        emit: (event) => void ("keys" in event ? pending.push(event) : "mode" in event ? (modes.push(event.mode), mode_windows.push(event.windowId)) : emitted.push(event)),
    };
    return { modes, mode_windows, advance: (ms: number) => void (time += ms), windows, emitted, pending, runtime: create_runtime(deps), counts: () => ({ registers, unregisters }), load: (window: FakeWindow) => window_listener!.on_load_window(window), unload: (window: FakeWindow) => window_listener!.on_unload_window(window) };
}

test("a motion key runs in the chrome and is cancelled", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    assert.equal(press(windows[0]!, "j").cancelled, true);
    assert.equal(windows[0]!.selected, 1);
});

test("a background leaf is emitted with its window id and a count", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "3");
    press(windows[0]!, "x");
    assert.deepEqual(emitted, [{ command: "msg.archive", args: {}, count: 3, windowId: 7, messageIds: [100] }]);
});

test("x then j at once: x carries the ids selected at its own key press", () => {
    // The real adapter over a fake about:3pane, so the ids come from the thread list as it stands when each key runs.
    const about_3pane: About3PaneLike & { selected: number } = {
        selected: 0,
        gDBView: { rowCount: 10, getSelectedMsgHdrs: () => [{ key: about_3pane.selected }] },
        threadTree: {
            get selectedIndex() { return about_3pane.selected; },
            set selectedIndex(index: number) { about_3pane.selected = index; },
            get currentIndex() { return about_3pane.selected; },
        },
    };
    const { windows, emitted, runtime } = setup(() => create_list_port(about_3pane, (header) => 500 + (header as { key: number }).key));
    runtime.install(tree());
    press(windows[0]!, "x");
    press(windows[0]!, "j");
    assert.equal(about_3pane.selected, 1, "j moved the selection before the background could read it");
    assert.deepEqual(emitted.map((invocation) => invocation.messageIds), [[500]]);
});

test("the list port drops a header the extension cannot name", () => {
    const about_3pane: About3PaneLike = { gDBView: { rowCount: 3, getSelectedMsgHdrs: () => [{ key: 1 }, { key: 2 }, { key: 3 }] }, threadTree: { selectedIndex: 0, currentIndex: 0 } };
    const port = create_list_port(about_3pane, (header) => ((header as { key: number }).key === 2 ? null : (header as { key: number }).key));
    assert.deepEqual(port.selected_message_ids(), [1, 3]);
    assert.deepEqual(create_list_port({ ...about_3pane, gDBView: null }, () => 1).selected_message_ids(), []);
});

test("a sequence waits, completes, and cancels each key", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    windows[0]!.selected = 5;
    assert.equal(press(windows[0]!, "g").cancelled, true);
    assert.equal(windows[0]!.selected, 5);
    assert.equal(press(windows[0]!, "g").cancelled, true);
    assert.equal(windows[0]!.selected, 0);
});

test("an unbound plain printable key is swallowed, a named or modified key passes", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    assert.equal(press(window, "m").cancelled, true);
    assert.equal(press(window, "J").cancelled, true);
    for (const key of ["Enter", "Escape", "ArrowDown", "Tab", "Backspace"]) assert.equal(press(window, key).cancelled, false, key);
    assert.equal(press(window, "j", { ctrlKey: true }).cancelled, false);
    assert.equal(press(window, "j", { altKey: true }).cancelled, false);
    assert.equal(press(window, "j", { metaKey: true }).cancelled, false);
    assert.equal(window.selected, 0);
});

test("a key in an input, outside the mail tab or from a bare modifier passes", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    assert.equal(press(window, "j", { target: { localName: "input" } }).cancelled, false);
    window.in_mail_tab = false;
    assert.equal(press(window, "j").cancelled, false);
    window.in_mail_tab = true;
    assert.equal(press(window, "Shift").cancelled, false);
    assert.equal(window.selected, 0);
});

const page_tree = () => ({
    version: COMPILED_KEYMAP_VERSION as typeof COMPILED_KEYMAP_VERSION,
    root: {
        kind: "branch",
        children: {
            q: leaf("tab.close", "background"),
            ":": leaf("cmdline.open", "background"),
            x: leaf("msg.archive", "background"),
            o: { kind: "leaf" as const, steps: [{ ...step("cmdline.open", "background"), invocation: { id: "cmdline.open", args: { text: "open " } } }] },
            j: leaf("motion.down", "chrome"),
            g: { kind: "branch", children: { "?": leaf("help.whichkey", "background"), g: leaf("motion.top", "chrome"), p: { kind: "branch", children: { a: leaf("motion.down", "chrome") } } } },
            "<A-q>": leaf("tab.close", "background"),
            "<C-c>": leaf("tab.close_mail", "background"),
        },
    },
});

test("outside the mail tab the key runtime runs nothing, a bound key and a close chord included, and drops a half-typed sequence", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "g");
    window.in_mail_tab = false;
    for (const key of ["q", ":", "x", "j"]) assert.equal(press(window, key).cancelled, false, key);
    assert.equal(press(window, "c", { ctrlKey: true }).cancelled, false);
    window.in_mail_tab = true;
    assert.equal(press(window, "g").cancelled, true, "the g typed before the tab change no longer counts");
    assert.equal(window.selected, 0);
    assert.deepEqual(emitted, []);
});

test("Escape ends a half-typed sequence", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "g");
    assert.equal(press(window, "Escape").cancelled, false);
    window.selected = 4;
    press(window, "g");
    assert.equal(window.selected, 4);
});

test("an unknown chrome id is cancelled and does nothing", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    assert.equal(press(windows[0]!, "q").cancelled, true);
    assert.equal(windows[0]!.selected, 0);
});

test("install rejects a wrong version and a root that is not a branch", () => {
    const { runtime } = setup();
    assert.throws(() => runtime.install({ version: 0, root: tree().root }), /version/);
    assert.throws(() => runtime.install({ version: COMPILED_KEYMAP_VERSION, root: "x" }), /branch/);
    assert.throws(() => runtime.install({ version: COMPILED_KEYMAP_VERSION, root: null }), /branch/);
});

test("a rejected install leaves keys unhooked", () => {
    const { windows, runtime, counts } = setup();
    assert.throws(() => runtime.install({ version: 0, root: {} }));
    assert.equal(counts().registers, 0);
    assert.equal(windows[0]!.listeners.size, 0);
});

test("a second install replaces the tree and adds no listener", () => {
    const { windows, runtime, counts } = setup();
    runtime.install(tree());
    const replaced = tree();
    replaced.root.children.j = leaf("motion.bottom", "chrome");
    runtime.install(replaced);
    assert.equal(counts().registers, 1);
    assert.equal(windows[0]!.adds, 1);
    assert.equal(windows[0]!.listeners.size, 1);
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 9);
});

test("a window opened after the install gets the listener, and an unloaded one loses it", () => {
    const { runtime, load } = setup();
    runtime.install(tree());
    const late = new FakeWindow();
    load(late);
    load(late);
    assert.equal(late.listeners.size, 1);
    assert.equal(late.adds, 1);
    press(late, "j");
    assert.equal(late.selected, 1);
});

test("shutdown removes every listener, unregisters the window listener and clears the sequence", () => {
    const { windows, runtime, counts, load } = setup();
    const late = new FakeWindow();
    runtime.install(tree());
    load(late);
    press(windows[0]!, "g");
    runtime.shutdown();
    assert.equal(windows[0]!.listeners.size + late.listeners.size, 0);
    assert.deepEqual(counts(), { registers: 1, unregisters: 1 });
    runtime.shutdown();
    assert.equal(counts().unregisters, 1);
    runtime.install(tree());
    assert.equal(counts().registers, 2);
    windows[0]!.selected = 4;
    press(windows[0]!, "g");
    assert.equal(windows[0]!.selected, 4, "the g typed before shutdown no longer counts");
});

test("the parent removes the window listener on shutdown and every verb rethrows an ExtensionError", async () => {
    const window = new FakeWindow();
    const platform = stub_platform([window]);
    const keys_parent = await import("../src/chrome/parent_keys.ts");
    const context = { extension: { ...add_on_load(), windowManager: { getWrapper: () => ({ id: 1 }) }, messageManager: { convert: () => null } } };
    const keys = keys_parent.get_keys_api(context).keys;

    await assert.rejects(keys.install({ tree: { version: 0 as never, root: {} }, settings: {}, holdCommands: [], jumpCommands: [] }), (error) => error instanceof StubExtensionError && /^keys\.install: keymap version 0/.test(error.message));

    await keys.install({ tree: tree(), settings: {}, holdCommands: [], jumpCommands: [] });
    await keys.install({ tree: tree(), settings: {}, holdCommands: [], jumpCommands: [] });
    assert.equal(platform.register_calls, 1);
    assert.equal(platform.window_listeners.size, 1);
    assert.equal(window.listeners.size, 1);

    keys_parent.shutdown();
    assert.equal(platform.window_listeners.size, 0);
    assert.equal(window.listeners.size, 0);
    platform.restore();
});

test("in the reading pane plain printable keys are swallowed and run nothing, named and modified keys pass", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.in_reading_pane = true;
    assert.equal(press(window, "j").cancelled, true);
    assert.equal(press(window, "x").cancelled, true);
    assert.equal(press(window, "m").cancelled, true);
    assert.equal(window.selected, 0);
    assert.deepEqual(emitted, []);
    for (const key of ["Enter", "Escape", "ArrowDown", "Tab", " "]) assert.equal(press(window, key).cancelled, false, key);
    assert.equal(press(window, "j", { ctrlKey: true }).cancelled, false);
    assert.equal(press(window, "j", { target: { localName: "input" } }).cancelled, false);
});

test("with the body script live, reading-pane keys are no longer swallowed and still run nothing in the list", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.in_reading_pane = true;
    window.body_script_live = true;
    for (const key of ["j", "x", "m", "G"]) assert.equal(press(window, key).cancelled, false, key);
    assert.equal(window.selected, 0);
    assert.deepEqual(emitted, []);
    // The fake window stands in for the focus check: with the flag off, a key in the list runs as before. That the flag is on only for a live message body under the focus is proved in focus.test.ts.
    window.in_reading_pane = false;
    window.body_script_live = false;
    assert.equal(press(window, "j").cancelled, true);
    assert.equal(window.selected, 1);
});

test("a half-typed sequence in the list does not finish after a visit to a live reading pane", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "d");
    window.in_reading_pane = true;
    window.body_script_live = true;
    press(window, "j");
    window.in_reading_pane = false;
    window.body_script_live = false;
    press(window, "d");
    assert.deepEqual(emitted, []);
});

test("with the folder pane focused the motions move the folder, while a background command still reads the thread list", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.folder = { rows: 5, selected: 2 };
    press(window, "j");
    assert.deepEqual([window.folder.selected, window.selected], [3, 0]);
    press(window, "k");
    press(window, "k");
    assert.equal(window.folder.selected, 1);
    press(window, "g");
    press(window, "g");
    assert.equal(window.folder.selected, 0);
    press(window, "x");
    assert.deepEqual(emitted.at(-1)?.messageIds, [100]);
    window.folder = null;
    press(window, "j");
    assert.equal(window.selected, 1);
});

test("a count reaches a chrome motion", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "3");
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 3);
});

test("a key that leaves the list ends a half-typed sequence", () => {
    const leave: [string, (window: FakeWindow) => KeyResult, (window: FakeWindow) => void][] = [
        ["a key typed into an input", (window) => press(window, "o", { target: { localName: "input" } }), () => {}],
        ["a key in the reading pane", (window) => ((window.in_reading_pane = true), press(window, "o")), (window) => void (window.in_reading_pane = false)],
        ["a key in an open menu", (window) => ((window.menu_keys = []), press(window, "o")), (window) => void (window.menu_keys = null)],
        ["a key in another tab", (window) => ((window.in_mail_tab = false), press(window, "o")), (window) => void (window.in_mail_tab = true)],
    ];
    for (const [name, step_away, come_back] of leave) {
        const { windows, emitted, runtime } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        press(window, "d");
        step_away(window);
        come_back(window);
        press(window, "d");
        assert.deepEqual(emitted, [], name);
        press(window, "d");
        assert.equal(emitted.length, 1, `${name}: a fresh d d still deletes`);
    }
});

test("a sequence never spans two windows", () => {
    const { windows, runtime, load } = setup();
    runtime.install(tree());
    const other = new FakeWindow();
    load(other);
    windows[0]!.selected = 4;
    other.selected = 4;
    press(windows[0]!, "g");
    press(other, "g");
    assert.equal(windows[0]!.selected, 4);
    assert.equal(other.selected, 4);
    press(other, "g");
    assert.equal(other.selected, 0);
});

test("only the mail tab in front gives keys a thread list", async () => {
    const { front_about_3pane } = await import("../src/chrome/view.ts");
    const about_3pane = { gDBView: null, threadTree: { selectedIndex: 0, currentIndex: 0 } };
    const tab = (name: string) => ({ mode: { name }, chromeBrowser: { contentWindow: about_3pane } });
    assert.equal(front_about_3pane({ currentTabInfo: tab("mail3PaneTab") }), about_3pane);
    for (const name of ["mailMessageTab", "contentTab", "calendar"]) assert.equal(front_about_3pane({ currentTabInfo: tab(name) }), null, name);
    assert.equal(front_about_3pane({ currentTabInfo: null }), null);
    assert.equal(front_about_3pane(null), null);
});

test("with a menu open every key passes to the menu and runs nothing", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.menu_keys = ["k"];
    assert.equal(press(window, "k").cancelled, false, "an access key of the menu passes to it");
    assert.equal(press(window, "K").cancelled, false, "also in upper case");
    for (const key of ["j", "x", "m", "a"]) assert.equal(press(window, key).cancelled, true, `${key} is swallowed, no item takes it`);
    for (const key of ["Enter", "ArrowDown", "Escape", " "]) assert.equal(press(window, key).cancelled, false, key);
    assert.equal(window.selected, 0);
    assert.deepEqual(emitted, []);
});

test("a key typed into a text field inside an open menu passes", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    windows[0]!.menu_keys = [];
    assert.equal(press(windows[0]!, "j", { target: { localName: "input" } }).cancelled, false);
});

// The chords the phase 2 groups bind. No default binding exists yet, so a test tree binds each one to its own background id.
const BOUND_CHORDS = ["o", "i", "l", "j", "k", "x", "c", "h"];
const chord_id = (letter: string) => `test.ctrl_${letter}`;
const chord_tree = () => {
    const with_chords = tree();
    for (const letter of BOUND_CHORDS) Object.assign(with_chords.root.children, { [`<C-${letter}>`]: leaf(chord_id(letter), "background") });
    return with_chords;
};
// Real hardware sends a keydown for the bare Control before the letter, and that keydown must leave a half-typed sequence and a count alone.
function press_ctrl(window: FakeWindow, letter: string, options: Partial<KeydownEvent> = {}): KeyResult {
    press(window, "Control", { ctrlKey: true, code: "ControlLeft", ...options });
    return press(window, letter, { ctrlKey: true, code: `Key${letter.toUpperCase()}`, ...options });
}

test("each bound chord runs its command and is cancelled, so the Thunderbird default does not fire", () => {
    for (const letter of BOUND_CHORDS) {
        const { windows, emitted, runtime } = setup();
        runtime.install(chord_tree());
        assert.equal(press_ctrl(windows[0]!, letter).cancelled, true, `<C-${letter}>`);
        assert.deepEqual(emitted.map((invocation) => invocation.command), [chord_id(letter)]);
    }
});

test("an unbound chord passes untouched and runs nothing", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(chord_tree());
    const window = windows[0]!;
    for (const options of [{}, { shiftKey: true }]) assert.equal(press_ctrl(window, "q", options).cancelled, false);
    assert.equal(press_ctrl(window, "o", { shiftKey: true }).cancelled, false, "<CS-o> is not <C-o>");
    assert.equal(press(window, "h", { altKey: true, code: "KeyH" }).cancelled, false, "alt chords stay unbound");
    assert.equal(press(window, "o", { metaKey: true, code: "KeyO" }).cancelled, false);
    assert.equal(press(window, "Tab", { ctrlKey: true }).cancelled, false);
    assert.equal(press(window, "@", { ctrlKey: true, altKey: true, code: "KeyQ" }).cancelled, false, "an AltGr character arrives with ctrl and alt held");
    assert.deepEqual(emitted, []);
});

test("a bound chord passes untouched in a text field, an open menu, the reading pane and another tab", () => {
    const away: [string, (window: FakeWindow) => KeyResult][] = [
        ["a text field", (window) => press_ctrl(window, "c", { target: { localName: "input" } })],
        ["an open menu", (window) => ((window.menu_keys = []), press_ctrl(window, "c"))],
        ["the reading pane", (window) => ((window.in_reading_pane = true), press_ctrl(window, "c"))],
        ["another tab", (window) => ((window.in_mail_tab = false), press_ctrl(window, "c"))],
    ];
    for (const [name, press_away] of away) {
        const { windows, emitted, runtime } = setup();
        runtime.install(chord_tree());
        assert.equal(press_away(windows[0]!).cancelled, false, name);
        assert.deepEqual(emitted, [], name);
    }
});

test("a chord after a half-typed plain sequence drops the sequence", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(chord_tree());
    const window = windows[0]!;
    const commands = () => emitted.map((invocation) => invocation.command);
    press(window, "d");
    assert.equal(press_ctrl(window, "o").cancelled, true, "a bound chord still runs as a first key");
    press(window, "d");
    assert.deepEqual(commands(), [chord_id("o")], "the d before the chord does not pair with the d after it");
    assert.equal(press_ctrl(window, "q").cancelled, false, "an unbound chord still passes");
    press(window, "d");
    assert.deepEqual(commands(), [chord_id("o")], "nor does a d before an unbound chord");
    press(window, "d");
    assert.deepEqual(commands(), [chord_id("o"), "msg.delete"], "a fresh d d still deletes");
});

test("a count reaches a bound chord", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(chord_tree());
    press(windows[0]!, "3");
    press_ctrl(windows[0]!, "j");
    assert.equal(emitted[0]?.count, 3);
});

test("a half-typed sequence does not survive a tab switch by mouse, by Ctrl+Tab or by a bound tab chord", () => {
    const switches: [string, (window: FakeWindow) => void][] = [
        ["a click on another tab and back", (window) => window.select_tab()],
        ["Ctrl+Tab", (window) => void press(window, "Tab", { ctrlKey: true })],
        ["Ctrl+PageDown", (window) => void press(window, "PageDown", { ctrlKey: true })],
        ["a bound tab chord", (window) => void press(window, "j", { ctrlKey: true })],
    ];
    for (const [name, switch_tab] of switches) {
        const { windows, emitted, runtime } = setup();
        runtime.install(chord_tree());
        const window = windows[0]!;
        press(window, "d");
        switch_tab(window);
        press(window, "d");
        const deletes = () => emitted.filter((invocation) => invocation.command === "msg.delete").length;
        assert.equal(deletes(), 0, `${name}: the second d starts over`);
        press(window, "d");
        assert.equal(deletes(), 1, `${name}: a fresh d d still deletes`);
    }
});

test("a tab switch also drops a pending count, and shutdown stops the listening", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "3");
    window.select_tab();
    press(window, "x");
    assert.equal(emitted[0]?.count, 1);
    runtime.shutdown();
    assert.equal(window.tab_listeners.size, 0);
});

test("a window blur drops a half-typed sequence and a pending count, and shutdown stops the listening", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "3");
    window.blur();
    press(window, "x");
    assert.equal(emitted[0]?.count, 1);
    press(window, "g");
    window.blur();
    press(window, "g");
    assert.equal(emitted.length, 1);
    runtime.shutdown();
    assert.equal(window.blur_listeners.size, 0);
});

test("the parent listens for TabSelect on each window and stops on shutdown", async () => {
    const window = new FakeWindow();
    const platform = stub_platform([window]);
    const keys_parent = await import("../src/chrome/parent_keys.ts");
    await keys_parent.get_keys_api({ extension: { ...add_on_load(), windowManager: { getWrapper: () => ({ id: 1 }) }, messageManager: { convert: () => null } } }).keys.install({ tree: tree(), settings: {}, holdCommands: [], jumpCommands: [] });
    assert.equal(window.tab_listeners.size, 1);
    assert.equal(window.blur_listeners.size, 1);
    keys_parent.shutdown();
    assert.equal(window.tab_listeners.size, 0);
    assert.equal(window.blur_listeners.size, 0);
    platform.restore();
});

test("the parent resets on a blur only when the window lost focus, not when focus moved inside it", async () => {
    const window = new FakeWindow();
    // A mail tab in front with a thread list, so the parent finds a list port and the keys run.
    const about_3pane = { threadTree: { currentIndex: 0 }, gDBView: { rowCount: 5, getSelectedMsgHdrs: () => [] } };
    window.document.getElementById = () => ({ currentTabInfo: { mode: { name: "mail3PaneTab" }, chromeBrowser: { contentWindow: about_3pane } } }) as never;
    const platform = stub_platform([window]);
    const keys_parent = await import("../src/chrome/parent_keys.ts");
    const keys = keys_parent.get_keys_api({ extension: { ...add_on_load(), windowManager: { getWrapper: () => ({ id: 1 }) }, messageManager: { convert: () => null } } }).keys;
    const emitted: KeysInvocation[] = [];
    (keys.onInvocation as unknown as { subscribe(listener: (invocation: KeysInvocation) => void): void }).subscribe((invocation) => void ("keys" in invocation || emitted.push(invocation)));
    await keys.install({ tree: tree(), settings: {}, holdCommands: [], jumpCommands: [] });
    press(window, "3");
    window.blur(false);
    press(window, "x");
    assert.equal(emitted[0]?.count, 3);
    press(window, "3");
    window.blur(true);
    press(window, "x");
    assert.equal(emitted[1]?.count, 1);
    keys_parent.shutdown();
    platform.restore();
});

// Thunderbird moves the focus into an add-on's popup browser once the panel shows. DesertBird's own popup takes its keys there, and any other open panel keeps the swallow, so `j` never marks junk under it.
async function popup_parent(base_url: string | undefined) {
    const window = new FakeWindow();
    const about_3pane = { threadTree: { currentIndex: 0 }, gDBView: { rowCount: 5, getSelectedMsgHdrs: () => [] } };
    const focused: { active: unknown } = { active: null };
    Object.assign(window.document, {
        getElementById: () => ({ currentTabInfo: { mode: { name: "mail3PaneTab" }, chromeBrowser: { contentWindow: about_3pane } } }),
        querySelectorAll: () => [{ localName: "panel", state: "open" }],
    });
    Object.defineProperty(window.document, "activeElement", { get: () => focused.active });
    const platform = stub_platform([window]);
    const keys_parent = await import("../src/chrome/parent_keys.ts");
    const keys = keys_parent.get_keys_api({ extension: { ...add_on_load(), ...(base_url === undefined ? {} : { baseURL: base_url }), windowManager: { getWrapper: () => ({ id: 1 }) }, messageManager: { convert: () => null } } }).keys;
    const emitted: KeysInvocation[] = [];
    (keys.onInvocation as unknown as { subscribe(listener: (invocation: KeysInvocation) => void): void }).subscribe((invocation) => void ("keys" in invocation || emitted.push(invocation)));
    await keys.install({ tree: tree(), settings: {}, holdCommands: [], jumpCommands: [] });
    const cancelled = (active: unknown, key = "j") => {
        focused.active = active;
        return press(window, key, { target: active }).cancelled;
    };
    const stop = () => (keys_parent.shutdown(), platform.restore());
    return { cancelled, emitted, stop };
}

const OWN_BASE = "moz-extension://desertbird-uuid/";
const browser_at = (url: string, attributes: Record<string, string> = {}, id = "") => ({ localName: "browser", id, currentURI: { spec: url }, getAttribute: (name: string) => attributes[name] ?? null });
const popup_browser_at = (url: string) => browser_at(url, { "webextension-view-type": "popup" });

test("the parent lets plain keys through to DesertBird's own popup and swallows them under another add-on's popup or the app menu", async () => {
    const { cancelled, emitted, stop } = await popup_parent(OWN_BASE);
    assert.deepEqual(["j", "k", "o"].map((key) => cancelled(popup_browser_at(`${OWN_BASE}popup/popup.html`), key)), [false, false, false]);
    assert.equal(cancelled(popup_browser_at("moz-extension://other-uuid/popup.html")), true);
    assert.equal(cancelled({ localName: "toolbarbutton" }), true);
    assert.deepEqual(emitted, []);
    stop();
});

test("a DesertBird page browser that is no popup, the loading overlay included, keeps the swallow under an open panel", async () => {
    const { cancelled, emitted, stop } = await popup_parent(OWN_BASE);
    assert.equal(cancelled(browser_at(`${OWN_BASE}overlay/overlay.html`, {}, OVERLAY_LOADING_ID)), true);
    assert.equal(cancelled(browser_at(`${OWN_BASE}help/home.html`)), true);
    assert.deepEqual(emitted, []);
    stop();
});

test("with no base URL no popup counts as DesertBird's own", async () => {
    const { cancelled, stop } = await popup_parent(undefined);
    assert.equal(cancelled(popup_browser_at("undefinedpopup/popup.html")), true);
    stop();
});

test("an unloaded window stops listening while another keeps its listener", () => {
    const { windows, runtime, load, unload } = setup();
    runtime.install(tree());
    const other = new FakeWindow();
    load(other);
    unload(other);
    assert.equal(other.tab_listeners.size, 0);
    assert.equal(windows[0]!.tab_listeners.size, 1);
});

// The overlay takes the focus a round trip after the key that opens it. Plain keys typed in between are dropped, so they never act on the list.
test("after a hold command, plain keys are dropped until the focus reaches a text field", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    press(windows[0]!, ":");
    const dropped = ["j", "x"].map((key) => press(windows[0]!, key));
    assert.deepEqual(dropped.map((result) => result.cancelled), [true, true]);
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["cmdline.open"]);
    assert.equal(windows[0]!.selected, 0);
    // The focus arrives: a key from a text field ends the hold, and the next list key runs.
    press(windows[0]!, "a", { target: { localName: "input" } });
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 1);
});

// The mount focuses the overlay's browser about 3 ms after the colon, before its page exists. The browser has the loading id until the page is ready, and an unloaded page eats no key, so the key would reach Thunderbird's own shortcuts.
const in_loading_overlay = { target: { localName: "browser", id: OVERLAY_LOADING_ID } };
const in_ready_overlay = { target: { localName: "browser", id: OVERLAY_BROWSER_ID } };

test("keys typed while the overlay browser has the focus and its page is not ready are dropped, and the hold stays", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    const dropped = ["j", "x", "j"].map((key) => press(window, key, in_loading_overlay));
    assert.deepEqual(dropped.map((result) => result.cancelled), [true, true, true]);
    assert.equal(window.selected, 0);
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["cmdline.open"]);
});

// Space picks a row in the list, so two Spaces typed ahead of the line would start a pick and take the selected row out.
test("Space typed after a hold command is dropped and picks no row", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    window.selected = 2;
    press(window, ":");
    assert.deepEqual([press(window, " ").cancelled, press(window, " ").cancelled], [true, true]);
    assert.deepEqual([window.chosen, window.cursor], [[2], 2]);
    // The focus reaches the line: the hold ends, so the Space that follows picks again.
    press(window, "a", { target: { localName: "input" } });
    press(window, " ");
    press(window, " ");
    assert.deepEqual(window.chosen, []);
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["cmdline.open"]);
});

test("once the overlay page is ready, its keys reach the line and the hold ends", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    press(window, "j", in_loading_overlay);
    assert.equal(press(window, "j", in_ready_overlay).cancelled, false, "the line takes the key");
    assert.equal(window.selected, 0);
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["cmdline.open"]);
    // The hold is over: with the focus back on the list, a key runs.
    press(window, "j");
    assert.equal(window.selected, 1);
});

test("a page that is never ready is never a typing target: plain keys stay dropped while the loading id lasts, even after the hold timer ran out", () => {
    const { windows, advance, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    advance(1600);
    assert.equal(press(window, "j", in_loading_overlay).cancelled, true);
    assert.equal(press(window, "a", in_loading_overlay).cancelled, true);
    advance(5000);
    assert.equal(press(window, "x", in_loading_overlay).cancelled, true);
    // Two Spaces would start a pick and take the row out.
    press(window, " ", in_loading_overlay);
    press(window, " ", in_loading_overlay);
    assert.deepEqual(window.chosen, [0]);
    assert.equal(window.selected, 0);
    // The host closes the overlay and the focus is back on the list: keys run again.
    press(window, "j");
    assert.equal(window.selected, 1);
});

test("named keys and chords pass through a loading overlay, so Escape still closes it", () => {
    const { windows, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    assert.equal(press(window, "Escape", in_loading_overlay).cancelled, false);
    assert.equal(press(window, "x", { ...in_loading_overlay, ctrlKey: true }).cancelled, false);
});

test("an overlay that closes before its page is ready leaves the hold to run out", () => {
    const { windows, advance, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    press(window, "j", in_loading_overlay);
    // The overlay closes and the list has the focus again.
    assert.equal(press(window, "j").cancelled, true);
    assert.equal(window.selected, 0);
    advance(1600);
    press(window, "j");
    assert.equal(window.selected, 1);
});

test("a second colon while the first overlay is still loading restarts the hold for the second", () => {
    const { windows, emitted, advance, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    advance(1000);
    // The focus is in the loading overlay, so the colon is a dropped plain key: it opens nothing.
    assert.equal(press(window, ":", in_loading_overlay).cancelled, true);
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["cmdline.open"]);
    // The mount replaced the first overlay and the focus went back to the list, then a colon from there opens a second one.
    advance(600);
    press(window, ":");
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["cmdline.open", "cmdline.open"]);
    advance(1400);
    assert.equal(press(window, "j", in_loading_overlay).cancelled, true, "the second hold runs from the second colon");
    assert.equal(window.selected, 0);
    press(window, "j", in_ready_overlay);
    press(window, "j");
    assert.equal(window.selected, 1);
});

test("the hold ends after its timeout", () => {
    const { windows, advance, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    press(windows[0]!, ":");
    advance(1400);
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 0);
    advance(200);
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 1);
});

test("a window blur ends the hold, which is why the host keeps the mount's own blur from reaching the runtime", () => {
    const { windows, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    press(windows[0]!, ":");
    windows[0]!.blur();
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 1);
});

test("a tab change ends the hold", () => {
    const { windows, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    press(windows[0]!, ":");
    windows[0]!.select_tab();
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 1);
});

test("named keys and chords pass during the hold, and other commands start no hold", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    press(windows[0]!, "x");
    assert.equal(press(windows[0]!, "j").cancelled, true);
    assert.equal(windows[0]!.selected, 1);
    press(windows[0]!, ":");
    assert.equal(press(windows[0]!, "Escape").cancelled, false);
    assert.equal(press(windows[0]!, "ArrowDown").cancelled, false);
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["msg.archive", "cmdline.open"]);
});

test("with no hold commands installed, a key after a background command runs at once", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, ":");
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 1);
});

test("shutdown clears the hold", () => {
    const { windows, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    press(windows[0]!, ":");
    runtime.shutdown();
    runtime.install(tree());
    press(windows[0]!, "j");
    assert.equal(windows[0]!.selected, 1);
});

test("a dot replays the last motion, and a count replaces the count it ran with", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "j");
    press(windows[0]!, ".");
    assert.equal(windows[0]!.selected, 2);
    press(windows[0]!, "3");
    press(windows[0]!, ".");
    assert.equal(windows[0]!.selected, 5);
    press(windows[0]!, "2");
    press(windows[0]!, "j");
    press(windows[0]!, ".");
    assert.equal(windows[0]!.selected, 9);
});

test("a dot replays a background command with the selection at the dot", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "r");
    windows[0]!.selected = 1;
    press(windows[0]!, ".");
    assert.deepEqual(emitted.map((invocation) => [invocation.command, invocation.messageIds]), [["msg.read", [100]], ["msg.read", [101]]]);
});

test("a dot never records itself and does nothing with no last run", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    assert.equal(press(windows[0]!, ".").cancelled, true);
    assert.deepEqual(emitted, []);
    press(windows[0]!, "r");
    press(windows[0]!, ".");
    press(windows[0]!, ".");
    assert.equal(emitted.length, 3);
});

test("a command marked unrepeatable is not replayed and clears the last run", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "j");
    press(windows[0]!, "D");
    press(windows[0]!, ".");
    assert.equal(windows[0]!.selected, 1);
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["msg.delete"]);
});

test("a dot that breaks a half-typed sequence ends it and then runs as a first key", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "j");
    press(windows[0]!, "g");
    press(windows[0]!, ".");
    assert.equal(windows[0]!.selected, 2);
    press(windows[0]!, "g");
    press(windows[0]!, "g");
    assert.equal(windows[0]!.selected, 0);
});

test("a tab switch ends a half-typed sequence but not the last run", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "j");
    press(windows[0]!, "g");
    windows[0]!.select_tab();
    press(windows[0]!, ".");
    assert.equal(windows[0]!.selected, 2);
});

// The real chain: the default keymap, the background's tagging, the runtime. A hand-built tree could not catch a tag that never reaches a leaf.
function default_tree(tag: boolean) {
    const root = JSON.parse(JSON.stringify(compile_default_keymap().compiled.modes.normal));
    if (tag) mark_steps(root);
    return { version: COMPILED_KEYMAP_VERSION as typeof COMPILED_KEYMAP_VERSION, root };
}

test("the default tree carries repeatable false on the leaves that snooze or undo, and not on delete or archive", () => {
    const { root } = default_tree(true);
    const step_of = (...keys: string[]) => keys.reduce((node, key) => node.children[key], root).steps[0];
    for (const keys of [["m", "z", "t"], ["u"]]) assert.equal(step_of(...keys).repeatable, false);
    for (const keys of [["d", "d"], ["a"], ["m", "r"]]) assert.equal(step_of(...keys).repeatable, undefined);
});

test("a dot after d d or a runs it again with its count, on the selection at the dot", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(default_tree(true));
    const window = windows[0]!;
    for (const [keys, command] of [[["3", "d", "d"], "msg.delete"], [["2", "a"], "msg.archive"]] as const) {
        for (const key of keys) press(window, key);
        window.selected += 1;
        press(window, ".");
        const [first, again] = emitted.splice(0);
        assert.equal(first?.command, command);
        assert.deepEqual([again?.command, again?.count], [command, first?.count], `a dot after ${keys.join(" ")}`);
        assert.notDeepEqual(again?.messageIds, first?.messageIds, "the dot reads the selection again");
    }
});

test("a dot after m z t or u runs nothing, even after a repeatable command", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(default_tree(true));
    for (const keys of [["m", "z", "t"], ["u"]]) {
        for (const key of ["m", "r"]) press(windows[0]!, key);
        for (const key of keys) press(windows[0]!, key);
        const before = emitted.length;
        press(windows[0]!, ".");
        assert.equal(emitted.length, before, `a dot after ${keys.join(" ")}`);
    }
});

test("keys.act moves the list as its key does and reports no command to the background", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    assert.equal(runtime.act(7, "motion.down"), true);
    assert.equal(runtime.act(7, "motion.down"), true);
    assert.equal(windows[0]!.selected, 2);
    assert.equal(runtime.act(7, "motion.bottom"), true);
    assert.equal(windows[0]!.selected, 9);
    assert.equal(runtime.act(7, "motion.top"), true);
    assert.equal(runtime.act(7, "motion.up"), true);
    assert.equal(windows[0]!.selected, 0);
    assert.deepEqual(emitted, []);
});

test("keys.act visual.toggle and the keys share one visual state, and the mode label follows", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    assert.equal(runtime.act(7, "visual.toggle"), true);
    assert.deepEqual(modes, ["visual"]);
    assert.equal(window.marked_mode, "visual");
    press(window, "j");
    assert.equal(runtime.act(7, "motion.down"), true);
    assert.deepEqual(window.range, [2, 4], "a key and a run extend the one range");
    press(window, "v");
    assert.deepEqual(modes, ["visual", "normal"], "the key ends the mode the run began");
    runtime.act(7, "motion.down");
    assert.deepEqual([window.range, window.selected], [[2, 4], 5], "visual mode is off and the range is a pick, so a motion moves only the cursor");
    press(window, "v");
    assert.equal(runtime.act(7, "visual.toggle"), true);
    assert.deepEqual(modes, ["visual", "normal", "visual", "normal"], "the run ends the mode a key began");
});

test("keys.act select.toggle picks a row and ends visual mode as Space does", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    runtime.act(7, "select.toggle");
    runtime.act(7, "motion.down");
    assert.deepEqual([window.chosen, window.selected], [[2], 3], "in a pick a motion moves only the cursor");
    runtime.act(7, "visual.toggle");
    runtime.act(7, "motion.down");
    runtime.act(7, "select.toggle");
    assert.deepEqual(window.chosen, [2, 3, 4], "Space in visual mode leaves it and keeps the range");
});

test("keys.act never changes what . repeats", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "j");
    runtime.act(7, "motion.bottom");
    windows[0]!.selected = 0;
    press(windows[0]!, ".");
    assert.equal(windows[0]!.selected, 1, "the dot repeats the key j, not the run");
    press(windows[0]!, "v");
    runtime.act(7, "select.toggle");
    windows[0]!.selected = 0;
    press(windows[0]!, ".");
    assert.equal(windows[0]!.selected, 1, "a run that leaves visual mode does not clear the dot");
});

test("keys.act refuses and runs nothing for an unknown window, before the first install, after shutdown, and with another tab in front", () => {
    const { windows, runtime } = setup();
    assert.equal(runtime.act(7, "motion.down"), "window", "no install yet: no window is hooked");
    runtime.install(tree());
    assert.equal(runtime.act(99, "motion.down"), "window");
    windows[0]!.in_mail_tab = false;
    assert.equal(runtime.act(7, "motion.down"), "window");
    assert.equal(windows[0]!.selected, 0);
    windows[0]!.in_mail_tab = true;
    runtime.shutdown();
    assert.equal(runtime.act(7, "motion.down"), "window", "after shutdown the window is unhooked");
    assert.equal(windows[0]!.selected, 0);
});

test("keys.act refuses and runs nothing while the folder pane has the focus, or insert or resize mode is active", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.folder = { rows: 5, selected: 1 };
    assert.equal(runtime.act(7, "motion.down"), "focus");
    assert.equal(window.folder.selected, 1);
    window.folder = null;
    window.in_reading_pane = true;
    assert.equal(runtime.act(7, "motion.down"), "focus", "the reading pane");
    assert.equal(window.selected, 0);
    window.in_reading_pane = false;
    press(window, "i");
    assert.equal(runtime.act(7, "visual.toggle"), "mode", "insert mode");
    assert.equal(window.marked_mode, "insert");
    press(window, "Escape");
    window.selected = 0;
    press(window, "e");
    press(window, "r");
    assert.equal(runtime.act(7, "motion.down"), "mode", "resize mode");
    assert.equal(window.selected, 0);
});

test("keys.act ends a half-typed sequence, so d, a run and d never complete d d", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "d");
    assert.equal(runtime.act(7, "motion.down"), true);
    press(windows[0]!, "d");
    assert.deepEqual(emitted, []);
});

test("keys.act ends visual mode when the list changed under it, as a key does", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    runtime.act(7, "visual.toggle");
    window.view = {};
    runtime.act(7, "motion.down");
    assert.equal(window.range, null, "a rebuilt list ended the mode, so the motion moved one row");
});

test("visual mode: motions extend the range and a background command acts on it once", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    press(window, "v");
    press(window, "j");
    press(window, "j");
    assert.deepEqual(window.range, [2, 4]);
    press(window, "k");
    assert.deepEqual(window.range, [2, 3], "k shrinks the range back toward the anchor");
    press(window, "x");
    assert.deepEqual(emitted.map((invocation) => invocation.messageIds), [[102, 103]]);
    assert.deepEqual(window.range, [2, 3], "the command ended visual mode and kept the selection, for Thunderbird to replace once the rows go");
    // Thunderbird selects the next row once the archived rows leave the list.
    window.selected = 2;
    press(window, "j");
    assert.equal(window.range, null, "visual mode is off, so j moves one row");
    press(window, "x");
    assert.deepEqual(emitted.at(-1)?.messageIds, [103]);
});

test("visual mode: a range runs through the anchor when it extends upward, and v again ends it and keeps the range", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 5;
    press(window, "v");
    press(window, "k");
    press(window, "k");
    assert.deepEqual(window.range, [3, 5]);
    press(window, "v");
    assert.deepEqual(window.range, [3, 5]);
    assert.equal(window.selected, 3);
    press(window, "x");
    assert.deepEqual(emitted.at(-1)?.messageIds, [103, 104, 105], "the mode is off and the command still acts on the kept rows");
});

test("Escape ends visual mode and keeps the range, then a second Escape drops the range to the current row", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 1;
    assert.equal(press(window, "Escape").cancelled, false, "Escape passes with one row selected and no mode");
    press(window, "v");
    press(window, "j");
    assert.equal(press(window, "Escape").cancelled, true);
    assert.equal(modes.at(-1), "normal");
    assert.deepEqual(window.range, [1, 2], "leaving the mode kept the range");
    assert.equal(press(window, "Escape").cancelled, true, "Escape in normal mode takes a selection of two rows");
    assert.deepEqual([window.chosen, window.cursor], [[2], 2]);
    assert.equal(press(window, "Escape").cancelled, false, "and passes again with one row left");
});

test("visual mode: Escape in a text field passes and a tab change ends the mode", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "v");
    assert.equal(press(window, "Escape", { target: { localName: "input" } }).cancelled, false);
    window.select_tab();
    press(window, "j");
    assert.equal(window.range, null, "the tab change dropped visual mode");
});

test("Space: the first Space keeps the read row, j then moves only the cursor, and Space picks each row a command then acts on", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    assert.equal(press(window, " ").cancelled, true, "Space is swallowed, or Thunderbird would select the cursor row alone later");
    assert.deepEqual([window.chosen, window.select_events], [[2], 0], "the read row stays picked");
    press(window, "j");
    press(window, "j");
    assert.deepEqual([window.chosen, window.cursor], [[2], 4], "the pick of one row survives j");
    press(window, " ");
    press(window, "k");
    press(window, " ");
    assert.deepEqual([window.chosen, window.cursor], [[2, 3, 4], 3], "the cursor stays on the toggled row");
    press(window, " ");
    assert.deepEqual([window.chosen, window.cursor], [[2, 4], 3], "a second Space takes the row out");
    press(window, " ");
    press(window, "x");
    assert.deepEqual(emitted.at(-1)?.messageIds, [102, 103, 104]);
    window.selected = 3;
    press(window, "j");
    assert.deepEqual(window.chosen, [4], "the command removed rows and ended the pick, so j selects again");
});

test("Space: a pick of one row ends on Escape, a click, a tab change or a blur, and j selects again", () => {
    const ends: Record<string, (window: FakeWindow) => void> = {
        Escape: (window) => assert.equal(press(window, "Escape").cancelled, true, "Escape takes a pick of one row"),
        click: (window) => void (window.selected = 5),
        "tab change": (window) => window.select_tab(),
        blur: (window) => window.blur(),
        "reading pane": (window) => void ((window.in_reading_pane = true), press(window, "a"), (window.in_reading_pane = false)),
    };
    for (const [name, end] of Object.entries(ends)) {
        const { windows, runtime } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        window.selected = 2;
        press(window, " ");
        press(window, "j");
        end(window);
        window.has_focus = true;
        const cursor = window.cursor;
        press(window, "j");
        assert.deepEqual(window.chosen, [cursor + 1], name);
    }
});

test("Space: a command that leaves the rows keeps the pick, and Escape then drops it to the current row", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 1;
    press(window, " ");
    press(window, "s");
    press(window, "j");
    press(window, " ");
    press(window, "r");
    assert.deepEqual(emitted.map((invocation) => invocation.messageIds), [[101], [101, 102]]);
    press(window, "j");
    assert.equal(press(window, "Escape").cancelled, true);
    assert.deepEqual([window.chosen, window.cursor], [[3], 3]);
    assert.equal(press(window, "Escape").cancelled, false, "with the pick gone, Escape is Thunderbird's again");
});

test("Space adds a row to a range that v kept, and a second v adds a range to the kept rows", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 1;
    press(window, "v");
    press(window, "j");
    press(window, "Escape");
    press(window, "j");
    press(window, "j");
    press(window, " ");
    assert.deepEqual(window.chosen, [1, 2, 4]);
    press(window, "j");
    press(window, "j");
    press(window, "v");
    press(window, "j");
    press(window, "v");
    assert.deepEqual(window.chosen, [1, 2, 4, 6, 7]);
    press(window, "x");
    assert.deepEqual(emitted.at(-1)?.messageIds, [101, 102, 104, 106, 107]);
});

test("Space does nothing in the folder pane or with no current row, and passes out of the mail tab", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    window.folder = { rows: 5, selected: 1 };
    press(window, " ");
    window.folder = null;
    press(window, "j");
    assert.deepEqual(window.chosen, [3], "Space in the folder pane started no pick");
    window.cursor = -1;
    window.chosen = [];
    assert.equal(press(window, " ").cancelled, true);
    assert.deepEqual(window.chosen, []);
    window.in_mail_tab = false;
    assert.equal(press(window, " ").cancelled, false);
});

test("Space: a message inserted above the picked rows ends the pick", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    press(window, " ");
    // Another message now sits at the picked row: the list changed under the pick while row numbers stayed.
    window.key_overrides = { 2: 99 };
    press(window, "j");
    assert.deepEqual(window.chosen, [3], "the pick ended, so j selects");
});

test("Space in visual mode leaves the mode and keeps the selection as a pick, like Escape", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    press(window, "v");
    press(window, "j");
    assert.equal(press(window, " ").cancelled, true);
    assert.equal(modes.at(-1), "normal");
    assert.deepEqual([window.chosen, window.cursor], [[2, 3], 3], "Space took no row out and the range stayed");
    press(window, "j");
    press(window, "j");
    assert.deepEqual([window.chosen, window.cursor], [[2, 3], 5], "j moved only the cursor, so nothing undid the range");
    press(window, " ");
    assert.deepEqual(window.chosen, [2, 3, 5], "the next Space toggles in normal mode");
});

test("leaving visual mode on one row keeps it as a pick, so j moves only the cursor", () => {
    for (const leave of ["v", "Escape", " "]) {
        const { windows, runtime } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        window.selected = 2;
        press(window, "v");
        press(window, leave);
        press(window, "j");
        assert.deepEqual([window.chosen, window.cursor], [[2], 3], leave);
    }
});

test("a second visual mode never unselects a row selected before it opened", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 5;
    press(window, "v");
    press(window, "k");
    press(window, "k");
    press(window, "Escape");
    press(window, "k");
    press(window, "k");
    press(window, "v");
    for (const key of ["j", "j", "j", "j", "j", "j"]) press(window, key);
    assert.deepEqual(window.chosen, [1, 2, 3, 4, 5, 6, 7]);
    for (const key of ["k", "k", "k", "k", "k", "k"]) press(window, key);
    assert.deepEqual(window.chosen, [1, 3, 4, 5], "the range shrank back to its anchor and the rows kept before stayed");
    press(window, "v");
    assert.deepEqual(window.chosen, [1, 3, 4, 5]);
});

test("Space that leaves visual mode clears `.`, so a dot after it archives nothing", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "x");
    press(window, "v");
    press(window, " ");
    press(window, ".");
    assert.equal(emitted.length, 1);
});

test("a message inserted above a selected row ends visual mode, so the old base row never selects another message", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 5;
    press(window, " ");
    press(window, "k");
    press(window, "k");
    press(window, "v");
    // New mail sorts at row 4: the picked message moves to row 6, the same key now sits there, and row 5 holds another message.
    window.chosen = [6];
    window.key_overrides = { 4: 99, 5: 4, 6: 5 };
    press(window, "j");
    assert.deepEqual(window.chosen, [4], "visual mode ended, and with the pick gone j selects the row");
});

test("a message inserted inside an upward range, below the cursor, ends visual mode", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 5;
    press(window, "v");
    press(window, "k");
    press(window, "k");
    // New mail sorts at row 4: Thunderbird keeps the selected messages, now at rows 3, 5 and 6, and the anchor's message moves to row 6.
    window.chosen = [3, 5, 6];
    window.key_overrides = { 4: 99, 5: 4, 6: 5 };
    press(window, "k");
    assert.equal(modes.at(-1), "normal");
    assert.deepEqual(window.chosen, [3, 5, 6], "the stale anchor selected no range, and k moved only the cursor");
});

test("visual mode is not a command that `.` replays", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "j");
    press(window, "v");
    press(window, ".");
    assert.equal(window.selected, 2, ". repeated j and not v");
    assert.deepEqual(window.range, [1, 2]);
});

test("the list port selects rows and makes the given row current, toggles a row and moves the cursor alone", () => {
    const toggled: number[] = [];
    const tree_fake = { selectedIndex: 0, selectedIndices: [] as number[], currentIndex: 0, toggleSelectionAtIndex: (index: number) => void toggled.push(index) };
    const port = create_list_port({ gDBView: { rowCount: 9, getSelectedMsgHdrs: () => [], getKeyAt: (index) => 50 + index }, threadTree: tree_fake }, () => 1);
    port.select_rows([7, 3, 4, 5], 3);
    assert.deepEqual(port.selected_rows(), [7, 3, 4, 5]);
    assert.equal(tree_fake.currentIndex, 3);
    port.move_cursor(6);
    assert.deepEqual([tree_fake.currentIndex, tree_fake.selectedIndices], [6, [7, 3, 4, 5]]);
    port.toggle(6);
    assert.deepEqual(toggled, [6]);
    assert.deepEqual(port.marks([2, 8]).slice(1), [52, 58]);
});

test("visual mode: a click on another row drops the mode, so j does not extend across the gap", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.rows = 50;
    window.selected = 2;
    press(window, "v");
    press(window, "j");
    window.selected = 20;
    window.range = null;
    press(window, "j");
    assert.equal(window.selected, 21);
    assert.equal(window.range, null, "the range did not reach back to the old anchor");
    press(window, "x");
    assert.deepEqual(emitted.at(-1)?.messageIds, [121]);
});

test("visual mode: removing the unselected current row ends the mode, though every selected row is unchanged", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.chosen = [1];
    window.cursor = 5;
    press(window, "v");
    // Another message takes row 5 and the cursor stays on it.
    window.key_overrides[5] = 99;
    press(window, "j");
    assert.deepEqual(window.chosen, [6], "the mode ended, so j selected the next row alone and the old anchor and row 1 are gone");
});

test("the list port focuses the list body when it moves the cursor alone", () => {
    const calls: string[] = [];
    const tree_fake = { selectedIndex: 0, selectedIndices: [] as number[], currentIndex: 0, table: { body: { focus: () => void calls.push("focus") } } };
    const port = create_list_port({ gDBView: { rowCount: 9, getSelectedMsgHdrs: () => [], getKeyAt: (index) => index }, threadTree: tree_fake }, () => 1);
    port.move_cursor(4);
    assert.deepEqual([tree_fake.currentIndex, calls], [4, ["focus"]]);
    port.select(5);
    assert.deepEqual(calls, ["focus"], "a select does not take the focus");
});

test("visual mode: rows that shift above the range drop the mode", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 5;
    press(window, "v");
    press(window, "j");
    // A message arrives at the top: Thunderbird keeps the selection on the same messages, one row lower.
    window.cursor = 7;
    window.range = [6, 7];
    press(window, "j");
    assert.deepEqual(window.range, [6, 7], "the mode ended, so j moved only the cursor and the old anchor row did not join");
    assert.equal(window.cursor, 8);
});

test("visual mode: a change of folder drops the mode even when the current row is the same", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.rows = 50;
    window.selected = 40;
    press(window, "v");
    press(window, "j");
    window.view = {};
    window.range = null;
    press(window, "x");
    assert.deepEqual(emitted.at(-1)?.messageIds, [141], "x acts on the one row and not on a range over the new folder");
    press(window, "j");
    assert.equal(window.range, null);
});

test("visual mode: a command that removes the rows ends the mode without touching the selection, and a key in a text field ends the mode", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    press(window, "v");
    press(window, "j");
    const events = window.select_events;
    press(window, "x");
    assert.equal(modes.at(-1), "normal");
    assert.equal(window.select_events, events, "the runtime left the selection for Thunderbird to replace");
    window.selected = 2;
    press(window, "v");
    press(window, "j");
    press(window, "a", { target: { localName: "input" } });
    press(window, "j");
    assert.equal(modes.at(-1), "normal", "a key that went to a text field ended the mode");
    assert.deepEqual([window.range, window.cursor], [[2, 3], 4], "with two rows kept, j moved only the cursor");
});

test("visual mode: a command that leaves the rows keeps the range, and a delete still ends it", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    press(window, "v");
    press(window, "j");
    press(window, "s");
    assert.deepEqual(emitted.at(-1)?.messageIds, [102, 103]);
    assert.deepEqual(window.range, [2, 3], "the flag command kept the range");
    press(window, "s");
    assert.deepEqual(emitted.at(-1)?.messageIds, [102, 103], "a second command acts on the same range");
    press(window, "j");
    assert.deepEqual(window.range, [2, 4], "j still extends from the anchor");
    press(window, "d");
    press(window, "d");
    assert.deepEqual(emitted.at(-1)?.messageIds, [102, 103, 104]);
    press(window, "j");
    assert.deepEqual([window.range, window.cursor], [[2, 4], 5], "delete ended visual mode, so j moved only the cursor");
});

test("visual mode: a message inserted inside an upward range drops the mode", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.rows = 20;
    window.selected = 8;
    press(window, "v");
    press(window, "k");
    press(window, "k");
    assert.deepEqual(window.range, [6, 8]);
    // A message arrives at row 7. The anchor message moves to row 9 and the current row stays at 6.
    window.key_overrides = { 8: 7 };
    press(window, "k");
    assert.deepEqual(window.range, [6, 8], "the range did not grow over the shifted rows");
    assert.equal(window.cursor, 5);
    press(window, "x");
    assert.deepEqual(emitted.at(-1)?.messageIds, [106, 107, 108]);
});

test("visual mode: a message removed inside an upward range drops the mode", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.rows = 20;
    window.selected = 8;
    press(window, "v");
    press(window, "k");
    press(window, "k");
    window.key_overrides = { 8: 9 };
    press(window, "k");
    assert.deepEqual(window.range, [6, 8]);
    assert.equal(window.cursor, 5);
});

const pending_keys = (pending: KeysPending[]) => pending.map((event) => event.keys.join(""));

test("a prefix key reports the typed keys, and finishing the sequence reports the end", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "d");
    assert.deepEqual(pending, [{ command: "pending", keys: ["d"], windowId: 7 }]);
    press(windows[0]!, "d");
    assert.deepEqual(pending_keys(pending), ["d", ""]);
});

test("keys that start no sequence report nothing, and a count alone reports nothing either", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "j");
    press(windows[0]!, "3");
    press(windows[0]!, "x");
    assert.deepEqual(pending, []);
});

test("a stray key cancels the sequence and reports the end once", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "g");
    press(windows[0]!, "z");
    press(windows[0]!, "z");
    assert.deepEqual(pending_keys(pending), ["g", ""]);
});

test("a count before a prefix key is left out of the typed keys", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "3");
    press(windows[0]!, "g");
    assert.deepEqual(pending_keys(pending), ["g"]);
});

test("a key that goes to a text field ends the sequence", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "d");
    press(windows[0]!, "d", { target: { localName: "input" } });
    assert.deepEqual(pending_keys(pending), ["d", ""]);
});

test("a dot replays a command and reports no pending keys", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(tree());
    press(windows[0]!, "j");
    press(windows[0]!, ".");
    assert.deepEqual(pending, []);
});

test("Escape in visual mode ends a half-typed sequence and reports the end", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.selected = 2;
    press(window, "v");
    press(window, "d");
    assert.deepEqual(pending_keys(pending).at(-1), "d");
    assert.equal(press(window, "Escape").cancelled, true);
    assert.deepEqual(pending_keys(pending).at(-1), "");
    assert.equal(window.range, null);
});

test("visual mode is told once on v and once when it ends, by Escape, v, a command, a tab change or a blur", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "j");
    assert.deepEqual(modes, [], "a motion tells nothing");
    press(window, "v");
    press(window, "j");
    assert.deepEqual(modes, ["visual"]);
    press(window, "Escape");
    assert.deepEqual(modes, ["visual", "normal"]);
    press(window, "v");
    press(window, "v");
    assert.deepEqual(modes.slice(2), ["visual", "normal"]);
    press(window, "v");
    press(window, "x");
    assert.equal(modes.at(-1), "normal");
    press(window, "v");
    window.select_tab();
    assert.equal(modes.at(-1), "normal");
    press(window, "v");
    window.blur();
    assert.equal(modes.at(-1), "normal");
    assert.equal(modes.length, 10);
});

test("visual mode that another window ends is reported to the window that started it", () => {
    const { windows, modes, mode_windows, runtime, load } = setup();
    runtime.install(tree());
    const other = new FakeWindow();
    windows.push(other);
    load(other);
    press(windows[0]!, "v");
    other.select_tab();
    assert.deepEqual(modes, ["visual", "normal"]);
    assert.deepEqual(mode_windows, [7, 7], "the end goes to the window that heard the start");
});

test("Backspace steps back one key at depth two, and a second Backspace after the sequence empties is not cancelled", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(page_tree());
    const window = windows[0]!;
    press(window, "g");
    press(window, "p");
    assert.equal(press(window, "Backspace").cancelled, true);
    assert.deepEqual(pending.at(-1)!.keys, ["g"]);
    assert.equal(press(window, "Backspace").cancelled, true);
    assert.deepEqual(pending.at(-1)!.keys, []);
    assert.equal(press(window, "Backspace").cancelled, false);
});

test("Backspace in a half-typed sequence goes back one key, cancelled, and shows the shorter prefix", () => {
    const { windows, pending, emitted, runtime } = setup();
    runtime.install(page_tree());
    const window = windows[0]!;
    press(window, "g");
    const before = pending.length;
    assert.equal(press(window, "Backspace").cancelled, true);
    assert.deepEqual(pending.slice(before).map((event) => event.keys), [[]]);
    press(window, "g");
    assert.equal(window.selected, 0, "the first g was dropped, so one g is not `g g`");
    press(window, "g");
    assert.equal(window.selected, 0, "g g from a clean start still runs");
    assert.equal(emitted.length, 0);
});

test("Backspace with no sequence goes to Thunderbird", () => {
    const { windows, pending, runtime } = setup();
    runtime.install(page_tree());
    const window = windows[0]!;
    assert.equal(press(window, "Backspace").cancelled, false);
    assert.deepEqual(pending.map((event) => event.keys).filter((keys) => keys.length > 0), []);
});

// Resize mode. `e r` starts it, and in it h l j k and = emit `pane.resize` and every other plain key is swallowed.
const enter_resize = (window: FakeWindow) => (press(window, "e"), press(window, "r"));
const resizes = (emitted: KeysInvocation[]) => emitted.filter((event) => (event.command as string) === "pane.resize").map((event) => [event.args, event.count]);

test("e r starts resize mode, which is told once, and h l j k = emit pane.resize with the direction", () => {
    const { windows, emitted, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    assert.deepEqual(modes, ["resize"]);
    for (const key of ["h", "l", "j", "k", "="]) assert.equal(press(window, key).cancelled, true, key);
    assert.deepEqual(resizes(emitted), [[{ direction: "left" }, 1], [{ direction: "right" }, 1], [{ direction: "down" }, 1], [{ direction: "up" }, 1], [{ direction: "reset" }, 1]]);
    assert.equal(window.selected, 0, "j did not move the list");
    assert.deepEqual(modes, ["resize"], "no second report while it stays on");
});

test("a count typed in the mode applies to the next move only", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    for (const key of ["1", "2", "l", "l", "0", "h", "3", "0", "k"]) press(window, key);
    assert.deepEqual(resizes(emitted), [[{ direction: "right" }, 12], [{ direction: "right" }, 1], [{ direction: "left" }, 1], [{ direction: "up" }, 30]]);
    for (const key of ["1", "2", "3", "4", "5", "6", "7", "j"]) press(window, key);
    assert.equal(resizes(emitted).at(-1)![1], 123456, "a count stops at six digits, as in normal mode, and the seventh digit is dropped");
    for (const key of ["1", "0", "0", "0", "l"]) press(window, key);
    assert.equal(resizes(emitted).at(-1)![1], 1000, "1000 is 1000, not a wrapped count");
});

test("every other plain key is swallowed and reaches nothing: no motion, no command, no half-typed sequence", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    for (const key of ["x", "d", "g", "v", "r", "w", ":", "m", "J"]) assert.equal(press(window, key).cancelled, true, key);
    assert.equal(emitted.length, 0);
    assert.equal(window.selected, 0);
    press(window, "Escape");
    press(window, "d");
    press(window, "d");
    assert.deepEqual(emitted.map((event) => event.command), ["msg.delete"], "no stale d from the mode");
});

test("Escape and Enter end the mode, are swallowed, and the label returns to normal", () => {
    for (const key of ["Escape", "Enter"]) {
        const { windows, emitted, modes, runtime } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        enter_resize(window);
        assert.equal(press(window, key).cancelled, true, key);
        assert.deepEqual(modes, ["resize", "normal"], key);
        assert.equal(press(window, "j").cancelled, true);
        assert.equal(window.selected, 1, `${key}: j moves the list again`);
        assert.deepEqual(resizes(emitted), [], key);
        assert.equal(press(window, "Escape").cancelled, false, "Escape is Thunderbird's again");
    }
});

test("a count typed before Escape does not carry into the next mode", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    press(window, "5");
    press(window, "Escape");
    enter_resize(window);
    press(window, "l");
    assert.deepEqual(resizes(emitted), [[{ direction: "right" }, 1]]);
});

test("e r while in the mode does nothing more: it is one swallowed e and r, and the mode is told once", () => {
    const { windows, emitted, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    enter_resize(window);
    assert.deepEqual(modes, ["resize"]);
    assert.deepEqual(emitted, []);
    press(window, "Escape");
    assert.deepEqual(modes, ["resize", "normal"]);
    assert.equal(press(window, "Escape").cancelled, false, "one Escape ended it");
});

test("a tab change, a window blur and a closed window end the mode, and the label returns to normal", () => {
    const ends: [string, (window: FakeWindow) => void][] = [
        ["tab change", (window) => window.select_tab()],
        ["window blur", (window) => window.blur()],
    ];
    for (const [name, end] of ends) {
        const fixture = setup();
        fixture.runtime.install(tree());
        const window = fixture.windows[0]!;
        enter_resize(window);
        end(window);
        assert.deepEqual(fixture.modes, ["resize", "normal"], name);
        press(window, "l");
        assert.deepEqual(resizes(fixture.emitted), [], name);
    }
    const closing = setup();
    closing.runtime.install(tree());
    enter_resize(closing.windows[0]!);
    closing.unload(closing.windows[0]!);
    assert.deepEqual(closing.modes, ["resize", "normal"], "the closed window is told normal, so no state is left");
    const reopened = new FakeWindow();
    closing.windows.push(reopened);
    closing.load(reopened);
    press(reopened, "l");
    assert.deepEqual(resizes(closing.emitted), [], "the mode died with its window");
    assert.deepEqual(closing.modes, ["resize", "normal"]);
});

test("a text field, an open menu and a key in another window end the mode, and the key then runs as normal", () => {
    const text = setup();
    text.runtime.install(tree());
    enter_resize(text.windows[0]!);
    text.windows[0]!.text_field = true;
    assert.equal(press(text.windows[0]!, "l", { target: { localName: "input" } }).cancelled, false, "the key stays with the field");
    assert.deepEqual([text.modes, resizes(text.emitted)], [["resize", "normal"], []]);

    const menu = setup();
    menu.runtime.install(tree());
    enter_resize(menu.windows[0]!);
    menu.windows[0]!.menu_keys = [];
    press(menu.windows[0]!, "l");
    assert.deepEqual([menu.modes, resizes(menu.emitted)], [["resize", "normal"], []]);

    const other = setup();
    other.runtime.install(tree());
    const second = new FakeWindow();
    other.windows.push(second);
    other.load(second);
    enter_resize(other.windows[0]!);
    press(second, "l");
    assert.deepEqual(other.modes, ["resize", "normal"]);
    assert.deepEqual(other.mode_windows, [7, 7]);
    assert.deepEqual(resizes(other.emitted), []);
});

test("a chord runs as in normal mode and the mode stays, so the mode follows the focus to another pane", () => {
    const { windows, emitted, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    assert.equal(press(window, "ArrowDown").cancelled, false, "a named key goes to Thunderbird");
    assert.equal(press(window, "l", { ctrlKey: true }).cancelled, false);
    assert.deepEqual(modes, ["resize"]);
    press(window, "l");
    assert.deepEqual(resizes(emitted), [[{ direction: "right" }, 1]]);
});

test("the mode works with the focus in the message body, where the body script would take the key", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    window.in_reading_pane = true;
    window.body_script_live = true;
    assert.equal(press(window, "l").cancelled, true);
    assert.deepEqual(resizes(emitted), [[{ direction: "right" }, 1]]);
});

test("visual mode ends when resize mode starts, and the label reports resize then normal", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "v");
    press(window, "j");
    enter_resize(window);
    assert.deepEqual(modes, ["visual", "resize"]);
    press(window, "Escape");
    assert.deepEqual(modes, ["visual", "resize", "normal"]);
    assert.deepEqual(window.range, [0, 1], "the range stays");
});

test("shutdown ends the mode", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    enter_resize(windows[0]!);
    runtime.shutdown();
    runtime.install(tree());
    press(windows[0]!, "l");
    assert.deepEqual(resizes(emitted), []);
});

test("a chord prefix typed in the mode does not complete after Escape or Enter, and its pending report is cleared", () => {
    for (const key of ["Escape", "Enter"]) {
        const { windows, emitted, pending, runtime } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        enter_resize(window);
        press(window, "b", { ctrlKey: true });
        assert.deepEqual(pending.at(-1)!.keys, ["<C-b>"], "the chord waits for its second key");
        press(window, key);
        assert.deepEqual(pending.at(-1)!.keys, [], `${key} clears the pending report`);
        press(window, "y");
        assert.equal(emitted.length, 0, `${key}: the y after the mode does not complete <C-b> y`);
    }
});

test("a text field inside the reading pane ends the mode, while the body script alone does not", () => {
    const { windows, emitted, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    window.in_reading_pane = true;
    window.body_script_live = true;
    press(window, "l");
    assert.deepEqual(modes, ["resize"], "the body script is no text field");
    window.text_field = true;
    assert.equal(press(window, "l").cancelled, false, "the key stays with the field");
    assert.deepEqual(modes, ["resize", "normal"]);
    assert.deepEqual(resizes(emitted), [[{ direction: "right" }, 1]]);
});

test("a plain key in another window ends the mode even while that window's overlay is loading", () => {
    const loading = setup();
    loading.runtime.install(tree());
    const second = new FakeWindow();
    loading.windows.push(second);
    loading.load(second);
    enter_resize(loading.windows[0]!);
    second.overlay_loading = true;
    press(second, "j");
    assert.deepEqual(loading.modes, ["resize", "normal"]);
});

test("a key in another window whose front tab is not the mail tab ends the mode", () => {
    const { windows, modes, mode_windows, load, runtime } = setup();
    runtime.install(tree());
    const second = new FakeWindow();
    second.in_mail_tab = false;
    windows.push(second);
    load(second);
    enter_resize(windows[0]!);
    press(second, "j");
    assert.deepEqual(modes, ["resize", "normal"]);
    assert.deepEqual(mode_windows, [7, 7], "the end goes to the window that heard the start");
});

test("a mode that starts in another window clears the old window's mode first", () => {
    const { windows, modes, mode_windows, load, runtime } = setup();
    runtime.install(tree());
    const second = new FakeWindow();
    second.view = windows[0]!.view;
    windows.push(second);
    load(second);
    press(windows[0]!, "v");
    assert.deepEqual([modes, mode_windows], [["visual"], [7]]);
    enter_resize(second);
    assert.deepEqual([modes, mode_windows], [["visual", "normal", "resize"], [7, 7, 8]], "window 7 is cleared, window 8 shows resize");
    press(second, "Escape");
    assert.deepEqual([modes.at(-1), mode_windows.at(-1)], ["normal", 8]);
});

test("f held the plain keys, and once its labels are done a second f emits a second hint.window", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree(), ["hint.window"]);
    const window = windows[0]!;
    press(window, "f");
    assert.equal(press(window, "f").cancelled, true, "the hold swallows a key typed before the labels end");
    window.hints_done++;
    press(window, "f");
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["hint.window", "hint.window"]);
});

test("a labels-done mark from before the hold started does not end it", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree(), ["hint.window"]);
    const window = windows[0]!;
    window.hints_done = 3;
    press(window, "f");
    press(window, "f");
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["hint.window"]);
});

test("a labels-done mark bumped during a command line hold does not end it", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    window.hints_done++;
    assert.equal(press(window, "j").cancelled, true, "the hold still swallows the key");
    assert.deepEqual(emitted.map((invocation) => invocation.command), ["cmdline.open"]);
});

const enter_insert = (window: FakeWindow) => press(window, "i");

test("i starts insert mode in the thread list: the label hears it, and plain keys and chords reach Thunderbird with no binding run", () => {
    const { windows, emitted, modes, pending, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    assert.equal(enter_insert(window).cancelled, true);
    assert.deepEqual(modes, ["insert"]);
    for (const key of ["j", "x", "f", ":", ".", "v", "w", "r", "g", "d", "3", "<Space>"]) {
        const result = press(window, key === "<Space>" ? " " : key);
        assert.deepEqual([result.cancelled, result.stopped], [false, false], key);
    }
    assert.equal(press(window, "b", { ctrlKey: true }).cancelled, false);
    assert.equal(press(window, "y").cancelled, false, "the second key of a chord prefix is plain text too");
    assert.deepEqual([emitted, pending, window.selected, window.select_events], [[], [], 0, 0]);
});

test("Escape ends insert mode, tells the label, and lets Thunderbird see the key", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_insert(window);
    const result = press(window, "Escape");
    assert.deepEqual([result.cancelled, result.stopped], [false, false]);
    assert.deepEqual(modes, ["insert", "normal"]);
    assert.equal(press(window, "j").cancelled, true);
    assert.equal(window.selected, 1, "normal mode again");
});

test("an Escape that Thunderbird used keeps insert mode, and the next Escape ends it", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_insert(window);
    press(window, "Escape", { defaultPrevented: true });
    assert.deepEqual(modes, ["insert"]);
    assert.equal(press(window, "j").cancelled, false, "still insert mode");
    press(window, "Escape");
    assert.deepEqual(modes, ["insert", "normal"]);
});

test("Escape in insert mode ends insert mode before it ends a multi-selection, and the next Escape ends the selection", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.cursor = 3;
    window.range = [2, 4];
    enter_insert(window);
    assert.deepEqual(window.chosen, [2, 3, 4], "entering insert mode keeps the selection");
    press(window, "Escape");
    assert.deepEqual([modes, window.chosen], [["insert", "normal"], [2, 3, 4]]);
    assert.equal(press(window, "Escape").cancelled, true, "the second Escape ends the selection as before");
    assert.deepEqual(window.chosen, [3]);
});

test("insert mode ends visual mode and a pick when it starts, so no old mode comes back after Escape", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "v");
    enter_insert(window);
    assert.deepEqual(modes, ["visual", "insert"], "the label goes straight from visual to insert");
    press(window, "Escape");
    assert.deepEqual(modes, ["visual", "insert", "normal"]);
    const picked = setup();
    picked.runtime.install(tree());
    press(picked.windows[0]!, " ");
    enter_insert(picked.windows[0]!);
    press(picked.windows[0]!, "Escape");
    assert.equal(press(picked.windows[0]!, "Escape").cancelled, false, "the pick ended when insert mode started, so this Escape belongs to Thunderbird");
});

test("insert mode works with the folder pane in focus, and keys there reach Thunderbird", () => {
    const { windows, emitted, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.folder = { rows: 5, selected: 2 };
    enter_insert(window);
    assert.equal(press(window, "j").cancelled, false);
    assert.deepEqual([window.folder.selected, emitted, modes], [2, [], ["insert"]]);
    press(window, "Escape");
    assert.equal(press(window, "j").cancelled, true);
    assert.equal(window.folder.selected, 3);
});

test("a tab change, a window blur and a closed window end insert mode, and a reopened window starts clean", () => {
    const ends: [string, (window: FakeWindow) => void][] = [
        ["tab change", (window) => window.select_tab()],
        ["window blur", (window) => window.blur()],
    ];
    for (const [name, end] of ends) {
        const fixture = setup();
        fixture.runtime.install(tree());
        const window = fixture.windows[0]!;
        enter_insert(window);
        end(window);
        assert.deepEqual(fixture.modes, ["insert", "normal"], name);
        assert.equal(press(window, "j").cancelled, true, name);
        assert.equal(window.selected, 1, name);
    }
    const closing = setup();
    closing.runtime.install(tree());
    enter_insert(closing.windows[0]!);
    closing.unload(closing.windows[0]!);
    assert.deepEqual(closing.modes, ["insert", "normal"]);
    closing.load(closing.windows[0]!);
    assert.equal(press(closing.windows[0]!, "j").cancelled, true);
});

test("a key in the reading pane ends insert mode and runs as it does in normal mode, and a key in another window ends it too", () => {
    const pane = setup();
    pane.runtime.install(tree());
    enter_insert(pane.windows[0]!);
    pane.windows[0]!.in_reading_pane = true;
    pane.windows[0]!.body_script_live = true;
    assert.equal(press(pane.windows[0]!, "j").cancelled, false, "the body script takes the key, so it is not cancelled here");
    assert.deepEqual(pane.modes, ["insert", "normal"]);
    pane.windows[0]!.in_reading_pane = false;
    pane.windows[0]!.body_script_live = false;
    assert.equal(press(pane.windows[0]!, "j").cancelled, true);
    assert.equal(pane.windows[0]!.selected, 1, "insert mode did not come back");

    const other = setup();
    other.runtime.install(tree());
    const second = new FakeWindow();
    other.windows.push(second);
    other.load(second);
    enter_insert(other.windows[0]!);
    press(second, "j");
    assert.deepEqual(other.modes, ["insert", "normal"]);
    assert.equal(press(other.windows[0]!, "j").cancelled, true, "the first window is in normal mode again");
});

test("focus moving into the reading pane with no key ends insert mode and visual mode at once, and the label hears it", () => {
    for (const [name, start, mode] of [["insert", "i", "insert"], ["visual", "v", "visual"]] as const) {
        const { windows, modes, runtime } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        press(window, start);
        assert.deepEqual(modes, [mode], name);
        window.move_focus(true);
        assert.deepEqual(modes, [mode, "normal"], name);
    }
});

// The window handler takes every key in the reading pane before this runtime sees it, so no key there ends the list's sequence.
test("focus moving into the reading pane ends a half-typed sequence in the list, so d, the pane, the list and d delete nothing", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "d");
    window.move_focus(true);
    window.move_focus(false);
    press(window, "d");
    assert.deepEqual(emitted, []);
});

test("focus moving into the reading pane ends a pick, so the first Escape there belongs to Thunderbird", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, " ");
    window.move_focus(true);
    window.move_focus(false);
    assert.equal(press(window, "Escape").cancelled, false);
});

test("focus moving into the reading pane keeps resize mode, and focus moving back to the list changes no mode", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "e");
    press(window, "r");
    window.move_focus(true);
    assert.deepEqual(modes, ["resize"]);
    window.move_focus(false);
    assert.deepEqual(modes, ["resize"]);
    const insert = setup();
    insert.runtime.install(tree());
    press(insert.windows[0]!, "i");
    insert.windows[0]!.move_focus(true);
    insert.windows[0]!.move_focus(false);
    assert.deepEqual(insert.modes, ["insert", "normal"], "the move back tells nothing more");
});

// The window handler takes the reading pane's keys first, so it reads the mark to leave them to resize mode.
test("the window carries the mode its label shows: resize while resize mode runs, also in the reading pane, and normal after it", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "e");
    press(window, "r");
    window.move_focus(true);
    assert.equal(window.marked_mode, "resize");
    press(window, "Escape");
    assert.equal(window.marked_mode, "normal");
});

test("a text field keeps insert mode, and its Escape that cleared the filter leaves insert mode on", () => {
    const { windows, modes, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_insert(window);
    window.text_field = true;
    const field = { target: { localName: "input" } };
    assert.equal(press(window, "x", field).cancelled, false);
    press(window, "Escape", { ...field, defaultPrevented: true });
    assert.deepEqual([modes, emitted], [["insert"], []]);
    press(window, "Escape", field);
    assert.deepEqual(modes, ["insert", "normal"]);
});

test("a shutdown drops insert mode, and a fresh install starts in normal mode", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    enter_insert(windows[0]!);
    runtime.shutdown();
    runtime.install(tree());
    assert.equal(press(windows[0]!, "j").cancelled, true);
});

test("a count before i does not start a repeat of it, and . after insert mode runs nothing", () => {
    const { windows, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "x");
    enter_insert(window);
    press(window, "Escape");
    press(window, ".");
    assert.deepEqual(emitted.map((event) => event.command), ["msg.archive", "msg.archive"], "the dot repeats x, the last repeatable key, not i");
});

test("Ctrl+[ ends insert mode as Escape does", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    enter_insert(windows[0]!);
    press(windows[0]!, "[", { ctrlKey: true });
    assert.deepEqual(modes, ["insert", "normal"]);
    enter_insert(windows[0]!);
    press(windows[0]!, "[", { ctrlKey: true, defaultPrevented: true });
    assert.deepEqual(modes, ["insert", "normal", "insert"], "a Ctrl+[ that Thunderbird used keeps the mode too");
});

test("i in the message header of the mail tab starts insert mode, which then lets the header keys through until Escape", () => {
    const { windows, emitted, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.in_reading_pane = true;
    assert.equal(press(window, "i").cancelled, true);
    assert.deepEqual(modes, ["insert"]);
    assert.equal(press(window, "j").cancelled, false, "the header key reaches Thunderbird");
    press(window, "Escape");
    assert.deepEqual(modes, ["insert", "normal"]);
    assert.equal(press(window, "j").cancelled, true, "plain keys are swallowed in the header again");
    assert.deepEqual(emitted, []);
});

test("insert mode ends resize mode when it starts, so Escape leaves no resize behind", () => {
    const { windows, modes, emitted, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    enter_resize(window);
    // A chord runs as in normal mode while resize mode is on, so a user key can start insert mode there.
    press(window, "i", { ctrlKey: true });
    assert.deepEqual(modes, ["resize", "insert"]);
    press(window, "Escape");
    assert.deepEqual(modes, ["resize", "insert", "normal"]);
    press(window, "l");
    assert.deepEqual(resizes(emitted), []);
});

test("Escape leaves insert mode in the folder pane even though the folder tree cancels it, since the tree cancels every key it handles", () => {
    const { windows, modes, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.folder = { rows: 5, selected: 2 };
    enter_insert(window);
    press(window, "Escape", { defaultPrevented: true });
    assert.deepEqual(modes, ["insert", "normal"]);
});

// `z` and `;` are hold groups, as the background flags them (`HOLD_GROUPS`). `d` and `g` are not.
const hold_tree = () => {
    const base = tree();
    Object.assign(base.root.children, {
        z: { kind: "branch", hold: true, children: { i: leaf("zoom.by", "background"), o: leaf("zoom.set", "background") } },
        e: { kind: "branch", hold: true, children: { h: leaf("pane.left", "background"), l: leaf("pane.right", "background"), r: leaf("pane.resize_mode", "chrome") } },
        ";": { kind: "branch", hold: true, children: { c: leaf("hint.window", "background"), ";": leaf("cmdline.open", "background") } },
    });
    return base;
};
const commands_of = (emitted: KeysInvocation[]) => emitted.map((event) => event.command);
const reports_of = (pending: KeysPending[]) => pending.map((event) => `${event.keys.join("")}${event.held ? " held" : ""}`);

test("Space in a hold group keeps it open: each leaf runs, the group stays, and every report says held, an unchanged one too", () => {
    const { windows, emitted, pending, runtime } = setup();
    runtime.install(hold_tree());
    const window = windows[0]!;
    press(window, "z");
    assert.equal(press(window, " ").cancelled, true);
    press(window, "i");
    press(window, "i");
    press(window, "o");
    assert.deepEqual(commands_of(emitted), ["zoom.by", "zoom.by", "zoom.set"]);
    assert.deepEqual(reports_of(pending), ["z", "z held", "z held", "z held", "z held"]);
    press(window, "j");
    assert.deepEqual(reports_of(pending).at(-1), "", "a key outside the group ends the hold and runs as a first key");
    assert.equal(window.selected, 1);
});

test("Space holds the e pane group: several pane keys run in a row, and a second Space ends the hold", () => {
    const { windows, emitted, pending, runtime } = setup();
    runtime.install(hold_tree());
    const window = windows[0]!;
    for (const key of ["e", " ", "h", "h", "l"]) press(window, key);
    assert.deepEqual(commands_of(emitted), ["pane.left", "pane.left", "pane.right"]);
    assert.deepEqual(reports_of(pending).slice(-1), ["e held"]);
    assert.equal(press(window, " ").cancelled, true);
    assert.equal(reports_of(pending).at(-1), "");
    press(window, "h");
    assert.deepEqual(commands_of(emitted), ["pane.left", "pane.left", "pane.right"], "the hold is gone, so h is no pane key");
});

test("Escape ends a held e group and passes on", () => {
    const { windows, emitted, pending, runtime } = setup();
    runtime.install(hold_tree());
    const window = windows[0]!;
    for (const key of ["e", " "]) press(window, key);
    assert.equal(press(window, "Escape").cancelled, false);
    assert.equal(reports_of(pending).at(-1), "");
    press(window, "h");
    assert.deepEqual(emitted, []);
});

test("e r in a held e group ends the hold and starts resize mode, whose keys then resize and do not step panes", () => {
    const { windows, emitted, modes, pending, runtime } = setup();
    runtime.install(hold_tree());
    const window = windows[0]!;
    for (const key of ["e", " ", "h", "r"]) press(window, key);
    assert.deepEqual(modes, ["resize"]);
    assert.equal(reports_of(pending).at(-1), "", "the hold panel is gone");
    for (const key of ["h", "l"]) press(window, key);
    assert.deepEqual(commands_of(emitted), ["pane.left", "pane.resize", "pane.resize"]);
    press(window, "Escape");
    press(window, "h");
    assert.deepEqual(commands_of(emitted).slice(3), [], "after the mode the group is not held either");
});

test("a distinct Space ends a hold and is spent, and the auto-repeat of either Space changes nothing", () => {
    const { windows, emitted, pending, runtime } = setup();
    runtime.install(hold_tree());
    const window = windows[0]!;
    press(window, "z");
    press(window, " ");
    assert.equal(press(window, " ", { repeat: true }).cancelled, true);
    press(window, "i");
    assert.deepEqual(commands_of(emitted), ["zoom.by"], "the held Space did not end the hold");
    assert.equal(press(window, " ").cancelled, true, "the Space that ends the hold goes nowhere");
    assert.equal(press(window, " ", { repeat: true }).cancelled, true);
    assert.deepEqual(reports_of(pending).slice(-2), ["z held", ""]);
    // With no pick started, j selects the next row. In a pick it would move the cursor only.
    press(window, "j");
    assert.deepEqual(window.chosen, [1], "neither Space reached the root binding, so no pick started");
    press(window, "i");
    assert.deepEqual(commands_of(emitted), ["zoom.by"], "the hold is gone, so i is the root key (insert mode)");
});

test("Escape ends a hold and passes on", () => {
    const { windows, emitted, pending, runtime } = setup();
    runtime.install(hold_tree());
    const window = windows[0]!;
    press(window, "z");
    press(window, " ");
    assert.equal(press(window, "Escape").cancelled, false);
    assert.equal(reports_of(pending).at(-1), "");
    press(window, "o");
    assert.deepEqual(emitted, []);
});

test("Backspace in a hold leaves the hold and keeps the group", () => {
    const { windows, emitted, pending, runtime } = setup();
    runtime.install(hold_tree());
    const window = windows[0]!;
    for (const key of ["z", " ", "i"]) press(window, key);
    assert.equal(press(window, "Backspace").cancelled, true);
    assert.equal(reports_of(pending).at(-1), "z", "the group stays, not held");
    press(window, "i");
    press(window, "o");
    assert.deepEqual(commands_of(emitted), ["zoom.by", "zoom.by"], "the next leaf ends the sequence, so o is no zoom");
});

test("Space after a prefix that is no hold group runs the root binding, and the prefix is gone", () => {
    const { windows, emitted, pending, runtime } = setup();
    runtime.install(hold_tree());
    const window = windows[0]!;
    press(window, "d");
    press(window, " ");
    press(window, "d");
    assert.deepEqual(emitted, [], "no d hold, so the second d only starts a sequence");
    assert.deepEqual(reports_of(pending), ["d", "", "d"]);
    press(window, "j");
    assert.deepEqual(window.chosen, [0], "Space started a pick, so j moves the cursor alone");
});

test("a tab switch and a window blur end a hold", () => {
    for (const leave of [(window: FakeWindow) => window.select_tab(), (window: FakeWindow) => window.blur()]) {
        const { windows, emitted, runtime } = setup();
        runtime.install(hold_tree());
        const window = windows[0]!;
        press(window, "z");
        press(window, " ");
        leave(window);
        window.has_focus = true;
        press(window, "o");
        assert.deepEqual(emitted, []);
    }
});

test("a held leaf that opens the command line ends the hold, so the next key does not land in the group", () => {
    const { windows, emitted, pending, advance, runtime } = setup();
    runtime.install(hold_tree(), ["cmdline.open", "hint.window"]);
    const window = windows[0]!;
    for (const key of [";", " ", ";"]) press(window, key);
    assert.deepEqual(commands_of(emitted), ["cmdline.open"]);
    assert.deepEqual(reports_of(pending), [";", "; held", "; held", ""], "the held report comes first, and the end follows it");
    advance(2000);
    press(window, "c");
    assert.deepEqual(commands_of(emitted), ["cmdline.open"]);
});

test("a hint pick in a hold keeps it: a key while the labels live is dropped, and once they end the next leaf runs with no prefix", () => {
    const { windows, emitted, pending, runtime } = setup();
    runtime.install(hold_tree(), ["cmdline.open", "hint.window"]);
    const window = windows[0]!;
    for (const key of [";", " ", "c"]) press(window, key);
    assert.deepEqual(commands_of(emitted), ["hint.window"]);
    assert.equal(press(window, "c").cancelled, true);
    assert.deepEqual(commands_of(emitted), ["hint.window"], "the labels own the keys");
    window.hints_done++;
    press(window, "c");
    assert.deepEqual(commands_of(emitted), ["hint.window", "hint.window"]);
    assert.deepEqual(reports_of(pending), [";", "; held", "; held", "; held"]);
});

// `p` goes to the folder pane, `P` to a pane that is hidden. The other two are user bindings with several steps.
const pane_tree = () => {
    const base = tree();
    const steps = (...ids: [string, "chrome" | "background"][]) => ({ kind: "leaf" as const, steps: ids.map(([id, runs_in]) => step(id, runs_in)) });
    Object.assign(base.root.children, {
        p: leaf("pane.left", "background"),
        P: leaf("pane.focus", "background"),
        a: steps(["pane.left", "background"], ["motion.down", "chrome"], ["msg.read", "background"]),
        b: steps(["pane.resize", "background"], ["pane.left", "background"]),
    });
    return base;
};

/** A window whose folder pane takes the focus for `pane.left`, and whose `pane.focus` meets a hidden pane. `tries` counts the moves asked for. */
function pane_window() {
    const context = setup();
    context.runtime.install(pane_tree());
    const window = context.windows[0]!;
    const tries: string[] = [];
    window.run_pane_key = (id) => {
        if (!id.startsWith("pane.") || id === "pane.resize") return null;
        tries.push(id);
        if (id === "pane.focus") return false;
        window.folder = { rows: 5, selected: 1 };
        return true;
    };
    return { ...context, window, tries };
}

test("a pane key moves the focus in its own handler, so the next key acts in the new pane and the background hears nothing", () => {
    const { window, emitted, tries } = pane_window();
    press(window, "p");
    press(window, "j");
    assert.equal(window.folder?.selected, 2);
    assert.equal(window.selected, 0, "the thread list did not move");
    assert.deepEqual(tries, ["pane.left"]);
    assert.deepEqual(emitted, []);
});

test("a key that arrives inside the focus call of a pane key acts once, in the new pane and out of visual mode", () => {
    const { window, emitted, modes } = pane_window();
    press(window, "v");
    const move = window.run_pane_key;
    window.run_pane_key = (id) => {
        const moved = move(id);
        if (id === "pane.left") press(window, "j");
        return moved;
    };
    press(window, "p");
    assert.equal(window.folder?.selected, 2);
    assert.deepEqual([window.selected, window.range], [0, null]);
    assert.deepEqual(modes, ["visual", "normal"]);
    press(window, "j");
    assert.equal(window.folder?.selected, 3);
    assert.deepEqual(emitted, []);
});

test("a pane key no pane answers reaches the background once, marked as refused, and the keys after it act where the focus stayed", () => {
    const { window, emitted, tries } = pane_window();
    press(window, "P");
    press(window, "j");
    assert.deepEqual(tries, ["pane.focus"]);
    assert.deepEqual(emitted, [{ command: "pane.focus", args: {}, count: 1, windowId: 7, messageIds: [100], refused: true }]);
    assert.equal(window.selected, 1);
});

test("a binding with several steps keeps their order: a pane step runs at once, unless a step before it went to the background", () => {
    const { window, emitted, tries } = pane_window();
    press(window, "b");
    assert.deepEqual(commands_of(emitted), ["pane.resize", "pane.left"]);
    assert.deepEqual([tries, window.folder, "refused" in emitted[1]!], [[], null, false]);
    emitted.length = 0;
    press(window, "a");
    assert.equal(window.folder!.selected, 2, "the motion ran in the folder pane");
    assert.deepEqual(commands_of(emitted), ["msg.read"]);
});

test("a count, a repeat and a held group each move the focus once per key", () => {
    const { window, emitted, tries } = pane_window();
    for (const key of ["3", "p", "."]) press(window, key);
    assert.deepEqual(tries, ["pane.left", "pane.left"]);
    const held = setup();
    held.runtime.install(hold_tree());
    const moves: string[] = [];
    held.windows[0]!.run_pane_key = (id) => (moves.push(id), true);
    for (const key of ["e", " ", "h", "h", "l"]) press(held.windows[0]!, key);
    assert.deepEqual(moves, ["pane.left", "pane.left", "pane.right"]);
    assert.deepEqual([...emitted, ...held.emitted], []);
});

test("a key inside the focus call of g e meets the thread list out of visual mode, so it selects its row alone", () => {
    const { window } = pane_window();
    window.folder = { rows: 5, selected: 1 };
    press(window, "v");
    window.run_pane_key = () => {
        window.folder = null;
        press(window, "j");
        return true;
    };
    press(window, "p");
    assert.deepEqual([window.selected, window.range], [1, null]);
});

const position_of = (event: KeysInvocation | undefined) => [event?.keyPane, event?.keyFolderId];

test("a background key carries the pane and the folder of its own key press, whatever the keys behind it change", () => {
    const { window, emitted } = pane_window();
    let folder = "a1://Inbox";
    window.key_position = () => ({ keyPane: window.folder ? 0 : 1, keyFolderId: folder });
    // `r` and `p` arrive back to back, as after a pause. The background would read the folder pane.
    press(window, "r");
    press(window, "p");
    folder = "a1://Trash";
    press(window, "r");
    assert.deepEqual(emitted.map(position_of), [[1, "a1://Inbox"], [0, "a1://Trash"]]);
});

test("a repeat, a count and a held group carry the position of the key that runs them, not of the first run", () => {
    const { window, emitted } = pane_window();
    window.key_position = () => ({ keyPane: window.folder ? 0 : 1, keyFolderId: "" });
    for (const key of ["3", "r"]) press(window, key);
    window.folder = { rows: 5, selected: 1 };
    press(window, ".");
    assert.deepEqual(emitted.map((event) => [event.count, ...position_of(event)]), [[3, 1, ""], [3, 0, ""]]);
});

test("the steps of a binding: a step behind an inline pane move carries the new pane, and one behind a background step carries none", () => {
    const { window, emitted } = pane_window();
    window.key_position = () => ({ keyPane: window.folder ? 0 : 1, keyFolderId: "f" });
    press(window, "a");
    press(window, "b");
    assert.deepEqual(emitted.map((event) => [event.command, ...position_of(event)]), [["msg.read", 0, "f"], ["pane.resize", 0, "f"], ["pane.left", undefined, undefined]]);
});

test("a refused pane key keeps its mark beside the position, and resize mode sends the pane of each key", () => {
    const { window, emitted } = pane_window();
    let keyPane = 1;
    window.key_position = () => ({ keyPane });
    press(window, "P");
    assert.deepEqual([emitted[0]?.refused, emitted[0]?.keyPane], [true, 1]);
    for (const key of ["e", "r", "l"]) press(window, key);
    keyPane = 2;
    press(window, "l");
    assert.deepEqual(emitted.slice(1).map((event) => [event.command, event.keyPane]), [["pane.resize", 1], ["pane.resize", 2]]);
});

// A keymap with folder jumps (`g i`, `g t`, `<C-o>`, `U`, `] o`, `] j`), an unread step inside the folder (`u`), pane moves, and `a`, which archives alone and also ends `] a`. `folder.open` stands for every jump.
const jump_tree = () => {
    const jump = tree();
    const children = jump.root.children as Record<string, unknown>;
    const with_args = (id: string, args: object) => ({ kind: "leaf", steps: [{ ...step(id, "background"), invocation: { id, args } }] });
    children["g"] = { kind: "branch", children: { i: with_args("folder.open", { special: "inbox" }), t: with_args("folder.open", { special: "trash" }), f: leaf("pane.left", "background"), m: leaf("pane.focus", "background"), "<C-x>": leaf("msg.read", "background") } };
    children["<C-o>"] = leaf("jump.back", "background");
    children["<C-d>"] = leaf("motion.bottom", "chrome");
    children["U"] = with_args("step.unread", { direction: "next", scope: "all_folders" });
    children["u"] = with_args("step.unread", { direction: "next", scope: "folder" });
    children["a"] = leaf("msg.archive", "background");
    children["]"] = { kind: "branch", hold: true, children: { a: leaf("attachment.next", "background"), o: leaf("jump.forward", "background"), j: leaf("jump.forward", "background") } };
    children["B"] = { kind: "leaf", steps: [step("jump.back", "background"), step("folder.open", "background")] };
    return jump;
};
const JUMPS = ["folder.open", "mark.jump", "jump.back", "jump.forward", "step.unread"];

/** A window with the jump keymap. `opens` moves the fake to the new folder, with row 5 selected, as the background does before it settles a jump. */
function jump_window() {
    const context = setup();
    context.runtime.install(jump_tree(), ["cmdline.open", "hint.window"], JUMPS);
    const window = context.windows[0]!;
    let folder = "old";
    window.key_position = () => ({ keyPane: window.folder ? 0 : 1, keyFolderId: folder });
    const type = (...keys: string[]) => keys.map((key) => press(window, key));
    const opens = (name = "new") => void ((folder = name), (window.view = {}), (window.folder = null), (window.selected = 5));
    const settle = (ok = true, event = context.emitted.at(-1)) => context.runtime.settled(event!.waitId!, ok);
    return { ...context, window, type, opens, settle };
}

test("keys typed behind a folder jump wait for it, then run in order on the new folder", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    type("g", "i");
    assert.equal(emitted[0]?.waitId, 1);
    assert.ok(type("j", "j", "d", "d").every((each) => each.cancelled && each.stopped));
    assert.deepEqual([window.selected, emitted.length], [0, 1], "nothing ran on the old folder");
    opens();
    assert.equal(settle(), false);
    assert.equal(window.selected, 7);
    assert.deepEqual(emitted.slice(1).map((event) => [event.command, event.messageIds, event.keyFolderId, event.keyPane]), [["msg.delete", [107], "new", 1]]);
});

test("a jump typed in the folder pane: the keys behind it move in the list the jump focuses", () => {
    const { window, type, opens, settle } = jump_window();
    window.folder = { rows: 5, selected: 1 };
    const pane = window.folder;
    type("g", "i", "j");
    assert.equal(pane.selected, 1);
    opens();
    settle();
    assert.deepEqual([pane.selected, window.selected], [1, 6]);
});

test("every jump holds, and an unread step inside the folder does not", () => {
    for (const keys of [["g", "i"], ["U"]]) {
        const { emitted, type } = jump_window();
        type(...keys);
        assert.equal(emitted[0]?.waitId, 1, keys.join());
    }
    const { window, emitted } = jump_window();
    press(window, "o", { ctrlKey: true });
    assert.equal(emitted[0]?.waitId, 1);
    const plain = jump_window();
    plain.type("u", "j");
    assert.deepEqual([plain.emitted[0]?.waitId, plain.window.selected], [undefined, 1]);
});

test("a second jump inside the held keys waits in turn, and keeps the keys behind it in order", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    type("g", "i", "j", "g", "t", "j", "x");
    opens("inbox");
    settle();
    assert.deepEqual(emitted.map((event) => [event.command, event.waitId]), [["folder.open", 1], ["folder.open", 2]]);
    assert.equal(window.selected, 6, "only the j before the second jump ran");
    type("k");
    opens("trash");
    settle();
    assert.equal(emitted.at(-1)?.command, "msg.archive");
    assert.deepEqual([emitted.at(-1)?.keyFolderId, emitted.at(-1)?.messageIds, window.selected], ["trash", [106], 6]);
    settle();
    assert.equal(window.selected, 5, "the k typed during the second jump ran last");
});

test("an answer for an old number neither ends nor drops a newer hold, and a second answer changes nothing", () => {
    const { window, emitted, type, opens, settle, runtime } = jump_window();
    type("g", "i", "g", "t", "j");
    opens("inbox");
    settle();
    for (const ok of [true, false]) assert.equal(runtime.settled(1, ok), false);
    assert.equal(runtime.settled(99, false), false);
    assert.deepEqual([window.selected, emitted.length], [5, 2], "the j still waits");
    opens("trash");
    settle();
    settle();
    assert.equal(window.selected, 6, "the j ran once");
});

test("an answer that comes after the hold gave up does not touch the next hold", () => {
    const { window, emitted, type, opens, settle, runtime, advance } = jump_window();
    type("g", "i", "j");
    advance(6000);
    type("j");
    advance(300);
    type("g", "t", "j");
    assert.equal(emitted.length, 2);
    assert.equal(runtime.settled(1, false), false);
    assert.equal(runtime.settled(1, true), false);
    assert.equal(window.selected, 0);
    opens();
    settle();
    assert.equal(window.selected, 6);
});

test("the replay sends one background command at a time, and the next key reads what it left", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    type("g", "i", "u", "d", "d", "j");
    opens();
    settle();
    assert.deepEqual(emitted.slice(1).map((event) => event.command), ["step.unread"]);
    window.selected = 8;
    settle();
    assert.deepEqual(emitted.slice(2).map((event) => [event.command, event.messageIds]), [["msg.delete", [108]]]);
    assert.equal(window.selected, 8);
    settle();
    assert.equal(window.selected, 9);
    type("u");
    assert.equal(emitted.at(-1)?.waitId, undefined, "typed after the hold, a command waits for nothing");
});

test("a command that fails in the replay drops the keys behind it", () => {
    const { window, emitted, type, opens, settle, advance } = jump_window();
    type("g", "i", "u", "d", "d");
    opens();
    settle();
    assert.equal(settle(false), true);
    assert.equal(emitted.length, 2, "no delete");
    advance(300);
    type("j");
    assert.equal(window.selected, 6, "the hold is over");
});

test("a jump that fails drops its keys, with those that arrive right behind the answer, and later keys run", () => {
    const { window, emitted, type, settle, advance } = jump_window();
    type("g", "i", "j", "j");
    assert.equal(settle(false), true);
    assert.equal(type("d")[0]!.cancelled, true);
    type("d");
    advance(300);
    type("j");
    assert.deepEqual([window.selected, emitted.length], [1, 1]);
});

test("a failed jump with nothing held reports no dropped keys", () => {
    const { type, settle } = jump_window();
    type("g", "i");
    assert.equal(settle(false), false);
});

test("a key that arrives inside the focus call of a replayed pane key goes to the end of the queue", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    window.run_pane_key = (id) => {
        if (id !== "pane.left") return null;
        window.folder = { rows: 9, selected: 2 };
        type("x");
        return true;
    };
    type("g", "i", "g", "f", "j", "j");
    opens();
    settle();
    assert.equal(window.folder?.selected, 4);
    assert.deepEqual(emitted.slice(1).map((event) => [event.command, event.keyPane]), [["msg.archive", 0]]);
    assert.equal(window.selected, 5, "the list stayed");
});

test("a replayed key that moves the focus into the message drops the keys behind it", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    window.run_pane_key = (id) => id === "pane.focus" && (window.move_focus(true), true);
    type("g", "i", "g", "m", "j", "i", "x");
    opens();
    assert.equal(settle(), true, "the background says that keys were dropped");
    assert.deepEqual([window.selected, emitted.length], [5, 1]);
    window.move_focus(false);
    type("j");
    assert.equal(window.selected, 6, "no insert mode and no hold");
});

test("the hold keeps 16 keys and drops the newest", () => {
    const { window, type, opens, settle } = jump_window();
    window.rows = 100;
    type("g", "i", ...Array.from({ length: 20 }, () => "j"));
    opens();
    settle();
    assert.equal(window.selected, 5 + 16);
});

test("Escape drops the held keys, and keys typed after it still wait for the folder", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    type("g", "i", "x");
    assert.equal(type("Escape")[0]!.cancelled, true);
    type("j");
    assert.equal(window.selected, 0);
    opens();
    settle();
    assert.deepEqual([window.selected, emitted.length], [6, 1]);
});

test("Escape while the replay waits for a command drops the rest", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    type("g", "i", "u", "x");
    opens();
    settle();
    type("Escape");
    settle();
    assert.deepEqual([emitted.length, window.selected], [2, 5]);
});

test("a tab change, a window blur and a move into the message drop the held keys, and the hold goes on until the jump is done", () => {
    for (const leave of [(window: FakeWindow) => window.select_tab(), (window: FakeWindow) => window.blur(), (window: FakeWindow) => (window.move_focus(true), window.move_focus(false))]) {
        const { window, emitted, type, opens, settle } = jump_window();
        type("g", "i", "x");
        leave(window);
        type("j");
        assert.equal(window.selected, 0, "the old list is still up");
        opens();
        settle();
        assert.deepEqual([window.selected, emitted.length], [6, 1]);
        type("j");
        assert.equal(window.selected, 7);
    }
});

test("a key in a text field, a menu or the message passes and drops the held keys", () => {
    const field = jump_window();
    field.type("g", "i", "x");
    assert.equal(press(field.window, "a", { target: { localName: "input" } }).cancelled, false);
    field.settle();
    assert.equal(field.emitted.length, 1);
    const menu = jump_window();
    menu.type("g", "i", "x");
    menu.window.menu_keys = ["a"];
    assert.equal(menu.type("a")[0]!.cancelled, false);
    menu.window.menu_keys = null;
    menu.settle();
    assert.equal(menu.emitted.length, 1);
    const message = jump_window();
    message.type("g", "i", "x");
    message.window.in_reading_pane = true;
    message.type("x");
    message.window.in_reading_pane = false;
    message.settle();
    assert.equal(message.emitted.length, 1);
});

test("the keys Thunderbird would run on the old list are ignored, with modifiers too, and other free chords pass", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    type("g", "i");
    for (const key of ["ArrowDown", "ArrowUp", "PageUp", "PageDown", "Home", "End", "Enter", "Delete"]) for (const modifier of [{}, { shiftKey: true }, { ctrlKey: true }]) assert.equal(press(window, key, modifier).cancelled, true, key);
    for (const key of ["k", "q"]) assert.equal(press(window, key, { ctrlKey: true }).cancelled, false, key);
    for (const key of ["F6", "Tab"]) assert.equal(type(key)[0]!.cancelled, false, key);
    opens();
    settle();
    assert.deepEqual([window.selected, emitted.length], [5, 1]);
    assert.equal(type("Delete")[0]!.cancelled, false, "Thunderbird has it back");
});

test("bound chords, a chord inside a sequence, Space and Backspace wait too", () => {
    const { window, emitted, type, opens, settle } = jump_window();
    type("g", "i");
    assert.equal(press(window, "d", { ctrlKey: true }).cancelled, true);
    assert.equal(window.selected, 0);
    type(" ", "g", "Backspace");
    type("g");
    assert.equal(press(window, "x", { ctrlKey: true }).cancelled, true);
    opens();
    settle();
    assert.equal(window.selected, 9);
    assert.deepEqual(emitted.slice(1).map((event) => event.command), ["msg.read"]);
    settle();
});

test("a held key that opens the command line keeps the hold of the command line", () => {
    const { window, emitted, type, opens, settle, advance } = jump_window();
    type("g", "i", ":", "j", "x");
    opens();
    settle();
    assert.deepEqual(emitted.slice(1).map((event) => [event.command, event.waitId]), [["cmdline.open", undefined]]);
    assert.equal(window.selected, 5);
    advance(1600);
    type("j");
    assert.equal(window.selected, 6);
});

test("with no answer for 5 s the hold gives up: the keys typed in the backlog never run, and later keys do", () => {
    const { window, emitted, type, advance } = jump_window();
    type("g", "i", "x");
    advance(5000);
    type("j");
    assert.equal(window.selected, 0);
    advance(250);
    type("j");
    assert.deepEqual([window.selected, emitted.length], [1, 1]);
});

test("after a pause past the limit, a key that comes before the answer still runs on the new folder", () => {
    const { window, type, opens, settle, advance } = jump_window();
    type("g", "i");
    advance(6000);
    type("j");
    opens();
    settle();
    assert.equal(window.selected, 6);
});

test("a binding with two jumps waits for both, and a failure of one drops the keys", () => {
    const { window, emitted, type, opens, runtime } = jump_window();
    type("B", "j");
    assert.deepEqual(emitted.map((event) => event.waitId), [1, 2]);
    opens();
    runtime.settled(2, true);
    assert.equal(window.selected, 5);
    runtime.settled(1, true);
    assert.equal(window.selected, 6);
    type("B", "j");
    assert.equal(runtime.settled(3, false), true);
    type("j");
    opens();
    runtime.settled(4, true);
    assert.equal(window.selected, 6, "the j typed before the failure is gone, the one after it ran");
});

test("a closed window and a shutdown end the hold", () => {
    const closed = jump_window();
    closed.type("g", "i", "x");
    closed.unload(closed.window);
    assert.equal(closed.settle(), false);
    assert.equal(closed.emitted.length, 1);
    const stopped = jump_window();
    stopped.type("g", "i", "x");
    stopped.runtime.shutdown();
    assert.equal(stopped.settle(), false);
    stopped.runtime.install(jump_tree(), [], JUMPS);
    stopped.type("j");
    assert.deepEqual([stopped.window.selected, stopped.emitted.length], [1, 1]);
});

test("a throw in a replayed key ends the hold, so the keyboard lives on", () => {
    const { window, type, opens, settle } = jump_window();
    type("g", "i", "j", "x");
    opens();
    window.on_select = () => {
        throw new Error("the view is gone");
    };
    assert.throws(() => settle(), /view is gone/);
    window.on_select = () => {};
    const { selected } = window;
    type("j");
    assert.equal(window.selected, selected + 1);
});

test("a hold in one window leaves the keys of another alone", () => {
    const { window, windows, type, opens, settle, load } = jump_window();
    const other = new FakeWindow();
    windows.push(other);
    load(other);
    type("g", "i", "j");
    press(other, "j");
    assert.deepEqual([other.selected, window.selected], [1, 0]);
    opens();
    settle();
    assert.equal(window.selected, 6);
});

test("a sequence that begins in the drop of a failed jump ends in it, however late its last key comes", () => {
    const { window, emitted, pending, type, settle, advance } = jump_window();
    type("g", "i");
    settle(false);
    advance(150);
    type("]");
    advance(150);
    assert.equal(type("a")[0]!.cancelled, true);
    assert.equal(emitted.length, 1, "neither ] a nor a ran");
    assert.deepEqual(pending.at(-1)?.keys, [], "the panel of the keys that may follow closes");
    type("a", "j");
    assert.deepEqual([emitted.slice(1).map((event) => event.command), window.selected], [["msg.archive"], 1], "the next keys run");
});

test("a sequence whose first key was held at the time limit ends in the drop, past the 250 ms too", () => {
    const { emitted, type, settle, advance } = jump_window();
    type("g", "i");
    advance(1950);
    type("j", "]");
    advance(50);
    assert.equal(settle(false), true);
    advance(310);
    type("a");
    assert.equal(emitted.length, 1);
    type("a");
    assert.equal(emitted.at(-1)?.command, "msg.archive");
});

test("a whole sequence inside the drop leaves the next key alone", () => {
    const { emitted, type, settle, advance } = jump_window();
    type("g", "i", "]", "a");
    settle(false);
    advance(300);
    type("a");
    assert.deepEqual(emitted.slice(1).map((event) => event.command), ["msg.archive"]);
});

test("a command refused in the replay drops the sequence behind it whole, held or typed later", () => {
    for (const held of [["]", "a"], ["]"]]) {
        const { window, emitted, type, opens, settle, advance } = jump_window();
        type("g", "i", "u", ...held);
        opens();
        settle();
        assert.equal(settle(false), true);
        advance(300);
        if (held.length === 1) type("a");
        assert.deepEqual(emitted.map((event) => event.command), ["folder.open", "step.unread"], held.join());
        type("j");
        assert.equal(window.selected, 6);
    }
});

test("a count that begins in the drop does not reach a later key", () => {
    const { window, type, settle, advance } = jump_window();
    type("g", "i", "3");
    settle(false);
    advance(300);
    type("j");
    assert.equal(window.selected, 0);
    type("j");
    assert.equal(window.selected, 1);
});

test("a dropped sequence ends by the rules of the matcher: Escape, a key that breaks it, and Backspace", () => {
    const cut = (...keys: string[]) => {
        const context = jump_window();
        context.type("g", "i", "]");
        context.settle(false);
        context.advance(300);
        context.type(...keys);
        return [context.emitted.slice(1).map((event) => event.command), context.window.selected];
    };
    assert.deepEqual(cut("Escape", "a"), [["msg.archive"], 0]);
    assert.deepEqual(cut("k", "j"), [[], 1], "k breaks it and runs on its own");
    assert.deepEqual(cut("Backspace", "a"), [["msg.archive"], 0]);
    assert.deepEqual(cut("g", "f", "x"), [["pane.left", "msg.archive"], 0], "another sequence begins outside the drop");
    assert.deepEqual(cut(" ", "a", "a", "Escape", "a"), [["msg.archive"], 0], "a group held open from the drop runs nothing until it ends");
});

test("a group held open before the jump keeps running its keys after a failed one", () => {
    const { emitted, type, settle, advance } = jump_window();
    type("]", " ", "o", "a");
    settle(false);
    advance(300);
    type("a");
    assert.deepEqual(emitted.map((event) => event.command), ["jump.forward", "attachment.next"]);
});

test("a sequence cut when the hold gives up without an answer ends in the drop", () => {
    const { emitted, type, advance } = jump_window();
    type("g", "i");
    advance(5000);
    type("]");
    advance(250);
    type("a");
    assert.equal(emitted.length, 1);
});

test("a sequence cut by the 16 key limit does not run its second half", () => {
    const { emitted, type, opens, settle } = jump_window();
    type("g", "i", ...Array.from({ length: 16 }, () => "j"), "]");
    opens();
    settle();
    type("a");
    assert.equal(emitted.length, 1);
});

test("Escape during the hold ends a group held open, and the keys behind it still wait for the jump", () => {
    const { window, emitted, pending, type, opens, settle } = jump_window();
    type("]", " ", "o");
    assert.deepEqual(pending.at(-1)?.keys, ["]"]);
    type("j", "Escape");
    assert.deepEqual(pending.at(-1)?.keys, []);
    type("j");
    assert.equal(window.selected, 0);
    opens();
    settle();
    assert.deepEqual([emitted.length, window.selected], [1, 6], "j moves the selection and is not the j of the group");
});

test("Escape and Enter during the hold leave resize mode, and the jump goes on", () => {
    for (const leave of ["Escape", "Enter"]) {
        const { window, emitted, modes, type, opens, settle } = jump_window();
        type("e", "r");
        press(window, "o", { ctrlKey: true });
        type("j");
        assert.equal(type(leave)[0]!.cancelled, true);
        assert.deepEqual(modes, ["resize", "normal"], leave);
        type("j");
        assert.equal(window.selected, 0);
        opens();
        settle();
        assert.deepEqual([emitted.map((event) => event.command), window.selected], [["jump.back"], 6], leave);
    }
});

test("keys dropped in resize mode begin no sequence", () => {
    const { window, emitted, pending, type, settle, advance } = jump_window();
    type("e", "r");
    press(window, "o", { ctrlKey: true });
    type("]", "h");
    const reports = pending.length;
    settle(false);
    advance(300);
    type("l");
    assert.deepEqual([emitted.at(-1)?.command, emitted.length, pending.length], ["pane.resize", 2, reports]);
});

test("a replayed i begins insert mode, drops the keys behind it and says so", () => {
    const { window, emitted, modes, type, opens, settle } = jump_window();
    type("g", "i", "j", "i", "x", "j");
    opens();
    assert.equal(settle(), true);
    assert.deepEqual([window.selected, emitted.length, modes], [6, 1, ["insert"]]);
    assert.equal(type("x")[0]!.cancelled, false, "a key typed later goes to Thunderbird");
    const alone = jump_window();
    alone.type("g", "i", "i");
    alone.opens();
    assert.equal(alone.settle(), false, "nothing was dropped");
});
