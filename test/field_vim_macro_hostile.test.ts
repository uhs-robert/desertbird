// What the text of a run must never do. Any register can hold text of a received mail, so each claim has a test of its own on text that was written to break it, through the real runtime of the compose window with sending allowed.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { compose_tree, compose_window, setup } from "./support/compose_window.ts";
import type { FakeInput } from "./support/compose_window.ts";
import { stub_copy_encoder } from "./support/fake_body.ts";
import { key_event, settle, stop_clock } from "./support/macro_window.ts";
import { keys_of } from "../src/chrome/macro_keys.ts";

let stub: ReturnType<typeof stub_copy_encoder>;
let start_clock: () => void;
beforeEach(() => ((stub = stub_copy_encoder()), (start_clock = stop_clock())));
afterEach(() => (stub.restore(), start_clock()));

const BODY = "<div>first line of the draft</div><div>second line</div>";

const MOVES = /g[tcbsm]|<(?:S-)?Tab>|<CR>/;

// One compose window in vim mode, with spies on everything a run must not reach.
async function hostile_window(field: "subject" | "body" | "to" = "subject", keys: Parameters<typeof compose_tree>[0] = {}) {
    const compose = compose_window(1, BODY);
    // The runtime's stand-ins for Thunderbird have no clipboard, so the one of this file goes back in.
    const globals = globalThis as unknown as Record<"Cc" | "Ci" | "Cu" | "Services", object>;
    const { Cc, Ci, Cu, Services } = globals;
    const started = await setup([compose], { allow_send: true, tree: compose_tree(keys) });
    Object.assign(globals.Services, Services);
    Object.assign(globals, { Cc: { ...globals.Cc, ...Cc }, Ci: { ...globals.Ci, ...Ci }, Cu: { ...globals.Cu, ...Cu } });
    const dispatched: string[] = [];
    const spy = { dispatchEvent: (event: Event) => (dispatched.push(event.type), true) };
    const body = compose.body!;
    for (const target of [compose.window, compose.window.windowRoot, compose.window.document, compose.fields.subject, compose.fields.to, compose.fields.cc, compose.fields.bcc]) Object.assign(target, spy);
    Object.assign((body.window as unknown as { EventTarget: { prototype: object } }).EventTarget.prototype, spy);
    // The timers of the window clear a message, so the last one is kept here.
    const said: string[] = [];
    Object.defineProperty(compose.window.document.status, "textContent", { get: () => "", set: (text: string) => void (text && said.push(text)) });
    const { press } = compose;
    // As from the keyboard: a plain key, then time for what it started.
    const type = async (keys: string) => {
        for (const key of keys_of(keys)) {
            const { key: name, ctrlKey, shiftKey } = key_event(key);
            press(name, { ctrlKey, shiftKey });
            await settle();
        }
    };
    const { subject } = compose.fields;
    // Puts the text in register `a` as a user would: a yank of the line that holds it.
    async function hold(text: string): Promise<void> {
        compose.focus("subject");
        // The run before this one can have ended in any mode.
        while (/VIM/.test(compose.label()!)) await type("<Esc>");
        press("n", { altKey: true });
        subject.value = text;
        subject.setSelectionRange(0, 0);
        await type('"ay$');
        subject.value = "";
        await type('"aP');
        assert.equal(subject.value, text, "the register holds the text");
    }
    async function pump(turns = 60): Promise<void> {
        for (let turn = 0; turn < turns; turn++) {
            await settle();
            compose.run_timers();
        }
    }
    /** Runs the text in the field, and lets every timer of the window go off. */
    async function run(text: string, value = "draft text"): Promise<void> {
        await hold(text);
        subject.value = value;
        subject.setSelectionRange(0, 0);
        compose.focus(field);
        body.document.body.innerHTML = BODY;
        if (field === "body") body.select(body.document.body.firstChild!.firstChild!, 0);
        else (compose.fields[field] as FakeInput).value ||= value;
        started.emitted.length = started.reports.length = compose.commands.length = compose.revealed.length = said.length = dispatched.length = body.ran.length = 0;
        const { to, cc, bcc, body: body_field } = compose.fields;
        const began_in = compose.window.document.activeElement;
        await type("@a");
        await pump();
        // A run can go to the other fields, by the keys that say so, and to nothing else.
        const ended_in = compose.window.document.activeElement as object;
        assert.ok(ended_in === began_in || (MOVES.test(text) && [to, cc, bcc, subject, body_field].includes(ended_in as never)), `${JSON.stringify(text)} moved the focus`);
        assert.deepEqual(compose.recipients, [], `${JSON.stringify(text)} made a recipient`);
    }
    return { ...started, compose, body, dispatched, subject, type, run, hold, pump, press, status: () => said.at(-1) ?? "" };
}

