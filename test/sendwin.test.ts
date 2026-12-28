import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { IDLE_LIMIT_MS, OPEN_LIMIT_MS, SEND_LIMIT_MS, get_sendwin_api, shutdown } from "../src/chrome/parent_sendwin.ts";
import type { SendwinResult } from "../src/shared/protocol.ts";
import { fake_timers, settle } from "./hud_fakes.ts";

const COMPOSE = "chrome://messenger/content/messengercompose/messengercompose.xhtml";
const PROGRESS = "chrome://messenger/content/messengercompose/sendProgress.xhtml";
const SPELL_CHECK = "chrome://messenger/content/messengercompose/EdSpellCheck.xhtml";
const COMMON_DIALOG = "chrome://global/content/commonDialog.xhtml";
const DRAFT_TYPE = 9;
const NOW = 0;
const AUTOSAVE = 7;
const FAILURE = 0x80004005;
const ABORT = 0x80004004;
const RESET = 0x804b0014;
const REFUSED = 0x804b000d;
const names = ["ChromeUtils", "Services", "Ci", "Cr", "Components"];
const before = Object.fromEntries(names.map((name) => [name, Reflect.get(globalThis, name)]));

afterEach(() => {
    shutdown();
    Object.assign(globalThis, before);
});

type Win = Record<string, any>;

interface FakeApp {
    windows: Win[];
    passed_gate: boolean;
    say_status(text: string): void;
    gone(window: Win): void;
    dialog(opener: Win, href?: string, title?: string): Win;
}

interface Options {
    offline?: boolean;
    server?: { type: string } | null;
    identity?: object;
    /** Thunderbird takes its time with the window. */
    slow_open?: boolean;
    slow_editor?: boolean;
    /** Runs on our window before it is ready. */
    change?: (window: Win) => void;
    /** What Thunderbird does in the send, after its checks. Without it the send works. */
    on_send?: (app: FakeApp, window: Win) => void | Promise<void>;
    /** Runs before the last event that can stop the send, as a hook of another add-on does. */
    before_gate?: (window: Win, app: FakeApp) => void | Promise<void>;
}

