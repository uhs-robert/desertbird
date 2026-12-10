import assert from "node:assert/strict";
import { test } from "node:test";
import { type BridgeRunSettings, MAX_COMMAND_CHARS, create_bridge_run, list_bridge_commands, never_listed } from "../src/background/bridge/run.ts";
import { registry } from "../src/background/commands/index.ts";
import type { KeysInvocation } from "../src/shared/protocol.ts";

function run_under_test(options: { window_id?: number | undefined; selection?: number[]; settings?: Partial<BridgeRunSettings>; settings_reads?: { count: number }; route?: (invocation: KeysInvocation) => Promise<void> } = {}) {
    const routed: KeysInvocation[] = [];
    const bridge = create_bridge_run({
        target_window: async () => ("window_id" in options ? options.window_id : 4),
        selected_message_ids: async () => options.selection ?? [],
        read_settings: async () => {
            if (options.settings_reads) options.settings_reads.count++;
            return { bridge_share_tags: false, bridge_share_folders: false, ...options.settings };
        },
        route: async (invocation) => {
            routed.push(invocation);
            await options.route?.(invocation);
        },
    });
    return { run: bridge.run, routed };
}

const cli_closed_of = (id: string) => (registry.get(id) as { cli_closed?: string } | undefined)?.cli_closed;

test("a bridge command runs through the router in the last focused main window, with no selection and a count of 1", async () => {
    const { run, routed } = run_under_test();
    assert.deepEqual(await run("pane.toggle folder"), { ok: true });
    assert.deepEqual(routed, [{ command: "pane.toggle", args: { pane: "folder" }, count: 1, windowId: 4, messageIds: [] }]);
});

test("send, delete, move and the other mail changes are refused before their args are read", async () => {
    const { run, routed } = run_under_test();
    for (const text of ["msg.delete", "msg.move --no-such-flag", "msg.archive", "msg.junk", "msg.snooze", "msg.reply", "msg.forward", "msg.new", "msg.reply_with 1", "msg.delete \"unclosed"]) {
        const answer = await run(text);
        assert.equal(answer.ok, false, text);
        assert.match((answer as { message: string }).message, /never runs through the bridge/, text);
    }
    assert.equal((await run('"msg.delete"')).ok, false, "a quoted first word is refused after the parse");
    assert.deepEqual(routed, []);
});

test("repeat.last, every hint command, mark.set and msg.undo are refused, whatever their cli_closed field says", async () => {
    const { run, routed } = run_under_test();
    assert.equal(cli_closed_of("repeat.last"), undefined, "the never-list must hold even for an open command");
    assert.equal(cli_closed_of("hint.pick"), undefined);
    for (const id of ["repeat.last", "hint.pick", "mark.set", "msg.undo"]) assert.deepEqual(await run(id), { ok: false, message: `${id} never runs through the bridge` });
    assert.deepEqual(routed, []);
});

test("the clipboard group and the commands that open an address never run", async () => {
    const { run } = run_under_test();
    for (const id of ["msg.yank", "msg.open", "msg.unsubscribe", "app.open_page", "help.open"]) {
        assert.ok(never_listed(id), id);
        assert.equal((await run(id)).ok, false, id);
    }
    for (const id of ["config.reload", "settings.set", "native.call", "permissions.request", "clipboard.read", "hint.any"]) assert.ok(never_listed(id), id);
});

test("every never-listed and every cli_closed command is refused and reaches no router", async () => {
    const { run, routed } = run_under_test();
    for (const command of registry.list()) {
        if (!never_listed(command.id) && cli_closed_of(command.id) === undefined) continue;
        const answer = await run(command.id);
        assert.equal(answer.ok, false, command.id);
    }
    assert.deepEqual(routed, []);
});

test("a cli_closed command names its reason in its refusal, and the never-list answers first", async () => {
    const { run, routed } = run_under_test();
    const reason = cli_closed_of("notify.toggle");
    assert.ok(reason);
    assert.deepEqual(await run("notify.toggle"), { ok: false, message: `notify.toggle is closed to the bridge: ${reason}` });
    assert.deepEqual(await run("msg.copy"), { ok: false, message: "msg.copy never runs through the bridge" });
    assert.deepEqual(routed, []);
});

test("an open background command runs, and tab.move takes only a tab number", async () => {
    const { run, routed } = run_under_test();
    assert.deepEqual(await run("msg.read"), { ok: true });
    assert.equal((await run("tab.move Inbox")).ok, false);
    assert.deepEqual(await run("tab.move 2"), { ok: true });
    assert.deepEqual(await run("tab.move -1"), { ok: true });
    assert.deepEqual(routed.map((invocation) => invocation.command), ["msg.read", "tab.move", "tab.move"]);
});

