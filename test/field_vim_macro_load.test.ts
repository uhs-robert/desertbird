// The load of the macro module, which the first `q` or `@` of a window asks for. The load is synchronous, so in the app no key can come before it ends. These tests run it through the real runtime with a load that lets keys, a focus move or the end of the window in before it answers, which is the latest an answer can be, and with one that fails. `q` closes a compose window outside vim mode, so a key that reached the compose keys would show.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import * as field_vim_macro from "../src/chrome/field_vim_macro.ts";
import { keys_of } from "../src/chrome/macro_keys.ts";
import { compose_window, setup } from "./support/compose_window.ts";
import { stub_copy_encoder } from "./support/fake_body.ts";
import { key_event, settle, stop_clock } from "./support/macro_window.ts";

let stub: ReturnType<typeof stub_copy_encoder>;
let end_runtime = () => {};
let start_clock: () => void;
beforeEach(() => ((stub = stub_copy_encoder()), (start_clock = stop_clock())));
afterEach(() => {
    start_clock();
    end_runtime();
    end_runtime = () => {};
    stub.restore();
});

/** A window in vim mode whose macros are not loaded yet. `during` runs inside the next load, and `fails` makes every load throw. */
async function fresh_window(text = "one two three four", { html }: { html?: string } = {}) {
    end_runtime();
    const compose = compose_window(1, html);
    const globals = globalThis as unknown as { Services: object; Cc: object; Ci: object; Cu: object; ChromeUtils: { importESModule(url: string): unknown } };
    const { Cc, Ci, Cu, Services } = globals;
    const runtime = await setup([compose], { allow_send: true });
    end_runtime = runtime.done;
    Object.assign(globals.Services, Services);
    Object.assign(globals, { Cc: { ...globals.Cc, ...Cc }, Ci: { ...globals.Ci, ...Ci }, Cu });
    const load = { count: 0, fails: false, during: undefined as (() => void) | undefined };
    const real = globals.ChromeUtils.importESModule;
    globals.ChromeUtils.importESModule = (url) => {
        if (!url.endsWith("/fieldvim_macro.sys.mjs")) return real(url);
        load.count++;
        const { during } = load;
        load.during = undefined;
        during?.();
        if (load.fails) throw new Error("no such file");
        return field_vim_macro;
    };
    const { subject } = compose.fields;
    subject.value = text;
    subject.setSelectionRange(0, 0);
    compose.focus(html === undefined ? "subject" : "body");
    if (html !== undefined) compose.body!.select(compose.body!.document.body.firstChild!.firstChild!, 0);
    const said: string[] = [];
    Object.defineProperty(compose.window.document.status, "textContent", { get: () => "", set: (message: string) => void (message && said.push(message)) });
    // All in one turn, as keys that wait in the queue of the app come.
    const press = (keys: string) => {
        for (const key of keys_of(keys)) {
            const { key: name, ctrlKey, shiftKey } = key_event(key);
            assert.ok(compose.press(name, { ctrlKey, shiftKey }).cancelled, `${key} was left to Thunderbird`);
        }
    };
    compose.press("n", { altKey: true });
    const finish = async () => {
        for (let turn = 0; turn < 5; turn++) (await settle(), compose.run_timers());
        assert.deepEqual([compose.commands, runtime.emitted], [[], []], "a key reached the compose keys");
    };
    const unload = () => runtime.listener()!.onUnloadWindow(compose.window);
    const jump = () => void runtime.api.act({ windowId: 1, action: "focus", field: "subject" });
    return { compose, subject, load, jump, said, press, finish, unload, vim_key: () => compose.press("n", { altKey: true }), label: () => compose.label() };
}

test("keys typed in one turn with the first q or @ are all read, and one load serves the window", async () => {
    const window = await fresh_window();
    window.press("qadwq@a");
    await settle();
    assert.equal(window.subject.value, "three four");
    window.press("@@");
    await window.finish();
    assert.equal(window.subject.value, "four");
    assert.equal(window.load.count, 1);
});

test("the macros are not loaded for a window that uses none, nor for q and @ as characters", async () => {
    const window = await fresh_window("a q @ b");
    window.press("fqr@Rq@<Esc>dwu");
    await window.finish();
    assert.equal(window.load.count, 0);
});

test("keys that arrive while the first q loads the macros come after it, each once and in order", async () => {
    const window = await fresh_window();
    window.load.during = () => window.press("adwq@a");
    window.press("q");
    await window.finish();
    assert.equal(window.subject.value, "three four");
    assert.deepEqual(window.said, []);
});

test("keys that arrive while the first @ loads the macros come after its run, caret keys included", async () => {
    const maker = await fresh_window();
    maker.press("qadwq");
    await maker.finish();
    const window = await fresh_window();
    window.load.during = () => window.press("ax<End>x");
    window.press("2@");
    await window.finish();
    // `2@a` left "three four", and the x and the x at the end took a letter each.
    assert.equal(window.subject.value, "hree fou");
});