/** Thunderbird as the script meets it: windows that come up on their own, the window watcher, and the compose window's send. */
function fake_app(options: Options = {}) {
    const timers = fake_timers();
    const observers = new Set<{ observe(window: Win, topic: string): void }>();
    const windows: Win[] = [];
    const modes: number[] = [];

    function make_window(href: string, extra: Win = {}): Win {
        const listeners = new Map<string, ((event: object) => void)[]>();
        const window: Win = {
            href,
            closed: false,
            closes: 0,
            shown: true,
            hidden_once: false,
            opener: null,
            location: { href },
            document: { title: "", getElementById: () => ({ textContent: window_status }) },
            docShell: { treeOwner: { QueryInterface: () => ({ getInterface: () => ({ set visibility(value: boolean) { window["shown"] = value; if (!value) window["hidden_once"] = true; } }) }) } },
            addEventListener: (type: string, listener: (event: object) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
            fire: (type: string, event: object = {}) => (listeners.get(type) ?? []).forEach((listener) => listener(event)),
            close() {
                window["closes"]++;
                if (window["closed"] || windows.some((other) => other["opener"] === window && other["href"] === COMMON_DIALOG)) return;
                app.gone(window);
            },
            ...extra,
        };
        return window;
    }
    let window_status = "";

    const fields = () => ({ draftId: "uri-42", from: "Robin <me@example.org>", to: "dana@example.org", cc: "", bcc: "", replyTo: "", newsgroups: "", followupTo: "", subject: "Meeting", returnReceipt: false, DSN: false, attachVCard: false, attachments: [{ name: "agenda.pdf", url: "file:///agenda" }] });

    function compose_window(uri: string): Win {
        const listeners = new Set<Record<string, (...args: unknown[]) => void>>();
        const compose_fields = { ...fields(), draftId: uri };
        const window: Win = make_window(COMPOSE, {
            arguments: [{ QueryInterface: () => ({ type: DRAFT_TYPE, originalMsgURI: "", composeFields: compose_fields }) }],
            composeEditorReady: false,
            gMsgCompose: { bodyModified: false, compFields: compose_fields, addMsgSendListener: (listener: never) => void listeners.add(listener), removeMsgSendListener: (listener: never) => void listeners.delete(listener) },
            gCurrentIdentity: { key: "id1" },
            gSendSigned: false,
            gSendEncrypted: false,
            gManualAttachmentReminder: false,
            progressListener: { onProgressChange: () => {} },
            DoSpellCheckBeforeSend: () => true,
            GetComposeDetails: () => compose_fields,
            pillifyRecipients: async () => {},
            tell: (name: string, ...args: unknown[]) => listeners.forEach((listener) => listener[name]!(...args)),
            start: () => window["tell"]("onStartSending", null, 0),
            stop: (code: number) => window["tell"]("onStopSending", null, code, null, null),
            bytes: () => window["progressListener"].onProgressChange(null, null, 10, 10, 10, 10),
            async GenericSendMessage(mode: number) {
                modes.push(mode);
                window["fire"]("compose-prepare-message-start", { detail: { msgType: mode } });
                if (window["DoSpellCheckBeforeSend"]()) return void app.dialog(window, SPELL_CHECK);
                await options.before_gate?.(window, app);
                let stopped = false;
                window["fire"]("compose-send-message", { detail: { msgType: mode }, preventDefault: () => (stopped = true) });
                if (stopped || window["closed"]) return;
                app.passed_gate = true;
                if (options.on_send) return options.on_send(app, window);
                window["start"]();
                window["bytes"]();
                window["stop"](0);
                app.gone(window);
            },
            /** The user's own Send in the shown window. Answers whether it got past the gate. */
            send_by_hand(): boolean {
                let stopped = false;
                window["fire"]("compose-prepare-message-start", { detail: { msgType: NOW } });
                window["fire"]("compose-send-message", { detail: { msgType: NOW }, preventDefault: () => (stopped = true) });
                window["fire"]("compose-prepare-message-completed");
                return !stopped;
            },
            /** The user's own Send, cancelled at a question of Thunderbird, so it never gets to the gate. */
            cancel_send_by_hand(): void {
                window["fire"]("compose-prepare-message-start", { detail: { msgType: NOW } });
                window["fire"]("compose-prepare-message-completed");
            },
            /** Goes through the same event and the same listeners as a send. Answers whether it saved. */
            autosave(): boolean {
                let stopped = false;
                window["fire"]("compose-send-message", { detail: { msgType: AUTOSAVE }, preventDefault: () => (stopped = true) });
                if (stopped) return false;
                window["start"]();
                window["stop"](0);
                return true;
            },
        });
        return window;
    }

    const app = {
        timers,
        windows,
        modes,
        passed_gate: false,
        watchers: () => observers.size,
        say_status: (text: string) => void (window_status = text),
        gone(window: Win) {
            window["closed"] = true;
            windows.splice(windows.indexOf(window), 1);
            for (const observer of [...observers]) observer.observe(window, "domwindowclosed");
        },
        /** A window as it comes up: known to the watcher, then named, then loaded. */
        show(window: Win): Win {
            windows.push(window);
            for (const observer of [...observers]) observer.observe(window, "domwindowopened");
            window["fire"]("DOMContentLoaded");
            window["fire"]("load");
            return window;
        },
        dialog: (opener: Win, href = COMMON_DIALOG, title = ""): Win => app.show(make_window(href, { opener, document: { title } })),
        user_opens: (uri = "uri-42") => {
            const window = app.show(compose_window(uri));
            window["composeEditorReady"] = true;
            return window;
        },
        come_up() {
            const window = compose_window("uri-42");
            options.change?.(window);
            window["composeEditorReady"] = !options.slow_editor;
            return app.show(window);
        },
    };

    const identity = { key: "id1", signMail: false, encryptionPolicy: 0, ...options.identity };
    const mail_services = {
        accounts: { allIdentities: [identity] },
        outgoingServer: { getServerByIdentity: () => (options.server === undefined ? { type: "smtp" } : options.server) },
        headerParser: { parseEncodedHeaderW: (text: string) => text.split(",").filter(Boolean).map((entry) => ({ email: /<(.*)>/.exec(entry)?.[1] ?? entry.trim() })) },
        compose: { OpenComposeWindow: () => void (options.slow_open || app.come_up()) },
    };
    Object.assign(globalThis, {
        Ci: { nsIMsgCompDeliverMode: { Now: NOW }, nsIMsgCompType: { Draft: DRAFT_TYPE }, nsIMsgCompFormat: { Default: 0 } },
        Cr: { NS_ERROR_FAILURE: FAILURE, NS_ERROR_ABORT: ABORT, NS_ERROR_CONNECTION_REFUSED: REFUSED, NS_ERROR_UNKNOWN_HOST: 0x804b001e, NS_ERROR_OFFLINE: 0x804b0010 },
        Components: { isSuccessCode: (code: number) => code === 0 },
        ChromeUtils: {
            generateQI: () => undefined,
            importESModule: (url: string) =>
                url.endsWith("/Timer.sys.mjs") ? { setTimeout: (run: () => void, ms: number) => timers.set(run, ms), clearTimeout: (id: unknown) => timers.clear(id) }
                : url.endsWith("/MailServices.sys.mjs") ? { MailServices: mail_services }
                : { ExtensionUtils: { ExtensionError: class extends Error {} } },
        },
        Services: {
            io: { offline: options.offline === true },
            strings: { createBundle: () => ({ GetStringFromName: (name: string) => `text ${name}` }) },
            wm: { getEnumerator: () => windows.filter((window) => window["href"] === COMPOSE) },
            ww: { registerNotification: (observer: never) => void observers.add(observer), unregisterNotification: (observer: never) => void observers.delete(observer) },
        },
    });
    const context = { extension: { messageManager: { get: (id: number) => ({ folder: { getUriForMsg: () => `uri-${id}` } }) }, tabManager: { convert: () => ({ id: 70 }) } } };
    return Object.assign(app, { api: get_sendwin_api(context as never).sendwin });
}

const DRAFT = { messageId: 42, identityId: "id1" };
const not_sent = (refusal: string) => ({ outcome: "not_sent", refusal });

/** Opens the draft and starts its send. */
async function sending(options: Options = {}) {
    const app = fake_app(options);
    await app.api.open(DRAFT);
    const window = app.windows[0]!;
    let result: SendwinResult | undefined;
    const done = app.api.send().then((value) => (result = value));
    await settle();
    return { app, window, done, result: () => result };
}

const nothing_held = (app: ReturnType<typeof fake_app>) => assert.deepEqual([app.watchers(), app.timers.pending()], [0, 0], "no watcher and no timer is left");

test("the draft opens hidden, is sent with the one mode that sends at once, and its window goes by itself", async () => {
    const app = fake_app();
    assert.deepEqual(await app.api.open(DRAFT), { tabId: 70 });
    const window = app.windows[0]!;
    assert.equal(window["shown"], false);
    assert.deepEqual(await app.api.send(), { outcome: "sent" });
    assert.deepEqual([app.modes, window["shown"], window["closes"]], [[NOW], false, 0]);
    nothing_held(app);
});

test("the send names its mode once, and no caller can pass another", () => {
    const source = readFileSync(new URL("../src/chrome/parent_sendwin.ts", import.meta.url), "utf8");
    assert.deepEqual([...source.matchAll(/window\.GenericSendMessage\((.*?)\)\./g)].map(([, mode]) => mode), ['Ci["nsIMsgCompDeliverMode"].Now']);
});

for (const [name, options, refusal] of [
    ["offline", { offline: true }, "offline"],
    ["without an outgoing server", { server: null }, "no_server"],
    ["with an identity that signs", { identity: { signMail: true } }, "sign_or_encrypt"],
    ["with an identity that encrypts", { identity: { encryptionPolicy: 2 } }, "sign_or_encrypt"],
] as [string, Options, string][]) {
    test(`${name} the check says so and no window opens`, async () => {
        const app = fake_app(options);
        assert.equal(await app.api.check(DRAFT), refusal);
        await assert.rejects(app.api.open(DRAFT));
        assert.equal(app.windows.length, 0);
        nothing_held(app);
    });
}

test("a draft open in a window of the user is refused, and that window is left alone", async () => {
    const app = fake_app();
    assert.equal(await app.api.check(DRAFT), null);
    const theirs = app.user_opens("uri-42?number=3");
    assert.equal(await app.api.check(DRAFT), "open_elsewhere");
    await assert.rejects(app.api.open(DRAFT));
    assert.deepEqual([theirs["shown"], theirs["closed"], theirs["hidden_once"]], [true, false, false]);
});

test("only the window of this draft is hidden, whatever else opens meanwhile", async () => {
    const app = fake_app({ slow_open: true });
    const opening = app.api.open(DRAFT);
    await settle();
    const others = [app.user_opens("uri-7"), app.dialog({}, COMMON_DIALOG), app.dialog({}, "chrome://messenger/content/messenger.xhtml")];
    app.come_up();
    await opening;
    assert.ok(others.every((window) => window["shown"] && !window["hidden_once"] && window["closes"] === 0));
    await app.api.close();
});

test("a second window with the same draft shows both and sends neither", async () => {
    const app = fake_app({ slow_editor: true });
    const opening = app.api.open(DRAFT);
    await settle();
    const [ours] = app.windows;
    const other = app.user_opens();
    ours!["fire"]("compose-editor-ready");
    await assert.rejects(opening);
    assert.deepEqual([ours!["shown"], ours!["closed"], other["shown"], other["closed"]], [true, false, true, false]);
    nothing_held(app);
});

test("a window that is not there in time is given up, and shows like any other when it comes later", async () => {
    const app = fake_app({ slow_open: true });
    const opening = app.api.open(DRAFT);
    await settle();
    app.timers.advance(OPEN_LIMIT_MS);
    await assert.rejects(opening);
    nothing_held(app);
    const late = app.come_up();
    assert.deepEqual([late["shown"], late["hidden_once"]], [true, false]);
});

test("an editor that never gets ready closes the hidden window", async () => {
    const app = fake_app({ slow_editor: true });
    const opening = app.api.open(DRAFT);
    await settle();
    app.timers.advance(OPEN_LIMIT_MS);
    await assert.rejects(opening);
    assert.equal(app.windows.length, 0);
    nothing_held(app);
});

test("a second open is refused while one is held, and close, an add-on stop and the idle limit each close a window that was not sent", async () => {
    for (const leave of [(app: ReturnType<typeof fake_app>) => app.api.close(), () => shutdown(), (app: ReturnType<typeof fake_app>) => app.timers.advance(IDLE_LIMIT_MS)]) {
        const app = fake_app();
        await app.api.open(DRAFT);
        await assert.rejects(app.api.open(DRAFT));
        await leave(app);
        assert.equal(app.windows.length, 0);
        nothing_held(app);
        assert.deepEqual(await app.api.send(), not_sent("not_started"));
        assert.deepEqual(app.modes, []);
    }
});

test("Thunderbird's spell check is off in this window alone, and back on when the window goes to the user", async () => {
    const { app, window, done } = await sending({ on_send: (_app, target) => (target["start"](), new Promise(() => {})) });
    assert.ok(app.windows.every(({ href }) => href !== SPELL_CHECK));
    assert.equal(window["DoSpellCheckBeforeSend"](), false);
    app.timers.advance(SEND_LIMIT_MS);
    await done;
    assert.equal(window["DoSpellCheckBeforeSend"](), true);
});

test("a spell check window that opens all the same is never closed, and shows with the message", async () => {
    const { app, window } = await sending({ before_gate: (target, running) => (running.dialog(target, SPELL_CHECK), new Promise(() => {})) });
    const spell_check = app.windows.find(({ href }) => href === SPELL_CHECK)!;
    assert.deepEqual([spell_check["closes"], spell_check["shown"], window["shown"]], [0, true, true]);
    app.timers.advance(SEND_LIMIT_MS);
    await settle();
    assert.equal(spell_check["closes"], 0);
});

for (const [name, change, refusal] of [
    ["signs", (window: Win) => (window["gSendSigned"] = true), "sign_or_encrypt"],
    ["encrypts", (window: Win) => (window["gSendEncrypted"] = true), "sign_or_encrypt"],
    ["has a reminder", (window: Win) => (window["gManualAttachmentReminder"] = true), "attachment_reminder"],
] as [string, (window: Win) => void, string][]) {
    test(`a window that ${name} is closed and not sent`, async () => {
        const { app, done } = await sending({ change });
        assert.deepEqual(await done, not_sent(refusal));
        assert.deepEqual([app.modes, app.windows.length], [[], 0]);
        nothing_held(app);
    });
}

const HOOKS: Record<string, (window: Win) => void> = {
    "a recipient": (window) => (window["gMsgCompose"].compFields.bcc = "eve@example.org"),
    "the subject": (window) => (window["gMsgCompose"].compFields.subject = "Other"),
    "the identity": (window) => (window["gCurrentIdentity"] = { key: "id2" }),
    "an attachment": (window) => window["gMsgCompose"].compFields.attachments.push({ name: "b", url: "file:///b" }),
    "a receipt": (window) => (window["gMsgCompose"].compFields.returnReceipt = true),
};
for (const [name, hook] of Object.entries(HOOKS)) {
    test(`a hook of another add-on that changes ${name} at the last moment stops the send`, async () => {
        const { app, done } = await sending({ before_gate: hook });
        assert.deepEqual(await done, not_sent("changed"));
        assert.deepEqual([app.passed_gate, app.windows.length], [false, 0]);
    });
}

for (const [name, hook] of Object.entries(HOOKS)) {
    test(`a change of ${name} between the open and the send stops the send`, async () => {
        const app = fake_app();
        await app.api.open(DRAFT);
        hook(app.windows[0]!);
        assert.deepEqual(await app.api.send(), not_sent("changed"));
        assert.deepEqual([app.modes, app.windows.length], [[], 0]);
        nothing_held(app);
    });
}

test("text left in an address field that turns into a recipient stops the send", async () => {
    const { app, done } = await sending({ change: (window) => (window["pillifyRecipients"] = async () => void (window["gMsgCompose"].compFields.to += ", eve@example.org")) });
    assert.deepEqual(await done, not_sent("changed"));
    assert.deepEqual(app.modes, []);
});

test("signing turned on at the last moment stops the send", async () => {
    const { app, done } = await sending({ before_gate: (window) => void (window["gSendSigned"] = true) });
    assert.deepEqual(await done, not_sent("sign_or_encrypt"));
    assert.equal(app.passed_gate, false);
});

for (const [title, refusal] of [["text attachmentReminderTitle", "attachment_reminder"], ["Many recipients", "asked"]] as const) {
    test(`a question before the send ("${title}") is closed, which cancels, and named`, async () => {
        const { app, done } = await sending({
            before_gate: (window, running) => {
                const dialog = running.dialog(window, COMMON_DIALOG, title);
                assert.equal(dialog["closed"], true);
                // Thunderbird throws here, and never gets to the gate.
                throw new Error("Send aborted by the user");
            },
        });
        assert.deepEqual(await done, not_sent(refusal));
        assert.equal(app.windows.length, 0);
        nothing_held(app);
    });
}

test("the progress window of the send stays hidden, and another one is left alone", async () => {
    const { app } = await sending({ on_send: (running, window) => (window["start"](), running.dialog(window, PROGRESS), running.dialog({}, PROGRESS), new Promise(() => {})) });
    assert.deepEqual(app.windows.filter(({ href }) => href === PROGRESS).map(({ shown }) => shown), [false, true]);
});

/** Thunderbird reports each failure as an abort first and then with its code, and shows its report after that. */
const fail_with = (code: number, { bytes }: { bytes: boolean }): NonNullable<Options["on_send"]> => (app, window) => {
    window["start"]();
    if (bytes) window["bytes"]();
    window["stop"](ABORT);
    window["stop"](code);
    app.dialog(window, COMMON_DIALOG, "Send Message Error");
};
for (const [name, options, code, bytes, result] of [
    ["a server that refuses a recipient", {}, FAILURE, false, not_sent("server")],
    ["a server that refuses the whole message", {}, FAILURE, true, not_sent("server")],
    ["a server that is not there", {}, REFUSED, false, not_sent("server")],
    ["a connection that breaks before the message", {}, RESET, false, not_sent("server")],
    ["a connection that breaks after the message", {}, RESET, true, { outcome: "unknown" }],
    ["an unclear failure of a server that is not SMTP", { server: { type: "ews" } }, FAILURE, false, { outcome: "unknown" }],
    ["no connection to a server that is not SMTP", { server: { type: "ews" } }, REFUSED, false, not_sent("server")],
] as [string, Options, number, boolean, SendwinResult][]) {
    test(`${name}: ${"refusal" in result ? "surely not sent, and no window is left" : "maybe sent, and the window shows with its report"}`, async () => {
        const { app, window, done } = await sending({ ...options, on_send: fail_with(code, { bytes }) });
        assert.deepEqual(await done, result);
        await settle();
        const report = app.windows.find(({ href }) => href === COMMON_DIALOG);
        if ("refusal" in result) assert.equal(app.windows.length, 0);
        else assert.deepEqual([window["shown"], window["closes"], report?.["closes"]], [true, 0, 0]);
        nothing_held(app);
    });
}

test("an abort with nothing behind it is unclear once the message is out", async () => {
    const { done } = await sending({ on_send: (_app, window) => (window["start"](), window["bytes"](), window["stop"](ABORT)) });
    assert.deepEqual(await done, { outcome: "unknown" });
});

test("an untrusted certificate is not sent, and its question stays with the window", async () => {
    const { app, window, done } = await sending({
        on_send(running, target) {
            fail_with(0x805a2ff4, { bytes: false })(running, target);
            running.dialog(target, "chrome://pippki/content/exceptionDialog.xhtml");
            target["tell"]("onTransportSecurityError", null, 0x805a2ff4, null, "");
        },
    });
    assert.deepEqual(await done, not_sent("certificate"));
    assert.deepEqual([window["shown"], window["closes"], app.windows.length], [true, 0, 2]);
});

test("a password question shows with the message, and the send goes on once it is answered", async () => {
    let finish = () => {};
    const { app, window, done, result } = await sending({ on_send: (running, target) => (target["start"](), running.dialog(target, COMMON_DIALOG, "Password"), new Promise((resolve) => (finish = resolve))) });
    const question = app.windows.find(({ href }) => href === COMMON_DIALOG)!;
    assert.deepEqual([window["shown"], question["shown"], question["closes"], result()], [true, true, 0, undefined]);
    app.gone(question);
    window["bytes"]();
    window["stop"](0);
    app.gone(window);
    finish();
    assert.deepEqual(await done, { outcome: "sent" });
});

test("a failed Sent copy shows the window with the question in front, and nothing ever closes them", async () => {
    const { app, window, done } = await sending({
        on_send(running, target) {
            target["start"]();
            running.dialog(target, PROGRESS);
            target["bytes"]();
            target["stop"](0);
            running.say_status("text copyMessageFailed");
            running.dialog(target, COMMON_DIALOG, "Save Message");
            return new Promise(() => {});
        },
    });
    assert.deepEqual(await done, { outcome: "sent_no_copy" });
    const question = app.windows.find(({ href }) => href === COMMON_DIALOG)!;
    assert.deepEqual([question["hidden_once"], question["shown"]], [true, true], "put back after the windows it belongs to");
    nothing_held(app);
    await app.api.close();
    shutdown();
    app.timers.advance(SEND_LIMIT_MS * 2);
    assert.ok(app.windows.every((each) => each["shown"] && each["closes"] === 0));
    assert.equal(window["closed"], false);
});

test("another question after the send leaves it sent", async () => {
    const { done } = await sending({ on_send: (running, target) => (target["start"](), target["stop"](0), running.dialog(target), new Promise(() => {})) });
    assert.deepEqual(await done, { outcome: "sent" });
});

test("with no end in 60 s the answer is unknown and the window shows, and no timer or close touches it before or after", async () => {
    const { app, window, done, result } = await sending({ on_send: (running, target) => (target["start"](), target["bytes"](), running.dialog(target, PROGRESS), new Promise(() => {})) });
    app.timers.advance(SEND_LIMIT_MS - 1);
    await app.api.close();
    await settle();
    assert.deepEqual([result(), window["shown"], window["closes"]], [undefined, false, 0]);
    app.timers.advance(1);
    assert.deepEqual(await done, { outcome: "unknown" });
    app.timers.advance(SEND_LIMIT_MS * 2);
    assert.ok(app.windows.every((each) => each["shown"] && each["closes"] === 0));
    nothing_held(app);
});

test("a mail that is out with its copy still under way after 60 s is sent with no copy", async () => {
    const { app, window, done } = await sending({ on_send: (_app, target) => (target["start"](), target["stop"](0), new Promise(() => {})) });
    app.timers.advance(SEND_LIMIT_MS);
    assert.deepEqual(await done, { outcome: "sent_no_copy" });
    assert.equal(window["shown"], true);
});

test("a hook that never ends is not sent after 60 s, and cannot send later", async () => {
    let let_go = () => {};
    const { app, done } = await sending({ before_gate: () => new Promise((resolve) => (let_go = resolve)) });
    app.timers.advance(SEND_LIMIT_MS);
    assert.deepEqual(await done, not_sent("not_started"));
    let_go();
    await settle();
    assert.equal(app.passed_gate, false);
});

test("an autosave while a hook hangs does not save, does not count as the send and does not open the gate", async () => {
    let let_go = () => {};
    const { app, window, done, result } = await sending({ before_gate: () => new Promise((resolve) => (let_go = resolve)) });
    assert.equal(window["autosave"](), false);
    await settle();
    assert.equal(result(), undefined);
    window["gMsgCompose"].compFields.bcc = "eve@example.org";
    let_go();
    assert.deepEqual(await done, not_sent("changed"));
    assert.equal(app.passed_gate, false);
});

test("an add-on stop while a hook hangs gives the window back with its spell check and its autosave", async () => {
    const { window } = await sending({ before_gate: () => new Promise(() => {}) });
    shutdown();
    assert.deepEqual([window["shown"], window["DoSpellCheckBeforeSend"](), window["autosave"]()], [true, true, true]);
});

test("after an add-on stop each press of Send lets the window out once, and a held send of ours cannot follow with other content", async () => {
    let let_go = () => {};
    const { app, window } = await sending({ before_gate: () => new Promise((resolve) => (let_go = resolve)) });
    shutdown();
    window["gMsgCompose"].compFields.to = "lee@example.org";
    assert.equal(window["send_by_hand"](), true);
    assert.equal(window["send_by_hand"](), true);
    let_go();
    await settle();
    assert.equal(app.passed_gate, false);
});

test("a send held at an add-on stop does not take out the text the user goes on editing after a cancelled Send", async () => {
    let let_go = () => {};
    const { app, window } = await sending({ before_gate: () => new Promise((resolve) => (let_go = resolve)) });
    shutdown();
    window["cancel_send_by_hand"]();
    window["gMsgCompose"].compFields.subject = "Half a subject";
    let_go();
    await settle();
    assert.equal(app.passed_gate, false);
});

for (const by_hand of [true, false]) {
    test(`a send held at an add-on stop does not follow in the unchanged window ${by_hand ? "after the user sent it" : "before the user presses Send"}`, async () => {
        let let_go = () => {};
        const { app, window } = await sending({ before_gate: () => new Promise((resolve) => (let_go = resolve)) });
        shutdown();
        if (by_hand) assert.equal(window["send_by_hand"](), true);
        let_go();
        await settle();
        assert.equal(app.passed_gate, false);
        assert.equal(window["send_by_hand"](), true);
    });
}

test("an add-on stop during a send shows the window and leaves the send to Thunderbird", async () => {
    const { app, window } = await sending({ on_send: (running, target) => (target["start"](), running.dialog(target, PROGRESS), new Promise(() => {})) });
    shutdown();
    assert.ok(app.windows.every((each) => each["shown"] && each["closes"] === 0));
    assert.equal(window["closed"], false);
    nothing_held(app);
});

test("a window that goes in the middle of a send is unclear", async () => {
    const { app, window, done } = await sending({ on_send: (_app, target) => (target["start"](), new Promise(() => {})) });
    app.gone(window);
    assert.deepEqual(await done, { outcome: "unknown" });
    nothing_held(app);
});
