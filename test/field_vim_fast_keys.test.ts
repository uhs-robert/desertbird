// Keys that arrive in the middle of another key, through the real compose runtime. In the app an edit or a focus move waits for the clipboard and lets the next key event in. Here the editing command, the selection and the focus call of the fake fields do.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { compose_tree, compose_window, setup } from "./support/compose_window.ts";
import type { FakeCompose } from "./support/compose_window.ts";
import { stub_copy_encoder, wrap_rows } from "./support/fake_body.ts";
import { key_event, settle, stop_clock } from "./support/macro_window.ts";
import { create_field_vim } from "../src/chrome/field_vim.ts";
import * as field_vim_macro from "../src/chrome/field_vim_macro.ts";
import { keys_of } from "../src/chrome/macro_keys.ts";

let stub: ReturnType<typeof stub_copy_encoder>;
let start_clock: () => void;
let end_runtime = () => {};
beforeEach(() => ((stub = stub_copy_encoder()), (start_clock = stop_clock())));
afterEach(() => {
    start_clock();
    end_runtime();
    end_runtime = () => {};
    stub.restore();
});

type Inside = "exec" | "setSelectionRange";

/** What the key at hand does with one key of the test: `cancelled` when the field and Thunderbird never see it. */
function press_one(compose: FakeCompose, key: string) {
    const { key: name, ctrlKey, shiftKey, altKey } = key_event(key);
    const input = compose.window.document.activeElement as typeof compose.fields.subject;
    const event = compose.press(name, { ctrlKey, shiftKey, altKey });
    // What a field does with a key that nobody took.
    if (!event.cancelled && [...name].length === 1 && !ctrlKey && !altKey) input.exec("insertText", name);
    return event;
}

/** A window in vim mode with the caret at the start of its subject. */
function start_vim(compose: FakeCompose, text: string): void {
    const { subject } = compose.fields;
    subject.value = text;
    subject.setSelectionRange(0, 0);
    compose.focus("subject");
    compose.press("n", { altKey: true });
}

async function open(windows: FakeCompose[] = [compose_window(1)], text = "hello world", tree = compose_tree()) {
    const globals = globalThis as unknown as { Services: object; Cc: object; Ci: object; Cu: object; ChromeUtils: { importESModule(url: string): unknown } };
    const { Cc, Ci, Cu, Services } = globals;
    const runtime = await setup(windows, { allow_send: true, tree });
    end_runtime = runtime.done;
    Object.assign(globals.Services, Services);
    Object.assign(globals, { Cc: { ...globals.Cc, ...Cc }, Ci: { ...globals.Ci, ...Ci }, Cu });
    const real = globals.ChromeUtils.importESModule;
    globals.ChromeUtils.importESModule = (url) => (url.endsWith("/fieldvim_macro.sys.mjs") ? field_vim_macro : real(url));
    for (const compose of windows) start_vim(compose, text);
    const compose = windows[0]!;
    const { subject } = compose.fields;
    const queue: (() => void)[] = [];
    const arrive = () => queue.shift()?.();
    // One waiting key comes in at each call of `inside`, before its effect.
    const let_in = (inside: Inside) => {
        const own = subject[inside] as (...args: unknown[]) => unknown;
        Object.assign(subject, { [inside]: (...args: unknown[]) => (arrive(), own(...args)) });
    };
    const finish = async () => {
        while (queue.length) arrive();
        for (let turn = 0; turn < 5; turn++) (await settle(), compose.run_timers());
    };
    return { runtime, compose, subject, queue, let_in, finish, press: (keys: string) => (/^<C-[a-z]>$/.test(keys) ? [keys] : keys_of(keys)).map((key) => press_one(compose, key)) };
}

// `inside` names the one call to test where the other gives the wanted text by luck, without any order of keys.
type Case = [name: string, first: string, later: string, wanted: string, more?: { text?: string; inside?: Inside }];
const CASES: Case[] = [
    ["x typed four times", "x", "xxx", "o world", { inside: "exec" }],
    ["the letters after R", "Ra", "bcd<Esc>x", "abco world"],
    ["the text after cw", "cw", "dox<Esc>x", "do world"],
    ["a count and an operator", "x", "2x2dw", "rld", { text: "hello wo rld", inside: "setSelectionRange" }],
    ["u after the edits it takes back", "x", "xu", "ello world", { inside: "setSelectionRange" }],
    ["the dot", "x", ".x.", "o world"],
];

