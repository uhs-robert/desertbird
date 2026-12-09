import assert from "node:assert/strict";
import { test } from "node:test";
import { app_verbs } from "../src/chrome/app_verbs.ts";
import { stub_platform } from "./chrome_stubs.ts";

/** A controller that records what ran and whether the page's message may open a conversation. */
const controller_for = (page: string, log: string[], enabled = true) => ({ isCommandEnabled: () => enabled, doCommand: (name: string) => void log.push(`${page} ${name}`) });
const holder_for = (page: string, log: string[], enabled?: boolean) => ({ commandController: controller_for(page, log, enabled) });

/** Windows by type: `Services.wm.getEnumerator` answers each type with its own list. */
function with_windows(by_type: Record<string, unknown[]>) {
    const platform = stub_platform();
    const services = (globalThis as unknown as { Services: { wm: { getEnumerator(type: string): unknown[] } } }).Services;
    services.wm.getEnumerator = (type: string) => by_type[type] ?? [];
    return platform;
}

const main_window = (mode: string, holder: unknown) => ({ document: { getElementById: () => ({ currentTabInfo: { mode: { name: mode }, chromeBrowser: { contentWindow: holder } } }) } });
const verbs = () => app_verbs({ extension: { windowManager: { getWrapper: () => ({ id: 1 }) }, messageManager: { convert: () => null } } } as never);

test("the conversation command runs on the page of the front tab: the mail tab and a message tab", async () => {
    for (const mode of ["mail3PaneTab", "mailMessageTab"]) {
        const log: string[] = [];
        const platform = with_windows({ "mail:3pane": [main_window(mode, holder_for(mode, log))] });
        assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_openConversation" }), true, mode);
        assert.deepEqual(log, [`${mode} cmd_openConversation`]);
        platform.restore();
    }
});

test("the conversation command runs on the about:message of a message window", async () => {
    const log: string[] = [];
    const platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: holder_for("window", log) } }] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_openConversation" }), true);
    assert.deepEqual(log, ["window cmd_openConversation"]);
    platform.restore();
});

test("a disabled controller answers false, and a window with no controller refuses", async () => {
    const log: string[] = [];
    let platform = with_windows({ "mail:3pane": [main_window("mailMessageTab", holder_for("tab", log, false))] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_openConversation" }), false);
    assert.deepEqual(log, []);
    platform.restore();
    platform = with_windows({ "mail:3pane": [main_window("calendar", {})] });
    await assert.rejects(verbs().appCommand({ windowId: 1, name: "cmd_openConversation" }), /shows no message/);
    platform.restore();
});

/** A view that answers `viewNavigate` from a table of motion to the index it finds. The key follows the index, and `NONE` is the all-ones key. Previous unread with none left gives index 0 and no key, as Thunderbird does. */
const NONE = 0xffffffff;
const SHOWN_KEY = 40;
const view_finding = (found: Record<number, number>, asked: [number, boolean][] = []) => ({
    dbView: {
        viewNavigate: (motion: number, key: { value: number }, index: { value: number }, _thread: unknown, wrap: boolean) => {
            asked.push([motion, wrap]);
            index.value = found[motion] ?? 0;
            key.value = motion in found ? 100 + index.value : NONE;
        },
    },
});

test("a step command runs only when the view has a row to step to, asks with no wrap, and answers false at the end", async () => {
    const motions = { cmd_nextMsg: 2, cmd_previousMsg: 3, cmd_nextUnreadMsg: 7, cmd_previousUnreadMsg: 8 } as const;
    for (const [name, motion] of Object.entries(motions)) {
        const log: string[] = [];
        const asked: [number, boolean][] = [];
        const window = { messageBrowser: { contentWindow: { ...holder_for("window", log), gMessage: { messageKey: SHOWN_KEY }, gViewWrapper: view_finding({ [motion]: 5 }, asked) } } };
        const platform = with_windows({ "mail:messageWindow": [window] });
        assert.equal(await verbs().appCommand({ windowId: 1, name: name as keyof typeof motions }), true, name);
        assert.deepEqual(log, [`window ${name}`]);
        assert.deepEqual(asked, [[motion, false]], "the question never wraps");
        platform.restore();
    }
});

test("a step command at the first or last message answers false and does not run, so next unread never wraps", async () => {
    for (const name of ["cmd_nextMsg", "cmd_previousMsg", "cmd_nextUnreadMsg", "cmd_previousUnreadMsg"] as const) {
        const log: string[] = [];
        const platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: { ...holder_for("window", log), gViewWrapper: view_finding({}) } } }] });
        assert.equal(await verbs().appCommand({ windowId: 1, name }), false, name);
        assert.deepEqual(log, [], name);
        platform.restore();
    }
});

