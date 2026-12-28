import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { BACKSTOP_MS, CLOSE_RETRY_MS, CLOSE_TRIES, EDITOR_LIMIT_MS, SLOW_CLOSE_RETRY_MS, get_draftwin_api, shutdown } from "../src/chrome/parent_draftwin.ts";
import { fake_timers, settle } from "./hud_fakes.ts";

const QUIT = "quit-application-requested";
const SAVE_ENDED = "mail:composeSendProgressStop";
const MODES = { Now: 0, Later: 1, SaveAsDraft: 4, AutoSaveAsDraft: 9, Background: 10 };
const FAILED = "Copy failed.";
const COMMON_DIALOG = "chrome://global/content/commonDialog.xhtml";
const MESSAGE_ID = "draft-1@example.org";
const before = { ChromeUtils: Reflect.get(globalThis, "ChromeUtils"), Services: Reflect.get(globalThis, "Services"), Cc: Reflect.get(globalThis, "Cc"), Ci: Reflect.get(globalThis, "Ci"), Components: Reflect.get(globalThis, "Components") };

afterEach(() => {
    shutdown();
    Object.assign(globalThis, before);
});

type Observer = { observe(subject: unknown, topic: string): void };
type SendListener = { onGetDraftFolderURI(id: string, uri: string): void; onStopSending(id: string, code: number): void };
type FolderListener = { msgAdded(header: { messageId: string }): void };

/** The moves Thunderbird makes during a save. */
interface SavingApp {
    arrive(message_id?: string): void;
    end(window: Record<string, any>): void;
}

interface Options {
    /** Keeps the editor from getting ready until the test says so. */
    slow_editor?: boolean;
    /** Runs on the new window before `open` sees it, to take a part of Thunderbird away. */
    change?: (window: Record<string, any>) => void;
    open_fails?: boolean;
    /** The window ignores `close()`. */
    stuck?: boolean;
    /** What Thunderbird does once the save was asked. Without it the save ends at once with the message in the folder. */
    on_save?: (app: SavingApp, window: Record<string, any>) => void | Promise<void>;
    slow_pills?: boolean;
}