for (const [name, first, later, wanted, more] of CASES) {
    for (const inside of more?.inside ? [more.inside] : (["exec", "setSelectionRange"] as const)) {
        test(`${name}: each key takes effect once and in order when it arrives inside ${inside}`, async () => {
            const { subject, queue, let_in, press, finish } = await open(undefined, more?.text);
            let_in(inside);
            queue.push(...keys_of(later).map((key) => () => void press(key)));
            press(first);
            await finish();
            assert.equal(subject.value, wanted);
        });
    }
}

test("all keys that arrive inside one edit run after it, in order", async () => {
    const { subject, queue, let_in, press, finish } = await open();
    let_in("exec");
    queue.push(() => void press("xiab<Esc>x"));
    press("x");
    await finish();
    assert.equal(subject.value, "allo world");
});

test("keys that arrive while a put reads its register and while it lands come after it", async () => {
    const { subject, queue, let_in, press, finish } = await open();
    press("x");
    await settle();
    let_in("exec");
    queue.push(() => void press("x"), () => void press("P"), () => void press("x"));
    press("p");
    press("x");
    await finish();
    // p gives "ehllo world", the first x takes the h, the second the l, P puts that l back and the last x takes it.
    assert.equal(subject.value, "elo world");
});

test("keys that arrive in a macro replay come after it, and those of the first step do too", async () => {
    const { subject, queue, let_in, press, finish } = await open(undefined, "abcdefghij");
    press("qaxxq");
    await settle();
    assert.equal(subject.value, "cdefghij");
    let_in("exec");
    queue.push(() => void press("~"), () => void press("l"), () => void press("~"));
    press("2@a");
    await finish();
    assert.equal(subject.value, "GhIj");
});

test("a put that ends in the middle of a key does not end the turn of that key", async () => {
    const compose = compose_window(1);
    const window = compose.window as never;
    const { subject } = compose.fields;
    subject.value = "abc";
    subject.setSelectionRange(0, 0);
    compose.focus("subject");
    const vim = create_field_vim<never>({ set_label() {}, replay() {}, focus_field() {}, wrapped_rows: () => true });
    vim.enter(window, false);
    vim.press(window, key_event("x"), false, []);
    // The app settles promises when an event that came in the middle of a key is done. Node does it on request, outside a promise callback.
    setFlagsFromString("--allow-natives-syntax");
    const settle_promises = new Function("%PerformMicrotaskCheckpoint()") as () => void;
    let waits: boolean | undefined;
    await new Promise<void>((resolve, reject) => void setImmediate(() => {
        try {
            vim.take_turn(window, key_event("p"), () => {
                vim.press(window, key_event("p"), false, []);
                settle_promises();
                assert.equal(subject.value, "bac");
                waits = vim.take_turn(window, key_event("x"), () => {});
            });
            resolve();
        } catch (error) {
            reject(error as Error);
        }
    }));
    assert.equal(waits, true);
});

test("Escape that arrives inside the first step of a macro stops the macro", async () => {
    const { subject, queue, let_in, press, finish } = await open(undefined, "abcdefgh");
    press("qaxxq");
    await settle();
    let_in("exec");
    queue.push(() => void press("<Esc>"));
    press("3@a");
    await finish();
    assert.equal(subject.value, "defgh");
});

test("Escape for an open address popup and a key outside the fields are Thunderbird's at once, also inside an edit", async () => {
    const { compose, subject, queue, let_in, press, finish } = await open();
    let_in("exec");
    const cancelled: boolean[] = [];
    queue.push(() => {
        compose.fields.to.popupOpen = true;
        compose.focus("to");
        cancelled.push(compose.press("Escape").cancelled);
        compose.focus("from");
        cancelled.push(compose.press("ArrowDown").cancelled);
        compose.focus("subject");
    });
    press("x");
    await finish();
    assert.deepEqual(cancelled, [false, false]);
    assert.equal(subject.value, "ello world");
});

