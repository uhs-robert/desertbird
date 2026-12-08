// The hand-over of a `]` or `[` hold across a message load in a message window: the record a held `step.message` leaves in the background, and the one `body.resume` of the next document that takes it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_body_requests } from "../src/background/body_requests.ts";
import type { BodyRequestApi } from "../src/background/body_requests.ts";
import type { Registry } from "../vendor/desertfox/registry/define.ts";
import { MESSAGE_WINDOW_TYPE } from "../src/background/window_types.ts";

const WINDOW = 7;
const TAB = 3;
const in_window = { tab: { id: TAB, windowId: WINDOW } };

function setup(ran: (command: string) => boolean = () => true) {
    const loaded: number[] = [];
    let displayed: (tab: { id?: number; windowId?: number }) => void = () => {};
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
    const resume = (sender: { tab?: { id?: number; windowId?: number } } = in_window) => handle({ type: "body.resume" }, sender);
    return { step, resume, loaded, display: (tab = in_window.tab) => displayed(tab), set_window_type: (type: string) => void (window_type = type) };
}

test("a held step leaves its group for the next document of the tab, which takes it once", async () => {
    const { step, resume } = setup();
    await step();
    assert.deepEqual(await resume(), ["]"]);
    assert.equal(await resume(), null, "a second document gets nothing");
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

    const other_tree = setup();
    await other_tree.step();
    other_tree.set_window_type("normal");
    assert.equal(await other_tree.resume(), null, "a document on the message keys does not take a window hold");
});

test("only a held step.message leaves a record", async () => {
    const { step, resume } = setup();
    await step(null);
    await step([]);
    await step([1]);
    await step(["z"], "zoom.by");
    assert.equal(await resume(), null);
});

test("a record runs out after 3 s, and the panel it kept up at the load then ends", async (context) => {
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

test("a second held step during the load keeps the first record, and one document takes it", async () => {
    const both_run = setup();
    await Promise.all([both_run.step(), both_run.step()]);
    assert.deepEqual(await both_run.resume(), ["]"]);
    assert.equal(await both_run.resume(), null);

    // The first step loads, the second finds no later message. The refusal must not take the hold from the document the first one loads.
    let calls = 0;
    const second_refused = setup(() => calls++ === 0);
    await second_refused.step();
    await second_refused.step();
    assert.deepEqual(await second_refused.resume(), ["]"]);
});