/** Thunderbird as the script meets it: one window list, the observer service, the folder notifications and the compose window's own globals. */
function fake_app(options: Options = {}) {
    const timers = fake_timers();
    const observers = new Map<string, Set<Observer>>();
    const windows: Record<string, any>[] = [];
    const folder_listeners = new Set<FolderListener>();
    const log: string[] = [];
    const modes: number[] = [];
    let release_pills = () => {};
    const of_topic = (topic: string) => observers.get(topic) ?? observers.set(topic, new Set()).get(topic)!;

    function make_window(): Record<string, any> {
        const listeners = new Map<string, () => void>();
        let status_callback: ((records: object[]) => void) | null = null;
        const pending: object[] = [];
        const send_listeners = new Set<SendListener>();
        const window: Record<string, any> = {
            closed: false,
            closes: 0,
            opener: null,
            close() {
                window["closes"]++;
                log.push("close");
                if (options.stuck || window["modal"]) return;
                window["closed"] = true;
                windows.splice(windows.indexOf(window), 1);
            },
            composeEditorReady: !options.slow_editor,
            addEventListener: (type: string, listener: () => void) => void listeners.set(type, listener),
            make_ready: () => ((window["composeEditorReady"] = true), listeners.get("compose-editor-ready")?.()),
            docShell: { treeOwner: { QueryInterface: () => ({ getInterface: () => ({ set visibility(value: boolean) { log.push(`visibility ${value}, marked ${window["desertbird_hidden_draft"]}`); } }) }) } },
            location: { href: "chrome://messenger/content/messengercompose/messengercompose.xhtml" },
            windowtype: "msgcompose",
            document: { documentElement: { removeAttribute: (name: string) => void delete window[name] }, getElementById: (id: string) => (id === "statusText" ? {} : null) },
            MutationObserver: class {
                constructor(callback: (records: object[]) => void) {
                    status_callback = callback;
                }
                observe() {}
                disconnect() {
                    status_callback = null;
                }
                takeRecords() {
                    return pending.splice(0);
                }
            },
            send_listeners,
            /** A status text as Thunderbird writes it. `queued` leaves the record for `takeRecords`, as it is when the end follows in the same turn. */
            say: (text: string, queued = false) => {
                const record = { addedNodes: text ? [{ textContent: text }] : [] };
                if (queued) pending.push(record);
                else status_callback?.([record]);
            },
            gContentChanged: false,
            gMsgCompose: { bodyModified: false, addMsgSendListener: (listener: SendListener) => void send_listeners.add(listener), removeMsgSendListener: (listener: SendListener) => void send_listeners.delete(listener) },
            gSaveOperationInProgress: false,
            gEditingDraft: "",
            pillifyRecipients: () => (options.slow_pills ? new Promise<void>((resolve) => (release_pills = resolve)) : Promise.resolve()),
            async GenericSendMessage(mode: number) {
                modes.push(mode);
                window["gSaveOperationInProgress"] = true;
                for (const listener of send_listeners) listener.onGetDraftFolderURI(`<${MESSAGE_ID}>`, "mailbox://nobody@Local%20Folders/Drafts");
                if (options.on_save) return options.on_save(app, window);
                app.arrive();
                app.end(window);
            },
        };
        return window;
    }

    const app = {
        timers,
        windows,
        log,
        modes,
        release_pills: () => release_pills(),
        topics: () => [...observers].filter(([, set]) => set.size > 0).map(([topic]) => topic),
        folder_listeners,
        add_window: (marked: boolean) => {
            const window = make_window();
            if (marked) window["desertbird_hidden_draft"] = true;
            windows.push(window);
            return window;
        },
        /** A prompt of the window, modal until a moment after it closed. */
        open_prompt(window: Record<string, any>, href = COMMON_DIALOG): Record<string, any> {
            const prompt = make_window();
            Object.assign(prompt, { opener: window, location: { href }, unwind: () => (window["modal"] = false) });
            window["modal"] = true;
            windows.push(prompt);
            return prompt;
        },
        arrive: (message_id = MESSAGE_ID) => folder_listeners.forEach((listener) => listener.msgAdded({ messageId: message_id })),
        end(window: Record<string, any>) {
            window["gSaveOperationInProgress"] = false;
            window["say"]("", true);
            for (const observer of [...of_topic(SAVE_ENDED)]) observer.observe({ wrappedJSObject: { composeWindow: window } }, SAVE_ENDED);
        },
        ask_quit(refused = false) {
            for (const observer of [...of_topic(QUIT)]) observer.observe({ QueryInterface: () => ({ data: refused }) }, QUIT);
        },
    };

    const identity = { key: "id1" };
    const mail_services = { accounts: { allIdentities: [identity] }, mfn: { msgAdded: 1, addListener: (listener: FolderListener) => void folder_listeners.add(listener), removeListener: (listener: FolderListener) => void folder_listeners.delete(listener) } };
    const params: Record<string, unknown>[] = [];
    Object.assign(globalThis, {
        Ci: { nsIMsgCompDeliverMode: MODES, nsIMsgCompType: { New: 0, Reply: 1 }, nsIMsgCompFormat: { Default: 0 } },
        Cc: new Proxy({}, { get: () => ({ createInstance: () => ({}) }) }),
        Components: { isSuccessCode: (code: number) => code === 0 },
        ChromeUtils: {
            generateQI: () => undefined,
            importESModule: (url: string) =>
                url.endsWith("/Timer.sys.mjs") ? { setTimeout: (run: () => void, ms: number) => timers.set(run, ms), clearTimeout: (id: unknown) => timers.clear(id) }
                : url.endsWith("/MailServices.sys.mjs") ? { MailServices: mail_services }
                : { ExtensionUtils: { ExtensionError: class extends Error {} } },
        },
        Services: {
            obs: { addObserver: (observer: Observer, topic: string) => void of_topic(topic).add(observer), removeObserver: (observer: Observer, topic: string) => void of_topic(topic).delete(observer) },
            strings: { createBundle: () => ({ GetStringFromName: () => FAILED }) },
            wm: { getEnumerator: () => windows },
            ww: {
                openWindow: (_parent: null, _url: string, _name: string, _features: string, given: Record<string, unknown>) => {
                    if (options.open_fails) throw new Error("no window");
                    params.push(given);
                    log.push(`open, quit watched ${of_topic(QUIT).size > 0}`);
                    const window = app.add_window(false);
                    options.change?.(window);
                    return window;
                },
            },
        },
    });
    const context = { extension: { messageManager: { get: (id: number) => ({ id, folder: { getUriForMsg: () => `uri-${id}` } }) }, tabManager: { convert: () => ({ id: 70 }) } } };
    return Object.assign(app, { params, identity, api: get_draftwin_api(context as never).draftwin });
}

