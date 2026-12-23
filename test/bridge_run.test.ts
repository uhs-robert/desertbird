import assert from "node:assert/strict";
import { test } from "node:test";
import { type BridgeRunSettings, MAX_COMMAND_CHARS, create_bridge_run, list_bridge_commands, never_listed } from "../src/background/bridge/run.ts";
import type { FullPart } from "../src/background/bridge/reads.ts";
import { registry } from "../src/background/commands/index.ts";
import { save_attachments } from "../src/background/handlers/attachments.ts";
import type { AttachmentsApi } from "../src/background/handlers/attachments.ts";
import type { ComposewinActArgs, KeysActArgs, KeysInvocation, PagesActArgs } from "../src/shared/protocol.ts";
import { fake_api } from "./fake_api.ts";

interface RunOptions {
    window_id?: number | undefined;
    compose_window_id?: number | undefined;
    /** Answers of `draft_in_progress`, one per call; the last repeats. */
    drafting?: boolean[];
    selection?: number[];
    settings?: Partial<BridgeRunSettings>;
    settings_reads?: { count: number };
    route?: (invocation: KeysInvocation) => Promise<void>;
    start_in_compose?: (args: ComposewinActArgs) => Promise<void>;
    /** The message window target: a window id, or the refusal text. */
    message_window?: number | string;
    start_in_message?: (args: PagesActArgs) => Promise<void>;
    /** Whether the front tab of the main window is the mail tab. Defaults to true. */
    mail_tab_in_front?: boolean;
    start_in_list?: (args: KeysActArgs) => Promise<void>;
    get_full?: (id: number, options: { decrypt: boolean }) => Promise<FullPart>;
}