test("a step command answers false when the view hands back the shown message, as it does at the first and last message", async () => {
    const log: string[] = [];
    const stays = { dbView: { viewNavigate: (_motion: number, key: { value: number }, index: { value: number }) => ((key.value = SHOWN_KEY), (index.value = 3)) } };
    const platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: { ...holder_for("window", log), gMessage: { messageKey: SHOWN_KEY }, gViewWrapper: stays } } }] });
    for (const name of ["cmd_nextMsg", "cmd_previousMsg", "cmd_previousUnreadMsg"] as const) assert.equal(await verbs().appCommand({ windowId: 1, name }), false, name);
    assert.deepEqual(log, []);
    platform.restore();
});

test("a step command in a window with no view (an .eml file) answers false, and a disabled controller is not asked about the view", async () => {
    const log: string[] = [];
    let platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: { ...holder_for("window", log, false), gViewWrapper: null } } }] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_nextMsg" }), false);
    platform.restore();
    // A controller that claims enabled with no view still refuses: there is no row to step to.
    platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: { ...holder_for("window", log), gViewWrapper: null } } }] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_nextUnreadMsg" }), false);
    assert.deepEqual(log, []);
    platform.restore();
});

test("a name outside the fixed table throws and runs nothing", async () => {
    const log: string[] = [];
    const platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: holder_for("window", log) } }] });
    await assert.rejects(verbs().appCommand({ windowId: 1, name: "cmd_deleteMsg" as never }), /bad name/);
    assert.deepEqual(log, []);
    platform.restore();
});

test("the conversation command never asks the view", async () => {
    const log: string[] = [];
    const platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: holder_for("window", log) } }] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_openConversation" }), true);
    platform.restore();
});

/** A page holder whose top window has the controller that answers the fetch commands. */
const holder_with_top = (log: string[], enabled = true) => ({ ...holder_for("page", log), browsingContext: { topChromeWindow: { controllers: { getControllerForCommand: (name: string) => (log.push(`asked ${name}`), controller_for("top", log, enabled)) } } } });

test("the fetch commands run on the controller of the top window, in the mail tab and in a message window", async () => {
    for (const name of ["cmd_getNewMessages", "cmd_getMsgsForAuthAccounts"] as const) {
        let log: string[] = [];
        let platform = with_windows({ "mail:3pane": [main_window("mail3PaneTab", holder_with_top(log))] });
        assert.equal(await verbs().appCommand({ windowId: 1, name }), true, name);
        assert.deepEqual(log, [`asked ${name}`, `top ${name}`], "the page controller is not used");
        platform.restore();
        log = [];
        platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: holder_with_top(log) } }] });
        assert.equal(await verbs().appCommand({ windowId: 1, name }), true, name);
        assert.deepEqual(log, [`asked ${name}`, `top ${name}`]);
        platform.restore();
    }
});

test("a fetch command the top window has disabled answers false and does not run", async () => {
    const log: string[] = [];
    const platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: holder_with_top(log, false) } }] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_getNewMessages" }), false);
    assert.deepEqual(log, ["asked cmd_getNewMessages"]);
    platform.restore();
});

