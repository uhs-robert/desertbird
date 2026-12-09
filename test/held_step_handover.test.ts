// The hand-over of a `]` or `[` hold across a message load in a message window: the record a held `step.message` leaves in the background, and the `body.tree` answer of the next document that takes it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_body_requests } from "../src/background/body_requests.ts";
import type { BodyRequestApi } from "../src/background/body_requests.ts";
import type { Registry } from "../vendor/desertfox/registry/define.ts";
import { MESSAGE_WINDOW_TYPE } from "../src/background/window_types.ts";

const WINDOW = 7;
const TAB = 3;
const in_window = { tab: { id: TAB, windowId: WINDOW } };
type Sender = { tab?: { id?: number; windowId?: number } };

function setup(ran: (command: string) => boolean = () => true) {
    const loaded: number[] = [];
    let displayed: (tab: { id?: number; windowId?: number; type?: string }) => void = () => {};
    let window_type = MESSAGE_WINDOW_TYPE;
    const api = {
        messageDisplay: { getDisplayedMessages: async () => [{ id: 1 }], onMessageDisplayed: { addListener: (listener: typeof displayed) => void (displayed = listener) } },
        windows: { get: async () => ({ type: window_type }) },
    } as unknown as BodyRequestApi;
    const handle = create_body_requests({
        registry: {} as Registry,
        api,
        allowed: async () => new Set(["step.message", "zoom.by"]),
        which_key: { on_body_pending: async () => {}, message_loaded: (window_id) => void loaded.push(window_id) },
        run: async (invocation) => ran(invocation.command),
    });
    const step = (held: unknown = ["]"], command = "step.message", sender = in_window) => handle({ type: "body.invoke", command, args: { direction: "next", unread: true }, count: 1, held }, sender);
    const tree_answer = (sender: Sender = in_window) => handle({ type: "body.tree" }, sender);
    // The held group of a new document's `body.tree` answer, or null with none.
    const resume = async (sender: Sender = in_window) => ((await tree_answer(sender)) as { held?: string[] }).held ?? null;
    const report = (held: boolean, sender = in_window) => handle({ type: "body.pending", keys: held ? ["]"] : [], ...(held && { held }) }, sender);
    return { step, tree_answer, resume, report, loaded, display: (tab: { id?: number; windowId?: number; type?: string } = in_window.tab) => displayed(tab), set_window_type: (type: string) => void (window_type = type) };
}

test("a held step leaves its group for the next document of the tab, which gets it with its tree", async () => {
    const { step, tree_answer } = setup();
    assert.deepEqual(await tree_answer(), { tree: "window_tree" }, "no step, no hold");
    await step();
    assert.deepEqual(await tree_answer(), { tree: "window_tree", held: ["]"] });
    assert.deepEqual(await tree_answer(), { tree: "window_tree" }, "a second document gets nothing");
});

test("the record reaches no other tab, no other window and no other tree", async () => {
    const other_tab = setup();
    await other_tab.step();
    assert.equal(await other_tab.resume({ tab: { id: 4, windowId: WINDOW } }), null);
    assert.equal(await other_tab.resume({}), null, "a sender with no tab");
    assert.deepEqual(await other_tab.resume(), ["]"], "the tab that stepped still takes it");

    const other_window = setup();
    await other_window.step();
    assert.equal(await other_window.resume({ tab: { id: TAB, windowId: 8 } }), null);
    assert.deepEqual(other_window.loaded, [WINDOW], "the panel the load kept up closes");

    const other_tree = setup();
    await other_tree.step();
    other_tree.set_window_type("normal");
    assert.deepEqual(await other_tree.tree_answer(), { tree: "message_tree" }, "a document on the message keys does not take a window hold");
    assert.deepEqual(other_tree.loaded, [WINDOW]);
});

test("only a held step.message leaves a record", async () => {
    const { step, resume } = setup();
    await step(null);
    await step([]);
    await step([1]);
    await step(["z"], "zoom.by");
    assert.equal(await resume(), null);
});

test("a record runs out 3 s after its last step, and the panel it kept up at the load then ends", async (context) => {
    context.mock.timers.enable({ apis: ["Date"], now: 1000 });
    const { step, resume, loaded, display } = setup();
    await step();
    context.mock.timers.tick(2000);
    display();
    assert.deepEqual(loaded, [], "the load inside the 3 s keeps the panel");
    context.mock.timers.tick(1000);
    assert.equal(await resume(), null);
    assert.deepEqual(loaded, [WINDOW]);
    display();
    assert.deepEqual(loaded, [WINDOW, WINDOW], "with the record gone a load ends the panel again");
});

test("a load event that comes after the new document took the hold leaves the panel up", async () => {
    const { step, resume, loaded, display } = setup();
    await step();
    assert.deepEqual(await resume(), ["]"]);
    display();
    assert.deepEqual(loaded, []);
});

test("a load in another tab of the window still ends the panel", async () => {
    const { step, loaded, display } = setup();
    await step();
    display({ id: 4, windowId: WINDOW });
    assert.deepEqual(loaded, [WINDOW]);
});