test("a chrome or message command is refused: the background cannot start a key command", async () => {
    const { run, routed } = run_under_test();
    assert.deepEqual(await run("motion.down"), { ok: false, message: "motion.down runs on a key in the mail window and cannot run through the bridge" });
    assert.equal((await run("message.scroll_down")).ok, false);
    assert.deepEqual(routed, []);
});

test("bad args fail in the one validator and reach no router", async () => {
    const { run, routed } = run_under_test();
    const answer = await run("pane.toggle sideways");
    assert.equal(answer.ok, false);
    assert.match((answer as { message: string }).message, /sideways/);
    assert.equal((await run("pane.toggle")).ok, false, "a missing required value is a refusal, never an open command line");
    assert.deepEqual(routed, []);
});

test("unknown text, help, @sources and an over-long line are refused", async () => {
    const { run, routed } = run_under_test();
    assert.deepEqual(await run("no.such"), { ok: false, message: 'unknown command "no.such"' });
    assert.equal((await run("")).ok, false);
    assert.equal((await run("search.threads @clipboard")).ok, false);
    assert.deepEqual(await run(`search.threads ${"x".repeat(MAX_COMMAND_CHARS)}`), { ok: false, message: "the command text is too long" });
    assert.deepEqual(routed, []);
});

test("with no main window open nothing runs", async () => {
    const { run, routed } = run_under_test({ window_id: undefined });
    assert.deepEqual(await run("tab.next"), { ok: false, message: "no mail window is open" });
    assert.deepEqual(routed, []);
});

test("a handler failure comes back as fixed text, so no folder name or subject leaves", async () => {
    const { run } = run_under_test({ route: () => Promise.reject(new Error("No folder named Secret Plans")) });
    assert.deepEqual(await run("pane.toggle folder"), { ok: false, message: "pane.toggle failed" });
});

test("list holds exactly the commands run accepts", async () => {
    const { run } = run_under_test();
    const listed = list_bridge_commands().map((command) => command.id);
    for (const id of listed) {
        const answer = await run(id);
        // A command with a required value refuses in the validator, never in the bridge rules.
        if (!answer.ok && !/ needs bridge_share_/.test(answer.message)) assert.doesNotMatch(answer.message, /bridge|runs on a key/, id);
    }
    for (const command of registry.list()) if (!listed.includes(command.id)) assert.match(((await run(command.id)) as { message: string }).message, /bridge/, command.id);
});

test("list withholds folder, tag and tab names: a dynamic param carries only its source", () => {
    const dynamic = list_bridge_commands().flatMap((command) => (command.params ?? []).filter((param) => param.values !== undefined && !Array.isArray(param.values)).map((param) => [command.id, param.values]));
    assert.ok(dynamic.length > 0);
    for (const [id, values] of dynamic) assert.deepEqual(Object.keys(values as object), ["from"], id as string);
    const listed = list_bridge_commands();
    assert.ok(listed.every((command) => Object.keys(command).every((key) => ["id", "label", "name", "aliases", "intent", "params", "count"].includes(key))));
});

// The ok or failed bit of a run is an oracle: a caller can probe text against mail it may not read.
test("search.message is refused, so a caller cannot probe the shown message body", async () => {
    const { run, routed } = run_under_test();
    assert.deepEqual(await run("search.message Password"), { ok: false, message: "search.message never runs through the bridge" });
    assert.deepEqual(routed, []);
});

test("tab.switch takes only a tab number, never a title to match", async () => {
    const { run, routed } = run_under_test();
    assert.deepEqual(await run("tab.switch Budget"), { ok: false, message: "tab.switch takes only a tab number through the bridge" });
    assert.deepEqual(await run("tab.switch 2"), { ok: true });
    assert.deepEqual(routed.map((invocation) => invocation.args), [{ tab: "2" }]);
});

test("folder.open takes only a special folder, never a folder path or an account name", async () => {
    const { run, routed } = run_under_test();
    const refusal = { ok: false, message: "folder.open takes only a special folder through the bridge" };
    assert.deepEqual(await run("folder.open Inbox/Private"), refusal);
    assert.deepEqual(await run("folder.open --special=inbox --account=Work"), refusal);
    assert.deepEqual(await run("folder.open --special=inbox"), { ok: true });
    assert.equal(routed.length, 1);
});

test("search.threads is refused: a search then a step would tell whether a subject or sender matched", async () => {
    const { run, routed } = run_under_test();
    assert.deepEqual(await run("search.threads Invoice"), { ok: false, message: "search.threads never runs through the bridge" });
    assert.deepEqual(routed, []);
});