const OPEN = { identityId: "id1" };
const quiet = async <T>(run: () => Promise<T>): Promise<T> => {
    const { warn } = console;
    console.warn = () => {};
    try {
        return await run();
    } finally {
        console.warn = warn;
    }
};

test("open marks the window and turns its visibility off before it waits, and watches the quit only after the window added its own observer", async () => {
    const app = fake_app({ slow_editor: true });
    const opening = app.api.open(OPEN);
    assert.deepEqual(app.log, ["open, quit watched false", "visibility false, marked true"]);
    assert.deepEqual(app.topics(), []);
    app.windows[0]!["make_ready"]();
    assert.deepEqual(await opening, { tabId: 70 });
    assert.deepEqual(app.topics(), [QUIT]);
    assert.equal(app.params[0]!["identity"], app.identity);
    assert.equal(app.params[0]!["type"], 0);
});

test("an original message makes it a reply to that message", async () => {
    const app = fake_app();
    await app.api.open({ ...OPEN, originalId: 42 });
    assert.equal(app.params[0]!["type"], 1);
    assert.equal(app.params[0]!["originalMsgURI"], "uri-42");
});

test("a second open is refused while a hidden window is open, and leaves that one alone", async () => {
    const app = fake_app();
    await app.api.open(OPEN);
    await assert.rejects(app.api.open(OPEN), /open already/);
    assert.deepEqual([app.windows.length, app.windows[0]!["closed"]], [1, false]);
});

/** Every way out, and what is left after it: no window, no timer and no observer. */
const WAYS_OUT: Record<string, (app: ReturnType<typeof fake_app>) => unknown> = {
    "close": (app) => app.api.close(),
    "the backstop of a dead background page": (app) => app.timers.advance(BACKSTOP_MS),
    "an add-on reload": () => shutdown(),
    "an application quit": (app) => app.ask_quit(),
};
for (const [name, leave] of Object.entries(WAYS_OUT)) {
    test(`${name} closes the window once, and no later way out closes it again`, async () => {
        const app = fake_app();
        await app.api.open(OPEN);
        const window = app.windows[0]!;
        await leave(app);
        assert.equal(window["closes"], 1);
        assert.deepEqual([app.windows.length, app.timers.pending(), app.topics()], [0, 0, []]);
        for (const again of Object.values(WAYS_OUT)) await again(app);
        assert.equal(window["closes"], 1);
        await assert.rejects(app.api.save(), /no hidden draft/);
    });

    // A quit in that time needs no help: the window holds nothing Thunderbird would ask about. The backstop is never reached, because the limit on the editor comes first.
    if (name === "an application quit" || name === "the backstop of a dead background page") continue;
    test(`${name} while the editor still loads ends the open with no window, and it does not count as unsupported`, async () => {
        const app = fake_app({ slow_editor: true });
        const opening = app.api.open(OPEN);
        const window = app.windows[0]!;
        await leave(app);
        await assert.rejects(opening, /closed before it was ready/);
        assert.equal(window["closes"], 1);
        assert.equal(app.timers.pending(), 0);
    });
}

test("the backstop waits longer than the 30 s of the draft itself", async () => {
    const app = fake_app();
    await app.api.open(OPEN);
    app.timers.advance(BACKSTOP_MS - 1);
    assert.equal(app.windows.length, 1);
    assert.ok(BACKSTOP_MS > 30_000);
});

test("a quit finds the hidden window unchanged, because Thunderbird still asks it after it closed", async () => {
    const app = fake_app();
    await app.api.open(OPEN);
    const window = app.windows[0]!;
    window["gContentChanged"] = window["gMsgCompose"].bodyModified = true;
    app.ask_quit();
    assert.deepEqual([window["closed"], window["gContentChanged"], window["gMsgCompose"].bodyModified], [true, false, false]);
});

test("a quit that something else refused, and one during a save, leave the window alone", async () => {
    const app = fake_app({ on_save: () => {} });
    await app.api.open(OPEN);
    app.ask_quit(true);
    assert.equal(app.windows.length, 1);
    const saving = app.api.save();
    await settle();
    app.ask_quit();
    assert.equal(app.windows.length, 1);
    app.end(app.windows[0]!);
    assert.equal((await saving).result, "saved");
});