test("a sequence of the compose keys typed during the load runs whole after it", async () => {
    const window = await fresh_window();
    window.load.during = () => window.press("adwqgg");
    window.press("q");
    await settle();
    assert.equal(window.subject.value, "two three four");
    window.press("x");
    await window.finish();
    assert.equal(window.subject.value, "wo three four");
});

test("an Escape during the load drops the command and does not leave vim mode", async () => {
    const window = await fresh_window();
    window.load.during = () => window.press("<Esc>x");
    window.press("q");
    await window.finish();
    assert.equal(window.subject.value, "ne two three four");
    assert.match(window.label()!, /VIM \[N\] --/);
});

test("a window that closes during the load runs none of its keys and is not touched again", async () => {
    const window = await fresh_window();
    window.load.during = () => {
        window.press("adw");
        window.unload();
        Object.defineProperty(window.compose.window.document, "activeElement", { get() { throw new TypeError("can't access dead object"); } });
    };
    window.press("q");
    await window.finish();
    assert.equal(window.subject.value, "one two three four");
    assert.deepEqual(window.said, []);
});

test("vim mode that ends during the load drops the q, also when it starts again before the load ends", async () => {
    for (const restarts of [false, true]) {
        const window = await fresh_window();
        window.load.during = () => {
            window.press("a");
            // A jump from the bridge.
            window.jump();
            if (restarts) (window.vim_key(), window.press("x"));
        };
        window.press("q");
        await window.finish();
        assert.equal(window.subject.value, restarts ? "ne two three four" : "one two three four");
        assert.match(window.label()!, restarts ? /VIM \[N\] --/ : /INSERT/);
    }
});

test("a focus that moves during the load drops the command and the keys of the old field, and those of the new one run there", async (context) => {
    context.mock.method(console, "warn", () => {});
    for (const fails of [false, true]) {
        const window = await fresh_window();
        const { to } = window.compose.fields;
        to.value = "ann bob";
        to.setSelectionRange(0, 0);
        window.load.fails = fails;
        window.load.during = () => {
            window.press("a");
            window.compose.focus("to");
            window.press("x");
        };
        window.press("q");
        await window.finish();
        assert.deepEqual([window.subject.value, to.value], ["one two three four", "nn bob"]);
        assert.doesNotMatch(window.label()!, /recording/);
    }
});

test("a load that fails says so, and the name of the register does not run as a command", async (context) => {
    context.mock.method(console, "warn", () => {});
    for (const [keys, wanted] of [["qa", "one two three four"], ["@a", "one two three four"], ["3@a", "one two three four"], ["q<Esc>", "one two three four"], ["qax", "ne two three four"], ["@ddw", "two three four"], ["3@ax", "ne two three four"]] as const) {
        const window = await fresh_window();
        window.load.fails = true;
        window.press(keys);
        await window.finish();
        assert.equal(window.subject.value, wanted, keys);
        assert.deepEqual(window.said, ["Macros did not load"], keys);
        assert.match(window.label()!, /VIM \[N\] --/, keys);
    }
});

test("keys that arrive during a load that fails are as safe", async (context) => {
    context.mock.method(console, "warn", () => {});
    const window = await fresh_window();
    window.load.fails = true;
    window.load.during = () => window.press("ax");
    window.press("q");
    await window.finish();
    assert.equal(window.subject.value, "ne two three four");
    assert.deepEqual(window.said, ["Macros did not load"]);
});

test("after a load that failed the next q tries again", async (context) => {
    context.mock.method(console, "warn", () => {});
    const window = await fresh_window();
    window.load.fails = true;
    window.press("qa");
    window.load.fails = false;
    window.press("qadwq@a");
    await window.finish();
    assert.equal(window.subject.value, "three four");
    assert.equal(window.load.count, 2);
});

test("macros that load in a selection made with the mouse leave its commands out, as loaded ones do", async () => {
    const window = await fresh_window("hello world");
    window.subject.setSelectionRange(0, 3);
    window.compose.fire("mouseup");
    window.press("lqadxq0");
    await settle();
    window.press('"aP');
    await window.finish();
    assert.equal(window.subject.value, "x world");
});

test("typing that waited for a put needs no macros, and its Enter and Backspace load them", async (context) => {
    context.mock.method(console, "warn", () => {});
    for (const fails of [false, true]) {
        const window = await fresh_window("", { html: "<div>abc</div>" });
        window.load.fails = fails;
        window.press("yl");
        window.press("Pixy");
        await settle();
        assert.equal(window.load.count, 0);
        window.press("<Esc>");
        window.press("Pix<BS>y<CR>z");
        await window.finish();
        assert.equal(window.load.count > 0, true);
        const rows = [...window.compose.body!.document.body.children].map((row) => row.textContent);
        if (fails) assert.ok(window.said.includes("Macros did not load") && rows.join("").includes("xyz"), "the letters are kept");
        else assert.ok(rows.length === 2 && rows[1]!.startsWith("z"), rows.join("|"));
    }
});