const SENDS = ["<C-CR>", "<C-Enter>", "<c-return>", "i<C-CR>", "iHi<Esc><C-CR>", "v<C-Enter>", "R<C-CR>", "f<C-CR>", "d<C-CR>", '"<C-CR>', "gS", "igS<Esc>gS", "<A-CR>", "<C-S-CR>", "<M-CR>", "@<C-CR>"];
const CLOSES = ["q", "qq", "ZZ", "ZQ", ":wq<CR>", ":q!<CR>", "s", "e", "<C-w>", "<C-s>", "<A-F4>", "<Esc><Esc>q", "gq"];
// Every key a compose window binds, alone and after each prefix, plain and as notation.
const COMMANDS = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ?,.:;/!'`~$%&*()[]{}|\\"].flatMap((key) => [key, `g${key}`, `z${key}`, `,${key}`, `v${key}`, ` ${key}`, `<C-${key}>`, `<A-${key}>`]);
const FIELDS = ["subject", "body", "to"] as const;

test("no text sends the mail", async () => {
    for (const field of FIELDS) {
        const { compose, run, done } = await hostile_window(field);
        for (const text of SENDS) {
            await run(text);
            assert.deepEqual(compose.commands, [], `${field} ${text}`);
        }
        done();
    }
});

test("no text saves the draft or closes the window", async () => {
    for (const field of FIELDS) {
        const { compose, run, emitted, done } = await hostile_window(field);
        for (const text of CLOSES) {
            await run(text);
            assert.deepEqual([compose.commands, emitted], [[], []], `${field} ${text}`);
        }
        done();
    }
});

test("no text runs a command of DesertBird, opens its key panel or starts a sequence of the compose keys", async () => {
    for (const field of FIELDS) {
        const { compose, run, emitted, reports, done } = await hostile_window(field);
        for (const text of COMMANDS) {
            await run(text);
            assert.deepEqual([emitted, reports, compose.commands], [[], [], []], `${field} ${text}`);
            assert.ok(!compose.revealed.length || /^g[tcb]$/.test(text), `${field} ${text}`);
        }
        done();
    }
});

test("no text makes a run dispatch an event", async () => {
    for (const field of FIELDS) {
        const { run, dispatched, done } = await hostile_window(field);
        for (const text of [...SENDS, ...CLOSES, "xu<C-r>", "ia<CR>b<S-CR>c<BS><Del><Left><Tab><Esc>u", "yyp3.J"]) {
            await run(text);
            assert.deepEqual(dispatched, [], `${field} ${text}`);
        }
        done();
    }
});

test("q in a run stops it, so no text starts a recording", async () => {
    const { compose, run, status, subject, done } = await hostile_window();
    await run("xqbx");
    assert.match(status(), /stopped at q/);
    assert.equal(subject.value, "raft text");
    assert.doesNotMatch(compose.label()!, /recording/);
    done();
});

test("no text leaves vim mode", async () => {
    const { compose, run, subject, done } = await hostile_window();
    await run("<Esc><Esc><C-[>x");
    assert.equal(subject.value, "raft text");
    assert.match(compose.label()!, /VIM \[N\]/);
    done();
});

test("a text over the length cap does not start", async () => {
    const { run, status, subject, done } = await hostile_window();
    await run("x".repeat(10_001));
    assert.match(status(), /too long to run/);
    assert.equal(subject.value, "draft text");
    done();
});

test("a text that runs itself for ever is stopped, whether it does so at its end or in the middle", async () => {
    for (const text of ["lh@a", "lh@ax", "@a", "@a@a", "lh@@", "lh10000@a"]) {
        const { run, pump, status, done } = await hostile_window();
        await run(text);
        for (let turn = 0; turn < 50 && !/ran too long/.test(status()); turn++) await pump();
        assert.match(status(), /ran too long/, text);
        done();
    }
});

test("a count over the cap stops the run before its command, wherever it is typed", async () => {
    for (const [text, value] of [["1001x", "a".repeat(3000)], ["40d40l", "a".repeat(3000)], ["99999p", "ab"], ["99999@a", "ab"], ["1001ix<Esc>", "ab"], ["v1001lx", "a".repeat(3000)]] as const) {
        const { run, status, subject, done } = await hostile_window();
        await run(text, value);
        assert.match(status(), /count is too large/, text);
        assert.equal(subject.value, value, text);
        done();
    }
});