test("a macro records keys that arrived inside another one once and in order", async () => {
    const { subject, queue, let_in, press, finish } = await open(undefined, "abcdefghij");
    press("qa");
    let_in("exec");
    queue.push(() => void press("lxq"));
    press("x");
    await finish();
    assert.equal(subject.value, "bdefghij");
    press("0@a");
    await finish();
    assert.equal(subject.value, "dfghij");
});

test("a key that throws leaves the window reading keys", async () => {
    const { compose, subject, press, finish } = await open();
    const { document } = compose.window;
    const focused = document.activeElement;
    let throws = false;
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => { if (throws) throw new TypeError("can't access dead object"); return focused; } });
    const own = document.getElementById;
    // The status text is written at the end of a refused key, outside the guards of the session.
    document.getElementById = ((id: string) => { if (id === "statusText") throw new Error("no status bar"); return own(id); }) as typeof own;
    assert.throws(() => press("u"), /no status bar/);
    document.getElementById = own;
    throws = true;
    assert.throws(() => press("x"));
    throws = false;
    press("xx");
    await finish();
    assert.equal(subject.value, "llo world");
});

test("a held key that throws does not stop the ones after it", async (context) => {
    const { compose, subject, queue, let_in, press, finish } = await open();
    const warn = context.mock.method(console, "warn", () => {});
    const { document } = compose.window;
    const own = document.getElementById;
    document.getElementById = ((id: string) => { if (id === "statusText") throw new Error("no status bar"); return own(id); }) as typeof own;
    let_in("exec");
    // The first u takes the x back. The second finds nothing to undo and throws on its way to the status text.
    queue.push(() => void press("uuxx"));
    press("x");
    document.getElementById = own;
    await finish();
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(subject.value, "llo world");
    press("x");
    assert.equal(subject.value, "lo world");
});

test("letters typed right after a jump go to the new field, from inside the edit before it and from inside the focus call", async () => {
    for (const in_focus of [false, true]) {
        const { compose, subject, queue, let_in, press, finish } = await open();
        const { to } = compose.fields;
        if (in_focus) {
            const own = compose.window.showAndFocusAddressRow;
            compose.window.showAndFocusAddressRow = (row) => (own(row), press("ann"), undefined);
            press("xgt");
        } else {
            let_in("exec");
            queue.push(() => void press("gtann"));
            press("x");
        }
        await finish();
        assert.deepEqual([subject.value, to.value], ["ello world", "ann"]);
        assert.match(compose.label()!, /INSERT/);
        end_runtime();
        end_runtime = () => {};
    }
});

test("a key that arrives while the letters after a jump go in comes after them, also inside the last one", async () => {
    for (const inside_nth of [1, 3]) {
        const { compose, queue, let_in, press, finish } = await open();
        const { to } = compose.fields;
        const own = to.exec;
        let typed = 0;
        to.exec = (command, text) => {
            if (++typed === inside_nth) press("d");
            return own(command, text);
        };
        let_in("exec");
        queue.push(() => void press("gtabc"));
        press("x");
        await finish();
        assert.equal(to.value, "abcd");
        end_runtime();
        end_runtime = () => {};
    }
});

const LEAVING_VIM: [name: string, keys: string][] = [
    ["Escape, a jump and a name", "<Esc>gtann"],
    ["Escape and letters with no jump", "<Esc>xdwann"],
    ["Escape, i and letters", "<Esc>xiann"],
    ["a jump, a name, Escape and letters", "gtann<Esc>xdw"],
    ["a jump and then the letters of another", "gtgsZ"],
    ["two jumps with Escape between them", "gtann<Esc>gsZ"],
    ["Escape and two jumps with Escape between them", "<Esc>gtann<Esc>gsZ"],
];
for (const [name, keys] of LEAVING_VIM) {
    test(`${name}: the same result inside an edit and behind a put as typed slowly`, async () => {
        for (const first of ["x", "p"]) {
            const type = async (is_fast: boolean) => {
                const { compose, subject, queue, let_in, press, finish } = await open();
                press("x");
                await settle();
                if (is_fast && first === "x") {
                    let_in("exec");
                    queue.push(() => void press(keys));
                }
                press(first);
                if (!is_fast) await settle();
                if (!is_fast || first === "p") press(keys);
                await finish();
                const end = { subject: subject.value, to: compose.fields.to.value, recipients: compose.recipients, focus: compose.window.document.activeElement?.id, label: compose.label() };
                end_runtime();
                end_runtime = () => {};
                return end;
            };
            assert.deepEqual(await type(true), await type(false), `behind ${first}`);
        }
    });
}

