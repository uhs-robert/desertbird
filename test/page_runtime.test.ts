import assert from "node:assert/strict";
import { test } from "node:test";
import { create_page_runtime } from "../src/chrome/page_runtime.ts";
import type { ChildKey, PageDeps } from "../src/chrome/page_runtime.ts";
import type { KeydownEvent, KeyTarget, WindowListener } from "../src/chrome/runtime.ts";
import type { Situation } from "../src/chrome/readable_focus.ts";
import { compile_tab_keymap, compile_typing_keymap, page_message_tree } from "../src/background/commands/tab_keymaps.ts";
import { COMPILED_KEYMAP_VERSION } from "../src/shared/protocol.ts";
import type { KeysEvent, KeyPosition, KeysInvocation, KeysPending } from "../src/shared/protocol.ts";

class FakeWindow {
    key_listeners = new Set<(event: KeydownEvent) => void>();
    bubble_listeners = new Set<(event: KeydownEvent) => void>();
    /** Stands in for Thunderbird's own handlers, which run between the capture and the bubble listeners of the runtime. */
    thunderbird_uses: ((event: KeydownEvent) => boolean) | null = null;
    blurs = 0;
    insert_window_ids: number[] = [];
    tab_listeners = new Set<() => void>();
    blur_listeners = new Set<() => void>();
    situation: Situation = "page";
    message_window = false;
    overlay_loading = false;
    /** The count of ended hint picks the runtime reads through `hints_done_of`. */
    hints_done = 0;
    /** The end of a hint pick's hold after a typo, read through `hint_hold_ends_at`. */
    hint_hold_ends_at = 0;
    /** Whether the page actor's child of the front tab takes the keys. */
    child_takes = false;
    /** Whether the front tab shows a message whose body is a remote web page (a feed item's), where the situation reads `remote`. */
    remote_body = false;
    pushed_insert: boolean[] = [];
    /** What `run_pane_key` does and answers. By default no command is a pane move. */
    run_pane_key: (id: string) => boolean | null = () => null;
    /** What `key_position` answers, read at each call. By default the fake names no pane and no folder. */
    key_position: () => KeyPosition = () => ({});
    /** The MailExtension id of the message the front tab shows, read through `message_ids_of`. */
    message_id = 42;
    loaded_listeners = new Set<(loads_web_page: boolean) => void>();
    focus_listeners = new Set<() => void>();
    /** Moves the focus: the situation the next key meets changes, and the window's focusin listeners run. */
    move_focus(situation: Situation) {
        this.situation = situation;
        for (const listener of [...this.focus_listeners]) listener();
    }
    /** Shows the next message: Thunderbird's `MsgLoaded` in the front message tab or message window. `loads_web_page` stands for a feed item whose web page Thunderbird loads next. */
    show_message(id = this.message_id + 1, loads_web_page = false) {
        this.message_id = id;
        for (const listener of [...this.loaded_listeners]) listener(loads_web_page);
    }
    /** The target the runtime listens on, a stand-in for the window root. */
    root: KeyTarget = {
        addEventListener: (_type, listener, capture) => void (capture ? this.key_listeners : this.bubble_listeners).add(listener),
        removeEventListener: (_type, listener, capture) => void (capture ? this.key_listeners : this.bubble_listeners).delete(listener),
    };
}

function press(window: FakeWindow, key: string, options: Partial<KeydownEvent> = {}) {
    const result = { cancelled: false, stopped: false };
    const event: KeydownEvent = {
        key,
        code: "",
        ctrlKey: false,
        altKey: false,
        shiftKey: key.length === 1 && key !== key.toLowerCase(),
        metaKey: false,
        target: { localName: "body" },
        preventDefault: () => void (result.cancelled = true),
        stopPropagation: () => void (result.stopped = true),
        ...options,
    };
    window.overlay_loading = (event.target as { id?: string }).id === "desertbird-overlay-loading";
    for (const listener of [...window.key_listeners]) listener(event);
    if (window.thunderbird_uses?.(event)) event.defaultPrevented = true;
    if (!result.stopped) for (const listener of [...window.bubble_listeners]) listener(event);
    return result;
}

const tree_of = (result: ReturnType<typeof compile_tab_keymap>) => ({ version: COMPILED_KEYMAP_VERSION, root: JSON.parse(JSON.stringify(result.compiled.modes.normal)) as unknown });
const tree = (user?: Parameters<typeof compile_tab_keymap>[1]) => ({ page: tree_of(compile_tab_keymap("page", user)), message: page_message_tree(tree_of(compile_tab_keymap("message", user)) as never), window: page_message_tree(tree_of(compile_tab_keymap("window", user)) as never), typing: tree_of(compile_typing_keymap(user)) });

function setup(window_count = 1) {
    const windows = Array.from({ length: window_count }, () => new FakeWindow());
    const events: KeysEvent[] = [];
    const scrolls: [string, number | undefined][] = [];
    let time = 0;
    let window_listener: WindowListener<FakeWindow> | null = null;
    let registers = 0;
    let unregisters = 0;
    const deps: PageDeps<FakeWindow> = {
        register_window_listener(listener) {
            registers++;
            window_listener = listener;
        },
        unregister_window_listener: () => void unregisters++,
        open_windows: () => windows,
        key_target_of: (window) => window.root,
        situation_of: (window) => window.situation,
        is_message_window: (window) => window.message_window,
        overlay_is_loading: (window) => window.overlay_loading,
        hints_done_of: (window) => window.hints_done,
        hint_hold_ends_at: (window) => window.hint_hold_ends_at,
        blur_focused: (window) => void window.blurs++,
        child: () => ({
            takes_keys: (window) => (window as FakeWindow).child_takes,
            set_insert: (window, on) => void (window as FakeWindow).pushed_insert.push(on),
            scroll: () => false,
            blur: () => false,
        }),
        message_ids_of: (window) => [window.message_id],
        shows_message: (window) => window.remote_body || window.situation === "message" || window.situation === "pane",
        scroll: (_window, id, count) => void scrolls.push([id, count]),
        on_tab_select(window, listener) {
            window.tab_listeners.add(listener);
            return () => void window.tab_listeners.delete(listener);
        },
        on_window_blur(window, listener) {
            window.blur_listeners.add(listener);
            return () => void window.blur_listeners.delete(listener);
        },
        on_message_loaded(window, listener) {
            window.loaded_listeners.add(listener);
            return () => void window.loaded_listeners.delete(listener);
        },
        on_focus_in(window, listener) {
            window.focus_listeners.add(listener);
            return () => void window.focus_listeners.delete(listener);
        },
        run_pane_key: (window, id) => window.run_pane_key(id),
        key_position: (window) => window.key_position(),
        window_id_of: (window) => 7 + windows.indexOf(window),
        now: () => time,
        emit: (event) => void events.push(event),
    };
    const invocations = () => events.filter((event): event is KeysInvocation => "args" in event);
    const pending = () => events.filter((event) => "keys" in event);
    return { windows, events, invocations, pending, scrolls, advance: (ms: number) => void (time += ms), runtime: create_page_runtime(deps), counts: () => ({ registers, unregisters }), load: (window: FakeWindow) => window_listener!.on_load_window(window), unload: (window: FakeWindow) => window_listener!.on_unload_window(window) };
}

test("j, k, the half page keys and gg and G scroll the page, take the key and report only the half-typed g", () => {
    const { windows, runtime, scrolls, events } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    for (const [key, options] of [["j", {}], ["k", {}], ["d", { ctrlKey: true }], ["u", { ctrlKey: true }], ["G", {}]] as const) {
        const result = press(window, key, options);
        assert.equal(result.cancelled && result.stopped, true, key);
    }
    press(window, "g");
    assert.equal(press(window, "g").cancelled, true);
    assert.deepEqual(scrolls.map(([id]) => id), ["page.scroll_down", "page.scroll_up", "page.half_down", "page.half_up", "page.bottom", "page.top"]);
    assert.deepEqual(events.map((event) => ("keys" in event ? event.keys.join("") : event.command)), ["g", ""]);
});

test("a count reaches the scroll", () => {
    const { windows, runtime, scrolls } = setup();
    runtime.install(tree());
    press(windows[0]!, "3");
    press(windows[0]!, "j");
    assert.deepEqual(scrolls, [["page.scroll_down", 3]]);
});

test("q, :, the tab keys and g p a run in the background with the window id and no message", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "q");
    press(window, ":");
    press(window, "J");
    press(window, "k", { altKey: true });
    for (const key of ["t", "p"]) press(window, key);
    press(window, "q", { altKey: true });
    for (const key of ["g", "p", "a"]) press(window, key);
    assert.deepEqual(
        invocations().map((event) => [event.command, event.args, event.windowId, event.messageIds]),
        [["tab.close", {}, 7, []], ["cmdline.open", {}, 7, []], ["tab.next", {}, 7, []], ["tab.prev", {}, 7, []], ["tab.prev", {}, 7, []], ["tab.close", {}, 7, []], ["app.open_page", { page: "addons" }, 7, []]],
    );
});

test("a key the tree leaves unbound passes, and so does a chord a mail key would take", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    for (const key of ["x", "d", "o", "s"]) assert.equal(press(window, key).cancelled, false, key);
    assert.equal(press(window, "c", { ctrlKey: true }).cancelled, false);
    assert.equal(press(window, "x", { ctrlKey: true }).cancelled, false);
    press(window, "g");
    assert.equal(press(window, "x").cancelled, false, "g then an unbound key");
    assert.deepEqual(invocations(), []);
});