test("a fetch command in a tab with no page of its own runs on the window controller, and a missing controller answers false", async () => {
    const log: string[] = [];
    const top = { controllers: { getControllerForCommand: (name: string) => (log.push(`asked ${name}`), controller_for("top", log)) } };
    let platform = with_windows({ "mail:3pane": [{ ...main_window("calendar", undefined), ...top }] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_getNewMessages" }), true);
    assert.deepEqual(log, ["asked cmd_getNewMessages", "top cmd_getNewMessages"]);
    platform.restore();
    platform = with_windows({ "mail:3pane": [{ ...main_window("calendar", undefined), controllers: { getControllerForCommand: () => null } }] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_getNewMessages" }), false, "a null controller");
    platform.restore();
    platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: {} } }] });
    assert.equal(await verbs().appCommand({ windowId: 1, name: "cmd_getNewMessages" }), false, "no browsing context");
    platform.restore();
    platform = with_windows({ "mail:messageWindow": [{ messageBrowser: { contentWindow: {} } }] });
    await assert.rejects(verbs().appCommand({ windowId: 1, name: "cmd_nextMsg" }), /shows no message/, "a page command still needs its page controller");
    platform.restore();
});

test("a page command from a tab with no page throws and never reaches the window controller", async () => {
    const log: string[] = [];
    const top = { controllers: { getControllerForCommand: (name: string) => (log.push(`asked ${name}`), controller_for("top", log)) } };
    const platform = with_windows({ "mail:3pane": [{ ...main_window("calendar", undefined), ...top }] });
    await assert.rejects(verbs().appCommand({ windowId: 1, name: "cmd_nextMsg" }), /shows no message/);
    assert.deepEqual(log, []);
    platform.restore();
});

test("an inherited property name is no command and no page", async () => {
    const log: string[] = [];
    const platform = with_windows({ "mail:3pane": [main_window("mail3PaneTab", holder_for("tab", log))] });
    for (const name of ["constructor", "toString", "__proto__"]) {
        await assert.rejects(verbs().appCommand({ windowId: 1, name: name as never }), /bad name/, name);
        assert.equal(await verbs().appOpenPage({ windowId: 1, page: name as never }), false, name);
    }
    assert.deepEqual(log, []);
    platform.restore();
});

const PROMPT = { location: { href: "chrome://global/content/commonDialog.xhtml" } };

/** One window with a close guard. Its log lines carry the init of the close event, so a test pins `bubbles` and `cancelable`. A listener cancels the close by `on_close` answering false, as `preventDefault` does for the real event. */
function guarded_window(name: string, log: string[], prompts: unknown[], on_close: (window: { closed: boolean }, prompts: unknown[]) => unknown) {
    const window = {
        closed: false,
        focus: () => void log.push(`${name} focus`),
        CustomEvent: class {
            type: string;
            init: object;
            constructor(type: string, init: object) {
                this.type = type;
                this.init = init;
            }
        },
        dispatchEvent: (event: { type: string; init: object }) => (log.push(`${name} dispatch ${event.type} ${JSON.stringify(event.init)}`), on_close(window, prompts) !== false),
        close: () => void log.push(`${name} close`),
    };
    return window;
}

const CLOSE_EVENT = '{"bubbles":true,"cancelable":true}';

/** The windows of the close tests: the prompt list answers `getEnumerator(null)` and the verb's timer is the real one. */
function stub_close_environment(by_type: Record<string, unknown[]>, prompts: unknown[]) {
    const platform = with_windows(by_type);
    const globals = globalThis as unknown as { Services: { wm: { getEnumerator(type: string | null): unknown[] } }; ChromeUtils: { importESModule(url: string): unknown } };
    const by_type_lookup = globals.Services.wm.getEnumerator;
    globals.Services.wm.getEnumerator = (type) => (type === null ? prompts : by_type_lookup(type));
    const import_module = globals.ChromeUtils.importESModule;
    globals.ChromeUtils.importESModule = (url) => (url === "resource://gre/modules/Timer.sys.mjs" ? { setTimeout } : import_module(url));
    return platform;
}

/** One main window with a close guard: `on_close` gets the window and the list of open prompts, and decides when the window closes and which prompts show. */
function closing_window(on_close: (window: { closed: boolean }, prompts: unknown[]) => unknown, extra_types: Record<string, unknown[]> = {}) {
    const log: string[] = [];
    const prompts: unknown[] = [];
    const window = guarded_window("main", log, prompts, on_close);
    return { log, platform: stub_close_environment({ "mail:3pane": [window], ...extra_types }, prompts) };
}