test("a refused or failed step leaves no record, so a later load starts with no hold", async () => {
    const { step, resume } = setup(() => false);
    await step();
    assert.equal(await resume(), null);
});

test("a second held step during the load owes the last document the hold too, whether or not the middle one asked", async () => {
    const both_asked = setup();
    await Promise.all([both_asked.step(), both_asked.step()]);
    assert.deepEqual(await both_asked.resume(), ["]"], "the middle document");
    assert.deepEqual(await both_asked.resume(), ["]"], "the last document");
    assert.equal(await both_asked.resume(), null, "nothing is owed after that");

    // The first step loads, the second finds no later message. The refusal takes back its own share only.
    let calls = 0;
    const second_refused = setup(() => calls++ === 0);
    await second_refused.step();
    await second_refused.step();
    assert.deepEqual(await second_refused.resume(), ["]"]);
    assert.equal(await second_refused.resume(), null);
});

test("a step from the document that took the hold owes the next document again", async () => {
    const { step, resume } = setup();
    await step();
    assert.deepEqual(await resume(), ["]"]);
    await step();
    assert.deepEqual(await resume(), ["]"]);
});

test("a report with no hold from the tab ends the record: Escape in the old document before the load", async () => {
    const escaped = setup();
    await escaped.step();
    await escaped.report(true);
    await escaped.report(false);
    assert.equal(await escaped.resume(), null);

    const held_report = setup();
    await held_report.step();
    await held_report.report(true);
    assert.deepEqual(await held_report.resume(), ["]"], "a held report keeps it");

    const other_tab = setup();
    await other_tab.step();
    await other_tab.report(false, { tab: { id: 4, windowId: WINDOW } });
    assert.deepEqual(await other_tab.resume(), ["]"], "another tab's report leaves it");
});

test("an Escape report that comes while the step's invoke still waits on the window ends the record", async () => {
    let window_read: (window: { type: string }) => void = () => {};
    const loaded: number[] = [];
    const handle = create_body_requests({
        registry: {} as Registry,
        api: { messageDisplay: { getDisplayedMessages: async () => [{ id: 1 }] }, windows: { get: () => new Promise((resolve) => (window_read = resolve)) } } as unknown as BodyRequestApi,
        allowed: async () => new Set(["step.message"]),
        which_key: { on_body_pending: async () => {}, message_loaded: (window_id) => void loaded.push(window_id) },
        run: async () => true,
    });
    const invoked = handle({ type: "body.invoke", command: "step.message", args: {}, count: 1, held: ["]"] }, in_window);
    await handle({ type: "body.pending", keys: [] }, in_window);
    window_read({ type: MESSAGE_WINDOW_TYPE });
    await invoked;
    const answer = handle({ type: "body.tree" }, in_window);
    window_read({ type: MESSAGE_WINDOW_TYPE });
    assert.deepEqual(await answer, { tree: "window_tree" });
});

test("a step that never runs (a gone window, a command not bound) or that Thunderbird refuses takes its share back", async () => {
    // The first held step runs and fills the record. Only the second one meets the refusal, so its share is gone only if it gives it back: two asks then find one share, not two.
    const second_steps: Record<string, { window?: () => Promise<unknown>; allowed?: () => Promise<ReadonlySet<string>>; run?: () => Promise<boolean> }> = {
        "a gone window": { window: () => Promise.reject(new Error("gone")) },
        "a window of another kind": { window: async () => ({ type: "messageCompose" }) },
        "a command not bound": { allowed: async () => new Set() },
        "a step Thunderbird refuses": { run: async () => false },
    };
    for (const [what, second] of Object.entries(second_steps)) {
        let window_reads = 0;
        let allowed_reads = 0;
        let runs = 0;
        const handle = create_body_requests({
            registry: {} as Registry,
            api: { messageDisplay: { getDisplayedMessages: async () => [] }, windows: { get: () => (window_reads++ === 1 && second.window ? second.window() : Promise.resolve({ type: MESSAGE_WINDOW_TYPE })) } } as unknown as BodyRequestApi,
            allowed: () => (allowed_reads++ === 1 && second.allowed ? second.allowed() : Promise.resolve(new Set(["step.message"]))),
            run: () => (runs++ === 1 && second.run ? second.run() : Promise.resolve(true)),
        });
        for (let step = 0; step < 2; step++) await handle({ type: "body.invoke", command: "step.message", args: {}, count: 1, held: ["]"] }, in_window);
        const held_of = async () => ((await handle({ type: "body.tree" }, in_window)) as { held?: string[] }).held;
        assert.deepEqual([await held_of(), await held_of()], [["]"], undefined], what);
    }
});

test("a load in a message tab or a message window ends no panel: the window handler that takes their keys ends its own", () => {
    const { loaded, display } = setup();
    display({ id: TAB, windowId: WINDOW, type: "messageDisplay" });
    assert.deepEqual(loaded, []);
    display({ id: TAB, windowId: WINDOW, type: "mail" });
    assert.deepEqual(loaded, [WINDOW], "the mail tab's pane still ends the panel of its body script");
});