test("a half-typed g takes the key and waits, and an unrelated second key starts over", () => {
    const { windows, runtime, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    assert.equal(press(window, "g").cancelled, true);
    press(window, "z");
    press(window, "g");
    assert.equal(scrolls.length, 0);
    press(window, "g");
    assert.deepEqual(scrolls.map(([id]) => id), ["page.top"]);
});

test("a key in a text field, in the mail tab or with a menu open passes and drops a half-typed sequence", () => {
    for (const situation of ["typing", "pass"] as const) {
        const { windows, runtime, scrolls, invocations } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        press(window, "g");
        window.situation = situation;
        assert.equal(press(window, "q").cancelled, false, situation);
        window.situation = "page";
        press(window, "g");
        assert.equal(scrolls.length, 0, `${situation}: the g from before no longer counts`);
        assert.deepEqual(invocations(), []);
    }
});

test("a remote page runs only the close chord and passes every other key, J, K and Alt+J among them", () => {
    const { windows, runtime, invocations, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "remote";
    for (const key of ["q", ":", "j", "g", "J", "K"]) assert.equal(press(window, key).cancelled, false, key);
    for (const key of ["d", "j", "k"]) assert.equal(press(window, key, { ctrlKey: true }).cancelled, false, `Ctrl+${key} stays the page's own`);
    for (const key of ["j", "k"]) assert.equal(press(window, key, { altKey: true }).cancelled, false, `Alt+${key} stays the page's own`);
    assert.equal(press(window, "q", { altKey: true }).cancelled, true);
    assert.deepEqual(invocations().map((event) => event.command), ["tab.close"]);
    assert.equal(scrolls.length, 0);
});


const reports = (events: KeysEvent[]) => events.filter((event) => "keys" in event).map((event) => (event as KeysPending).keys.join("") + ((event as KeysPending).root ? "!" : ""));

test("Alt+? asks for the root of the page tree, with no end before it, and the next key reports its end once", () => {
    const { windows, runtime, invocations, events, pending } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "?", { altKey: true, shiftKey: true });
    assert.deepEqual(invocations(), []);
    assert.deepEqual(reports(events), ["!"]);
    assert.deepEqual([pending().at(-1)?.source, pending().at(-1)?.root], ["page", true]);
    press(window, "j");
    press(window, "j");
    assert.deepEqual(reports(events), ["!", ""]);
    assert.equal(pending().at(-1)?.windowId, 7);
});

test("a key that extends the prefix sends no end event, and Escape after a prefix sends one", () => {
    const { windows, runtime, events } = setup();
    runtime.install(tree({ zab: { id: "page.scroll_down" } }));
    const window = windows[0]!;
    press(window, "z");
    press(window, "a");
    assert.deepEqual(reports(events), ["z", "za"]);
    press(window, "b");
    assert.deepEqual(reports(events), ["z", "za", ""]);
    press(window, "z");
    press(window, "Escape");
    assert.deepEqual(reports(events), ["z", "za", "", "z", ""]);
});

test("a tab change drops the armed end, so the next key in the new tab reports none", () => {
    const { windows, runtime, events } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "g");
    window.tab_listeners.forEach((listener) => listener());
    press(window, "j");
    assert.deepEqual(reports(events), ["g"]);
});

test("a half-typed t reports its keys with the page source, and the key after it ends the panel", () => {
    const { windows, runtime, pending } = setup();
    runtime.install(tree());
    press(windows[0]!, "t");
    assert.deepEqual(pending().map((event) => [event.keys, event.source]), [[["t"], "page"]]);
    press(windows[0]!, "n");
    assert.deepEqual(pending().map((event) => event.keys), [["t"], []]);
});

test("a half-typed key in a message tab names the message source", () => {
    const { windows, runtime, pending } = setup();
    runtime.install(tree());
    windows[0]!.situation = "message";
    press(windows[0]!, "t");
    assert.deepEqual(pending().map((event) => event.source), ["message"]);
});

test("plain keys are dropped after a held command until the focus reaches a text field, and a hold ends after 1.5 seconds", () => {
    const { windows, runtime, invocations, advance } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    assert.equal(press(window, "q").cancelled, true, "swallowed");
    assert.deepEqual(invocations().map((event) => event.command), ["cmdline.open"]);
    window.situation = "typing";
    assert.equal(press(window, "q").cancelled, false, "the overlay took the focus");
    window.situation = "page";
    assert.equal(press(window, "j").cancelled, true);
    press(window, ":");
    advance(1600);
    press(window, "q");
    assert.deepEqual(invocations().map((event) => event.command), ["cmdline.open", "cmdline.open", "tab.close"]);
});

test("plain keys are dropped while the focus is in a loading overlay, even after the hold ran out", () => {
    const { windows, runtime, invocations, advance } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    press(window, ":");
    advance(1600);
    window.situation = "remote";
    const loading = { target: { localName: "browser", id: "desertbird-overlay-loading" } };
    assert.equal(press(window, "q", loading).cancelled, true);
    assert.deepEqual(invocations().map((event) => event.command), ["cmdline.open"]);
    assert.equal(press(window, "Escape", loading).cancelled, false);
});

test("a chord is not held", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    press(windows[0]!, ":");
    press(windows[0]!, "q", { altKey: true });
    assert.deepEqual(invocations().map((event) => event.command), ["cmdline.open", "tab.close"]);
});

test("a tab change or a window blur drops a half-typed sequence and a hold", () => {
    const resets: ((window: FakeWindow) => void)[] = [(window) => window.tab_listeners.forEach((listener) => listener()), (window) => window.blur_listeners.forEach((listener) => listener())];
    for (const reset of resets) {
        const { windows, runtime, scrolls, invocations } = setup();
        runtime.install(tree(), ["cmdline.open"]);
        const window = windows[0]!;
        press(window, "g");
        reset(window);
        press(window, "g");
        assert.equal(scrolls.length, 0);
        press(window, ":");
        reset(window);
        press(window, "q");
        assert.deepEqual(invocations().map((event) => event.command), ["cmdline.open", "tab.close"]);
    }
});

test("a g in one window and a g in another do not make gg", () => {
    const { windows, runtime, scrolls } = setup(2);
    runtime.install(tree());
    press(windows[0]!, "g");
    press(windows[1]!, "g");
    assert.equal(scrolls.length, 0);
});

test("a user rebind and a user null apply", () => {
    const { windows, runtime, scrolls, invocations } = setup();
    runtime.install(tree({ z: { id: "page.scroll_down" }, q: null }));
    const window = windows[0]!;
    press(window, "z");
    assert.equal(press(window, "q").cancelled, false);
    assert.deepEqual(scrolls.map(([id]) => id), ["page.scroll_down"]);
    assert.deepEqual(invocations(), []);
});

test("nothing happens before an install, and a second install swaps the tree and adds no listener", () => {
    const { windows, runtime, counts, scrolls } = setup();
    const window = windows[0]!;
    assert.equal(window.key_listeners.size, 0);
    runtime.install(tree());
    runtime.install(tree({ z: { id: "page.scroll_down" } }));
    assert.equal(counts().registers, 1);
    assert.equal(window.key_listeners.size, 1);
    press(window, "z");
    assert.equal(scrolls.length, 1);
});

test("a window that opens later is hooked, and one that closes is released", () => {
    const { windows, runtime, load, unload } = setup(1);
    runtime.install(tree());
    const late = new FakeWindow();
    load(late);
    load(late);
    assert.equal(late.key_listeners.size, 1);
    unload(late);
    assert.equal(late.key_listeners.size, 0);
    assert.equal(late.tab_listeners.size + late.blur_listeners.size, 0);
    assert.equal(windows[0]!.key_listeners.size, 1);
});

test("shutdown removes every listener and the window listener, and the keys pass after it", () => {
    const { windows, runtime, counts, scrolls } = setup(2);
    runtime.install(tree());
    runtime.shutdown();
    for (const window of windows) assert.equal(window.key_listeners.size + window.tab_listeners.size + window.blur_listeners.size, 0);
    assert.deepEqual(counts(), { registers: 1, unregisters: 1 });
    press(windows[0]!, "j");
    assert.equal(scrolls.length, 0);
    runtime.install(tree());
    assert.equal(windows[0]!.key_listeners.size, 1);
});

test("a bare modifier and an unnamed key pass", () => {
    const { windows, runtime, scrolls } = setup();
    runtime.install(tree());
    assert.equal(press(windows[0]!, "Shift").cancelled, false);
    assert.equal(scrolls.length, 0);
});

test("a message tab takes the message tree: reading keys scroll, mail commands run with the message id", () => {
    const { windows, runtime, scrolls, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "message";
    press(window, "j");
    press(window, "r");
    press(window, "d");
    assert.equal(press(window, "d").cancelled, true);
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"]);
    assert.deepEqual(invocations().map((event) => [event.command, event.messageIds]), [["msg.reply", [42]], ["msg.delete", [42]]]);
});

test("in a message tab a plain key with no binding is cancelled, so Thunderbird's own single keys do not fire, and a chord passes", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "message";
    assert.equal(press(window, "X").cancelled, true);
    assert.equal(press(window, "c", { ctrlKey: true }).cancelled, false);
    assert.equal(invocations().length, 0);
});

test("in a message tab the find key opens the find line, and f sends hint.window with the tab's message and holds the plain keys", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree(), ["hint.window"]);
    const window = windows[0]!;
    window.situation = "message";
    assert.equal(press(window, "/").cancelled, true);
    press(window, ";");
    press(window, "y");
    assert.equal(press(window, "a").cancelled, true, "the hold swallows a key typed before the labels take the keys");
    assert.deepEqual(invocations().map((event) => [event.command, event.args, event.messageIds]), [["cmdline.open", { text: "find " }, [42]], ["hint.window", { action: "yank" }, [42]]]);
});

test("the page tree and the message tree keep separate half-typed sequences", () => {
    const { windows, runtime, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "g");
    window.situation = "message";
    press(window, "g");
    window.situation = "page";
    press(window, "g");
    assert.equal(scrolls.length, 0, "no gg out of three g in two tabs");
    press(window, "g");
    assert.deepEqual(scrolls.map(([id]) => id), ["page.top"]);
});