function run_under_test(options: RunOptions = {}) {
    const routed: KeysInvocation[] = [];
    const started: ComposewinActArgs[] = [];
    const started_in_message: PagesActArgs[] = [];
    const started_in_list: KeysActArgs[] = [];
    const lookups = { main: 0, compose: 0 };
    const drafting = [...(options.drafting ?? [false])];
    const bridge = create_bridge_run({
        target_window: async () => (lookups.main++, "window_id" in options ? options.window_id : 4),
        compose_window: async () => {
            lookups.compose++;
            const id = "compose_window_id" in options ? options.compose_window_id : 9;
            return id === undefined ? { ok: false, message: "no compose window is open" } : { ok: true, window_id: id };
        },
        message_window: async () => {
            const target = options.message_window ?? 6;
            return typeof target === "number" ? { ok: true, window_id: target } : { ok: false, message: target };
        },
        start_in_message: async (args) => {
            started_in_message.push(args);
            await options.start_in_message?.(args);
        },
        start_in_list: async (args) => {
            started_in_list.push(args);
            await options.start_in_list?.(args);
        },
        front_tab_is_mail: async () => options.mail_tab_in_front ?? true,
        draft_in_progress: () => (drafting.length > 1 ? drafting.shift()! : drafting[0]!),
        start_in_compose: async (args) => {
            started.push(args);
            await options.start_in_compose?.(args);
        },
        selected_message_ids: async () => options.selection ?? [],
        encryption_api: { messages: { getFull: options.get_full ?? (async () => ({ decryptionStatus: "none" })) } },
        read_settings: async () => {
            if (options.settings_reads) options.settings_reads.count++;
            return { bridge: true, bridge_share_tags: false, bridge_share_folders: false, bridge_allow_drafts: false, bridge_share_attachments: false, bridge_share_attachment_files: false, ...options.settings };
        },
        route: async (invocation) => {
            routed.push(invocation);
            await options.route?.(invocation);
        },
    });
    return { run: bridge.run, routed, started, started_in_message, started_in_list, lookups };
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

test("a chrome command with no verb is refused: the background cannot start a key command", async () => {
    const { run, routed, started_in_message, started_in_list } = run_under_test();
    assert.deepEqual(await run("repeat.last"), { ok: false, message: "repeat.last never runs through the bridge" });
    const unreached = registry.list().filter((command) => command.runs_in === "chrome" && !command.id.startsWith("message.") && !never_listed(command.id) && cli_closed_of(command.id) === undefined && !/^(motion\.(down|up|top|bottom)|visual\.toggle|select\.toggle|page\.|compose\.)/.test(command.id));
    assert.deepEqual(unreached.map((command) => command.id), [], "every other chrome command is closed with a reason or never-listed");
    assert.deepEqual(routed, []);
    assert.deepEqual(started_in_message, []);
    assert.deepEqual(started_in_list, []);
});

test("each motion and selection command starts keys.act in the main window with the mail tab in front, never the router", async () => {
    const { run, routed, started_in_list, started_in_message } = run_under_test();
    const ids = ["motion.down", "motion.up", "motion.top", "motion.bottom", "visual.toggle", "select.toggle"];
    for (const id of ids) assert.deepEqual(await run(id), { ok: true }, id);
    assert.deepEqual(started_in_list, ids.map((id) => ({ windowId: 4, id })));
    assert.deepEqual(routed, []);
    assert.deepEqual(started_in_message, []);
});

test("each page command starts pages.act in the main window when another tab is in front", async () => {
    const { run, routed, started_in_list, started_in_message } = run_under_test({ mail_tab_in_front: false });
    const ids = registry.list().filter((command) => command.id.startsWith("page.")).map((command) => command.id);
    assert.equal(ids.length, 12);
    for (const id of ids) assert.deepEqual(await run(id), { ok: true }, id);
    assert.deepEqual(started_in_message, ids.map((id) => ({ windowId: 4, id })));
    assert.deepEqual(routed, []);
    assert.deepEqual(started_in_list, []);
});

test("a wrong front tab refuses with fixed text and starts nothing: motions need the mail tab, page scrolls need another", async () => {
    const page_front = run_under_test({ mail_tab_in_front: false });
    assert.deepEqual(await page_front.run("motion.down"), { ok: false, message: "the front tab is not the mail tab" });
    assert.deepEqual(await page_front.run("visual.toggle"), { ok: false, message: "the front tab is not the mail tab" });
    const mail_front = run_under_test();
    assert.deepEqual(await mail_front.run("page.scroll_down"), { ok: false, message: "the front tab is the mail tab" });
    for (const each of [page_front, mail_front]) assert.deepEqual([each.started_in_list, each.started_in_message, each.routed], [[], [], []]);
});

test("a front tab command reaches the main window and says so when none is open, and a failed verb answers fixed text", async () => {
    assert.deepEqual(await run_under_test({ window_id: undefined }).run("motion.down"), { ok: false, message: "no mail window is open" });
    assert.deepEqual(await run_under_test({ window_id: undefined, mail_tab_in_front: false }).run("page.top"), { ok: false, message: "no mail window is open" });
    const failing = run_under_test({ start_in_list: () => Promise.reject(new Error("Subject: Secret Plans")), start_in_message: () => Promise.reject(new Error("Subject: Secret Plans")) });
    assert.deepEqual(await failing.run("motion.down"), { ok: false, message: "motion.down failed" });
    const failing_page = run_under_test({ mail_tab_in_front: false, start_in_message: () => Promise.reject(new Error("Subject: Secret Plans")) });
    assert.deepEqual(await failing_page.run("page.top"), { ok: false, message: "page.top failed" });
});

test("a keys.act refusal code maps to its fixed text, and any other failure stays fixed", async () => {
    const refusing = (code: string) => run_under_test({ start_in_list: () => Promise.reject(new Error(`keys.act: ${code}`)) });
    assert.deepEqual(await refusing("focus").run("motion.down"), { ok: false, message: "the thread list does not have the focus" });
    assert.deepEqual(await refusing("mode").run("visual.toggle"), { ok: false, message: "another mode is active" });
    assert.deepEqual(await refusing("window").run("motion.down"), { ok: false, message: "motion.down failed" });
    assert.deepEqual(await refusing("constructor").run("motion.down"), { ok: false, message: "motion.down failed" });
    assert.deepEqual(await refusing("other").run("motion.down"), { ok: false, message: "motion.down failed" });
});

test("a count is not taken: a motion runs once and a repeat belongs to the caller", async () => {
    const { run, started_in_list } = run_under_test();
    assert.deepEqual(await run("motion.down"), { ok: true });
    assert.equal(started_in_list.length, 1);
    assert.deepEqual(Object.keys(started_in_list[0]!).sort(), ["id", "windowId"]);
});

test("the closed chrome commands answer their written reason", async () => {
    const { run, started_in_list, started_in_message } = run_under_test();
    for (const id of ["pane.resize_mode", "mode.insert", "mode.escape", "menu.down", "menu.up", "menu.left", "menu.right"]) {
        const reason = cli_closed_of(id);
        assert.ok(reason, id);
        assert.deepEqual(await run(id), { ok: false, message: `${id} is closed to the bridge: ${reason}` });
    }
    assert.deepEqual([started_in_list, started_in_message], [[], []]);
});

test("each reading command of a message starts pages.act in the message window, never the router", async () => {
    const { run, routed, started_in_message, lookups } = run_under_test({ window_id: undefined });
    const ids = registry.list().filter((command) => command.runs_in === "message" && command.id !== "hint.pick").map((command) => command.id);
    assert.equal(ids.length, 14);
    for (const id of ids) assert.deepEqual(await run(id), { ok: true }, id);
    assert.deepEqual(started_in_message, ids.map((id) => ({ windowId: 6, id })));
    assert.deepEqual(routed, []);
    assert.equal(lookups.main, 0, "a message command never needs a main window");
});

test("a message command refuses with the target's fixed text, and a failed verb answers fixed text", async () => {
    assert.deepEqual(await run_under_test({ message_window: "no message is shown" }).run("message.top"), { ok: false, message: "no message is shown" });
    const failing = run_under_test({ start_in_message: () => Promise.reject(new Error("Subject: Secret Plans")) });
    assert.deepEqual(await failing.run("message.find_next"), { ok: false, message: "message.find_next failed" });
});

test("hint.pick stays refused although it runs in the message", async () => {
    const { run, started_in_message } = run_under_test();
    assert.deepEqual(await run("hint.pick"), { ok: false, message: "hint.pick never runs through the bridge" });
    assert.deepEqual(started_in_message, []);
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
        if (!answer.ok && !/ needs bridge_(share_|allow_drafts)|^attachment file sharing is off/.test(answer.message)) assert.doesNotMatch(answer.message, /bridge|runs on a key/, id);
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

const SHARE_FILES = { bridge_share_attachments: true, bridge_share_attachment_files: true };

test("msg.tag is gated through a quoted first word too, and save_attachments takes only the default destination", async () => {
    const off = run_under_test({ selection: [1] });
    assert.deepEqual(await off.run('"msg.tag" work'), { ok: false, message: "msg.tag needs bridge_share_tags through the bridge" });
    assert.deepEqual(off.routed, []);
    const { run, routed } = run_under_test({ selection: [1], settings: SHARE_FILES });
    assert.deepEqual(await run("msg.save_attachments --where=ask"), { ok: false, message: "msg.save_attachments saves only to Downloads through the bridge" });
    assert.deepEqual(await run("msg.save_attachments -a"), { ok: false, message: "msg.save_attachments saves only to Downloads through the bridge" });
    assert.deepEqual(routed, []);
    assert.deepEqual(await run("msg.save_attachments"), { ok: true });
});

// The route runs the real handler, so "nothing saved" means no download started.
function save_under_test(options: { full?: Record<number, { closed?: FullPart; opened?: FullPart }>; settings?: Partial<BridgeRunSettings>; unreadable?: number; during_check?: () => void } = {}) {
    const selection = [1, 2, 3];
    const attachments = Object.fromEntries(selection.map((id) => [id, [{ name: `file${id}.pdf`, partName: "1.2" }]]));
    const { api, calls } = fake_api({ attachments, messages: selection.map((id) => ({ id, subject: `Subject ${id}` })) });
    const save = (message_ids: number[]) => save_attachments({ api: api as unknown as AttachmentsApi, window_id: 4, message_ids, count: 1 }, { where: "downloads" }, { create: () => "blob:x", revoke: () => {} });
    const checks: string[] = [];
    const get_full = async (id: number, { decrypt }: { decrypt: boolean }): Promise<FullPart> => {
        checks.push(`${id} ${decrypt}`);
        options.during_check?.();
        if (id === options.unreadable) throw new Error("gone");
        return options.full?.[id]?.[decrypt ? "opened" : "closed"] ?? { decryptionStatus: "none" };
    };
    const { run } = run_under_test({ selection, settings: options.settings ?? SHARE_FILES, get_full, route: (invocation) => save(invocation.messageIds) });
    const downloads = () => calls.filter((call) => call.startsWith("download ")).length;
    return { run, save, selection, calls, checks, downloads };
}

const ENCRYPTED_REFUSAL = { ok: false, message: "the message is encrypted, so its body never leaves Thunderbird" };

test("save_attachments is refused unless both attachment sharing settings are on, and reads no mail then", async () => {
    for (const name of ["bridge_share_attachments", "bridge_share_attachment_files"] as const) {
        const { run, calls, checks } = save_under_test({ settings: { ...SHARE_FILES, [name]: false } });
        for (const text of ["msg.save_attachments", '"msg.save_attachments"']) {
            assert.deepEqual(await run(text), { ok: false, message: "attachment file sharing is off, set bridge_share_attachments and bridge_share_attachment_files to true" }, name);
        }
        assert.deepEqual([calls, checks], [[], []]);
    }
});

test("bridge or a sharing setting turned off during the encryption checks saves nothing", async () => {
    const sharing_off = "attachment file sharing is off, set bridge_share_attachments and bridge_share_attachment_files to true";
    for (const [name, message] of [["bridge", "the bridge is off, set bridge to true"], ["bridge_share_attachments", sharing_off], ["bridge_share_attachment_files", sharing_off]] as const) {
        const settings = { bridge: true, ...SHARE_FILES };
        const { run, calls } = save_under_test({ settings, during_check: () => void (settings[name] = false) });
        assert.deepEqual(await run("msg.save_attachments"), { ok: false, message }, name);
        assert.deepEqual(calls, []);
    }
});

test("save_attachments saves the whole selection with both settings on", async () => {
    const { run, downloads } = save_under_test();
    assert.deepEqual(await run("msg.save_attachments"), { ok: true });
    assert.equal(downloads(), 3);
});

test("one openly encrypted message among several saves nothing, and no message is decrypted", async () => {
    const { run, calls, checks } = save_under_test({ full: { 3: { closed: { contentType: "multipart/encrypted" } } } });
    assert.deepEqual(await run("msg.save_attachments"), ENCRYPTED_REFUSAL);
    assert.deepEqual(calls, []);
    assert.deepEqual(checks, ["1 false", "2 false", "3 false"]);
});

test("a message that only the decrypting check catches saves nothing", async () => {
    const { run, calls } = save_under_test({ full: { 3: { opened: { decryptionStatus: "success" } } } });
    assert.deepEqual(await run("msg.save_attachments"), ENCRYPTED_REFUSAL);
    assert.deepEqual(calls, []);
});

test("a message that cannot be checked saves nothing", async () => {
    const { run, calls } = save_under_test({ unreadable: 2 });
    assert.deepEqual(await run("msg.save_attachments"), { ok: false, message: "msg.save_attachments failed" });
    assert.deepEqual(calls, []);
});

test("the key path saves an encrypted message as before, with no check and no setting", async () => {
    const { save, selection, checks, downloads } = save_under_test({ settings: {}, full: { 1: { closed: { contentType: "multipart/encrypted" } } } });
    await save(selection);
    assert.equal(downloads(), 3);
    assert.deepEqual(checks, []);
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

test("compose.focus and compose.close start in the last focused compose window through composewin.act, never through the router or the main window", async () => {
    const { run, routed, started, lookups } = run_under_test({ compose_window_id: 12 });
    assert.deepEqual(await run("compose.focus subject"), { ok: true });
    assert.deepEqual(await run("compose.close"), { ok: true });
    assert.deepEqual(started, [{ windowId: 12, action: "focus", field: "subject" }, { windowId: 12, action: "close" }]);
    assert.deepEqual(routed, []);
    assert.equal(lookups.main, 0);
});

test("compose.focus takes only a field of its enum, refused in the validator before any lookup", async () => {
    const { run, started, lookups } = run_under_test();
    assert.equal((await run("compose.focus from")).ok, false);
    assert.equal((await run("compose.focus")).ok, false);
    assert.deepEqual(started, []);
    assert.equal(lookups.compose, 0);
});

test("compose.send never runs through the bridge, and compose.edit_external stays closed", async () => {
    const { run, started, routed } = run_under_test();
    assert.ok(never_listed("compose.send"));
    assert.deepEqual(await run("compose.send"), { ok: false, message: "compose.send never runs through the bridge" });
    assert.deepEqual(await run("compose.edit_external"), { ok: false, message: "compose.edit_external is closed to the bridge: it starts an external program on the desktop" });
    assert.deepEqual([started, routed], [[], []]);
    assert.ok(!list_bridge_commands().some((command) => command.id === "compose.send" || command.id === "compose.edit_external"));
});

test("compose.save needs bridge_allow_drafts, and with it routes to the compose window with no messages", async () => {
    const off = run_under_test({ settings: { bridge_share_folders: true, bridge_share_tags: true } });
    assert.deepEqual(await off.run("compose.save"), { ok: false, message: "compose.save needs bridge_allow_drafts through the bridge" });
    assert.deepEqual([off.routed, off.lookups.compose], [[], 0]);
    const on = run_under_test({ compose_window_id: 12, settings: { bridge_allow_drafts: true } });
    assert.deepEqual(await on.run("compose.save"), { ok: true });
    assert.deepEqual(on.routed, [{ command: "compose.save", args: {}, count: 1, windowId: 12, messageIds: [] }]);
    assert.equal(on.lookups.main, 0);
});

test("with no compose window open the compose commands answer fixed text and nothing starts", async () => {
    const { run, started, routed } = run_under_test({ compose_window_id: undefined, settings: { bridge_allow_drafts: true } });
    for (const text of ["compose.focus to", "compose.close", "compose.save"]) assert.deepEqual(await run(text), { ok: false, message: "no compose window is open" }, text);
    assert.deepEqual([started, routed], [[], []]);
});

test("while a draft frame runs, its compose window holds the focus, so a compose command is refused with fixed text before the lookup", async () => {
    const { run, started, routed, lookups } = run_under_test({ drafting: [true], settings: { bridge_allow_drafts: true } });
    for (const text of ["compose.focus body", "compose.close", "compose.save"]) assert.deepEqual(await run(text), { ok: false, message: "a draft is being saved, try again in a moment" }, text);
    assert.deepEqual([started, routed, lookups.compose], [[], [], 0]);
});

test("a draft that starts during the compose window lookup refuses too, since the window found may be its own", async () => {
    const { run, started, lookups } = run_under_test({ drafting: [false, true] });
    assert.deepEqual(await run("compose.close"), { ok: false, message: "a draft is being saved, try again in a moment" });
    assert.deepEqual([started, lookups.compose], [[], 1]);
});

test("a compose window that closes between the lookup and the verb answers fixed text", async () => {
    const { run, started } = run_under_test({ start_in_compose: () => Promise.reject(new Error("no such compose window or field")) });
    assert.deepEqual(await run("compose.focus cc"), { ok: false, message: "compose.focus failed" });
    assert.equal(started.length, 1);
    const save = run_under_test({ settings: { bridge_allow_drafts: true }, route: () => Promise.reject(new Error("Save works only in a compose window.")) });
    assert.deepEqual(await save.run("compose.save"), { ok: false, message: "compose.save failed" });
});

test("the other commands bound in a compose window keep targeting the main window", async () => {
    const { run, routed, lookups } = run_under_test();
    assert.deepEqual(await run("zoom.set 1.5"), { ok: true });
    assert.deepEqual([routed[0]?.windowId, lookups.compose], [4, 0]);
});

test("compose.save saves the targeted compose window, not another open one and not the main window", async () => {
    const saved: number[] = [];
    const windows: Record<number, { type: string; tabs: { id: number }[] }> = { 4: { type: "normal", tabs: [{ id: 40 }] }, 12: { type: "messageCompose", tabs: [{ id: 120 }] }, 13: { type: "messageCompose", tabs: [{ id: 130 }] } };
    const api = { windows: { get: async (id: number) => windows[id] }, compose: { saveMessage: async (tab_id: number) => void saved.push(tab_id) } };
    const route = async (invocation: KeysInvocation) => {
        const command = registry.get(invocation.command)!;
        await command.run!({ window_id: invocation.windowId, message_ids: invocation.messageIds, count: invocation.count, api } as never, {} as never);
    };
    const { run } = run_under_test({ compose_window_id: 12, settings: { bridge_allow_drafts: true }, route });
    assert.deepEqual(await run("compose.save"), { ok: true });
    assert.deepEqual(saved, [120]);
});

test("no run changes the settings that let a program act or download", async () => {
    const { run, routed } = run_under_test({});
    const changes = [["bridge_confirm_actions", "false"], ["bridge_allow_link_downloads", "true"]].flatMap(([name, value]) => [`settings.set ${name} ${value}`, `set ${name} ${value}`, `settings.toggle ${name}`, `toggle ${name}`, `settings.unset ${name}`, `unset ${name}`]);
    for (const command of [...changes, "unset all"]) assert.equal((await run(command)).ok, false, command);
    assert.deepEqual(routed, []);
});

test("settings.bridge never runs through the bridge, so a program cannot widen its own access", async () => {
    const { run, routed } = run_under_test();
    for (const text of ["bridge all", "bridge read", "bridge off"]) assert.deepEqual(await run(text), { ok: false, message: "settings.bridge never runs through the bridge" }, text);
    assert.deepEqual(routed, []);
});
