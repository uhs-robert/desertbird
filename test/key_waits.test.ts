import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMAND_WAIT_MS, create_key_waits } from "../src/background/key_waits.ts";
import { jump_command_ids, registry } from "../src/background/commands/index.ts";
import { opens_folder } from "../src/shared/protocol.ts";
import type { KeysInvocation } from "../src/shared/protocol.ts";

function deferred() {
    let resolve!: (value: boolean) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<boolean>((on_resolve, on_reject) => ((resolve = on_resolve), (reject = on_reject)));
    return { promise, resolve, reject };
}

/** Key waits over promises the test settles: `ran` ends the command and `listed` ends the wait for the list. `late` fires the time limit. */
function setup({ dropped = true } = {}) {
    const log: string[] = [];
    const ran = deferred();
    const listed = deferred();
    let time = 50_000;
    let limit: { run: () => void; ms: number } | null = null;
    const waits = create_key_waits({
        run: (invocation) => (log.push(`run ${invocation.command}`), ran.promise),
        opens_folder: ({ command }) => command === "folder.open",
        list_ready: (window_id) => (log.push(`list ${window_id}`), listed.promise),
        settled: async ({ waitId, ok }) => (log.push(`settled ${waitId} ${ok}`), dropped),
        say_keys_dropped: (window_id) => void log.push(`say ${window_id}`),
        now: () => time,
        timers: { set: (run, ms) => (limit = { run, ms }), clear: () => void (limit = null) },
    });
    return { log, waits, ran, listed, limit: () => limit, late: () => limit?.run(), advance: (ms: number) => void (time += ms) };
}

const invocation = (command: string, waitId?: number): KeysInvocation => ({ command, args: {}, count: 1, windowId: 7, messageIds: [], ...(waitId !== undefined && { waitId }) });

test("a folder jump settles once the command ran and the list is ready", async () => {
    const { log, waits, ran, listed, limit } = setup({ dropped: false });
    const done = waits.run(invocation("folder.open", 3));
    assert.equal(limit()?.ms, COMMAND_WAIT_MS);
    ran.resolve(true);
    await new Promise(setImmediate);
    assert.deepEqual(log, ["run folder.open", "list 7"]);
    listed.resolve(true);
    await done;
    assert.deepEqual(log.slice(2), ["settled 3 true"]);
    assert.equal(limit(), null, "no timer is left");
});

test("another command settles as soon as it ran, and a command no key waits for settles nothing", async () => {
    const waited = setup({ dropped: false });
    waited.ran.resolve(true);
    await waited.waits.run(invocation("msg.delete", 4));
    assert.deepEqual(waited.log, ["run msg.delete", "settled 4 true"]);
    const plain = setup();
    plain.ran.resolve(true);
    await plain.waits.run(invocation("folder.open"));
    assert.deepEqual([plain.log, plain.limit()], [["run folder.open"], null]);
});

test("a failed command settles as failed, with no second message and no wait for the list", async () => {
    const { log, waits, ran } = setup();
    ran.resolve(false);
    await waits.run(invocation("folder.open", 5));
    assert.deepEqual(log, ["run folder.open", "settled 5 false"]);
});

test("a throw in the command or in the wait for the list still settles, as failed", async () => {
    const command = setup();
    command.ran.reject(new Error("no window"));
    await assert.rejects(command.waits.run(invocation("folder.open", 6)), /no window/);
    assert.deepEqual(command.log, ["run folder.open", "settled 6 false"]);
    const list = setup();
    list.ran.resolve(true);
    list.listed.reject(new Error("no mail tab"));
    await assert.rejects(list.waits.run(invocation("folder.open", 6)), /no mail tab/);
    assert.deepEqual([list.log.at(-1), list.limit()], ["settled 6 false", null]);
});

test("a list that never gets ready fails the jump", async () => {
    const { log, waits, ran, listed } = setup();
    ran.resolve(true);
    listed.resolve(false);
    await waits.run(invocation("folder.open", 6));
    assert.deepEqual(log.at(-1), "settled 6 false");
});

test("the time limit settles once, says so, and the late end of the command changes nothing", async () => {
    const { log, waits, ran, late } = setup();
    const done = waits.run(invocation("folder.open", 8));
    late();
    await done;
    assert.deepEqual(log, ["run folder.open", "settled 8 false", "say 7"]);
    ran.reject(new Error("too late"));
    await new Promise(setImmediate);
    assert.equal(log.filter((line) => line.startsWith("settled")).length, 1);
});

test("after a pause, an end that is handled before the overdue timer is late all the same, for a jump and for a replayed command", async () => {
    for (const [command, elapsed_ms, answers] of [
        ["folder.open", COMMAND_WAIT_MS, ["settled 8 false", "say 7"]],
        ["folder.open", COMMAND_WAIT_MS - 1, ["settled 8 true"]],
        ["msg.delete", COMMAND_WAIT_MS + 500, ["settled 8 false", "say 7"]],
    ] as const) {
        const { log, waits, ran, listed, late, advance } = setup({ dropped: elapsed_ms >= COMMAND_WAIT_MS });
        const done = waits.run(invocation(command, 8));
        advance(elapsed_ms);
        ran.resolve(true);
        listed.resolve(true);
        await new Promise(setImmediate);
        late();
        await done;
        assert.deepEqual(log.filter((line) => /^(settled|say)/.test(line)), answers, `${command} after ${elapsed_ms} ms`);
    }
});

test("a command that ran says so when the keys behind it were dropped", async () => {
    const { log, waits, ran } = setup();
    ran.resolve(true);
    await waits.run(invocation("msg.delete", 4));
    assert.deepEqual(log, ["run msg.delete", "settled 4 true", "say 7"]);
});

test("the time limit says nothing when no key was dropped", async () => {
    const { log, waits, late } = setup({ dropped: false });
    const done = waits.run(invocation("folder.open", 9));
    late();
    await done;
    assert.deepEqual(log, ["run folder.open", "settled 9 false"]);
});

test("the jump commands exist and focus the thread list, and an unread step counts only across all folders", () => {
    for (const id of jump_command_ids()) assert.ok(registry.get(id)?.needs?.includes("app.paneFocus"), id);
    const jumps = (command: string, args = {}) => opens_folder(jump_command_ids(), { command, args });
    assert.deepEqual([jumps("folder.open"), jumps("step.unread", { scope: "all_folders" }), jumps("step.unread", { scope: "folder" }), jumps("step.unread"), jumps("msg.delete")], [true, true, false, false, false]);
});