test("a Backspace among the letters after a jump takes the letter before it", async () => {
    const { compose, queue, let_in, press, finish } = await open();
    let_in("exec");
    queue.push(() => void press("gtab<BS>c"));
    press("x");
    await finish();
    assert.equal(compose.fields.to.value, "ac");
});

test("Escape in the middle of an edit leaves vim mode after it, and i then types", async () => {
    const { compose, subject, queue, let_in, press, finish } = await open();
    let_in("exec");
    queue.push(() => void press("<Esc>xiab"));
    press("x");
    await finish();
    assert.equal(subject.value, "abello world");
    assert.match(compose.label()!, /INSERT/);
});

test("a focus that moves by itself drops the keys that waited in the old field and keeps those of the new one", async () => {
    const { compose, subject, queue, let_in, press, finish } = await open();
    const { to } = compose.fields;
    to.value = "ann";
    to.setSelectionRange(0, 0);
    let_in("exec");
    queue.push(() => {
        press("x");
        compose.focus("to");
        press("x");
    });
    press("x");
    await finish();
    assert.equal(to.value, "nn");
    assert.equal(subject.value.length, "hello world".length - 1);
});

test("a window that closes in the middle of an edit runs none of the keys that waited, and no late menu update", async () => {
    const { runtime, compose, subject, queue, let_in, press, finish } = await open();
    let updates = 0;
    Object.assign(compose.window, { goUpdateGlobalEditMenuItems: () => void updates++ });
    let_in("exec");
    queue.push(() => {
        press("xgt");
        compose.fire("commandupdate", { target: { id: "editMenuCommandSetAll" }, stopImmediatePropagation() {} });
        runtime.listener()!.onUnloadWindow(compose.window);
    });
    press("x");
    await finish();
    assert.equal(subject.value, "ello world");
    assert.equal(compose.window.document.activeElement, subject);
    assert.equal(updates, 0);
});

test("a key in one window does not hold the keys of another", async () => {
    const [first, second] = [compose_window(1), compose_window(2)];
    const { subject, queue, let_in, press, finish } = await open([first, second]);
    let_in("exec");
    let inside = "";
    queue.push(() => {
        press("x");
        press_one(second, "x");
        inside = second.fields.subject.value;
    });
    press("x");
    await finish();
    assert.equal(inside, "ello world");
    assert.equal(subject.value, "llo world");
});

for (const [key, later] of [["<C-Enter>", "x"], ["<C-z>", "x"], ["<Tab>", "x"], ["<C-s>", "x"]] as const) {
    test(`${key} in the middle of an edit does nothing, then and later`, async () => {
        const { runtime, compose, subject, queue, let_in, press, finish } = await open();
        let_in("exec");
        let cancelled: boolean | undefined;
        queue.push(() => {
            cancelled = press(key)[0]!.cancelled;
            press(later);
        });
        press("x");
        await finish();
        assert.equal(cancelled, true);
        assert.equal(subject.value, "llo world");
        assert.deepEqual([compose.commands, runtime.emitted], [[], []]);
        // The next one is Thunderbird's again.
        assert.equal(press(key)[0]!.cancelled, false);
    });
}

test("Tab in the middle of an edit that starts typing does not move the focus later", async () => {
    const { compose, subject, queue, let_in, press, finish } = await open();
    let_in("exec");
    queue.push(() => void press("a<Tab>b"));
    press("cw");
    await finish();
    assert.equal(subject.value, "ab world");
    assert.equal(compose.window.document.activeElement, subject);
});

