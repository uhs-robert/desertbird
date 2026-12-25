// A compose window as the parent sees it, for the tests of the compose runtime and of the vim mode: fake fields, a status bar, the Thunderbird globals for the jumps, and a timer queue the test runs by hand.

import { COMPILED_KEYMAP_VERSION } from "../../vendor/desertfox/prefix_tree.ts";
import { mark_steps } from "../../src/background/config/keymap.ts";
import { compile_tab_keymap } from "../../src/background/commands/tab_keymaps.ts";
import type { ComposeKeyEvent } from "../../src/chrome/compose_runtime.ts";
import { get_composewin_api, shutdown } from "../../src/chrome/parent_composewin.ts";
import type { KeysEvent } from "../../src/shared/protocol.ts";
import { stub_platform } from "../chrome_stubs.ts";
import { fake_body } from "./fake_body.ts";

// The compose tree the background installs, compiled from the real defaults.
export function compose_tree(user: Parameters<typeof compile_tab_keymap>[1] = {}) {
    const root = JSON.parse(JSON.stringify(compile_tab_keymap("compose", user).compiled.modes.normal));
    mark_steps(root);
    return { version: COMPILED_KEYMAP_VERSION, root };
}

export const LABEL = { vimOnEscape: false, vimWrappedRows: true, labelLook: { badge: "font: 14px sans-serif;", classic: "font-family: sans-serif;", bracketed: false }, labelStyle: "classic" as const, labelColors: { dark: { normal: "#111111", visual: "#222222", insert: "#333333", resize: "#444444", on_badge: "#000000" }, light: { normal: "#aaaaaa", visual: "#bbbbbb", insert: "#cccccc", resize: "#dddddd", on_badge: "#ffffff" } } };

type Listener = (event: ComposeKeyEvent) => void;

export interface FakeElement {
    id: string;
    localName: string;
    popupOpen?: boolean;
    popup?: { state: string };
    in_pill?: boolean;
    /** The input sits in a row that the window does not show. */
    in_hidden_row?: boolean;
    closest?(selector: string): unknown;
}

/** A text input with the members the vim box reads and an editing history that `exec` drives as `document.execCommand` does: `insertText` and `delete` replace the selection, and each is one undo step. After an undo or a redo the restored text is selected, as Gecko leaves it. */
export interface FakeInput extends FakeElement {
    type: string;
    value: string;
    selectionStart: number | null;
    selectionEnd: number | null;
    selectionDirection: string;
    maxLength: number;
    readOnly: boolean;
    setSelectionRange(start: number, end: number): void;
    exec(command: string, text?: string): boolean;
    /** Every command `exec` ran, for a test that asserts no edit landed. */
    ran: string[];
    /** The switches of Thunderbird's address inputs, and what the search for the typed text found. */
    completeDefaultIndex?: boolean;
    minResultsForPopup?: number;
    closePopup?(): void;
    nsIAutocompleteInput?: object;
    controller?: { input: { wrappedJSObject: unknown } | null; searchString: string; matchCount: number };
}

export function fake_input(id: string, value = ""): FakeInput {
    const past: string[] = [];
    const future: string[] = [];
    const input: FakeInput = {
        id,
        localName: "input",
        type: "text",
        value,
        selectionStart: value.length,
        selectionEnd: value.length,
        selectionDirection: "none",
        maxLength: -1,
        readOnly: false,
        ran: [],
        closest(selector: string) {
            return (selector === "mail-address-pill" && this.in_pill) || (selector === ".address-row.hidden" && this.in_hidden_row) ? {} : null;
        },
        setSelectionRange(start, end) {
            input.selectionStart = start;
            input.selectionEnd = end;
        },
        exec(command, text = "") {
            input.ran.push(command);
            const [start, end] = [input.selectionStart ?? 0, input.selectionEnd ?? 0];
            if (command === "insertText" || command === "delete") {
                past.push(input.value);
                future.length = 0;
                const insert = command === "delete" ? "" : text;
                input.value = input.value.slice(0, start) + insert + input.value.slice(end);
                input.selectionStart = input.selectionEnd = start + insert.length;
                return true;
            }
            const [from, to] = command === "undo" ? [past, future] : [future, past];
            const was = from.pop();
            if (was === undefined) return false;
            to.push(input.value);
            input.value = was;
            input.selectionStart = input.selectionEnd = 0;
            return true;
        },
    };
    return input;
}