test("appCloseWindow runs the window's own close after giving it the focus, and answers true once it closed", async () => {
    const { log, platform } = closing_window((window) => setTimeout(() => (window.closed = true), 50));
    assert.equal(await verbs().appCloseWindow({ windowId: 1 }), true);
    assert.deepEqual(log, ["main focus", `main dispatch close ${CLOSE_EVENT}`, "main close"]);
    platform.restore();
});

test("appCloseWindow waits as long as a save prompt shows, past the settle time, and answers true when the answer closes the window", async () => {
    const { platform } = closing_window((window, prompts) => {
        prompts.push(PROMPT);
        setTimeout(() => ((prompts.length = 0), (window.closed = true)), 2200);
    });
    assert.equal(await verbs().appCloseWindow({ windowId: 1 }), true);
    platform.restore();
});

test("appCloseWindow answers false when Cancel ends the prompt and the window stays open", async () => {
    const { platform } = closing_window((_window, prompts) => {
        prompts.push(PROMPT);
        setTimeout(() => (prompts.length = 0), 300);
    });
    const started = Date.now();
    assert.equal(await verbs().appCloseWindow({ windowId: 1 }), false);
    assert.ok(Date.now() - started >= 1600, "it waits the settle time after the prompt was last seen");
    platform.restore();
});

test("appCloseWindow does not close a window whose close event a listener cancelled, and answers false after the settle time", async () => {
    const { log, platform } = closing_window(() => false);
    assert.equal(await verbs().appCloseWindow({ windowId: 1 }), false);
    assert.deepEqual(log, ["main focus", `main dispatch close ${CLOSE_EVENT}`]);
    platform.restore();
});

test("appCloseWindow after a cancelled close still closes the next call", async () => {
    let cancel = true;
    const { log, platform } = closing_window((window) => {
        if (cancel) return false;
        setTimeout(() => (window.closed = true), 20);
    });
    assert.equal(await verbs().appCloseWindow({ windowId: 1 }), false);
    cancel = false;
    assert.equal(await verbs().appCloseWindow({ windowId: 1 }), true);
    assert.deepEqual(log, ["main focus", `main dispatch close ${CLOSE_EVENT}`, "main focus", `main dispatch close ${CLOSE_EVENT}`, "main close"]);
    platform.restore();
});

test("W o over three windows: the one that cancels stays open and the others close", async () => {
    const log: string[] = [];
    const prompts: unknown[] = [];
    const windows = [1, 2, 3].map((id) => guarded_window(`w${id}`, log, prompts, (window) => (id === 2 ? false : void setTimeout(() => (window.closed = true), 20))));
    const platform = stub_close_environment({ "mail:3pane": windows }, prompts);
    const verbs_of_windows = app_verbs({ extension: { windowManager: { getWrapper: (window: unknown) => ({ id: windows.indexOf(window as never) + 1 }) }, messageManager: { convert: () => null } } } as never);
    const answers = [];
    for (const windowId of [1, 2, 3]) answers.push(await verbs_of_windows.appCloseWindow({ windowId }));
    assert.deepEqual(answers, [true, false, true]);
    assert.deepEqual(
        windows.map((window) => window.closed),
        [true, false, true],
    );
    assert.deepEqual(
        log.filter((line) => line.endsWith(" close")),
        ["w1 close", "w3 close"],
    );
    platform.restore();
});

test("appCloseWindow reaches no compose window and no unknown id", async () => {
    const compose = { closed: false, focus() {}, dispatchEvent: () => assert.fail("a compose window closed") };
    const { platform } = closing_window(() => assert.fail("the main window closed"), { msgcompose: [compose] });
    const verbs_for = (id: number) => app_verbs({ extension: { windowManager: { getWrapper: (window: unknown) => ({ id: window === compose ? 7 : 1 }) }, messageManager: { convert: () => null } } } as never);
    await assert.rejects(verbs_for(7).appCloseWindow({ windowId: 7 }), /no such window/);
    await assert.rejects(verbs_for(9).appCloseWindow({ windowId: 9 }), /no such window/);
    platform.restore();
});