test("a put that would grow the field past the cap is stopped before it, and so is a loop of small ones", async () => {
    const { run, status, subject, done, pump, compose } = await hostile_window();
    stub.clipboard.flavors = new Map([["text/plain", "y".repeat(200_000)]]);
    for (const text of ['"+p', '"+P', 'v"+p']) {
        await run(text, "ab");
        assert.match(status(), /too much text/, text);
        assert.equal(subject.value, "ab", text);
    }
    stub.clipboard.flavors = new Map([["text/plain", "y".repeat(2000)]]);
    await run('60"+p', "ab");
    assert.match(status(), /too much text/);
    assert.equal(subject.value, "ab");
    await run('"+p@a', "ab");
    for (let turn = 0; turn < 20 && !/too much text/.test(status()); turn++) await pump();
    assert.match(status(), /too much text/);
    assert.ok(subject.value.length > 90_000 && subject.value.length <= 100_002, String(subject.value.length));
    // The growth is counted for a run, not for ever.
    compose.focus("subject");
    await run("x", "ab");
    assert.equal(subject.value, "b");
    done();
});

test("typing in a run is under the same cap, with the count of its insert", async () => {
    const { run, status, subject, done } = await hostile_window();
    await run(`i${"y".repeat(150)}<Esc>1000i${"z".repeat(150)}<Esc>`, "ab");
    assert.match(status(), /too much text/);
    assert.equal(subject.value.length, 302);
    done();
});

test("a repeat that would grow the field past the cap is stopped before it", async () => {
    const { run, status, subject, done } = await hostile_window();
    stub.clipboard.flavors = new Map([["text/plain", "y".repeat(500)]]);
    await run('"+p1000.', "ab");
    assert.match(status(), /too much text/);
    assert.equal(subject.value.length, 502);
    done();
});

test("a compose key typed in a run makes no recipient of the text the run left, and nothing after it is done", async () => {
    for (const keys of ["gsx", "gmx", "gSx", "gtgsx"]) for (const text of ["bob@example.org", ""]) {
        const { compose, hold, type, pump, emitted, done } = await hostile_window("to");
        await hold(`"+Pgt${text}<Esc>`);
        stub.clipboard.flavors = new Map([["text/plain", "+"]]);
        stub.clipboard.on_read = () => {
            stub.clipboard.on_read = undefined;
            for (const key of keys) compose.press(key);
        };
        await type("@a");
        await pump();
        const { to, subject } = compose.fields;
        assert.deepEqual([compose.recipients, emitted], [[], []], keys);
        if (text) assert.deepEqual([to.value, compose.window.document.activeElement === to, compose.commands], [text, true, []], keys);
        else if (keys === "gsx") assert.equal(compose.window.document.activeElement, subject, "with nothing unfinished the jump goes on");
        done();
    }
});

test("a jump or a send on Ctrl+G or Alt+G, typed in a run, is dropped over an unfinished address as on any other key", async () => {
    const actions = { jump: { id: "compose.focus", args: { field: "subject" } }, send: { id: "compose.send" } } as const;
    for (const [what, action] of Object.entries(actions)) for (const [bound, modifier] of [["<A-g>", { altKey: true }], ["<C-g>", { ctrlKey: true }]] as const) for (const text of ["bob@example.org", ""]) {
        const { compose, hold, type, pump, done } = await hostile_window("to", { [bound]: action });
        await hold(`"+Pgt${text}<Esc>`);
        stub.clipboard.flavors = new Map([["text/plain", "+"]]);
        stub.clipboard.on_read = () => {
            stub.clipboard.on_read = undefined;
            compose.press("g", modifier);
        };
        await type("@a");
        await pump();
        const { to, subject } = compose.fields;
        assert.deepEqual(compose.recipients, [], `${what} ${bound}`);
        if (text) assert.deepEqual([to.value, compose.window.document.activeElement === to, compose.commands], [text, true, []], `${what} ${bound}`);
        else assert.ok(what === "jump" ? compose.window.document.activeElement === subject : compose.commands.length === 1, `${what} ${bound} works with nothing unfinished`);
        done();
    }
});

test("gg typed in a run still goes to vim over an unfinished address", async () => {
    const { compose, hold, type, pump, done } = await hostile_window("to");
    await hold('"+Pgtabc<Esc>');
    stub.clipboard.flavors = new Map([["text/plain", "+"]]);
    stub.clipboard.on_read = () => {
        stub.clipboard.on_read = undefined;
        for (const key of "ggx") compose.press(key);
    };
    await type("@a");
    await pump();
    assert.equal(compose.fields.to.value, "bc");
    done();
});