// A compose window as the parent sees it: a window root that holds the key listeners, the focused element, the status bar, the Thunderbird globals for the jumps and the commands, and a timer queue the test runs by hand.
export function compose_window(id: number, body_html?: string) {
    const listeners = new Set<Listener>();
    const element = (element_id: string, localName: string): FakeElement => ({ id: element_id, localName, closest(selector: string) { return selector === "mail-address-pill" && this.in_pill ? {} : null; } });
    // With `body_html` the body is an editor with a document of that markup, as the body adapter reads it.
    const body = body_html === undefined ? undefined : fake_body(body_html);
    const fields = { to: fake_input("toAddrInput"), cc: fake_input("ccAddrInput"), bcc: fake_input("bccAddrInput"), subject: fake_input("msgSubject"), body: (body?.editor ?? element("messageEditor", "editor")) as FakeElement, from: element("msgIdentity", "menulist") };
    for (const field of [fields.to, fields.cc, fields.bcc]) Object.assign(field, { completeDefaultIndex: true, minResultsForPopup: 2, closePopup() {}, nsIAutocompleteInput: {}, controller: { input: null, searchString: "", matchCount: 0 } });
    fields.cc.in_hidden_row = fields.bcc.in_hidden_row = true;
    // The recipients that Thunderbird made. It takes any text that an address input holds as the focus leaves it, before its search has answered. The focus is elsewhere before the call returns.
    const recipients: string[] = [];
    const move_focus = (next: FakeElement) => {
        const left = document.activeElement;
        if (left === next) return;
        document.activeElement = next;
        if (left && "exec" in left && left !== fields.subject) {
            const input = left as FakeInput;
            if (input.value.trim()) recipients.push(input.value.trim());
            input.value = "";
            input.setSelectionRange(0, 0);
        }
        // Leaving the body fires `blur` and no `focusout`.
        if (left === fields.body && body) body.window.dispatchEvent(new body.window.Event("blur"));
        else fire("blur");
        // Thunderbird updates its commands inside the focus call, and timers that are due can go off in it. They can also come after a whole run.
        if (window.runs_timers_in_focus) run_timers();
    };
    const fonts: unknown[] = [];
    const bar_children: { id: string; textContent: string; style: { cssText: string }; remove(): void }[] = [];
    const status_bar = { append: (node: (typeof bar_children)[number]) => void bar_children.push(node) };
    const document = {
        activeElement: fields.body as FakeElement | null,
        // The status text of the window and the editing command of the focused input.
        status: { textContent: "" },
        execCommand: (command: string, _show_ui: boolean, text?: string) => ("exec" in (document.activeElement ?? {}) ? (document.activeElement as FakeInput).exec(command, text) : false),
        documentElement: { getAttribute: () => "msgcompose" },
        fonts: { add: (face: unknown) => void fonts.push(face) },
        getElementById: (wanted: string) => (wanted === "status-bar" ? status_bar : wanted === "messageEditor" ? fields.body : wanted === "statusText" ? document.status : wanted === "msgSubject" ? Object.assign(fields.subject, { focus: () => move_focus(fields.subject) }) : (Object.values(fields).find((field) => field.id === wanted) ?? bar_children.find((child) => child.id === wanted) ?? null)),
        createElementNS: () => {
            const node = { id: "", textContent: "", style: { cssText: "" }, remove: () => void bar_children.splice(bar_children.indexOf(node), 1) };
            return node;
        },
    };
    const commands: string[] = [];
    const timers: (() => void)[] = [];
    const revealed: string[] = [];
    const scheme = { dark: false };
    // The mouse, input and blur listeners the vim host puts on the window, and a way to deliver an event to them.
    const events = new Map<string, Set<(event: { type: string }) => void>>();
    const window = {
        addEventListener: (type: string, listener: (event: { type: string }) => void) => void (events.get(type) ?? events.set(type, new Set()).get(type)!).add(listener),
        removeEventListener: (type: string, listener: (event: { type: string }) => void) => void events.get(type)?.delete(listener),
        id,
        stops_at_splitter: false,
        runs_timers_in_focus: true,
        FontFace: class {},
        matchMedia: () => ({ matches: scheme.dark }),
        windowRoot: { addEventListener: (_type: string, listener: Listener) => void listeners.add(listener), removeEventListener: (_type: string, listener: Listener) => void listeners.delete(listener) },
        document,
        focusMsgBody: () => move_focus(fields.body),
        showAndFocusAddressRow(row_id: string) {
            revealed.push(row_id);
            const input = { addressRowTo: fields.to, addressRowCc: fields.cc, addressRowBcc: fields.bcc }[row_id]!;
            input.in_hidden_row = false;
            move_focus(input);
        },
        goDoCommand: (command: string) => void commands.push(command),
        setTimeout: (callback: () => void) => void timers.push(callback),
    };
    const press = (key: string, modifiers: Partial<ComposeKeyEvent> = {}) => {
        const event = { key, code: "", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, target: null, cancelled: false, preventDefault() { this.cancelled = true; }, stopPropagation() {}, ...modifiers };
        for (const listener of [...listeners]) listener(event);
        return event;
    };
    const run_timers = () => timers.splice(0).forEach((callback) => callback());
    const label = () => bar_children.find((child) => child.id === "desertbird-compose-mode")?.textContent ?? null;
    const label_css = () => bar_children.find((child) => child.id === "desertbird-compose-mode")?.style.cssText ?? null;
    const fire = (type: string, more: object = {}) => events.get(type)?.forEach((listener) => listener({ type, ...more }));
    const focus = (name: keyof typeof fields) => void (document.activeElement = fields[name]);
    return { recipients, move_focus, window, body, fire, listening: () => [...events.values()].reduce((sum, set) => sum + set.size, 0), scheme, fonts, label_css, fields, press, run_timers, label, focus, commands, timers, revealed, listener_count: () => listeners.size, label_count: () => bar_children.length };
}