const MISSING: Record<string, (window: Record<string, any>) => void> = {
    "GenericSendMessage": (window) => delete window["GenericSendMessage"],
    "pillifyRecipients": (window) => delete window["pillifyRecipients"],
    "the save flag": (window) => delete window["gSaveOperationInProgress"],
    "the send listener": (window) => delete window["gMsgCompose"].addMsgSendListener,
    "the compose object": (window) => delete window["gMsgCompose"],
    "the status text": (window) => (window["document"].getElementById = () => null),
    "the window's visibility": (window) => delete window["docShell"],
    "the draft save mode": () => (Reflect.get(globalThis, "Ci").nsIMsgCompDeliverMode = { Now: 0 }),
    "the text of a failed copy": () => (Reflect.get(globalThis, "Services").strings.createBundle = () => ({ GetStringFromName: () => "" })),
};
for (const [name, take_away] of Object.entries(MISSING)) {
    test(`a Thunderbird without ${name} answers null with the window closed`, async () => {
        const app = fake_app({ change: take_away });
        assert.equal(await quiet(() => app.api.open(OPEN)), null);
        assert.deepEqual([app.windows.length, app.log.filter((entry) => entry === "close").length, app.timers.pending(), app.topics()], [0, 1, 0, []]);
    });
}

test("an editor that never gets ready answers null with the window closed, with most of the draft's 30 s left", async () => {
    const app = fake_app({ slow_editor: true });
    const opening = quiet(() => app.api.open(OPEN));
    app.timers.advance(EDITOR_LIMIT_MS - 1);
    assert.equal(app.windows.length, 1);
    app.timers.advance(1);
    assert.equal(await opening, null);
    assert.deepEqual([app.windows.length, app.timers.pending(), app.topics()], [0, 0, []]);
    assert.ok(EDITOR_LIMIT_MS <= 10_000);
});

test("a window that never opened and an unknown identity answer null and leave nothing", async () => {
    const failing = fake_app({ open_fails: true });
    assert.equal(await quiet(() => failing.api.open(OPEN)), null);
    assert.deepEqual([failing.timers.pending(), failing.topics()], [0, []]);
    const unknown = fake_app();
    assert.equal(await quiet(() => unknown.api.open({ identityId: "id9" })), null);
    assert.deepEqual(unknown.log, []);
});

test("an unsupported window that will not close rejects, so the caller opens no second one", async () => {
    const app = fake_app({ change: MISSING["GenericSendMessage"]!, stuck: true });
    await assert.rejects(quiet(() => app.api.open(OPEN)), /did not close/);
});

test("open closes the marked window of an earlier load and no other compose window", async () => {
    const app = fake_app();
    const [left, owners] = [app.add_window(true), app.add_window(false)];
    await app.api.open(OPEN);
    assert.deepEqual([left["closes"], owners["closes"]], [1, 0]);
    assert.equal(app.windows.length, 2);
});