test("a message window header takes the message mode tree: j scrolls, n and N find, m s flags, q closes, f labels through the background, z i zooms, : and / open the command line, and the tab and pane keys do nothing", () => {
    const { windows, runtime, scrolls, invocations, pending } = setup();
    runtime.install(tree(), ["hint.window"]);
    const window = windows[0]!;
    window.situation = "message";
    window.message_window = true;
    press(window, "j");
    for (const key of ["m", "s", "q"]) press(window, key);
    // Each step waits for its message. The fake shows the next one and goes back to the id the checks below read.
    for (const key of ["J", "K", ":", "/", "H", "n", "N"]) (assert.equal(press(window, key).cancelled, true, `${key} is swallowed`), window.show_message(43), (window.message_id = 42));
    for (const key of ["t", "0", "g", "f", "z", "a", "z", "i"]) press(window, key);
    press(window, "f");
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down", "message.find_next", "message.find_prev"]);
    assert.deepEqual(invocations().map((event) => [event.command, event.messageIds]), [["msg.flag", [42]], ["tab.close", [42]], ["step.message", [42]], ["step.message", [42]], ["cmdline.open", [42]], ["cmdline.open", [42]], ["zoom.by", [42]], ["hint.window", [42]]]);
    assert.ok(pending().filter((event) => event.keys.length > 0).every((event) => event.source === "window"));
});

test("Escape in a message window is cancelled while a sequence is pending, and passes when nothing is", () => {
    const { windows, runtime, events } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "message";
    window.message_window = true;
    assert.deepEqual(press(window, "Escape"), { cancelled: false, stopped: false });
    press(window, "g");
    assert.deepEqual(press(window, "Escape"), { cancelled: true, stopped: true });
    assert.equal(reports(events).at(-1), "");
    assert.deepEqual(press(window, "Escape"), { cancelled: false, stopped: false });
});

test("a message tab keeps the message tree in a main window while a message window runs message mode", () => {
    const { windows, runtime, invocations } = setup(2);
    runtime.install(tree());
    const [tab_window, message_window] = windows as [FakeWindow, FakeWindow];
    tab_window.situation = message_window.situation = "message";
    message_window.message_window = true;
    press(message_window, "J");
    press(tab_window, "J");
    assert.deepEqual(invocations().map((event) => [event.command, event.windowId]), [["step.message", 8], ["tab.next", 7]]);
});

test("a g in one message window and a g in another do not make gg, and a hold from one window does not swallow keys after a window change", () => {
    const { windows, runtime, scrolls, invocations, advance } = setup(2);
    runtime.install(tree(), ["hint.window"]);
    const [first, second] = windows as [FakeWindow, FakeWindow];
    for (const window of windows) (window.situation = "message"), (window.message_window = true);
    press(first, "g");
    press(second, "g");
    assert.equal(scrolls.length, 0);
    press(second, "g");
    assert.deepEqual(scrolls.map(([id]) => id), ["message.top"]);
    press(first, "f");
    for (const listener of first.blur_listeners) listener();
    press(second, "j");
    assert.deepEqual(scrolls.map(([id]) => id), ["message.top", "message.scroll_down"], "the blur of the window that asked ends its hold");
    advance(2000);
    assert.deepEqual(invocations().map((event) => event.command), ["hint.window"]);
});

test("a half-typed g in a message window header ends when the body takes a key, so g, a key in the body, then g is not gg", () => {
    const { windows, runtime, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.message_window = true;
    window.situation = "message";
    press(window, "g");
    window.situation = "typing";
    press(window, "x");
    window.situation = "message";
    press(window, "g");
    assert.equal(scrolls.length, 0);
});

test("a half-typed d in a message window ends when a text field takes a key, so d, Escape in a field, then d deletes nothing", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.message_window = true;
    window.situation = "message";
    press(window, "d");
    window.situation = "field";
    press(window, "Escape");
    window.situation = "message";
    press(window, "d");
    assert.deepEqual(invocations().map((event) => event.command), []);
});

const modes = (events: KeysEvent[]) => events.filter((event) => event.command === "mode").map((event) => (event as { mode: string }).mode);

test("Escape in a text field is left to Thunderbird first and blurs in the bubble phase, once", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "field";
    const result = press(window, "Escape");
    assert.deepEqual(result, { cancelled: false, stopped: false });
    assert.equal(window.blurs, 1);
    assert.deepEqual(invocations(), []);
});

test("Escape that Thunderbird used (quick filter clear, inline edit cancel) does not blur", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "field";
    window.thunderbird_uses = (event) => event.key === "Escape";
    press(window, "Escape");
    assert.equal(window.blurs, 0);
    window.thunderbird_uses = null;
    press(window, "Escape");
    assert.equal(window.blurs, 1, "the next Escape is not held back");
});

test("Ctrl+[ leaves a field as Escape does", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "field";
    press(window, "[", { ctrlKey: true });
    assert.equal(window.blurs, 1);
    window.thunderbird_uses = () => true;
    press(window, "[", { ctrlKey: true });
    assert.equal(window.blurs, 1);
});

test("Escape outside a field and outside insert mode passes untouched and blurs nothing", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    assert.deepEqual(press(window, "Escape"), { cancelled: false, stopped: false });
    assert.equal(window.blurs, 0);
    assert.deepEqual(invocations(), []);
});

test("Alt+j and Alt+k in a field switch tab once each and stop the key, so no second handler runs", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "field";
    assert.deepEqual(press(window, "j", { altKey: true }), { cancelled: true, stopped: true });
    assert.deepEqual(press(window, "k", { altKey: true }), { cancelled: true, stopped: true });
    assert.deepEqual(invocations().map((event) => [event.command, event.windowId, event.messageIds]), [["tab.next", 7, []], ["tab.prev", 7, []]]);
    assert.equal(window.blurs, 0);
});

test("a plain key and any other chord typed in a field pass, and they end a half-typed sequence", () => {
    const { windows, runtime, invocations, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "field";
    for (const options of [{}, { ctrlKey: true }, { altKey: true }] as const) assert.equal(press(window, "q", options).cancelled, false);
    for (const key of ["j", "g", "i"]) assert.equal(press(window, key).cancelled, false, key);
    assert.deepEqual([invocations(), scrolls], [[], []]);
    window.situation = "page";
    press(window, "g");
    window.situation = "field";
    press(window, "x");
    window.situation = "page";
    press(window, "g");
    assert.deepEqual(scrolls, [], "g, a field key, then g is not gg");
});

test("the typing keys never run for the overlay's browser or a live message body, which are typing and no field", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "typing";
    assert.equal(press(window, "j", { altKey: true }).cancelled, false);
    press(window, "Escape");
    assert.equal(window.blurs, 0);
    assert.deepEqual(invocations(), []);
});

test("an open menu comes first: Escape and Alt+j in a field of a popup are the popup's", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "pass";
    press(window, "Escape");
    press(window, "j", { altKey: true });
    assert.equal(window.blurs, 0);
    assert.deepEqual(invocations(), []);
});

test("i starts insert mode: the label hears it, plain keys pass to the page, and Escape ends it and blurs", () => {
    const { windows, runtime, events, invocations, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    assert.equal(press(window, "i").cancelled, true);
    assert.deepEqual(modes(events), ["insert"]);
    for (const key of ["q", "j", "g", "i"]) assert.equal(press(window, key).cancelled, false, key);
    assert.deepEqual([invocations(), scrolls], [[], []]);
    assert.equal(press(window, "j", { altKey: true }).cancelled, true, "Alt+j still switches tab");
    assert.equal(invocations().length, 1);
    press(window, "Escape");
    assert.deepEqual(modes(events), ["insert", "normal"]);
    assert.equal(window.blurs, 0, "no text field had the focus, so the focused element (a remote browser, say) keeps it");
    press(window, "j");
    assert.deepEqual(scrolls, [["page.scroll_down", undefined]]);
});

test("Escape that leaves insert mode is cancelled in a message window only", () => {
    const { windows, runtime } = setup(2);
    runtime.install(tree());
    const [in_window, in_tab] = [windows[0]!, windows[1]!];
    in_window.message_window = true;
    for (const window of windows) window.situation = "message";
    press(in_window, "i");
    assert.equal(press(in_window, "Escape").cancelled, true, "window, insert");
    assert.equal(press(in_window, "Escape").cancelled, false, "window, normal mode still closes it");
    press(in_tab, "i");
    assert.equal(press(in_tab, "Escape").cancelled, false, "tab, insert");
});

test("Escape in a text field of a message window outside insert mode is not cancelled", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.message_window = true;
    window.situation = "field";
    assert.equal(press(window, "Escape").cancelled, false);
    assert.equal(window.blurs, 1);
});

test("Escape in insert mode blurs only when the key was typed in a text field", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "i");
    window.situation = "field";
    press(window, "Escape");
    assert.equal(window.blurs, 1);
    press(window, "i");
    window.situation = "remote";
    press(window, "Escape");
    assert.equal(window.blurs, 1);
});

test("a key typed in a field ends a half-typed sequence of the message tree too, so g, the find bar, then g is not gg", () => {
    const { windows, runtime, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "message";
    press(window, "g");
    window.situation = "field";
    press(window, "x");
    window.situation = "message";
    press(window, "g");
    assert.deepEqual(scrolls, []);
    press(window, "g");
    assert.equal(scrolls.length, 1, "a fresh g g still runs");
});

test("Escape that Thunderbird used keeps insert mode on", () => {
    const { windows, runtime, events } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "i");
    window.thunderbird_uses = () => true;
    press(window, "Escape");
    assert.deepEqual(modes(events), ["insert"]);
    assert.equal(press(window, "q").cancelled, false);
});

test("insert mode ends on a tab change and on a window blur, and says so", () => {
    const { windows, runtime, events, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "i");
    window.tab_listeners.forEach((listener) => listener());
    assert.deepEqual(modes(events), ["insert", "normal"]);
    press(window, "j");
    assert.equal(scrolls.length, 1);
    press(window, "i");
    window.blur_listeners.forEach((listener) => listener());
    assert.deepEqual(modes(events), ["insert", "normal", "insert", "normal"]);
    window.tab_listeners.forEach((listener) => listener());
    assert.equal(modes(events).length, 4, "no second report when insert is already off");
});