export type FakeCompose = ReturnType<typeof compose_window>;

export async function setup(open: FakeCompose[] = [compose_window(1)], { tree = compose_tree(), allow_send = false, vim_on_escape = false, vim_wrapped_rows = true } = {}) {
    const platform = stub_platform(open.map((each) => each.window));
    // `emitted` holds the finished commands and `reports` the pending-prefix events for the hud.
    const emitted: KeysEvent[] = [];
    const reports: KeysEvent[] = [];
    const context = { extension: { desertbird_key_matcher_root: "desertbird-keys-1", windowManager: { getWrapper: (window: { id: number }) => ({ id: window.id }) }, messageManager: { convert: () => null }, baseURI: { resolve: (path: string) => `moz-extension://x/${path}` } } };
    const api = get_composewin_api(context as never).composewin;
    (api.onInvocation as unknown as { subscribe(listener: (event: KeysEvent) => void): void }).subscribe((event) => void (event.command === "pending" ? reports : emitted).push(event));
    await api.install({ composeTree: tree as never, allowSend: allow_send, ...LABEL, vimOnEscape: vim_on_escape, vimWrappedRows: vim_wrapped_rows });
    const listener = () => platform.window_listeners.get("desertbird@uhs-robert/composewin");
    return { api, platform, emitted, reports, listener, done: () => (shutdown(), platform.restore()) };
}
