// Stand-ins for the Thunderbird globals the chrome parent reads, so node can load and drive it.

import * as field_vim from "../src/chrome/field_vim.ts";
import * as field_vim_block from "../src/chrome/field_vim_block.ts";
import * as field_vim_macro from "../src/chrome/field_vim_macro.ts";
import * as pane_focus from "../src/chrome/pane_focus.ts";
import * as key_matcher from "../src/shared/key_matcher.ts";

export interface PlatformStub {
    window_listeners: Map<string, { chromeURLs: string[]; onLoadWindow(window: unknown): void; onUnloadWindow(window: unknown): void }>;
    register_calls: number;
    /** The style sheets registered through the style sheet service, by URI spec. */
    sheets: string[];
    /** The page actor's parent, which scrolls nothing. A test sets `scroll` to make it take a key. */
    page_actor: { scroll(...args: unknown[]): boolean; hooks?: { on_key(window: unknown, key: unknown): void } };
    restore(): void;
}

export class StubExtensionError extends Error {}

/** The members of the Extension object that the keys and pages parents read to load the shared key matcher. A fresh one per context, since the first load leaves its root name on it. */
export const add_on_load = () => ({ rootURI: "jar:file:///desertbird.xpi!/", callOnClose() {} });

export function stub_platform(main_windows: unknown[] = []): PlatformStub {
    const page_actor: PlatformStub["page_actor"] & Record<string, unknown> = { start(hooks: never) { page_actor.hooks = hooks; }, stop() {}, set_keys() {}, set_insert() {}, takes_keys: () => false, scroll: (..._args: unknown[]) => false, blur: () => false };
    const stub: PlatformStub = { window_listeners: new Map(), register_calls: 0, sheets: [], page_actor, restore: () => {} };
    const modules: Record<string, Record<string, unknown>> = {
        "resource://gre/modules/ExtensionCommon.sys.mjs": {
            ExtensionCommon: {
                EventManager: class {
                    options: { register(fire: { async(value: unknown): void }): () => void };
                    constructor(options: { register(fire: { async(value: unknown): void }): () => void }) {
                        this.options = options;
                    }
                    api() {
                        const options = this.options;
                        return { subscribe: (listener: (value: unknown) => void) => options.register({ async: listener }) };
                    }
                },
            },
        },
        "resource:///modules/ExtensionSupport.sys.mjs": {
            ExtensionSupport: {
                registerWindowListener(id: string, listener: never) {
                    stub.register_calls++;
                    stub.window_listeners.set(id, listener);
                },
                unregisterWindowListener: (id: string) => stub.window_listeners.delete(id),
            },
        },
        "resource://gre/modules/ExtensionUtils.sys.mjs": { ExtensionUtils: { ExtensionError: StubExtensionError } },
    };
    // The pages API loads the page actor's parent from a `resource://` root of its own. Here it is a module that does nothing. The shared key matcher and the shared pane focus module under their root are the real ones.
    const globals = globalThis as Record<string, unknown>;
    const before = { ChromeUtils: globals["ChromeUtils"], Services: globals["Services"], Ci: globals["Ci"], Cc: globals["Cc"] };
    const sheet_service = { USER_SHEET: 1, loadAndRegisterSheet: (uri: { spec: string }) => void stub.sheets.push(uri.spec), unregisterSheet: (uri: { spec: string }) => void (stub.sheets.includes(uri.spec) && stub.sheets.splice(stub.sheets.indexOf(uri.spec), 1)) };
    globals["Cc"] = { "@mozilla.org/content/style-sheet-service;1": { getService: () => sheet_service } };
    globals["ChromeUtils"] = { importESModule: (url: string) => modules[url] ?? (url.endsWith("/fieldvim_block.sys.mjs") ? field_vim_block : url.endsWith("/fieldvim_macro.sys.mjs") ? field_vim_macro : url.startsWith("resource://desertbird-actor-") ? page_actor : url.startsWith("resource://desertbird-keys-") ? (url.endsWith("/experiment/fieldvim.sys.mjs") ? field_vim : url.endsWith("/experiment/pane_focus.sys.mjs") ? pane_focus : key_matcher) : undefined) };
    globals["Services"] = { prefs: fake_prefs(), startup: { shuttingDown: false }, wm: { getEnumerator: () => main_windows }, io: { newURI: (spec: string) => ({ spec }), getProtocolHandler: () => ({ QueryInterface: () => ({ setSubstitution() {} }) }) } };
    globals["Ci"] = { nsIResProtocolHandler: {}, nsMsgNavigationType: { nextMessage: 2, previousMessage: 3, nextUnreadMessage: 7, previousUnreadMessage: 8 } };
    stub.restore = () => {
        globals["ChromeUtils"] = before.ChromeUtils;
        globals["Services"] = before.Services;
        globals["Ci"] = before.Ci;
        globals["Cc"] = before.Cc;
    };
    return stub;
}