test("insert mode is per window: it neither reaches the other window nor ends with its Escape", () => {
    const { windows, runtime, events, scrolls } = setup(2);
    runtime.install(tree());
    const [first, second] = [windows[0]!, windows[1]!];
    press(first, "i");
    assert.equal(press(second, "j").cancelled, true, "the second window still scrolls");
    assert.equal(scrolls.length, 1);
    press(second, "Escape");
    assert.deepEqual(modes(events), ["insert"]);
    assert.equal(press(first, "q").cancelled, false, "the first window is still in insert mode");
    second.tab_listeners.forEach((listener) => listener());
    assert.equal(press(first, "q").cancelled, false);
    press(first, "Escape");
    assert.deepEqual(events.filter((event) => event.command === "mode").map((event) => [(event as { mode: string }).mode, event.windowId]), [["insert", 7], ["normal", 7]]);
});

test("a window that closes and a shutdown drop insert mode, so a window that opens later starts clean", () => {
    const { windows, runtime, events, unload, load } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "i");
    unload(window);
    assert.deepEqual(modes(events), ["insert", "normal"]);
    load(window);
    assert.equal(press(window, "j").cancelled, true);
    press(window, "i");
    runtime.shutdown();
    runtime.install(tree());
    assert.equal(press(window, "j").cancelled, true, "a fresh runtime has no insert flag");
});

test("i in a remote page, a message tab or a menu is not insert mode", () => {
    const { windows, runtime, events } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "remote";
    assert.equal(press(window, "i").cancelled, false);
    window.situation = "pass";
    press(window, "i");
    window.situation = "typing";
    press(window, "i");
    assert.deepEqual(modes(events), []);
});

test("Escape, Ctrl+[ and the Alt keys follow a user binding of the layer", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree({ "<A-l>": { id: "tab.next" }, "<Escape>": null }));
    const window = windows[0]!;
    window.situation = "field";
    press(window, "l", { altKey: true });
    press(window, "Escape");
    assert.equal(invocations().length, 1);
    assert.equal(window.blurs, 0, "Escape was unbound");
    press(window, "[", { ctrlKey: true });
    assert.equal(window.blurs, 1);
});

/** A key as the page actor's parent hands it on: the child already cancelled it, so the event cancels nothing. */
function child_key(key: string, options: Partial<ChildKey> = {}): ChildKey {
    return { key, code: "", ctrlKey: false, altKey: false, metaKey: false, shiftKey: key.length === 1 && key !== key.toLowerCase(), field: false, message: false, target: null, preventDefault() {}, stopPropagation() {}, ...options };
}

test("a key of the page actor's child runs as the front tab's own: j scrolls, q closes, gg spans two keys", () => {
    const { windows, runtime, scrolls, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "remote";
    runtime.on_child_key(window, child_key("j"));
    runtime.on_child_key(window, child_key("g"));
    runtime.on_child_key(window, child_key("g"));
    runtime.on_child_key(window, child_key("q"));
    assert.deepEqual(scrolls.map(([id]) => id), ["page.scroll_down", "page.top"]);
    assert.deepEqual(invocations().map((event) => event.command), ["tab.close"]);
});

test("the chrome leaves a page whose child takes the keys alone: no cancel and no reset between the child's keys", () => {
    const { windows, runtime, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "remote";
    window.child_takes = true;
    // The chrome sees each key before the child's message arrives.
    assert.equal(press(window, "g").cancelled, false);
    runtime.on_child_key(window, child_key("g"));
    assert.equal(press(window, "g").cancelled, false);
    runtime.on_child_key(window, child_key("g"));
    assert.equal(press(window, "w", { ctrlKey: true }).cancelled, false, "a chord the keymap binds is the child's too");
    assert.deepEqual(scrolls.map(([id]) => id), ["page.top"]);
});

test("a remote page whose child does not take the keys (a frame, a page the actor does not match) keeps the close-only rule", () => {
    const { windows, runtime, scrolls, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "remote";
    assert.equal(press(window, "j").cancelled, false);
    assert.equal(press(window, "d", { ctrlKey: true }).cancelled, false);
    press(window, "q", { altKey: true });
    assert.deepEqual(scrolls, []);
    assert.deepEqual(invocations().map((event) => event.command), ["tab.close"]);
});

test("in a field of the page, only the typing keys run from the child", () => {
    const { windows, runtime, scrolls, invocations } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    runtime.on_child_key(window, child_key("j", { field: true }));
    runtime.on_child_key(window, child_key("j", { field: true, altKey: true }));
    assert.deepEqual(scrolls, []);
    assert.deepEqual(invocations().map((event) => event.command), ["tab.next"]);
});

test("Escape from the child blurs the page's field only when the page did not use it", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    runtime.on_child_key(window, child_key("Escape", { field: true, defaultPrevented: true }));
    assert.equal(window.blurs, 0);
    runtime.on_child_key(window, child_key("Escape", { field: true }));
    assert.equal(window.blurs, 1);
    runtime.on_child_key(window, child_key("Escape"));
    assert.equal(window.blurs, 1, "outside a field and outside insert mode Escape blurs nothing");
});

test("i from the child starts insert mode and pushes it to the children, and Escape ends it and pushes again", () => {
    const { windows, runtime, events, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    runtime.on_child_key(window, child_key("i"));
    assert.deepEqual(window.pushed_insert, [true]);
    // A stale child that still sends j finds insert mode on: the key runs no scroll.
    runtime.on_child_key(window, child_key("j"));
    assert.deepEqual(scrolls, []);
    runtime.on_child_key(window, child_key("Escape"));
    assert.deepEqual(window.pushed_insert, [true, false]);
    assert.deepEqual(modes(events), ["insert", "normal"]);
    assert.equal(window.blurs, 0, "no field had the focus");
});

test("a new page in the front tab ends insert mode, and a tab change pushes the end to the children", () => {
    const { windows, runtime, events } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    runtime.on_child_key(window, child_key("i"));
    runtime.on_child_key(window, null);
    assert.deepEqual(modes(events), ["insert", "normal"]);
    runtime.on_child_key(window, null);
    assert.deepEqual(modes(events), ["insert", "normal"], "no second report when insert mode is already off");
    runtime.on_child_key(window, child_key("i"));
    for (const listener of window.tab_listeners) listener();
    assert.deepEqual(window.pushed_insert, [true, false, false, true, false]);
});

test("a tab change or a window blur in normal mode still pushes to the children, so their half-typed walk starts over with the parent's", () => {
    const { windows, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    runtime.on_child_key(window, child_key("t"));
    for (const listener of window.tab_listeners) listener();
    for (const listener of window.blur_listeners) listener();
    assert.deepEqual(window.pushed_insert, [false, false]);
});

test("a key of the child is dropped while the chrome passes every key (hint labels, an open menu)", () => {
    const { windows, runtime, scrolls } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "pass";
    runtime.on_child_key(window, child_key("j"));
    assert.deepEqual(scrolls, []);
});

test("a key of the child for a window the runtime never hooked, or after shutdown, does nothing and throws nothing", () => {
    const { runtime, scrolls } = setup();
    const stranger = new FakeWindow();
    runtime.on_child_key(stranger, child_key("j"));
    runtime.install(tree());
    runtime.shutdown();
    runtime.on_child_key(stranger, child_key("j"));
    runtime.on_child_key(stranger, child_key("Escape"));
    assert.deepEqual(scrolls, []);
});

test("g then an unbound x from the child ends the sequence and its key list, so a later g does not run g g", () => {
    const { windows, runtime, scrolls, pending } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    runtime.on_child_key(window, child_key("g"));
    runtime.on_child_key(window, child_key("x"));
    runtime.on_child_key(window, child_key("g"));
    assert.deepEqual(scrolls, []);
    assert.deepEqual(pending().map((event) => ("keys" in event ? event.keys.join("") : "")), ["g", "", "g"]);
});

test("a new page in the front tab ends a half-typed sequence and its key list, as a tab change does", () => {
    const { windows, runtime, scrolls, pending } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    runtime.on_child_key(window, child_key("g"));
    runtime.on_child_key(window, null);
    runtime.on_child_key(window, child_key("g"));
    assert.deepEqual(scrolls, []);
    assert.deepEqual(pending().map((event) => ("keys" in event ? event.keys.join("") : "")), ["g", "", "g"]);
});

test("a hint key in a message tab holds the plain keys until its labels are done, then a second one runs", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree(), ["hint.window"]);
    const window = windows[0]!;
    window.situation = "message";
    press(window, ";");
    press(window, "y");
    assert.equal(press(window, ";").cancelled, true, "the hold swallows a key typed before the labels end");
    window.hints_done++;
    press(window, ";");
    press(window, "y");
    assert.deepEqual(invocations().map((event) => event.command), ["hint.window", "hint.window"]);
});

test("a labels-done mark bumped during a command line hold does not end it", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree(), ["cmdline.open"]);
    const window = windows[0]!;
    window.situation = "page";
    press(window, ":");
    window.hints_done++;
    assert.equal(press(window, "j").cancelled, true, "the hold still swallows the key");
    assert.deepEqual(invocations().map((event) => event.command), ["cmdline.open"]);
});

test("i in the header of a message tab and of a message window starts insert mode, and Escape ends it", () => {
    for (const in_window of [false, true]) {
        const { windows, runtime, events, invocations, scrolls } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        window.situation = "message";
        window.message_window = in_window;
        assert.equal(press(window, "i").cancelled, true);
        assert.deepEqual(modes(events), ["insert"], String(in_window));
        for (const key of ["j", "d", "a", "g", "q"]) assert.equal(press(window, key).cancelled, false, key);
        assert.deepEqual([invocations(), scrolls], [[], []], "no binding runs while the flag is set");
        press(window, "Escape");
        assert.deepEqual(modes(events), ["insert", "normal"]);
        assert.equal(press(window, "j").cancelled, true, "j scrolls again");
    }
});