test("save uses the automatic draft mode and no other, and the script names no other mode", async () => {
    const app = fake_app();
    await app.api.open(OPEN);
    assert.equal((await app.api.save()).result, "saved");
    assert.equal((await app.api.save()).result, "saved", "a correction saves the same window again");
    assert.deepEqual(app.modes, [MODES.AutoSaveAsDraft, MODES.AutoSaveAsDraft]);
    assert.equal(app.windows[0]!["gEditingDraft"], true);
    const source = readFileSync(new URL("../src/chrome/parent_draftwin.ts", import.meta.url), "utf8");
    const named = [...source.matchAll(/nsIMsgCompDeliverMode"\]\??\.(\w+)/g)].map((match) => match[1]);
    assert.deepEqual([...new Set(named)], ["AutoSaveAsDraft"]);
    assert.equal(source.match(/\.GenericSendMessage\(/g)?.length, 1);
    assert.doesNotMatch(source, /SendMessageLater|\bSendMessage\(|cmd_send|goDoCommand|sendMsg/);
});

const RESULTS: Record<string, { on_save: NonNullable<Options["on_save"]>; result: string }> = {
    "a message in the folder": { on_save: (app, window) => (app.arrive(), app.end(window)), result: "saved" },
    "no failure and no message, as a late IMAP folder gives": { on_save: (app, window) => app.end(window), result: "saved" },
    "only another message in the folder and a failed copy": { on_save: (app, window) => (app.arrive("other@example.org"), window["say"](FAILED), app.end(window)), result: "failed" },
    "a failed copy and Don't Save": { on_save: (app, window) => (window["say"](FAILED), app.end(window)), result: "failed" },
    "a failed copy told in the turn of the end": { on_save: (app, window) => (window["say"](FAILED, true), app.end(window)), result: "failed" },
    "a failed copy and a Retry whose message arrives": { on_save: (app, window) => (window["say"](FAILED), window["say"]("Copy complete."), app.arrive(), app.end(window)), result: "saved" },
    "a failed copy and a Retry that reports success with no message": { on_save: (app, window) => (window["say"](FAILED), window["say"]("Copy complete."), app.end(window)), result: "unknown" },
    "a failed copy and a Retry that fails too": { on_save: (app, window) => (window["say"](FAILED), window["say"]("Copying message to Drafts…"), window["say"](FAILED), app.end(window)), result: "failed" },
    "a send error": { on_save: (app, window) => (window["send_listeners"].forEach((listener: SendListener) => listener.onStopSending("", 1)), app.end(window)), result: "failed" },
    "a call that returns before any save began": { on_save: (_app, window) => void (window["gSaveOperationInProgress"] = false), result: "failed" },
    "a call that throws before any save began": { on_save: (_app, window) => ((window["gSaveOperationInProgress"] = false), Promise.reject(new Error("no"))), result: "failed" },
};
for (const [name, { on_save, result }] of Object.entries(RESULTS)) {
    test(`${name} answers ${result}, and the save leaves no listener behind`, async () => {
        const app = fake_app({ on_save });
        await app.api.open(OPEN);
        assert.equal((await app.api.save()).result, result);
        assert.deepEqual([app.folder_listeners.size, app.windows[0]!["send_listeners"].size, app.topics()], [0, 0, [QUIT]]);
    });
}

const SAVED_IDS: Record<string, { on_save: NonNullable<Options["on_save"]>; answer: object }> = {
    "the message that arrived": { on_save: (app, window) => (app.arrive(), app.end(window)), answer: { result: "saved", messageId: MESSAGE_ID } },
    "the announced copy of a late folder": { on_save: (app, window) => app.end(window), answer: { result: "saved", messageId: MESSAGE_ID } },
    "no id for a failed save": { on_save: (app, window) => (window["say"](FAILED), app.end(window)), answer: { result: "failed" } },
    "the copy that arrived, not a later announced one": {
        on_save: (app, window) => {
            window["send_listeners"].forEach((listener: SendListener) => listener.onGetDraftFolderURI("<retry@example.org>", ""));
            app.arrive();
            app.end(window);
        },
        answer: { result: "saved", messageId: MESSAGE_ID },
    },
};
for (const [name, { on_save, answer }] of Object.entries(SAVED_IDS)) {
    test(`save reports ${name}`, async () => {
        const app = fake_app({ on_save });
        await app.api.open(OPEN);
        assert.deepEqual(await app.api.save(), answer);
    });
}

test("save waits for the end of its own window's save, after the call returned", async () => {
    const app = fake_app({ on_save: () => {} });
    await app.api.open(OPEN);
    let answer: string | null = null;
    const saving = app.api.save().then(({ result }) => (answer = result));
    await settle();
    app.end(app.add_window(false));
    await settle();
    assert.equal(answer, null, "another window's end is not this one's");
    await assert.rejects(app.api.save(), /no hidden draft is ready/, "one save at a time");
    app.windows[0]!["say"](FAILED);
    app.end(app.windows[0]!);
    assert.equal(await saving, "failed");
});

test("a window closed during its save answers unknown, never failed, on every way out", async () => {
    for (const leave of [WAYS_OUT["close"]!, WAYS_OUT["the backstop of a dead background page"]!, WAYS_OUT["an add-on reload"]!]) {
        const app = fake_app({ on_save: (_app, window) => window["say"](FAILED) });
        await app.api.open(OPEN);
        const window = app.windows[0]!;
        const saving = app.api.save();
        await settle();
        await leave(app);
        assert.equal((await saving).result, "unknown");
        assert.equal(window["closes"], 1);
        assert.deepEqual([app.folder_listeners.size, app.topics()], [0, []]);
    }
});

test("behind Thunderbird's prompt the prompt closes first and the window right after it, on every way out", async () => {
    for (const leave of [WAYS_OUT["close"]!, WAYS_OUT["the backstop of a dead background page"]!, WAYS_OUT["an add-on reload"]!]) {
        const app = fake_app({ on_save: (_app, window) => window["say"](FAILED) });
        await app.api.open(OPEN);
        const [window, owners] = [app.windows[0]!, app.add_window(false)];
        const owners_prompt = app.open_prompt(owners);
        const saving = app.api.save();
        await settle();
        const prompt = app.open_prompt(window);
        let is_gone = false;
        const leaving = Promise.resolve(leave(app)).then(() => (is_gone = true));
        assert.equal((await saving).result, "unknown");
        assert.deepEqual([prompt["closed"], window["closed"]], [true, false], "the window ignores the first close");
        if (leave === WAYS_OUT["close"]) assert.equal(is_gone, false, "the next draft waits for the window to go");
        prompt["unwind"]();
        app.timers.advance(CLOSE_RETRY_MS);
        await leaving;
        assert.equal(window["closed"], true);
        assert.equal(app.timers.pending(), 0);
        assert.deepEqual([owners["closes"], owners_prompt["closes"]], [0, 0], "the user's window keeps its prompt");
    }
});

test("a close during a save also dismisses the second prompt, which Thunderbird ESR shows after the save ended, but none that shows once the tries are slow", async () => {
    const app = fake_app({ on_save: () => {} });
    await app.api.open(OPEN);
    const window = app.windows[0]!;
    void app.api.save();
    await settle();
    const first = app.open_prompt(window);
    const closing = quiet(() => app.api.close());
    app.end(window);
    const second = app.open_prompt(window);
    app.timers.advance(CLOSE_RETRY_MS);
    assert.deepEqual([first["closed"], second["closed"], window["closed"]], [true, true, false]);
    app.timers.advance(CLOSE_RETRY_MS * CLOSE_TRIES);
    await closing;
    const later = app.open_prompt(window);
    app.timers.advance(SLOW_CLOSE_RETRY_MS);
    assert.equal(later["closes"], 0);
    later["unwind"]();
    app.timers.advance(SLOW_CLOSE_RETRY_MS);
    assert.deepEqual([window["closed"], app.timers.pending()], [true, 0]);
});

test("a prompt that is not the one about the save stays, and the window goes once the user answered it", async () => {
    const cases = [
        { name: "a common dialog outside a save", href: COMMON_DIALOG, saving: false },
        { name: "another kind of prompt during a save", href: "chrome://example/content/other.xhtml", saving: true },
    ];
    for (const { name, href, saving } of cases) {
        const app = fake_app({ on_save: () => {} });
        await app.api.open(OPEN);
        const window = app.windows[0]!;
        if (saving) void app.api.save();
        await settle();
        const prompt = app.open_prompt(window, href);
        const closing = app.api.close();
        app.timers.advance(CLOSE_RETRY_MS);
        assert.deepEqual([prompt["closes"], window["closed"]], [0, false], name);
        prompt["unwind"]();
        app.timers.advance(CLOSE_RETRY_MS);
        await closing;
        assert.deepEqual([window["closed"], app.timers.pending()], [true, 0], name);
    }
});

test("a window that refuses to close is tried until it is gone on every way out, and meanwhile holds up no draft and is no compose window", async () => {
    for (const leave of [WAYS_OUT["close"]!, WAYS_OUT["the backstop of a dead background page"]!, WAYS_OUT["an add-on reload"]!]) {
        const options: Options = { stuck: true };
        const app = fake_app(options);
        await app.api.open(OPEN);
        const window = app.windows[0]!;
        await quiet(async () => {
            const leaving = leave(app);
            app.timers.advance(CLOSE_RETRY_MS * CLOSE_TRIES);
            await leaving;
        });
        assert.equal(window["windowtype"], undefined);
        options.stuck = false;
        window["modal"] = true;
        await app.api.open(OPEN);
        await app.api.close();
        assert.deepEqual([app.windows, app.timers.pending()], [[window], 1], "the next draft came and went, and added no second series of tries");
        app.timers.advance(SLOW_CLOSE_RETRY_MS * 100);
        assert.equal(window["closed"], false);
        window["modal"] = false;
        app.timers.advance(SLOW_CLOSE_RETRY_MS);
        assert.deepEqual([window["closed"], app.timers.pending()], [true, 0]);
    }
});

test("a listener that cannot be taken off after the save answers unknown, since a rejection would say that no save started", async () => {
    const app = fake_app({ on_save: (_app, window) => ((window["gMsgCompose"].removeMsgSendListener = () => { throw new Error("gone"); }), app.arrive(), app.end(window)) });
    await app.api.open(OPEN);
    assert.equal((await app.api.save()).result, "unknown");
});

test("a window closed just before its save starts no save and rejects", async () => {
    const app = fake_app({ slow_pills: true });
    await app.api.open(OPEN);
    const saving = app.api.save();
    await app.api.close();
    app.release_pills();
    await assert.rejects(saving, /closed before its save/);
    assert.deepEqual(app.modes, []);
});
