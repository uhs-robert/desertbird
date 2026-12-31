import assert from "node:assert/strict";
import { test } from "node:test";
import { HOST_OUTDATED_NOTICE, HOST_VERSION_RECORD_VERSION, HOST_VERSION_STORAGE_KEY, create_host_version_store, create_host_version_watch, migrate_host_version_record } from "../src/background/host_version_store.ts";
import { HOST_TARGET_VERSION } from "../src/shared/host_version.ts";

const settle = async () => {
    for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** One background start over `backing`. A second call with the same object is a restart. */
function background(backing: Record<string, unknown> = {}) {
    const state = { fail_notice: false, fail_writes: false, writes: 0 };
    const said: string[] = [];
    const store = create_host_version_store({
        storage: {
            local: {
                get: async () => structuredClone(backing),
                set: async (items) => {
                    if (state.fail_writes) throw new Error("quota");
                    state.writes += 1;
                    Object.assign(backing, structuredClone(items));
                },
            },
            onChanged: { addListener: () => {} },
        },
    });
    const watch = create_host_version_watch({
        store,
        say: async (text) => {
            if (state.fail_notice) throw new Error("no notification service");
            said.push(text);
        },
    });
    const hear = async (...versions: unknown[]) => {
        for (const version of versions) watch.heard(version);
        await settle();
    };
    const record = () => backing[HOST_VERSION_STORAGE_KEY] as Record<string, unknown> | undefined;
    return { state, said, hear, record, backing };
}

test("an outdated host gets one notice, also when two replies arrive at once and after a restart", async () => {
    const first = background();
    await first.hear("1.0.0", "1.0.0");
    await first.hear("1.0.0");
    assert.deepEqual(first.said, [HOST_OUTDATED_NOTICE]);
    assert.deepEqual(first.record(), { record_version: HOST_VERSION_RECORD_VERSION, seen_version: "1.0.0", notified_target: HOST_TARGET_VERSION });
    const restarted = background(first.backing);
    await restarted.hear("1.0.0");
    assert.deepEqual(restarted.said, []);
});

test("a later, higher wanted version gets its own notice", async () => {
    const earlier = { [HOST_VERSION_STORAGE_KEY]: { record_version: HOST_VERSION_RECORD_VERSION, seen_version: "1.0.0", notified_target: "1.1.0" } };
    const after_update = background(earlier);
    await after_update.hear("1.0.0");
    assert.equal(after_update.said.length, 1);
    assert.equal(after_update.record()?.notified_target, HOST_TARGET_VERSION);
});

test("a notice that did not go out is not recorded, so the next reply shows it, once", async (context) => {
    context.mock.method(console, "warn", () => {});
    const run = background();
    run.state.fail_notice = true;
    await run.hear("1.0.0");
    assert.equal(run.record()?.notified_target, undefined);
    run.state.fail_notice = false;
    await run.hear("1.0.0", "1.0.0");
    assert.deepEqual(run.said, [HOST_OUTDATED_NOTICE]);
    assert.equal(run.record()?.notified_target, HOST_TARGET_VERSION);
});

test("a host that needs no update gives no notice, and the newest reply is the one stored", async () => {
    const run = background();
    await run.hear(HOST_TARGET_VERSION, "99.0.0", "dev");
    assert.deepEqual(run.said, []);
    assert.equal(run.record()?.seen_version, "dev");
    await run.hear(undefined);
    assert.equal(run.record()?.seen_version, null);
    assert.equal(run.said.length, 1);
    await run.hear(HOST_TARGET_VERSION);
    assert.equal(run.record()?.seen_version, HOST_TARGET_VERSION);
});

test("the same version again writes nothing", async () => {
    const run = background();
    await run.hear(HOST_TARGET_VERSION, HOST_TARGET_VERSION, HOST_TARGET_VERSION);
    assert.equal(run.state.writes, 1);
});

test("a refused write gives no notice and does not stop the replies after it", async (context) => {
    const warn = context.mock.method(console, "warn", () => {});
    const run = background();
    run.state.fail_writes = true;
    await run.hear("1.0.0", "1.0.0");
    assert.deepEqual(run.said, []);
    assert.equal(warn.mock.callCount(), 2);
    run.state.fail_writes = false;
    await run.hear("1.0.0");
    assert.equal(run.said.length, 1);
});

test("a stored record of another shape or version reads as nothing seen, and a damaged field is dropped or unreadable", () => {
    for (const stored of [undefined, null, "1.0.0", { seen_version: "1.0.0" }, { record_version: HOST_VERSION_RECORD_VERSION + 1, seen_version: "1.0.0" }]) assert.equal(migrate_host_version_record(stored), undefined);
    assert.deepEqual(migrate_host_version_record({ record_version: HOST_VERSION_RECORD_VERSION, seen_version: 12, notified_target: 3 }), { record_version: HOST_VERSION_RECORD_VERSION, seen_version: null });
});