test("an Escape that Thunderbird used keeps insert mode in a message tab, and the next one leaves it", () => {
    const { windows, runtime, events } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "message";
    press(window, "i");
    window.thunderbird_uses = () => true;
    press(window, "Escape");
    assert.deepEqual(modes(events), ["insert"]);
    window.thunderbird_uses = null;
    press(window, "Escape");
    assert.deepEqual(modes(events), ["insert", "normal"]);
});

test("a key that arrives in the message body while the header was in insert mode ends the mode", () => {
    const { windows, runtime, events } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "message";
    press(window, "i");
    window.situation = "typing";
    press(window, "j");
    assert.deepEqual(modes(events), ["insert", "normal"]);
    window.situation = "message";
    assert.equal(press(window, "j").cancelled, true, "the header scrolls again: the mode is gone, not just hidden");
});

// f, the labels, c (no label), then c again: the pick holds the keys, but this bundle listens on the window root ahead of it, so it must drop them too.
test("after a hint typo the header keys drop the plain keys that start no pick, run the keys of a new pick and the chords, and run keys again once the hold ends", () => {
    for (const in_window of [false, true]) {
        const { windows, runtime, invocations, scrolls, advance } = setup();
        runtime.install(tree(), ["hint.window"]);
        const window = windows[0]!;
        window.situation = "message";
        window.message_window = in_window;
        const commands = () => invocations().map((event) => event.command);
        press(window, "f");
        // The pick labels, then a typo ends its labels and starts its hold.
        window.hints_done++;
        window.hint_hold_ends_at = 1500;
        advance(200);
        for (const key of ["c", " ", "2", "j", "\"", "a"]) assert.equal(press(window, key).cancelled, true, `${key}, in_window ${in_window}`);
        assert.deepEqual(commands(), ["hint.window"], "no c, no scroll, no count");
        assert.equal(scrolls.length, 0);
        press(window, ";");
        press(window, "f");
        assert.deepEqual(commands(), ["hint.window", "hint.window"], "; f labels again");
        // The new pick labels and has its own typo.
        window.hints_done++;
        window.hint_hold_ends_at = 1700;
        press(window, "f");
        assert.deepEqual(commands(), ["hint.window", "hint.window", "hint.window"], "f labels again");
        window.hints_done++;
        window.hint_hold_ends_at = 1900;
        press(window, "d", { ctrlKey: true });
        assert.deepEqual(scrolls.map(([id]) => id), ["message.half_page_down"], "a chord is no plain key and runs");
        press(window, ";");
        assert.equal(press(window, "j").cancelled, true, "; j starts no pick");
        assert.equal(scrolls.length, 1, "and j after it does not scroll");
        press(window, "c");
        assert.equal(commands().length, 3, "the matcher started over at j, so this c is dropped too");
        advance(1700);
        press(window, "c");
        assert.deepEqual(commands().at(-1), "msg.new", "the hold is over");
        runtime.shutdown();
    }
});

// The compiled trees flag the hold groups (`HOLD_GROUPS`): `z` and `;` in a page tab, `]` in a message window.
const held_reports = (events: KeysEvent[]) => events.filter((event): event is KeysPending => "keys" in event).map((event) => `${event.keys.join("")}${event.held ? " held" : ""}`);