test("a send bound to a chord does not run late", async () => {
    const { compose, queue, let_in, press, finish } = await open(undefined, undefined, compose_tree({ "<C-y>": { id: "compose.send" } }));
    let_in("exec");
    queue.push(() => void press("<C-y>"));
    press("x");
    await finish();
    assert.deepEqual(compose.commands, []);
    press("<C-y>");
    compose.run_timers();
    assert.deepEqual(compose.commands, ["cmd_sendWithCheck"]);
});

test("Ctrl+W in the middle of an edit is Thunderbird's at once", async () => {
    const { queue, let_in, press, finish } = await open();
    let_in("exec");
    let cancelled: boolean | undefined;
    queue.push(() => void (cancelled = press("<C-w>")[0]!.cancelled));
    press("x");
    await finish();
    assert.equal(cancelled, false);
});

test("a dead key and the keys of a composition never wait", async () => {
    const { compose, subject, queue, let_in, press, finish } = await open();
    let_in("exec");
    const cancelled: boolean[] = [];
    queue.push(() => void cancelled.push(...[["Dead", false], ["Process", false], ["a", true]].map(([key, isComposing]) => compose.press(key as string, { isComposing: isComposing as boolean }).cancelled)));
    press("x");
    await finish();
    assert.deepEqual(cancelled, [false, false, false]);
    assert.equal(subject.value, "ello world");
});

test("the Edit menu updates that look at Paste wait during a key and run once after it, and no other update does", async () => {
    const { compose, queue, let_in, press } = await open();
    let updates = 0;
    Object.assign(compose.window, { goUpdateGlobalEditMenuItems: () => void updates++ });
    const update = (id: string) => {
        let stopped = false;
        compose.fire("commandupdate", { target: { id }, stopImmediatePropagation: () => void (stopped = true) });
        return stopped;
    };
    const ids = ["globalEditMenuItems", "editMenuCommandSetAll", "selectEditMenuItems", "undoEditMenuItems"];
    assert.deepEqual(ids.map(update), [false, false, false, false]);
    const inside: boolean[][] = [];
    let_in("exec");
    for (let nth = 0; nth < 2; nth++) queue.push(() => void inside.push(ids.map(update)));
    press("xx");
    assert.deepEqual(inside, [[true, true, false, false], [true, true, false, false]]);
    assert.equal(updates, 0);
    compose.run_timers();
    assert.equal(updates, 1);
    compose.run_timers();
    assert.equal(updates, 1);
    queue.push(() => void update(ids[1]!));
    press("x");
    compose.run_timers();
    assert.equal(updates, 2);
});

// A body whose first block wraps into "abcdefghij", "klmnopqrst", "uvwxy", with vim on Escape and the caret on the d.
async function open_wrapped_body() {
    const compose = compose_window(1, "<div>abcdefghijklmnopqrstuvwxy</div><div>0123456789ABCDE</div>");
    const body = compose.body!;
    wrap_rows(body, 10);
    end_runtime = (await setup([compose], { vim_on_escape: true })).done;
    body.window.getSelection()!.collapse(body.document.body.firstElementChild!.firstChild, 3);
    compose.press("n", { altKey: true });
    const press = (keys: string) => keys_of(keys).map((key) => press_one(compose, key));
    const at = () => {
        const { focusNode, focusOffset } = body.window.getSelection()!;
        return (focusNode as Text).data[focusOffset];
    };
    const finish = async () => {
        for (let turn = 0; turn < 5; turn++) (await settle(), compose.run_timers());
    };
    return { body, press, at, finish };
}

// The x keeps the key turn open while the rest of the burst arrives.
const BODY_BURSTS = [
    ["row and g motions", "jjjg$k", "y"],
    ["j right after the Escape that ends an insert", "i<Esc>j", "n"],
    ["j right after an Escape that starts vim again", "<Esc>i<Esc>j", "n"],
] as const;

for (const [name, burst, wanted] of BODY_BURSTS) {
    test(`${name}: keys that waited move by wrapped row in the body`, async () => {
        const { body, press, at, finish } = await open_wrapped_body();
        let waited: boolean[] = [];
        body.after_edit = () => {
            body.after_edit = undefined;
            waited = press(burst).map((event) => event.cancelled);
        };
        press("x");
        await finish();
        assert.deepEqual(waited, keys_of(burst).map(() => true));
        assert.equal(at(), wanted);
    });
}
