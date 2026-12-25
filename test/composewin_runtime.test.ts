import assert from "node:assert/strict";
import { test } from "node:test";
import { registry } from "../src/background/commands/index.ts";
import { COMPOSE_CHROME_IDS, compose_token } from "../src/chrome/compose_runtime.ts";
import type { ComposeKeyEvent } from "../src/chrome/compose_runtime.ts";
import { get_composewin_api, shutdown } from "../src/chrome/parent_composewin.ts";
import type { KeysEvent } from "../src/shared/protocol.ts";
import { stub_platform } from "./chrome_stubs.ts";
import type { PlatformStub } from "./chrome_stubs.ts";
import { LABEL, compose_tree, compose_window, setup } from "./support/compose_window.ts";
import type { FakeCompose, FakeElement } from "./support/compose_window.ts";

const taken = (event: { cancelled: boolean }) => event.cancelled;
const passed = (event: { cancelled: boolean }) => !event.cancelled;

test("the windows open at the install are hooked once each, in insert mode, and the window listener reporting them again adds no listener", async () => {
    const a = compose_window(1);
    const b = compose_window(2);
    const { listener, platform, done } = await setup([a, b]);
    try {
        assert.equal(platform.register_calls, 1);
        assert.deepEqual(listener()?.chromeURLs, ["chrome://messenger/content/messengercompose/messengercompose.xhtml"]);
        listener()!.onLoadWindow(a.window);
        assert.deepEqual([a.listener_count(), b.listener_count()], [1, 1]);
        assert.deepEqual([a.label(), b.label(), a.label_count()], ["-- INSERT --", "-- INSERT --", 1]);
        assert.ok(passed(a.press("x")));
    } finally {
        done();
    }
});

test("a second install replaces the tree and adds no window listener and no key listener", async () => {
    const a = compose_window(1);
    const { api, platform, emitted, done } = await setup([a]);
    try {
        await api.install({ composeTree: compose_tree({ w: { id: "compose.save" } }) as never, allowSend: false, ...LABEL });
        assert.equal(platform.register_calls, 1);
        assert.equal(a.listener_count(), 1);
        a.press("Escape");
        a.press("w");
        assert.deepEqual(emitted.map((event) => event.command), ["compose.save"]);
    } finally {
        done();
    }
});

test("a window opened later is hooked on load and unhooked on unload, which removes its listener and its label", async () => {
    const { listener, done } = await setup([]);
    try {
        const late = compose_window(5);
        listener()!.onLoadWindow(late.window);
        assert.equal(late.listener_count(), 1);
        late.press("Escape");
        assert.equal(late.label(), "-- NORMAL --");
        listener()!.onUnloadWindow(late.window);
        assert.deepEqual([late.listener_count(), late.label()], [0, null]);
    } finally {
        done();
    }
});

test("shutdown (disable, update) removes every key listener, every label and the window listener, and a key after it passes", async () => {
    const a = compose_window(1);
    const b = compose_window(2);
    const { platform, listener, done } = await setup([a, b]);
    a.press("Escape");
    shutdown();
    try {
        assert.deepEqual([a.listener_count(), b.listener_count(), a.label_count(), b.label_count()], [0, 0, 0, 0]);
        assert.equal(listener(), undefined);
        assert.ok(passed(a.press("x")));
        assert.equal(platform.register_calls, 1);
    } finally {
        done();
    }
});

test("an install after shutdown (re-enable) hooks the open windows again, once each, and every window starts in insert mode", async () => {
    const a = compose_window(1);
    const first = await setup([a]);
    a.press("Escape");
    first.done();
    const second = await setup([a]);
    try {
        assert.equal(second.platform.register_calls, 1);
        assert.deepEqual([a.listener_count(), a.label_count(), a.label()], [1, 1, "-- INSERT --"]);
        assert.ok(passed(a.press("x")));
    } finally {
        second.done();
    }
});