test("filter.set refuses a tag, which a step after it would confirm, and keeps the other filters", async () => {
    const { run, routed } = run_under_test();
    assert.deepEqual(await run("filter.set --state=tag --tag=Private"), { ok: false, message: "filter.set takes no tag through the bridge" });
    assert.deepEqual(await run("filter.set --state=unread"), { ok: true });
    assert.equal(routed.length, 1);
});

// The handler of msg.flag on a fake api: the route runs the registry command with the ids `run` passed. Its undo log runs its callback, as the real one does.
function flag_route(updates: [number, object][]) {
    const api = {
        undo: { log: { record: (callback: (keep: () => void) => Promise<void>) => callback(() => undefined) } },
        messages: {
            get: async (id: number) => ({ id, flagged: false, headerMessageId: `<${id}@x>`, folder: { id: "f", accountId: "a" } }),
            update: async (id: number, change: object) => void updates.push([id, change]),
        },
    };
    return async (invocation: KeysInvocation) => {
        const command = registry.get(invocation.command);
        const context = { window_id: invocation.windowId, message_ids: invocation.messageIds, count: invocation.count, api } as unknown as Parameters<NonNullable<typeof command extends undefined ? never : NonNullable<typeof command>["run"]>>[0];
        await command!.run!(context, {} as never);
    };
}

test("run passes the selection of the target window, so msg.flag flags those messages", async () => {
    const updates: [number, object][] = [];
    const { run, routed } = run_under_test({ selection: [3, 4], route: flag_route(updates) });
    assert.deepEqual(await run("msg.flag"), { ok: true });
    assert.deepEqual(routed[0]?.messageIds, [3, 4]);
    assert.deepEqual(updates, [[3, { flagged: true }], [4, { flagged: true }]]);
});

test("with an empty selection msg.flag still refuses and changes nothing", async () => {
    const updates: [number, object][] = [];
    const { run } = run_under_test({ selection: [], route: flag_route(updates) });
    assert.deepEqual(await run("msg.flag"), { ok: false, message: "msg.flag failed" });
    assert.deepEqual(updates, []);
});

test("step.message is closed: a run reaches only the main window", async () => {
    const { run } = run_under_test();
    assert.match(((await run("step.message")) as { message: string }).message, /closed to the bridge/);
});

test("msg.tag needs bridge_share_tags and filter.by needs bridge_share_folders, refused before the router and any lookup", async () => {
    for (const [text, setting, other] of [["msg.tag work", "bridge_share_tags", "bridge_share_folders"], ["filter.by from", "bridge_share_folders", "bridge_share_tags"]] as const) {
        const id = text.split(" ")[0]!;
        const off = run_under_test({ selection: [1], settings: { [other]: true } });
        assert.deepEqual(await off.run(text), { ok: false, message: `${id} needs ${setting} through the bridge` });
        assert.deepEqual(off.routed, []);
        const on = run_under_test({ selection: [1], settings: { [setting]: true } });
        assert.deepEqual(await on.run(text), { ok: true });
        assert.deepEqual(on.routed.map((invocation) => invocation.command), [id]);
    }
});

test("a command with no sharing rule does not read the settings", async () => {
    const settings_reads = { count: 0 };
    const { run } = run_under_test({ settings_reads, selection: [1] });
    assert.deepEqual(await run("msg.read"), { ok: true });
    assert.equal(settings_reads.count, 0);
});

test("msg.tag is gated through a quoted first word too, and save_attachments takes only the default destination", async () => {
    const off = run_under_test({ selection: [1] });
    assert.deepEqual(await off.run('"msg.tag" work'), { ok: false, message: "msg.tag needs bridge_share_tags through the bridge" });
    assert.deepEqual(off.routed, []);
    const { run, routed } = run_under_test({ selection: [1] });
    assert.deepEqual(await run("msg.save_attachments --where=ask"), { ok: false, message: "msg.save_attachments saves only to Downloads through the bridge" });
    assert.deepEqual(await run("msg.save_attachments -a"), { ok: false, message: "msg.save_attachments saves only to Downloads through the bridge" });
    assert.deepEqual(routed, []);
    assert.deepEqual(await run("msg.save_attachments"), { ok: true });
});

// A path under a folder that cannot hold subfolders fails, and an unknown account fails, so the answer would show that a folder or account of that name exists.
test("folder.create runs only while folder names are shared", async () => {
    const off = run_under_test();
    assert.deepEqual(await off.run("folder.create /Projects"), { ok: false, message: "folder.create needs bridge_share_folders through the bridge" });
    assert.deepEqual(off.routed, []);
    const on = run_under_test({ settings: { bridge_share_folders: true } });
    assert.deepEqual(await on.run("folder.create /Projects/2026"), { ok: true });
    assert.deepEqual(on.routed.map((invocation) => invocation.args), [{ path: "/Projects/2026" }]);
});