test("Space in a hold group of a page tab keeps it open: each leaf runs, every report says held, and a distinct Space ends it and is spent", () => {
    const { windows, events, invocations, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    press(window, "z");
    assert.equal(press(window, " ").cancelled, true);
    assert.equal(press(window, " ", { repeat: true }).cancelled, true);
    press(window, "i");
    press(window, "i");
    assert.deepEqual(invocations().map((event) => event.command), ["zoom.by", "zoom.by"]);
    assert.equal(press(window, " ").cancelled, true, "the Space that ends the hold reaches no page");
    assert.equal(press(window, " ", { repeat: true }).cancelled, true);
    assert.deepEqual(held_reports(events), ["z", "z held", "z held", "z held", "z held", ""]);
    press(window, "i");
    assert.equal(invocations().length, 2);
});

test("Backspace in a held group leaves the hold and keeps the group, and a group with no hold flag takes no Space", () => {
    const { windows, events, invocations, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    for (const key of ["z", " ", "i"]) press(window, key);
    assert.equal(press(window, "Backspace").cancelled, true);
    press(window, "i");
    assert.equal(invocations().length, 2);
    assert.deepEqual(held_reports(events).slice(-3), ["z held", "z", ""], "after Backspace the group is not held, so its leaf ends it");
    events.length = 0;
    press(window, "g");
    assert.equal(press(window, " ").cancelled, false, "g is no hold group, and the page binds no Space, so the page gets it");
    assert.deepEqual(held_reports(events), ["g", ""]);
});

test("a message window header holds `]`: the header runtime outlives the load, so ] Space u u steps twice", () => {
    const { windows, invocations, events, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "message";
    window.message_window = true;
    for (const key of ["]", " ", "u"]) press(window, key);
    window.show_message();
    press(window, "u");
    assert.deepEqual(held_reports(events), ["]", "] held", "] held", "] held"]);
    assert.deepEqual(invocations().filter((event) => event.command === "step.message").length, 2);
});

test("a tab switch and a window blur end a hold in a page tab", () => {
    for (const leave of [(window: FakeWindow) => [...window.tab_listeners].forEach((listener) => listener()), (window: FakeWindow) => [...window.blur_listeners].forEach((listener) => listener())]) {
        const { windows, invocations, runtime } = setup();
        runtime.install(tree());
        const window = windows[0]!;
        press(window, "z");
        press(window, " ");
        leave(window);
        press(window, "i");
        assert.deepEqual(invocations(), []);
    }
});

test("a held leaf that opens the command line ends the hold, and a held hint pick keeps it until the labels end", () => {
    const { windows, events, invocations, advance, runtime } = setup();
    runtime.install(tree(), ["cmdline.open", "hint.window"]);
    const window = windows[0]!;
    for (const key of [";", " ", ";"]) press(window, key);
    assert.deepEqual(held_reports(events), [";", "; held", "; held", ""]);
    advance(2000);
    press(window, "c");
    assert.ok(!invocations().some((event) => event.command === "hint.window"), "c after the command line runs its root binding, no hint");
    events.length = 0;
    for (const key of [";", " ", "C"]) press(window, key);
    assert.equal(press(window, "C").cancelled, true, "the labels own the keys");
    window.hints_done++;
    press(window, "C");
    assert.deepEqual(invocations().map((event) => event.command), ["hint.window", "hint.window"]);
    assert.deepEqual(held_reports(events), [";", "; held", "; held", "; held"]);
});

test("a key of the page actor's child opens no hold, since the child knows none", () => {
    const { windows, events, invocations, runtime } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "remote";
    runtime.on_child_key(window, child_key("z"));
    runtime.on_child_key(window, child_key(" "));
    runtime.on_child_key(window, child_key("i"));
    assert.ok(!held_reports(events).some((report) => report.endsWith("held")));
    assert.deepEqual(held_reports(events), ["z", ""]);
    assert.ok(!invocations().some((event) => event.command === "zoom.by"));
});

// The wait after a step: the keys typed while the next message loads run once it shows.
function message_setup(in_window = true) {
    const context = setup();
    context.runtime.install(tree());
    const window = context.windows[0]!;
    window.situation = "message";
    window.message_window = in_window;
    const commands = () => context.invocations().map((event) => `${event.command} ${event.messageIds.join(",")}`);
    return { ...context, window, commands };
}

test("d d typed right after J in a message window waits for the next message and deletes it, never the one before", () => {
    const { window, commands } = message_setup();
    press(window, "J");
    for (const key of ["d", "d"]) assert.deepEqual(press(window, key), { cancelled: true, stopped: true }, key);
    assert.deepEqual(commands(), ["step.message 42"], "nothing runs while the next message loads");
    window.show_message(43);
    assert.deepEqual(commands(), ["step.message 42", "msg.delete 43"]);
});

test("keys typed right after d d or a wait for the message Thunderbird shows next", () => {
    for (const [keys, command] of [[["d", "d"], "msg.delete"], [["a"], "msg.archive"]] as const) {
        for (const in_window of [true, false]) {
            const { window, commands } = message_setup(in_window);
            for (const key of [...keys, "m", "s"]) press(window, key);
            assert.deepEqual(commands(), [`${command} 42`], `${command} in a message ${in_window ? "window" : "tab"}`);
            window.show_message(43);
            assert.deepEqual(commands(), [`${command} 42`, "msg.flag 43"]);
        }
    }
});

test("keys typed right after a bound move wait for the message Thunderbird shows next", () => {
    const context = setup();
    context.runtime.install(tree({ X: { id: "msg.move", args: { folder: "Archive" } } }));
    const window = context.windows[0]!;
    (window.situation = "message"), (window.message_window = true);
    for (const key of ["X", "m", "s"]) press(window, key);
    window.show_message(43);
    assert.deepEqual(context.invocations().map((event) => `${event.command} ${event.messageIds.join(",")}`), ["msg.move 42", "msg.flag 43"]);
});

test("d d typed right after a bound snooze waits for the next message and deletes it", () => {
    const context = setup();
    context.runtime.install(tree({ X: { id: "msg.snooze", args: { until: "tomorrow" } } }));
    const window = context.windows[0]!;
    (window.situation = "message"), (window.message_window = true);
    for (const key of ["X", "d", "d"]) press(window, key);
    assert.deepEqual(context.invocations().map((event) => `${event.command} ${event.messageIds.join(",")}`), ["msg.snooze 42"]);
    window.show_message(43);
    assert.deepEqual(context.invocations().map((event) => `${event.command} ${event.messageIds.join(",")}`), ["msg.snooze 42", "msg.delete 43"]);
});

test("m s typed right after ] u stars the message the step loads", () => {
    const { window, commands } = message_setup();
    for (const key of ["]", "u", "m", "s"]) press(window, key);
    window.show_message(43);
    assert.deepEqual(commands(), ["step.message 42", "msg.flag 43"]);
});

test("keys typed in the body before the load still run once their document is gone: the wait keeps no event", () => {
    const { window, commands } = message_setup(false);
    // The reading pane has no step key: a delete loads the next message.
    for (const key of ["d", "d"]) press(window, key);
    window.situation = "pane";
    // Gecko cuts the wrappers of a destroyed window's objects, so any read of an event of the old body throws after the load.
    const revokes: (() => void)[] = [];
    for (const key of ["m", "s"]) {
        const { proxy, revoke } = Proxy.revocable<KeydownEvent>({ key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: { localName: "body" }, preventDefault() {}, stopPropagation() {} }, {});
        for (const listener of [...window.key_listeners]) listener(proxy);
        revokes.push(revoke);
    }
    for (const revoke of revokes) revoke();
    window.show_message(43);
    assert.deepEqual(commands(), ["msg.delete 42", "msg.flag 43"]);
});

test("a key in the reading pane while the next message loads waits too, whatever the focus held at the step", () => {
    const { window, commands } = message_setup(false);
    // The reading pane has no step key: a delete loads the next message.
    for (const key of ["d", "d"]) press(window, key);
    window.situation = "pane";
    assert.deepEqual(press(window, "u"), { cancelled: true, stopped: true });
    window.show_message(43);
    assert.deepEqual(commands(), ["msg.delete 42", "msg.undo 43"]);
});

test("a second load of the message the step loaded keeps the half sequence a replay left, so J d, two loads, d deletes it", () => {
    const { window, commands } = message_setup();
    for (const key of ["J", "d"]) press(window, key);
    window.show_message(43);
    window.show_message(43);
    press(window, "d");
    assert.deepEqual(commands(), ["step.message 42", "msg.delete 43"]);
});

test("a tab change drops the shown message, so a load of the old id in the new tab ends a half sequence", () => {
    const { window, commands } = message_setup();
    window.show_message(43);
    window.tab_listeners.forEach((listener) => listener());
    press(window, "d");
    window.show_message(43);
    press(window, "d");
    assert.deepEqual(commands(), []);
});

test("a load of the message shown at the step ends no wait: the keys wait for the message the step loads", () => {
    const { window, commands } = message_setup();
    for (const key of ["J", "d", "d"]) press(window, key);
    window.show_message(42);
    assert.deepEqual(commands(), ["step.message 42"]);
    window.show_message(43);
    assert.deepEqual(commands(), ["step.message 42", "msg.delete 43"]);
});

test("with no new message within 1 s the waiting keys drop and the sequence starts over", () => {
    const { window, commands, advance, pending } = message_setup();
    for (const key of ["J", "d"]) press(window, key);
    advance(999);
    assert.deepEqual(commands(), ["step.message 42"]);
    advance(1);
    press(window, "d");
    assert.deepEqual(commands(), ["step.message 42"], "the d of the wait is gone, so one d deletes nothing");
    assert.deepEqual(pending().at(-1)?.keys, ["d"]);
    window.show_message(43);
    assert.deepEqual(commands(), ["step.message 42"], "a late load runs nothing that waited");
});

test("a held step that loads nothing within 1 s keeps the hold, so the next u steps again and undoes nothing", () => {
    const { window, commands, advance, events } = message_setup();
    for (const key of ["]", " ", "u"]) press(window, key);
    advance(1500);
    press(window, "u");
    assert.deepEqual(commands(), ["step.message 42", "step.message 42"]);
    assert.equal(held_reports(events).at(-1), "] held");
});

test("the wait takes 16 keys and drops the 17th, still cancelled", () => {
    const { window, scrolls } = message_setup();
    press(window, "J");
    for (let index = 0; index < 17; index++) assert.deepEqual(press(window, "j"), { cancelled: true, stopped: true });
    window.show_message(43);
    assert.equal(scrolls.length, 16);
});

test("an Escape typed while the next message loads is cancelled, so a message window stays open", () => {
    const { window } = message_setup();
    press(window, "J");
    assert.deepEqual(press(window, "Escape"), { cancelled: true, stopped: true });
});

test("i then Escape typed while the next message loads leave insert mode off once it shows", () => {
    const { window, events } = message_setup();
    for (const key of ["J", "i", "Escape"]) press(window, key);
    window.show_message(43);
    assert.deepEqual(modes(events), ["insert", "normal"]);
});

test("the named keys outside a sequence and the chords run at once while the next message loads", () => {
    const { window, scrolls } = message_setup();
    press(window, "J");
    assert.deepEqual(press(window, "Delete"), { cancelled: false, stopped: false });
    assert.equal(press(window, "c", { ctrlKey: true }).cancelled, false, "an unbound chord reaches Thunderbird");
    assert.equal(press(window, "d", { ctrlKey: true }).cancelled, true);
    assert.deepEqual(scrolls.map(([id]) => id), ["message.half_page_down"]);
});

test("a key typed in a text field while the next message loads is text and never waits", () => {
    const { window, commands } = message_setup();
    press(window, "J");
    window.situation = "field";
    assert.deepEqual(press(window, "d"), { cancelled: false, stopped: false });
    window.show_message(43);
    assert.deepEqual(commands(), ["step.message 42"]);
});

test("a tab change and a window blur drop the waiting keys", () => {
    for (const end of ["tab", "blur"] as const) {
        const { window, commands } = message_setup();
        for (const key of ["J", "d", "d"]) press(window, key);
        for (const listener of end === "tab" ? window.tab_listeners : window.blur_listeners) listener();
        window.show_message(43);
        assert.deepEqual(commands(), ["step.message 42"], end);
    }
});

test("a held [ survives each load: [ Space u u u steps three times, each u after the message before it shows", () => {
    const { window, commands, events } = message_setup();
    for (const key of ["[", " ", "u", "u", "u"]) press(window, key);
    assert.deepEqual(commands(), ["step.message 42"]);
    window.show_message(43);
    assert.deepEqual(commands(), ["step.message 42", "step.message 43"]);
    window.show_message(44);
    window.show_message(45);
    assert.deepEqual(commands(), ["step.message 42", "step.message 43", "step.message 44"]);
    assert.equal(held_reports(events).at(-1), "[ held", "the group stays open");
    press(window, "Escape");
    press(window, "u");
    assert.equal(commands().at(-1), "msg.undo 45", "Escape ends the hold, so u undoes");
});

test("a message that shows with no key ends a half-typed sequence, so d, a new message, then d deletes nothing", () => {
    const { window, commands, pending } = message_setup(false);
    press(window, "d");
    window.show_message(43);
    assert.deepEqual(pending().at(-1), { command: "pending", keys: [], windowId: 7 }, "the panel of the d closes");
    press(window, "d");
    assert.deepEqual(commands(), []);
});

test("a held group stays open when a message shows with no key", () => {
    const { window, commands, events } = message_setup();
    for (const key of ["]", " "]) press(window, key);
    window.show_message(43);
    press(window, "u");
    assert.deepEqual(commands(), ["step.message 43"]);
    assert.equal(held_reports(events).at(-1), "] held");
});

test("a message that shows in another window keeps this window's sequence", () => {
    const context = setup(2);
    context.runtime.install(tree());
    const [first, second] = context.windows as [FakeWindow, FakeWindow];
    for (const window of [first, second]) (window.situation = "message", (window.message_window = true));
    press(first, "d");
    second.show_message(50);
    press(first, "d");
    assert.deepEqual(context.invocations().map((event) => event.command), ["msg.delete"]);
});

test("in the mail tab's reading pane this runtime takes the message keys, the find keys and a plain key no sequence takes, as in a message tab", () => {
    const { window, scrolls, commands, pending } = message_setup(false);
    window.situation = "pane";
    for (const key of ["n", "N", "/", "X", "j"]) assert.deepEqual(press(window, key), { cancelled: true, stopped: true }, key);
    assert.deepEqual(press(window, "g", { ctrlKey: true }), { cancelled: true, stopped: true }, "Ctrl+G");
    assert.deepEqual(scrolls.map(([id]) => id), ["message.find_next", "message.find_prev", "message.scroll_down", "message.find_next"]);
    assert.deepEqual(commands(), ["cmdline.open 42"]);
    press(window, "]");
    assert.equal(pending().at(-1)?.source, "message", "the panel lists the message keys");
    assert.deepEqual(press(window, "F6"), { cancelled: false, stopped: false }, "a named key no tree binds reaches Thunderbird and the key bundle");
});

test("insert mode in the reading pane keeps every key from the key bundle but leaves it to Thunderbird, and Escape still ends it", () => {
    const { window, events, scrolls } = message_setup(false);
    window.situation = "pane";
    press(window, "i");
    assert.deepEqual(modes(events), ["insert"]);
    assert.deepEqual(press(window, "G"), { cancelled: false, stopped: true });
    assert.deepEqual(press(window, "f", { ctrlKey: true }), { cancelled: false, stopped: true });
    assert.deepEqual(scrolls, []);
    assert.equal(press(window, "Escape").stopped, false, "the Escape reaches the bubble listener that leaves the mode");
    assert.deepEqual(modes(events), ["insert", "normal"]);
});

test("insert mode in a message tab leaves a plain key to Thunderbird and every listener of the window", () => {
    const { window } = message_setup(false);
    press(window, "i");
    assert.deepEqual(press(window, "G"), { cancelled: false, stopped: false });
});

test("insert mode ends when the focus leaves the reading pane for the thread list, where the key bundle owns the label, and stays while it moves inside the pane or to a text field", () => {
    const { window, events } = message_setup(false);
    window.situation = "pane";
    press(window, "i");
    window.move_focus("pane");
    window.move_focus("field");
    assert.deepEqual(modes(events), ["insert"]);
    window.move_focus("pass");
    assert.deepEqual(modes(events), ["insert", "normal"]);
    window.move_focus("pass");
    assert.deepEqual(modes(events), ["insert", "normal"], "a focus move with no insert mode tells nothing");
    window.move_focus("pane");
    assert.deepEqual(press(window, "G"), { cancelled: true, stopped: true }, "back in the pane, G is a key of this runtime again");
});

test("a focus move from the reading pane to the thread list ends a half-typed sequence and a held group, so d, the list, the pane and d delete nothing", () => {
    const { window, commands, pending, events } = message_setup(false);
    window.situation = "pane";
    press(window, "d");
    window.move_focus("pass");
    assert.deepEqual(pending().at(-1), { command: "pending", keys: [], windowId: 7 }, "the panel of the d closes");
    window.move_focus("pane");
    press(window, "d");
    assert.deepEqual(commands(), []);
    for (const key of ["]", " "]) press(window, key);
    window.move_focus("pass");
    assert.equal(held_reports(events).at(-1), "", "the held group closes");
    window.move_focus("pane");
    press(window, "u");
    assert.equal(commands().at(-1), "msg.undo 42", "u undoes, the step group is gone");
});

test("a window that unhooks stops listening for focus moves", () => {
    const { window, unload } = message_setup(false);
    unload(window);
    assert.equal(window.focus_listeners.size, 0);
});

// A command line command reaches the runtime as a call, not a key: the background opens the wait after it closes the line.
test("a wait opened for a command line move holds d d until the next message shows, in a window, a tab and the reading pane", () => {
    for (const [in_window, situation] of [[true, "message"], [false, "message"], [false, "pane"]] as const) {
        const { window, runtime, commands } = message_setup(in_window);
        window.situation = situation;
        runtime.wait_for_load(7, "msg.move");
        for (const key of ["d", "d"]) assert.deepEqual(press(window, key), { cancelled: true, stopped: true }, key);
        assert.deepEqual(commands(), [], "nothing runs while the moved message loads");
        window.show_message(43);
        assert.deepEqual(commands(), ["msg.delete 43"], in_window ? "window" : situation);
    }
});

test("the wait covers archive, delete, snooze and a step by id, and no other command", () => {
    for (const [command, opens] of [["msg.archive", true], ["msg.delete", true], ["step.message", true], ["msg.snooze", true], ["msg.flag", false]] as const) {
        const { window, runtime, commands } = message_setup();
        runtime.wait_for_load(7, command);
        press(window, "m");
        press(window, "s");
        assert.deepEqual(commands(), opens ? [] : ["msg.flag 42"], command);
    }
});

test("no wait opens in a page tab or an unknown window", () => {
    const { window, runtime, commands } = message_setup();
    window.situation = "page";
    runtime.wait_for_load(7, "msg.move");
    window.situation = "message";
    runtime.wait_for_load(99, "msg.move");
    for (const key of ["m", "s"]) press(window, key);
    assert.deepEqual(commands(), ["msg.flag 42"]);
});

test("a wait for a refused move ends at the 1 s cap, and keys typed past the cap are dropped from the wait and run at once", () => {
    const { window, runtime, commands, advance } = message_setup();
    runtime.wait_for_load(7, "msg.move");
    for (const key of ["m", "s"]) press(window, key);
    advance(1001);
    press(window, "m");
    press(window, "s");
    assert.deepEqual(commands(), ["msg.flag 42"], "the wait ended and the new keys ran at once");
});

test("a window blur after the wait opened drops it, so the call must come after the overlay closes", () => {
    const { window, runtime, commands } = message_setup();
    runtime.wait_for_load(7, "msg.move");
    for (const listener of [...window.blur_listeners]) listener();
    for (const key of ["m", "s"]) press(window, key);
    assert.deepEqual(commands(), ["msg.flag 42"]);
});

test("a window that closes during the wait leaves nothing behind", () => {
    const { windows, runtime, unload, load } = setup();
    runtime.install(tree());
    const window = windows[0]!;
    window.situation = "message";
    runtime.wait_for_load(7, "msg.move");
    unload(window);
    load(window);
    window.situation = "message";
    press(window, "m");
    press(window, "s");
    assert.equal(window.loaded_listeners.size, 1);
});

/** A message tab (or a message window with `in_window`) whose body shows a feed item's web page with a live child: the chrome sees `remote`, and the child's keys come tagged as message keys. */
function feed_setup(in_window = false, user?: Parameters<typeof compile_tab_keymap>[1]) {
    const context = setup();
    context.runtime.install(tree(user));
    const window = context.windows[0]!;
    Object.assign(window, { situation: "remote", remote_body: true, child_takes: true, message_window: in_window });
    const send = (key: string, options: Partial<ChildKey> = {}) => context.runtime.on_child_key(window, child_key(key, { message: true, ...options }));
    const commands = () => context.invocations().map((event) => `${event.command} ${event.messageIds.join(",")}`);
    return { ...context, window, send, commands };
}

test("a key of a feed page's child runs as a message key: j scrolls the message, m s flags it with the message id", () => {
    const { send, scrolls, commands, pending } = feed_setup();
    send("j");
    send("m");
    send("s");
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"]);
    assert.deepEqual(commands(), ["msg.flag 42"]);
    assert.equal(pending().find((event) => event.keys.length > 0)?.source, "message");
});

test("a key of a feed page's child in a message window runs the window tree: J steps with the message id", () => {
    const { send, commands, pending } = feed_setup(true);
    send("m");
    send("s");
    send("J");
    assert.deepEqual(commands(), ["msg.flag 42", "step.message 42"]);
    assert.equal(pending().find((event) => event.keys.length > 0)?.source, "window");
});

test("a key of the child never deletes, archives, moves or snoozes, and runs nothing else in their place", () => {
    for (const [keys, user] of [[["d", "d"]], [["a"]], [["X"], { X: { id: "msg.move", args: { folder: "Archive" } } }], [["X"], { X: { id: "msg.snooze", args: { until: "tomorrow" } } }]] as const) {
        const { send, commands, scrolls, window } = feed_setup(false, user as never);
        for (const key of keys) send(key);
        assert.deepEqual([commands(), scrolls], [[], []], keys.join(" "));
        // No load wait opened: the next key runs at once.
        send("j");
        assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"], `${keys.join(" ")} then j`);
        // The same keys from the chrome (a mail message) still run.
        Object.assign(window, { situation: "message", child_takes: false });
        for (const key of keys) press(window, key);
        assert.equal(commands().length, 1, `${keys.join(" ")} from the chrome`);
    }
});

test("a bound leaf that steps and then moves is barred whole for the child", () => {
    const { send, commands } = feed_setup(false, { X: [{ id: "step.message", args: { direction: "next" } }, { id: "msg.move", args: { folder: "Archive" } }] } as never);
    send("X");
    assert.deepEqual(commands(), []);
});

test("keys of the child that waited for the next feed page run once it shows, as message keys, and still never delete", () => {
    const { window, send, scrolls, commands } = feed_setup(true);
    send("J");
    for (const key of ["j", "d", "d", "m", "s"]) send(key);
    assert.deepEqual([commands(), scrolls], [["step.message 42"], []], "the keys wait");
    window.show_message(43);
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"]);
    assert.deepEqual(commands(), ["step.message 42", "msg.flag 43"]);
});

test("a key of the child opens no hold in a message body either", () => {
    const { send, commands } = feed_setup(true);
    for (const key of ["]", " ", "u", "u"]) send(key);
    // The Space ends the group, so each u runs alone from the root.
    assert.deepEqual(commands().filter((command) => command.startsWith("step.message")), []);
});

test("in a message body whose child takes the keys, the chrome stops a plain key short of the key bundle but cancels nothing, and leaves a chord alone", () => {
    const { window } = feed_setup();
    assert.deepEqual(press(window, "j"), { cancelled: false, stopped: true });
    assert.deepEqual(press(window, "x"), { cancelled: false, stopped: true }, "an unbound key reaches the page");
    assert.deepEqual(press(window, "w", { ctrlKey: true }), { cancelled: false, stopped: false });
    assert.deepEqual(press(window, "Escape"), { cancelled: false, stopped: false });
    // A page tab keeps every key as before.
    window.remote_body = false;
    assert.deepEqual(press(window, "j"), { cancelled: false, stopped: false });
});

test("Escape in a feed page of a message window is the chrome's in insert mode and under a half-typed sequence, else Thunderbird's", () => {
    const { window, send, events } = feed_setup(true);
    send("i");
    assert.deepEqual(press(window, "Escape"), { cancelled: true, stopped: true }, "insert mode");
    assert.deepEqual(modes(events), ["insert", "normal"]);
    assert.equal(window.pushed_insert.at(-1), false, "the child hears the end");
    send("g");
    assert.deepEqual(press(window, "Escape"), { cancelled: true, stopped: true }, "half-typed g");
    assert.equal(reports(events).at(-1), "", "the key list ends");
    assert.deepEqual(press(window, "Escape"), { cancelled: false, stopped: false }, "nothing open: Thunderbird closes the window");
});

test("Escape in a feed page of a message tab stays the child's, even in insert mode", () => {
    const { window, send, events } = feed_setup();
    send("i");
    assert.deepEqual(press(window, "Escape"), { cancelled: false, stopped: false });
    send("Escape");
    assert.deepEqual(modes(events), ["insert", "normal"]);
});

test("a key the child sends from a text field of a feed page runs only the typing keys", () => {
    const { send, scrolls, commands } = feed_setup();
    send("j", { field: true });
    send("j", { field: true, altKey: true });
    assert.deepEqual(scrolls, []);
    assert.deepEqual(commands(), ["tab.next "]);
});

test("after J in a feed page the keys wait through the item's load for the next page's child, whose hello replays them there", () => {
    const { window, send, scrolls, commands, runtime } = feed_setup(true);
    send("J");
    send("j");
    window.show_message(43, true);
    assert.equal(scrolls.length, 0, "the summary shows first: nothing runs yet");
    // The old page is gone and the new one has no child yet: the chrome sees the remote body and the key joins the wait.
    window.child_takes = false;
    assert.deepEqual(press(window, "j"), { cancelled: true, stopped: true });
    for (const key of ["m", "s"]) press(window, key);
    window.child_takes = true;
    runtime.on_child_key(window, null);
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down", "message.scroll_down"]);
    assert.deepEqual(commands(), ["step.message 42", "msg.flag 43"]);
});

test("a hello replays the keys of a step from a feed page when the shown message changed and no MsgLoaded came (Thunderbird 153.7 fires none for a web page)", () => {
    const { window, send, scrolls, commands, runtime } = feed_setup(true);
    send("J");
    send("j");
    send("j");
    window.message_id = 43;
    assert.equal(scrolls.length, 0, "the keys wait for the page");
    runtime.on_child_key(window, null);
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down", "message.scroll_down"]);
    assert.deepEqual(commands(), ["step.message 42"]);
});

test("with no MsgLoaded, a step among the replayed keys keeps the wait for the page after it, and the next hello runs the rest", () => {
    const { window, send, scrolls, commands, runtime } = feed_setup(true);
    send("J");
    window.child_takes = false;
    for (const key of ["J", "j"]) press(window, key);
    window.child_takes = true;
    window.message_id = 43;
    runtime.on_child_key(window, null);
    assert.deepEqual(commands(), ["step.message 42", "step.message 43"], "the first hello replays the chrome J");
    assert.equal(scrolls.length, 0, "the j waits for the page the second step loads");
    window.message_id = 44;
    runtime.on_child_key(window, null);
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"]);
});

test("with no MsgLoaded, a hello replays nothing when the shown message did not change or the cap has passed", () => {
    for (const [changes, late_ms] of [[false, 0], [true, 1001]] as const) {
        const { window, send, scrolls, advance, runtime } = feed_setup(true);
        send("J");
        send("j");
        send("j");
        if (changes) window.message_id = 43;
        advance(late_ms);
        runtime.on_child_key(window, null);
        assert.deepEqual(scrolls, [], `message changed ${changes}, ${late_ms} ms after J`);
    }
});

test("keys of the child that waited for the next feed page never delete when its hello replays them", () => {
    const { window, send, commands, runtime } = feed_setup(true);
    send("J");
    for (const key of ["d", "d"]) send(key);
    window.show_message(43, true);
    window.child_takes = false;
    for (const key of ["d", "d"]) press(window, key);
    window.child_takes = true;
    runtime.on_child_key(window, null);
    // Only the d d the chrome itself saw deletes: those came from the keyboard, not from the page's process.
    assert.deepEqual(commands(), ["step.message 42", "msg.delete 43"]);
});

test("a feed page whose child never says hello drops the waiting keys at the 1 s cap, and the next key runs at once", () => {
    const { window, send, scrolls, commands, advance, runtime } = feed_setup(true);
    send("J");
    send("j");
    window.show_message(43, true);
    advance(1001);
    send("m");
    send("s");
    runtime.on_child_key(window, null);
    assert.deepEqual(scrolls, []);
    assert.deepEqual(commands(), ["step.message 42", "msg.flag 43"]);
});

test("a hello that comes with no feed wait open still only ends the sequence, and a mail message replays at its load as before", () => {
    const { window, commands } = message_setup();
    press(window, "J");
    for (const key of ["m", "s"]) press(window, key);
    window.show_message(43);
    assert.deepEqual(commands(), ["step.message 42", "msg.flag 43"], "a mail message replays at MsgLoaded");
    const feed = feed_setup(true);
    feed.send("g");
    feed.runtime.on_child_key(feed.window, null);
    feed.send("g");
    assert.deepEqual(feed.scrolls, [], "the hello ended the half-typed g");
});

test("the blur of the swap to the summary after J in a feed page keeps the wait, and every other blur still drops a wait", () => {
    const { window, send, scrolls, runtime } = feed_setup(true);
    send("J");
    for (const listener of window.blur_listeners) listener();
    send("j");
    window.show_message(43, true);
    assert.equal(scrolls.length, 0, "j waits for the next page");
    runtime.on_child_key(window, null);
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"]);
    // A step typed in a mail message opens a wait the blur drops, as before.
    const mail = message_setup();
    press(mail.window, "J");
    for (const listener of mail.window.blur_listeners) listener();
    press(mail.window, "j");
    assert.deepEqual(mail.scrolls.map(([id]) => id), ["message.scroll_down"], "no wait: j runs at once");
});

test("a key of the child never undoes, and u opens no load wait", () => {
    const { send, commands, scrolls } = feed_setup(true);
    send("u");
    assert.deepEqual(commands(), []);
    send("j");
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"], "j runs at once: no wait after u");
});

test("a feed item's summary that shows past the 1 s cap still keeps the wait for the page, from MsgLoaded on, and a much later load does not", () => {
    for (const [late_ms, replays] of [[1200, true], [2500, false]] as const) {
        const { window, send, scrolls, advance, runtime } = feed_setup(true);
        send("J");
        send("j");
        advance(late_ms);
        window.show_message(43, true);
        advance(900);
        runtime.on_child_key(window, null);
        assert.equal(scrolls.length, replays ? 1 : 0, `MsgLoaded ${late_ms} ms after J`);
    }
});

/** The mail tab's reading pane, where `pane.focus` moves the focus to the thread list or the folder pane and every other pane move meets the end. */
function reading_pane(user?: Parameters<typeof tree>[0]) {
    const context = setup();
    context.runtime.install(tree(user));
    const window = context.windows[0]!;
    window.situation = "pane";
    const tries: string[] = [];
    window.run_pane_key = (id) => {
        if (!/^pane\.(focus|left|right|up|down)$/.test(id)) return null;
        tries.push(id);
        if (id !== "pane.focus") return false;
        window.move_focus("pass");
        return true;
    };
    return { ...context, window, tries };
}

test("g f in the reading pane moves the focus in its own handler, so the next j is left to the key runtime", () => {
    const { window, tries, invocations, pending, scrolls } = reading_pane();
    press(window, "g");
    const result = press(window, "f");
    assert.equal(result.cancelled && result.stopped, true);
    const next = press(window, "j");
    assert.deepEqual([next.cancelled, next.stopped, scrolls], [false, false, []]);
    assert.deepEqual(tries, ["pane.focus"]);
    assert.deepEqual(invocations(), []);
    assert.deepEqual(pending().map((event) => (event as KeysPending).keys.join("")), ["g", ""], "the typed prefix ends once");
});

test("a key that arrives inside the focus call of a pane key in the reading pane does not act on the message", () => {
    const { window, invocations, scrolls } = reading_pane();
    const move = window.run_pane_key;
    window.run_pane_key = (id) => {
        const moved = move(id);
        if (moved) press(window, "j");
        return moved;
    };
    for (const key of ["g", "f"]) press(window, key);
    assert.deepEqual([scrolls, invocations()], [[], []]);
    window.move_focus("pane");
    press(window, "j");
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"], "back in the pane the keys work as before");
});

test("L at the last pane reaches the background once, marked as refused, and the next key stays in the message", () => {
    const { window, tries, invocations, scrolls } = reading_pane();
    press(window, "L");
    press(window, "j");
    assert.deepEqual(tries, ["pane.right"]);
    assert.deepEqual(invocations(), [{ command: "pane.right", args: {}, count: 1, windowId: 7, messageIds: [42], refused: true }]);
    assert.deepEqual(scrolls.map(([id]) => id), ["message.scroll_down"]);
});

test("a pane step behind a step the background runs goes to the background too, in order", () => {
    const { window, tries, invocations } = reading_pane({ X: [{ id: "msg.flag" }, { id: "pane.focus", args: { pane: "threads" } }] });
    press(window, "X");
    assert.deepEqual(invocations().map((event) => event.command), ["msg.flag", "pane.focus"]);
    assert.deepEqual([tries, window.situation], [[], "pane"]);
});

test("g f from the page actor's child moves the focus too", () => {
    const { window, runtime, tries, invocations } = reading_pane();
    window.situation = "remote";
    const child_key = (key: string): ChildKey => ({ key, code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: null, preventDefault() {}, stopPropagation() {}, field: false, message: true });
    for (const key of ["g", "f"]) runtime.on_child_key(window, child_key(key));
    assert.deepEqual([tries, window.situation, invocations()], [["pane.focus"], "pass", []]);
});

const pane_number = (window: FakeWindow) => (window.situation === "pane" ? 2 : 1);

test("a background key of the reading pane carries the pane and the folder of its key press", () => {
    const { window, invocations } = reading_pane();
    window.key_position = () => ({ keyPane: pane_number(window), keyFolderId: "a1://Inbox" });
    for (const key of ["m", "s"]) press(window, key);
    assert.deepEqual(invocations().map((event) => [event.command, event.keyPane, event.keyFolderId]), [["msg.flag", 2, "a1://Inbox"]]);
});

test("a message tab's keys carry no pane and no folder", () => {
    const { windows, runtime, invocations } = setup();
    runtime.install(tree());
    windows[0]!.situation = "message";
    for (const key of ["m", "s"]) press(windows[0]!, key);
    assert.deepEqual(invocations(), [{ command: "msg.flag", args: {}, count: 1, windowId: 7, messageIds: [42] }]);
});

test("a g e j in the reading pane: the replay stops once the pane move has left the message, so j scrolls nothing", () => {
    const { window, scrolls, tries, invocations } = reading_pane();
    window.key_position = () => ({ keyPane: pane_number(window) });
    for (const key of ["a", "g", "e", "j", "m", "s"]) press(window, key);
    window.show_message();
    assert.deepEqual([tries, window.situation, scrolls], [["pane.focus"], "pass", []]);
    assert.deepEqual(invocations().map((event) => event.command), ["msg.archive"], "m s behind the move stars nothing");
});

test("a replayed pane key that leaves the focus in the message keeps the keys behind it", () => {
    const { window, scrolls, tries } = reading_pane();
    window.key_position = () => ({ keyPane: pane_number(window) });
    for (const key of ["a", "L", "j"]) press(window, key);
    window.show_message();
    assert.deepEqual([tries, scrolls.map(([id]) => id)], [["pane.right"], ["message.scroll_down"]]);
    // `e m` in the message focuses the message again.
    window.run_pane_key = (id) => id === "pane.focus" || null;
    for (const key of ["a", "e", "m", "j"]) press(window, key);
    window.show_message();
    assert.equal(scrolls.length, 2);
});