test("two windows keep separate modes, and closing one leaves the other's mode", async () => {
    const a = compose_window(1);
    const b = compose_window(2);
    const { listener, done } = await setup([a, b]);
    try {
        assert.ok(taken(a.press("Escape")));
        assert.ok(taken(a.press("x")));
        assert.ok(passed(b.press("x")));
        assert.deepEqual([a.label(), b.label()], ["-- NORMAL --", "-- INSERT --"]);
        b.press("Escape");
        a.press("i");
        assert.deepEqual([a.label(), b.label()], ["-- INSERT --", "-- NORMAL --"]);
        listener()!.onUnloadWindow(a.window);
        assert.ok(taken(b.press("x")));
        assert.equal(b.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("a sequence typed half in one window and finished in another runs nothing", async () => {
    const a = compose_window(1);
    const b = compose_window(2);
    const { emitted, done } = await setup([a, b]);
    try {
        a.press("Escape");
        b.press("Escape");
        a.press("z");
        b.press("i");
        assert.deepEqual(emitted, []);
        assert.equal(b.label(), "-- INSERT --");
    } finally {
        done();
    }
});

test("one mode for the body and the fields: Escape in the body holds back letters in To and Subject, and i in a field types again everywhere", async () => {
    const a = compose_window(1);
    const { done } = await setup([a]);
    try {
        assert.ok(taken(a.press("Escape")));
        for (const field of ["to", "subject", "cc", "bcc", "body"] as const) {
            a.focus(field);
            assert.ok(taken(a.press("x")), field);
        }
        a.focus("subject");
        assert.ok(taken(a.press("i")));
        for (const field of ["to", "body"] as const) {
            a.focus(field);
            assert.ok(passed(a.press("x")), field);
        }
        a.focus("to");
        assert.ok(taken(a.press("Escape")));
        a.focus("body");
        assert.ok(taken(a.press("x")));
    } finally {
        done();
    }
});

test("From, the attachment list and every other place pass every key, Escape and the window keys too", async () => {
    const a = compose_window(1);
    const { emitted, done } = await setup([a]);
    try {
        a.press("Escape");
        a.focus("from");
        for (const key of ["x", "q", "Escape", "Enter", "i"]) assert.ok(passed(a.press(key)), key);
        a.window.document.activeElement = null;
        assert.ok(passed(a.press("q")));
        a.run_timers();
        assert.deepEqual([a.commands, emitted], [[], []]);
        a.focus("body");
        assert.equal(a.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("in normal mode the body holds back every typing key, Tab and Shift+Tab included, and passes the caret, focus and unbound chords", async () => {
    const a = compose_window(1);
    const { done } = await setup([a]);
    try {
        a.press("Escape");
        for (const key of ["x", "7", ">", " ", "Enter", "Backspace", "Delete", "Tab"]) assert.ok(taken(a.press(key)), key);
        assert.ok(taken(a.press("Tab", { shiftKey: true })));
        assert.ok(taken(a.press("Enter", { shiftKey: true })));
        assert.ok(taken(a.press("X", { shiftKey: true })));
        for (const key of ["ArrowDown", "ArrowLeft", "Home", "F6", "PageDown"]) assert.ok(passed(a.press(key)), key);
        for (const [key, modifiers] of [["Enter", { ctrlKey: true }], ["s", { ctrlKey: true }], ["Tab", { ctrlKey: true }], ["c", { ctrlKey: true, shiftKey: true }], ["e", { ctrlKey: true }], ["v", { ctrlKey: true }]] as const) assert.ok(passed(a.press(key, modifiers)), key);
    } finally {
        done();
    }
});

test("in normal mode a field holds back letters, Enter and Backspace, and passes Tab and Shift+Tab, so a typed address still becomes a pill", async () => {
    const a = compose_window(1);
    const { done } = await setup([a]);
    try {
        a.press("Escape");
        for (const field of ["to", "subject"] as const) {
            a.focus(field);
            for (const key of ["x", " ", "Enter", "Backspace", "Delete"]) assert.ok(taken(a.press(key)), `${field} ${key}`);
            assert.ok(passed(a.press("Tab")), field);
            assert.ok(passed(a.press("Tab", { shiftKey: true })), field);
        }
    } finally {
        done();
    }
});

test("insert mode passes every key but Escape, in the body and in the fields", async () => {
    const a = compose_window(1);
    const { emitted, done } = await setup([a]);
    try {
        for (const field of ["body", "to", "subject"] as const) {
            a.focus(field);
            for (const key of ["q", "g", "t", "s", "e", "?", " ", "Enter", "Tab"]) assert.ok(passed(a.press(key)), `${field} ${key}`);
        }
        a.run_timers();
        assert.deepEqual([a.commands, emitted], [[], []]);
    } finally {
        done();
    }
});

test("Escape with an address popup open passes, so the popup closes, and the next Escape enters normal mode", async () => {
    const a = compose_window(1);
    const { done } = await setup([a]);
    try {
        a.focus("to");
        a.fields.to.popupOpen = true;
        assert.ok(passed(a.press("Escape")));
        assert.equal(a.label(), "-- INSERT --");
        a.fields.to.popupOpen = false;
        a.fields.to.popup = { state: "open" };
        assert.ok(passed(a.press("Escape")));
        a.fields.to.popup = { state: "closed" };
        assert.ok(taken(a.press("Escape")));
        assert.equal(a.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("Escape in a pill being edited passes, so the pill goes back to its address, and the mode stays", async () => {
    const a = compose_window(1);
    const { done } = await setup([a]);
    try {
        a.window.document.activeElement = { id: "", localName: "input", in_pill: true, closest: a.fields.to.closest } as FakeElement;
        assert.ok(passed(a.press("Escape")));
        assert.equal(a.label(), "-- INSERT --");
    } finally {
        done();
    }
});

test("Escape in normal mode passes, so Thunderbird still closes the find bar or a notification, and ends a half-typed sequence", async () => {
    const a = compose_window(1);
    const { emitted, done } = await setup([a]);
    try {
        a.press("Escape");
        a.press("z");
        assert.ok(passed(a.press("Escape")));
        a.press("m");
        assert.deepEqual(emitted, []);
        assert.equal(a.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("an IME composition is never touched: Escape and letters during it change no mode and run nothing", async () => {
    const a = compose_window(1);
    const { emitted, done } = await setup([a]);
    try {
        for (const key of ["Escape", "Process", "a"]) assert.ok(passed(a.press(key, { isComposing: true })), key);
        assert.equal(a.label(), "-- INSERT --");
        a.press("Escape");
        for (const key of ["q", "i", "Enter"]) assert.ok(passed(a.press(key, { isComposing: true })), key);
        a.run_timers();
        assert.deepEqual([a.label(), a.commands, emitted], ["-- NORMAL --", [], []]);
    } finally {
        done();
    }
});

test("the field jumps move the focus, and g c and g b reveal their row; each jump leaves insert mode so typing starts at once", async () => {
    const a = compose_window(1);
    const { emitted, done } = await setup([a]);
    try {
        a.press("Escape");
        const jumps = [["t", "toAddrInput"], ["c", "ccAddrInput"], ["b", "bccAddrInput"], ["s", "msgSubject"], ["m", "messageEditor"]] as const;
        for (const [key, id] of jumps) {
            a.press("Escape");
            assert.equal(a.label(), "-- NORMAL --");
            assert.ok(taken(a.press("g")));
            assert.ok(taken(a.press(key)));
            assert.equal(a.window.document.activeElement?.id, id, key);
            assert.equal(a.label(), "-- INSERT --", key);
            assert.ok(passed(a.press("x")), key);
        }
        assert.deepEqual(a.revealed, ["addressRowTo", "addressRowCc", "addressRowBcc"]);
        assert.deepEqual(emitted, []);
    } finally {
        done();
    }
});

test("i inside a half-typed sequence is a key of the sequence and does not enter insert mode", async () => {
    const a = compose_window(1);
    const { emitted, done } = await setup([a]);
    try {
        a.press("Escape");
        a.press("z");
        assert.ok(taken(a.press("i")));
        assert.deepEqual(emitted.map((event) => [event.command, "args" in event ? event.args : null]), [["zoom.by", { delta: 0.1 }]]);
        assert.equal(a.label(), "-- NORMAL --");
    } finally {
        done();
    }
});

test("q runs Thunderbird's close from a timer, never inside the key, so its save prompt cannot hold the key handler; a held q asks once", async () => {
    const a = compose_window(1);
    const { emitted, done } = await setup([a]);
    try {
        a.press("Escape");
        assert.ok(taken(a.press("q")));
        assert.ok(taken(a.press("q", { repeat: true })));
        assert.deepEqual(a.commands, []);
        assert.equal(a.timers.length, 1);
        a.run_timers();
        assert.deepEqual(a.commands, ["cmd_close"]);
        assert.deepEqual(emitted, []);
    } finally {
        done();
    }
});

test("the send key runs nothing while compose_send is off, its default, and is still held back", async () => {
    const a = compose_window(1);
    const { emitted, done } = await setup([a]);
    try {
        a.press("Escape");
        a.press("g");
        assert.ok(taken(a.press("S", { shiftKey: true })));
        a.run_timers();
        assert.deepEqual([a.commands, emitted], [[], []]);
    } finally {
        done();
    }
});

test("with compose_send on, g S runs Thunderbird's send with its checks, from a timer", async () => {
    const a = compose_window(1);
    const { api, done } = await setup([a], { allow_send: true });
    try {
        a.press("Escape");
        a.press("g");
        a.press("S", { shiftKey: true });
        assert.deepEqual(a.commands, []);
        a.run_timers();
        assert.deepEqual(a.commands, ["cmd_sendWithCheck"]);
        // Turning the setting off reinstalls with the flag off, and the key sends nothing again.
        await api.install({ composeTree: compose_tree() as never, allowSend: false, ...LABEL });
        a.press("g");
        a.press("S", { shiftKey: true });
        a.run_timers();
        assert.deepEqual(a.commands, ["cmd_sendWithCheck"]);
    } finally {
        done();
    }
});

test("the background keys leave as invocations with the window id and no messages: s saves, e edits, ? opens help, z i zooms", async () => {
    const a = compose_window(7);
    const { emitted, done } = await setup([a]);
    try {
        a.press("Escape");
        for (const key of ["s", "e", "?", "z", "i"]) a.press(key);
        assert.deepEqual(emitted, [
            { command: "compose.save", args: {}, count: 1, windowId: 7, messageIds: [] },
            { command: "compose.edit_external", args: {}, count: 1, windowId: 7, messageIds: [] },
            { command: "help.open", args: {}, count: 1, windowId: 7, messageIds: [] },
            { command: "zoom.by", args: { delta: 0.1 }, count: 1, windowId: 7, messageIds: [] },
        ]);
    } finally {
        done();
    }
});

test("the body script and the chrome hook never both act on a key: the hook takes a body key at the window root, and Ctrl+E always passes to the script", async () => {
    // The window root sees a key before the body editor's window, where the compose script listens (measured). A key the hook takes stops there.
    const a = compose_window(1);
    const { done } = await setup([a]);
    try {
        for (const mode_key of [null, "Escape"]) {
            if (mode_key) a.press(mode_key);
            const ctrl_e = a.press("e", { ctrlKey: true });
            assert.ok(passed(ctrl_e), `Ctrl+E with ${mode_key ?? "insert"}`);
        }
        const letter = a.press("e");
        assert.ok(taken(letter));
    } finally {
        done();
    }
});

test("a user binding on a Ctrl+Shift chord matches the lower-case key Thunderbird reports with Shift held, and on Caps Lock too", async () => {
    assert.equal(compose_token({ key: "t", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false } as ComposeKeyEvent), "<CS-t>");
    assert.equal(compose_token({ key: "T", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false } as ComposeKeyEvent), "<CS-t>");
    assert.equal(compose_token({ key: "!", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false } as ComposeKeyEvent), "<C-!>");
    assert.equal(compose_token({ key: "Enter", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false } as ComposeKeyEvent), null);
    const a = compose_window(1);
    const { emitted, done } = await setup([a], { tree: compose_tree({ "<C-S-y>": { id: "compose.save" } }) });
    try {
        a.press("Escape");
        assert.ok(taken(a.press("y", { ctrlKey: true, shiftKey: true })));
        assert.deepEqual(emitted.map((event) => event.command), ["compose.save"]);
    } finally {
        done();
    }
});

test("a tree of another version fails the install and hooks nothing", async () => {
    const a = compose_window(1);
    const platform = stub_platform([a.window]);
    try {
        const api = get_composewin_api({ extension: { windowManager: { getWrapper: () => null }, messageManager: { convert: () => null }, baseURI: { resolve: (path: string) => path } } } as never).composewin;
        await assert.rejects(api.install({ composeTree: { version: 1, root: { kind: "branch", children: {} } } as never, allowSend: false, ...LABEL }), /composewin.install: keymap version 1/);
        assert.equal(a.listener_count(), 0);
    } finally {
        shutdown();
        platform.restore();
    }
});

test("every chrome command of the compose group is one the runtime runs", () => {
    const chrome_compose = registry.list().filter((command) => command.runs_in === "chrome" && /^(?:compose|vim)\./.test(command.id)).map((command) => command.id).sort();
    assert.deepEqual(chrome_compose, [...COMPOSE_CHROME_IDS].sort());
});

test("shutdown with no install, and twice, is harmless", () => {
    const platform: PlatformStub = stub_platform([]);
    try {
        shutdown();
        shutdown();
        assert.equal(platform.window_listeners.size, 0);
    } finally {
        platform.restore();
    }
});

test("Enter, Backspace and a replaced tree end a half-typed sequence, and a modifier on the way to a chord does not", async () => {
    const a = compose_window(1);
    const { api, emitted, done } = await setup([a], { allow_send: true });
    try {
        a.press("Escape");
        for (const key of ["Enter", "Backspace"]) {
            a.press("g");
            a.press(key);
            a.press("t");
            assert.equal(a.window.document.activeElement?.id, "messageEditor", key);
        }
        a.press("g");
        a.press("Shift", { shiftKey: true });
        a.press("S", { shiftKey: true });
        a.run_timers();
        assert.deepEqual(a.commands, ["cmd_sendWithCheck"]);
        a.press("g");
        await api.install({ composeTree: compose_tree({ w: { id: "compose.save" } }) as never, allowSend: true, ...LABEL });
        a.press("t");
        assert.equal(a.window.document.activeElement?.id, "messageEditor");
        assert.deepEqual(emitted, []);
    } finally {
        done();
    }
});

test("the label takes the mode color of the scheme the window shows, and a new install redraws it", async () => {
    const a = compose_window(1);
    const { api, done } = await setup([a]);
    try {
        assert.match(a.label_css()!, /color: #cccccc;/);
        a.press("Escape");
        assert.match(a.label_css()!, /color: #aaaaaa;/);
        a.scheme.dark = true;
        a.press("i");
        a.press("Escape");
        assert.match(a.label_css()!, /color: #111111;/);
        await api.install({ composeTree: compose_tree() as never, allowSend: false, vimOnEscape: false, vimWrappedRows: true, labelStyle: "badge", labelColors: LABEL.labelColors, labelLook: LABEL.labelLook });
        assert.match(a.label_css()!, /background-color: #111111; color: #000000;/);
        assert.equal(a.label(), "NORMAL");
    } finally {
        done();
    }
});

const pending_of = (reports: KeysEvent[]) => reports.map((event) => ("keys" in event ? `${event.windowId}:${event.keys.join(" ")}` : ""));

test("a prefix key reports its typed keys for the hud and each way out reports an end: a leaf, an unbound key, Escape and Enter", async () => {
    const a = compose_window(4);
    const { reports, done } = await setup([a]);
    try {
        a.press("g");
        assert.deepEqual(reports, [], "insert mode has no prefix");
        a.press("Escape");
        a.press("j");
        assert.deepEqual(reports, [], "a key that starts no prefix reports nothing");
        // A leaf that stays in normal mode: send, held back while compose_send is off.
        for (const ending of ["S", "x", "Escape", "Enter"]) {
            a.press("g");
            a.press(ending, ending === "S" ? { shiftKey: true } : {});
        }
        assert.deepEqual(pending_of(reports), ["4:g", "4:", "4:g", "4:", "4:g", "4:", "4:g", "4:"]);
        assert.ok(reports.every((event) => (event as { source?: string }).source === "compose"));
    } finally {
        done();
    }
});

test("a held prefix key reports once", async () => {
    const a = compose_window(4);
    const { reports, done } = await setup([a]);
    try {
        a.press("Escape");
        a.press("g");
        a.press("g", { repeat: true });
        assert.deepEqual(pending_of(reports), ["4:g"]);
    } finally {
        done();
    }
});

test("a window that closes with a prefix pending reports the end for its own id, once, and later keys elsewhere report nothing more", async () => {
    const a = compose_window(1);
    const b = compose_window(2);
    const { reports, listener, done } = await setup([a, b]);
    try {
        a.press("Escape");
        b.press("Escape");
        a.press("g");
        listener()!.onUnloadWindow(a.window);
        assert.deepEqual(pending_of(reports), ["1:g", "1:"]);
        b.press("j");
        b.press("t");
        assert.deepEqual(pending_of(reports), ["1:g", "1:"]);
    } finally {
        done();
    }
});

test("a key in another window ends the prefix of the first window and a prefix there starts its own", async () => {
    const a = compose_window(1);
    const b = compose_window(2);
    const { reports, done } = await setup([a, b]);
    try {
        a.press("Escape");
        b.press("Escape");
        a.press("g");
        b.press("g");
        assert.deepEqual(pending_of(reports), ["1:g", "1:", "2:g"]);
        b.press("t");
        assert.deepEqual(pending_of(reports), ["1:g", "1:", "2:g", "2:"]);
    } finally {
        done();
    }
});

test("focus moving to another place of the window ends the reported prefix, and a draft save that moves the focus inside the window does not", async () => {
    const a = compose_window(1);
    const { reports, done } = await setup([a]);
    try {
        a.press("Escape");
        a.press("g");
        a.focus("from");
        a.press("g");
        assert.deepEqual(pending_of(reports), ["1:g", "1:"]);
        a.focus("body");
        a.press("g");
        a.focus("subject");
        assert.deepEqual(pending_of(reports), ["1:g", "1:", "1:g"]);
        a.press("t");
        assert.deepEqual(pending_of(reports), ["1:g", "1:", "1:g", "1:"]);
    } finally {
        done();
    }
});

test("a replaced tree and a shutdown end the reported prefix", async () => {
    const a = compose_window(1);
    const { api, reports, done } = await setup([a]);
    try {
        a.press("Escape");
        a.press("g");
        await api.install({ composeTree: compose_tree() as never, allowSend: false, ...LABEL });
        assert.deepEqual(pending_of(reports), ["1:g", "1:"]);
        a.press("g");
        shutdown();
        assert.deepEqual(pending_of(reports), ["1:g", "1:", "1:g", "1:"]);
    } finally {
        done();
    }
});

test("Alt+? asks the hud for the root keys of the compose tree, runs no command, and the next key ends the panel; ? alone still opens help", async () => {
    const a = compose_window(3);
    const { emitted, reports, done } = await setup([a]);
    try {
        a.press("Escape");
        a.press("?", { altKey: true, shiftKey: true });
        assert.deepEqual(emitted, []);
        assert.deepEqual(reports, [
            { command: "pending", keys: [], root: true, windowId: 3, source: "compose" },
        ]);
        a.press("j");
        assert.deepEqual(reports.at(-1), { command: "pending", keys: [], windowId: 3, source: "compose" });
        assert.equal(reports.length, 2);
        assert.equal(emitted.length, 0);
        a.press("?");
        assert.deepEqual(emitted.map((event: KeysEvent) => event.command), ["help.open"]);
    } finally {
        done();
    }
});

test("act jumps to a field of the window with that id through the key table: the row shows, the mode turns insert, and the other window is untouched", async () => {
    const a = compose_window(1);
    const b = compose_window(2);
    const { api, emitted, done } = await setup([a, b]);
    try {
        a.press("Escape");
        b.press("Escape");
        await api.act({ windowId: 2, action: "focus", field: "cc" });
        assert.deepEqual([b.window.document.activeElement?.id, b.revealed, b.label()], ["ccAddrInput", ["addressRowCc"], "-- INSERT --"]);
        assert.deepEqual([a.window.document.activeElement?.id, a.label()], ["messageEditor", "-- NORMAL --"]);
        assert.ok(passed(b.press("x")), "typing starts at once");
        assert.deepEqual(emitted, []);
    } finally {
        done();
    }
});

test("act close runs Thunderbird's close from a timer, so a save prompt cannot hold the call", async () => {
    const a = compose_window(1);
    const { api, done } = await setup([a]);
    try {
        await api.act({ windowId: 1, action: "close" });
        assert.deepEqual([a.commands, a.timers.length], [[], 1]);
        a.run_timers();
        assert.deepEqual(a.commands, ["cmd_close"]);
    } finally {
        done();
    }
});

test("act rejects for a window that closed or was never hooked, and for a jump with no field, and runs nothing", async () => {
    const a = compose_window(1);
    const { api, listener, done } = await setup([a]);
    try {
        await assert.rejects(api.act({ windowId: 7, action: "close" }), /composewin\.act/);
        await assert.rejects(api.act({ windowId: 1, action: "focus" }));
        await assert.rejects(api.act({ windowId: 1, action: "focus", field: "from" as never }));
        listener()!.onUnloadWindow(a.window);
        await assert.rejects(api.act({ windowId: 1, action: "close" }));
        assert.deepEqual([a.commands, a.timers.length, a.revealed], [[], 0, []]);
    } finally {
        done();
    }
});

test("act never sends, even with compose_send on: an unknown action runs nothing", async () => {
    const a = compose_window(1);
    const { api, done } = await setup([a], { allow_send: true });
    try {
        await assert.rejects(api.act({ windowId: 1, action: "send" as never, field: "body" }));
        a.focus("subject");
        a.run_timers();
        assert.deepEqual([a.commands, a.window.document.activeElement?.id], [[], "msgSubject"], "no send and no jump");
    } finally {
        done();
    }
});

test("act in one window ends a half-typed sequence of another window, so that window's hud hears the end", async () => {
    const a = compose_window(1);
    const b = compose_window(2);
    const { api, reports, done } = await setup([a, b]);
    try {
        a.press("Escape");
        a.press("g");
        assert.deepEqual(reports.at(-1), { command: "pending", keys: ["g"], windowId: 1, source: "compose" });
        await api.act({ windowId: 2, action: "focus", field: "to" });
        assert.deepEqual(reports.at(-1), { command: "pending", keys: [], windowId: 1, source: "compose" });
        assert.equal(b.window.document.activeElement?.id, "toAddrInput");
    } finally {
        done();
    }
});

test("the setup step of a new plain text message leaves its undo history once the editor is ready, and what the user typed or saved stays", async () => {
    const window_with = (id: number, changes: number, text = "", savedFolderURI = "") => {
        const compose = compose_window(id);
        const editor = { canUndo: true, getModificationCount: () => changes, clears: 0, clearUndoRedo: () => void editor.clears++, document: { body: { textContent: text } } };
        Object.assign(compose.window, { GetCurrentEditor: () => editor, gMsgCompose: { savedFolderURI } });
        return { compose, editor, run_timers: () => compose.timers.splice(0).forEach((timer) => timer()) };
    };
    const { done, listener } = await setup([]);
    try {
        for (const [changes, text, clears] of [[0, "", 1], [3, "typed", 0], [3, "", 0], [0, "put in during the event", 0]] as const) {
            const { compose, editor, run_timers } = window_with(5, changes, text);
            listener()!.onLoadWindow(compose.window);
            run_timers();
            compose.fire("compose-editor-ready");
            assert.equal(editor.clears, 0, "not before Thunderbird has made the step");
            run_timers();
            assert.equal(editor.clears, clears);
        }
        // Open before the add-on. The counts of changes are the ones the real editor gives.
        const drafts = "mailbox://nobody@Local%20Folders/Drafts";
        for (const [name, clears, changes, text, folder] of [
            ["untouched", 1, 0, "", ""],
            ["typed in", 0, 3, "typed", ""],
            ["emptied", 0, 7, "", ""],
            ["emptied and saved", 0, 0, "", drafts],
            ["saved, then the typing undone", 0, -1, "", drafts],
            ["a draft with text, or a reply, typed in and saved", 0, 0, "typed over the quote", drafts],
            ["a reply emptied", 0, 3, "", ""],
            ["text from another add-on", 0, 3, "put in", ""],
            ["text from another add-on that the count of changes misses", 0, 0, "put in", ""],
        ] as const) {
            const { compose, editor, run_timers } = window_with(6, changes, text, folder);
            Object.assign(compose.window, { composeEditorReady: true });
            listener()!.onLoadWindow(compose.window);
            assert.equal(editor.clears, 0, "not before Thunderbird has made the step");
            run_timers();
            assert.equal(editor.clears, clears, name);
        }
        // An HTML message has no setup step, so an untouched one has nothing to undo.
        const html = window_with(7, 0);
        Object.assign(html.editor, { canUndo: false });
        Object.assign(html.compose.window, { composeEditorReady: true });
        listener()!.onLoadWindow(html.compose.window);
        html.run_timers();
        assert.equal(html.editor.clears, 0);
    } finally {
        done();
    }
});