/** A pref store with a default branch and a user branch, as `Services.prefs` has. A user value shadows the default, and `clearUserPref` falls back to it. */
export function fake_prefs(defaults: Record<string, string | boolean> = {}) {
    const user = new Map<string, string | boolean>();
    const read = (name: string, fallback?: string | boolean) => {
        const value = user.has(name) ? user.get(name) : defaults[name];
        if (value !== undefined) return value;
        if (fallback === undefined) throw new Error(`no pref ${name}`);
        return fallback;
    };
    return {
        user,
        getStringPref: (name: string, fallback?: string) => read(name, fallback) as string,
        getBoolPref: (name: string, fallback?: boolean) => read(name, fallback) as boolean,
        setStringPref: (name: string, value: string) => void user.set(name, value),
        setBoolPref: (name: string, value: boolean) => void user.set(name, value),
        prefHasUserValue: (name: string) => user.has(name),
        clearUserPref: (name: string) => void user.delete(name),
    };
}

/** One port of a fake `runtime.connectNative`: it records what the add-on posts and lets a test speak as the host. */
export interface FakeNativePort {
    posted: object[];
    disconnected: boolean;
    postMessage(message: object): void;
    disconnect(): void;
    onMessage: { addListener(listener: (message: unknown) => void): void; removeListener(listener: (message: unknown) => void): void };
    onDisconnect: { addListener(listener: (port: unknown) => void): void; removeListener(listener: (port: unknown) => void): void };
    /** The host sends a frame. */
    host_says(message: unknown): void;
    /** The host process ends, as when it exits or is not installed. */
    host_drops(): void;
    listener_count(): number;
}

export interface FakeNativeMessaging {
    ports: FakeNativePort[];
    names: string[];
    connectNative(application: string): FakeNativePort;
    /** Makes the next connect throw, as a missing permission does. */
    fail_next: boolean;
}

export function fake_native_messaging(): FakeNativeMessaging {
    const fake: FakeNativeMessaging = {
        ports: [],
        names: [],
        fail_next: false,
        connectNative(application) {
            if (fake.fail_next) {
                fake.fail_next = false;
                throw new Error("no native messaging");
            }
            const message_listeners = new Set<(message: unknown) => void>();
            const disconnect_listeners = new Set<(port: unknown) => void>();
            const port: FakeNativePort = {
                posted: [],
                disconnected: false,
                postMessage(message) {
                    if (port.disconnected) throw new Error("the port is closed");
                    port.posted.push(message);
                },
                disconnect: () => void (port.disconnected = true),
                onMessage: { addListener: (listener) => void message_listeners.add(listener), removeListener: (listener) => void message_listeners.delete(listener) },
                onDisconnect: { addListener: (listener) => void disconnect_listeners.add(listener), removeListener: (listener) => void disconnect_listeners.delete(listener) },
                host_says: (message) => [...message_listeners].forEach((listener) => listener(message)),
                host_drops() {
                    port.disconnected = true;
                    [...disconnect_listeners].forEach((listener) => listener(port));
                },
                listener_count: () => message_listeners.size + disconnect_listeners.size,
            };
            fake.names.push(application);
            fake.ports.push(port);
            return port;
        },
    };
    return fake;
}
