import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { plan_bridge_preset, plan_set, plan_toggle, plan_unset } from "../src/background/config/settings_plan.ts";
import { SETTING_DEFAULTS, SETTING_KINDS } from "../src/background/config/settings.ts";
import type { Settings } from "../src/background/config/settings.ts";
import { SETTINGS_KEY, USER_KEYMAP_KEY } from "../src/background/config/store.ts";
import { QUICK_REPLY_STORAGE_KEY, create_quick_reply_store } from "../src/background/quick_reply_store.ts";
import { HOST_VERSION_RECORD_VERSION, HOST_VERSION_STORAGE_KEY } from "../src/background/host_version_store.ts";
import { HOST_INSTALL_COMMAND, HOST_TARGET_VERSION } from "../src/shared/host_version.ts";
import { create_options_requests } from "../src/background/options_requests.ts";
import { GROUPS } from "../src/help/settings_model.ts";
import { SETTING_NAMES } from "../src/background/config/settings.ts";

const root = join(import.meta.dirname, "..");
const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
};

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

const GLOBAL_NAMES = ["window", "document", "location", "messenger"] as const;
const original_globals = new Map(GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
afterEach(() => {
    for (const [name, descriptor] of original_globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
    }
});

const OPTIONS_URL = "moz-extension://x/help/home.html";

/** The config store of the background, in a module copy of its own, so its edit queue is not the page's, as in two extension pages. */
async function background_store_module() {
    const context = "background";
    return (await import(`../src/background/config/store.ts?context=${context}`)) as typeof import("../src/background/config/store.ts");
}

/** One `storage.local` that the Settings page and the background page share, and the background's side: its `:set` edit and its handler of the page's writes, wired as `main.ts` wires them. Each set reaches every listener after it resolves, as `storage.onChanged` does. */
async function shared_storage(initial: Record<string, unknown> = {}) {
    const backing: Record<string, unknown> = structuredClone(initial);
    const listeners: Listener[] = [];
    const permission_requests: string[][] = [];
    const writes: string[] = [];
    type PermissionListener = (changed: { permissions?: string[] }) => void;
    const permission_listeners = { added: [] as PermissionListener[], removed: [] as PermissionListener[] };
    /** `grant` is the answer of every permission request, or a function that gives each answer. */
    const api = (grant: boolean | (() => Promise<boolean>) = true) => ({
        storage: {
            local: {
                get: async (keys?: string | string[]) => {
                    const wanted = keys === undefined ? Object.keys(backing) : typeof keys === "string" ? [keys] : keys;
                    return structuredClone(Object.fromEntries(wanted.filter((key) => key in backing).map((key) => [key, backing[key]])));
                },
                set: async (items: Record<string, unknown>) => {
                    const changes = Object.fromEntries(Object.entries(items).map(([key, value]) => [key, { newValue: structuredClone(value) }]));
                    writes.push(...Object.keys(items));
                    Object.assign(backing, structuredClone(items));
                    setTimeout(() => {
                        for (const listener of listeners) listener(changes, "local");
                    }, 0);
                },
            },
            onChanged: { addListener: (listener: Listener) => void listeners.push(listener) },
        },
        permissions: {
            onAdded: { addListener: (listener: PermissionListener) => void permission_listeners.added.push(listener) },
            onRemoved: { addListener: (listener: PermissionListener) => void permission_listeners.removed.push(listener) },
            contains: async () => grant === true,
            // Records the call before its first await, so a test can tell it ran inside the change event.
            request: (query: { permissions: string[] }) => (permission_requests.push(query.permissions), typeof grant === "function" ? grant() : Promise.resolve(grant)),
        },
        runtime: {
            onMessage: { addListener: () => {} },
            sendMessage: (message: unknown) => handle(message, { url: OPTIONS_URL }) ?? Promise.resolve(undefined),
        },
    });
    const background_api = api();
    const { edit_overrides, create_config_store } = await background_store_module();
    const config_store = create_config_store(background_api);
    const quick_replies = create_quick_reply_store(background_api);
    const handle = create_options_requests({
        from_settings_page: (sender) => sender.url?.split(/[?#]/)[0] === OPTIONS_URL,
        set_setting: (name, text) => edit_overrides(background_api, (overrides) => plan_set(overrides, name, text)),
        set_bridge_preset: (preset) => edit_overrides(background_api, (overrides) => plan_bridge_preset(overrides, preset)),
        set_keymap: (user_keymap) => config_store.write_user_keymap(user_keymap),
        set_quick_reply: (slot, text) => quick_replies.write_slot(slot, text),
    });
    /** The background's `:set`, `:toggle` and `:unset` path. */
    const edit = <T extends { overrides?: Partial<Settings> }>(plan: (overrides: Partial<Settings>) => T) => edit_overrides(background_api, plan);
    return { backing, api, permission_requests, permission_listeners, writes, edit };
}

/** Runs the real help site script against its real html on the Settings route, with the given storage api. */
async function open_options(api: object) {
    const html = readFileSync(join(root, "src", "help", "home.html"), "utf8").replace(/<link[^>]*>|<script[^>]*><\/script>/g, "");
    const dom = new JSDOM(html, { url: `${OPTIONS_URL}#/settings` });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, location: dom.window.location, messenger: api });
    await import(`../src/help/main.ts?run=${Math.random()}`);
    await settle();
    const document = dom.window.document;
    const field = (name: string) => document.getElementById(`setting_${name}`) as HTMLInputElement | HTMLSelectElement;
    const fire = (target: Element, type: string) => target.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
    /** Types into a field: the value, then the input event. */
    const type_into = (input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, text: string) => {
        input.focus();
        input.value = text;
        fire(input, "input");
    };
    /** Sets a field and leaves it, without waiting: the change event, then a Save click where the page has a Save button. A checkbox takes "true" or "false" as its tick. */
    const change = (input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, text: string) => {
        if (input.type === "checkbox") {
            input.focus();
            (input as HTMLInputElement).checked = text === "true";
        } else type_into(input, text);
        fire(input, "change");
        (document.getElementById("save") as HTMLButtonElement | null)?.click();
    };
    return {
        document,
        field,
        /** What a boolean setting's box shows, as the setting's text. */
        ticked: (name: string) => String((field(name) as HTMLInputElement).checked),
        /** Whether the row shows its `changed` badge. */
        badged(name: string) {
            const row = field(name).closest<HTMLElement>(".desertfox-settings-row")!;
            const shown = !row.querySelector<HTMLElement>(".desertfox-help-badge")!.hidden;
            assert.equal(row.dataset.changed, String(shown), name);
            return shown;
        },
        type_into,
        change,
        message: (name: string) => document.getElementById(`setting_${name}_message`)!.textContent,
        status: () => document.getElementById("status")!.textContent,
        async commit(name: string, text: string) {
            change(field(name), text);
            await settle();
        },
        /** Frees the look sheet links and the queued storage events, so nothing runs after the test. */
        async close() {
            await settle();
            for (const link of document.querySelectorAll("link")) link.onload?.(new dom.window.Event("load"));
            await settle();
        },
    };
}

const opposite = (name: "vim_wrapped_rows" | "notify_new_mail") => String(!SETTING_DEFAULTS[name]);

// Fails on the page with a Save button: it wrote back its whole form, which still held the value from before the `:set`.
test("a :set made after the page loads survives a later page commit of another setting", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    await storage.edit((overrides) => plan_set(overrides, "toast_ms", "600"));
    await settle();
    await page.commit("vim_wrapped_rows", opposite("vim_wrapped_rows"));
    assert.deepEqual(storage.backing[SETTINGS_KEY], { toast_ms: 600, vim_wrapped_rows: !SETTING_DEFAULTS.vim_wrapped_rows });
    await page.close();
});

// Fails when the page writes through an edit queue of its own: both reads come before both writes, and the later write drops the other change.
test("a page commit and a :toggle issued in the same turn both land", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const toggled = storage.edit((overrides) => plan_toggle(overrides, "notify_new_mail"));
    const committed = page.commit("toast_ms", "700");
    await Promise.all([toggled, committed]);
    await settle();
    assert.deepEqual(storage.backing[SETTINGS_KEY], { toast_ms: 700, notify_new_mail: !SETTING_DEFAULTS.notify_new_mail });
    await page.close();
});

test("a :set right after a page commit is kept, and the page shows it", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    page.change(page.field("vim_wrapped_rows"), opposite("vim_wrapped_rows"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await storage.edit((overrides) => plan_set(overrides, "toast_ms", "600"));
    await settle();
    assert.deepEqual(storage.backing[SETTINGS_KEY], { toast_ms: 600, vim_wrapped_rows: !SETTING_DEFAULTS.vim_wrapped_rows });
    assert.equal(page.field("toast_ms").value, "600");
    await page.close();
});

test("a storage change while a field is being edited keeps the typed text, and other rows refresh", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    page.type_into(page.field("toast_ms"), "12");
    await storage.edit((overrides) => plan_set(plan_set(overrides, "toast_ms", "900").overrides!, "toast_error_ms", "4000"));
    await settle();
    assert.equal(page.field("toast_ms").value, "12");
    assert.equal(page.message("toast_ms") !== "", true, "the half-typed value shows its check");
    assert.equal(page.field("toast_error_ms").value, "4000");
    await page.close();
});

test("a bad value shows under its field with aria-invalid, keeps the typed text and writes nothing", async () => {
    const storage = await shared_storage({ [SETTINGS_KEY]: { toast_ms: 800 } });
    const page = await open_options(storage.api());
    await page.commit("toast_ms", "soon");
    const input = page.field("toast_ms");
    assert.equal(input.value, "soon");
    assert.equal(input.getAttribute("aria-invalid"), "true");
    assert.match(page.message("toast_ms")!, /whole number/);
    assert.deepEqual(storage.backing[SETTINGS_KEY], { toast_ms: 800 });
    await page.commit("toast_ms", "900");
    assert.equal(input.getAttribute("aria-invalid"), "false");
    assert.equal(page.message("toast_ms"), "");
    assert.deepEqual(storage.backing[SETTINGS_KEY], { toast_ms: 900 });
    assert.equal(page.status(), "Saved toast_ms.");
    await page.close();
});

test("fast toggling ends on the last choice", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const select = page.field("vim_wrapped_rows");
    for (const value of ["true", "false", "true", "false", "true"]) page.change(select, value);
    await settle();
    assert.equal((storage.backing[SETTINGS_KEY] as Record<string, unknown>).vim_wrapped_rows ?? SETTING_DEFAULTS.vim_wrapped_rows, true);
    assert.equal(page.ticked("vim_wrapped_rows"), "true");
    for (const value of ["false", "true", "false"]) page.change(select, value);
    await settle();
    assert.equal((storage.backing[SETTINGS_KEY] as Record<string, unknown>).vim_wrapped_rows ?? SETTING_DEFAULTS.vim_wrapped_rows, false);
    await page.close();
});

test("the permission request runs inside the change event, and a denial reverts the field and writes nothing", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api(false));
    const select = page.field("external_editor");
    page.change(select, "true");
    assert.deepEqual(storage.permission_requests, [["nativeMessaging"]], "asked before the event returned, so before any other await");
    await settle();
    assert.equal(page.ticked("external_editor"), "false");
    assert.equal(page.badged("external_editor"), false);
    assert.match(page.message("external_editor")!, /nativeMessaging permission, and it was not granted/);
    assert.equal(storage.backing[SETTINGS_KEY], undefined);
    await page.close();
});

test("a granted permission saves the gated setting", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api(true));
    page.change(page.field("bridge_share_contacts"), "true");
    assert.deepEqual(storage.permission_requests, [["addressBooks"]]);
    await settle();
    assert.deepEqual(storage.backing[SETTINGS_KEY], { bridge_share_contacts: true });
    await page.close();
});

test("two quick reply edits in a row both land, each in its own slot", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const [first, second] = page.document.querySelectorAll<HTMLTextAreaElement>("#quick_replies_form textarea");
    page.change(first!, "Thanks!");
    page.change(second!, "Later.");
    page.change(first!, "Thanks a lot!");
    await settle();
    assert.deepEqual((storage.backing[QUICK_REPLY_STORAGE_KEY] as { slots: string[] }).slots.slice(0, 3), ["Thanks a lot!", "Later.", ""]);
    await page.close();
});

test("an invalid binding row shows its message and does not block a valid row", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const add = page.document.getElementById("add_binding") as HTMLButtonElement;
    add.click();
    add.click();
    const rows = [...page.document.querySelectorAll("#bindings_table tr")].slice(-2);
    const [bad_keys, bad_command] = rows[0]!.querySelectorAll("input");
    const [good_keys, good_command] = rows[1]!.querySelectorAll("input");
    page.type_into(bad_keys!, "Q");
    page.change(bad_command!, "no.such");
    page.type_into(good_keys!, "Z");
    page.change(good_command!, "msg.reply");
    await settle();
    assert.deepEqual((storage.backing[USER_KEYMAP_KEY] as { normal: unknown }).normal, { Z: { id: "msg.reply" } });
    assert.equal(bad_command!.getAttribute("aria-invalid"), "true");
    assert.notEqual(rows[0]!.querySelector(".desertfox-settings-error")!.textContent, "");
    assert.equal(good_command!.getAttribute("aria-invalid"), "false");
    await page.close();
});

test("the page has no Save button", async () => {
    const page = await open_options((await shared_storage()).api());
    assert.equal(page.document.querySelectorAll("#save, #save_quick_replies").length, 0);
    await page.close();
});

test("a :toggle reaches a checkbox that still has the focus after its own change", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const select = page.field("vim_wrapped_rows");
    await page.commit("vim_wrapped_rows", opposite("vim_wrapped_rows"));
    assert.equal(page.document.activeElement, select);
    await storage.edit((overrides) => plan_toggle(overrides, "vim_wrapped_rows"));
    await settle();
    assert.equal(page.ticked("vim_wrapped_rows"), String(SETTING_DEFAULTS.vim_wrapped_rows));
    await page.close();
});

test("a stored quick reply reaches a slot that has the focus but no edit", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const slot = page.document.querySelector<HTMLTextAreaElement>("#quick_replies_form textarea")!;
    slot.focus();
    const quick_replies = create_quick_reply_store(storage.api());
    await quick_replies.write_slot(1, "From elsewhere.");
    await settle();
    assert.equal(slot.value, "From elsewhere.");
    await page.close();
});

test("a gated checkbox ends on the last choice when the first waited on the permission prompt", async () => {
    const storage = await shared_storage();
    let answer_prompt = (_granted: boolean) => {};
    const page = await open_options(storage.api(() => new Promise((resolve) => void (answer_prompt = resolve))));
    const select = page.field("bridge");
    page.change(select, "true");
    page.change(select, "false");
    await settle();
    answer_prompt(true);
    await settle();
    assert.equal((storage.backing[SETTINGS_KEY] as Record<string, unknown> | undefined)?.bridge ?? SETTING_DEFAULTS.bridge, false);
    assert.equal(page.ticked("bridge"), "false");
    await page.close();
});

test("a permission request that throws reverts the checkbox and says why", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api(() => Promise.reject(new Error("may only be called from a user input handler"))));
    const select = page.field("external_editor");
    page.change(select, "true");
    await settle();
    assert.equal(page.ticked("external_editor"), "false");
    assert.match(page.message("external_editor")!, /user input handler/);
    assert.match(page.status()!, /Not saved/);
    assert.equal(storage.backing[SETTINGS_KEY], undefined);
    await page.close();
});

/** Counts the reads of `storage.local` that the page makes, so a test can tell a skipped read from a made one. */
function counting(api: ReturnType<Awaited<ReturnType<typeof shared_storage>>["api"]>) {
    let reads = 0;
    const get = api.storage.local.get;
    api.storage.local.get = async (keys?: string | string[]) => (reads++, get(keys));
    return { reads: () => reads, reset: () => void (reads = 0) };
}

const drawn_page = (page: Awaited<ReturnType<typeof open_options>>) => page.document.querySelector(".desertfox-help-page")!;

test("the page shows the seven groups with an intro each, then Keys, Menu keys and Quick replies, and every setting once", async () => {
    const page = await open_options((await shared_storage()).api());
    const headings = [...page.document.querySelectorAll(".desertfox-help-page h2")].map((heading) => heading.textContent);
    assert.deepEqual(headings, [...GROUPS.map((group) => group.title), "Native host", "Keys", "Menu keys", "Quick replies"]);
    for (const group of GROUPS) assert.ok([...page.document.querySelectorAll(".desertfox-help-page p")].some((paragraph) => paragraph.textContent === group.intro), group.title);
    const sidebar_titles = [...page.document.querySelectorAll("#desertfox-help-sections-settings a")].map((link) => link.textContent);
    assert.deepEqual(sidebar_titles, headings);
    for (const name of SETTING_NAMES) assert.equal(page.document.querySelectorAll(`#setting_${name}`).length, 1, name);
    assert.equal(page.document.querySelector(".desertfox-only-changed-toggle"), null);
    await page.close();
});

test("a save does not redraw the page: the page nodes stay and the field keeps the focus and what is typed in it", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const before = drawn_page(page);
    const other = page.field("toast_error_ms");
    await page.commit("toast_ms", "900");
    page.type_into(other, "123");
    await storage.edit((overrides) => plan_set(overrides, "toast_ms", "950"));
    await settle();
    assert.equal(drawn_page(page), before, "the page was not drawn again");
    assert.equal(page.field("toast_ms").value, "950");
    assert.equal(other.value, "123", "the text typed in another field survives a save");
    assert.equal(page.document.activeElement, other);
    await page.close();
});

test("a field keeps its focus through its own save", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const field = page.field("toast_ms");
    page.type_into(field, "900");
    field.dispatchEvent(new page.document.defaultView!.Event("change", { bubbles: true }));
    await settle();
    assert.equal(storage.backing[SETTINGS_KEY] !== undefined, true);
    assert.equal(page.document.activeElement, field);
    await page.close();
});

test("a save from another tab does not clobber an unsaved draft, and it moves the fields that hold none", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    page.type_into(page.field("toast_ms"), "12");
    const [slot] = page.document.querySelectorAll<HTMLTextAreaElement>("#quick_replies_form textarea");
    slot!.value = "unsaved reply";
    slot!.dispatchEvent(new page.document.defaultView!.Event("input", { bubbles: true }));
    page.document.getElementById("add_binding")!.click();
    const row = [...page.document.querySelectorAll("#bindings_table tr")].at(-1)!;
    const typed_keys = row.querySelector("input")!;
    typed_keys.value = "Z";
    typed_keys.dispatchEvent(new page.document.defaultView!.Event("input", { bubbles: true }));
    const other_tab = storage.api();
    const { edit_overrides, create_config_store } = await background_store_module();
    await edit_overrides(other_tab, (overrides) => plan_set(plan_set(overrides, "toast_ms", "900").overrides!, "toast_error_ms", "4000"));
    await create_quick_reply_store(other_tab).write_slot(1, "from another tab");
    // A keymap saved elsewhere must wait while a binding row is unsaved.
    await create_config_store(other_tab).write_user_keymap({ normal: { Y: { id: "msg.reply" } } });
    await settle();
    assert.equal(page.field("toast_ms").value, "12", "the typed setting stays");
    assert.equal(page.field("toast_error_ms").value, "4000", "a field with no draft follows");
    assert.equal(slot!.value, "unsaved reply", "the typed quick reply stays");
    const rows_after = [...page.document.querySelectorAll("#bindings_table tr")].at(-1)!;
    assert.equal(rows_after, row, "the unsaved binding row is the same node");
    assert.equal(rows_after.querySelector("input")!.value, "Z");
    await page.close();
});

test("a draft survives the page being drawn again by a move to another route and back", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    page.type_into(page.field("toast_ms"), "12");
    const [slot] = page.document.querySelectorAll<HTMLTextAreaElement>("#quick_replies_form textarea");
    slot!.value = "unsaved reply";
    slot!.dispatchEvent(new page.document.defaultView!.Event("input", { bubbles: true }));
    const win = page.document.defaultView!;
    win.location.hash = "#/commands";
    await settle();
    assert.equal(page.document.querySelector("#settings_form"), null);
    win.location.hash = "#/settings";
    await settle();
    assert.equal(page.field("toast_ms").value, "12");
    assert.equal(page.document.querySelector<HTMLTextAreaElement>("#quick_replies_form textarea")!.value, "unsaved reply");
    await page.close();
});

test("a settings change that arrives while another route shows is applied when Settings is drawn again", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api());
    const win = page.document.defaultView!;
    win.location.hash = "#/commands";
    await settle();
    await storage.edit((overrides) => plan_set(overrides, "toast_ms", "777"));
    await settle();
    win.location.hash = "#/settings";
    await settle();
    assert.equal(page.field("toast_ms").value, "777");
    await page.close();
});

test("a storage change that touches neither the bindings nor the shown route's data makes no read and no redraw", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const reads = counting(api);
    const page = await open_options(api);
    const win = page.document.defaultView!;
    win.location.hash = "#/";
    await settle();
    const home = drawn_page(page);
    reads.reset();
    // Settings and quick replies are not on Home, and the bindings are untouched: nothing to show.
    await storage.edit((overrides) => plan_set(overrides, "toast_ms", "800"));
    await create_quick_reply_store(storage.api()).write_slot(2, "x");
    await settle();
    assert.equal(drawn_page(page), home, "Home was not drawn again");
    assert.equal(reads.reads(), 0, "no read of storage");
    await page.close();
});

test("a binding saved elsewhere redraws the Commands page, and on the Settings page it moves the tables and not the page", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const reads = counting(api);
    const page = await open_options(api);
    const win = page.document.defaultView!;
    const { create_config_store } = await background_store_module();
    const background_store = create_config_store(storage.api());
    win.location.hash = "#/commands";
    await settle();
    const commands = drawn_page(page);
    reads.reset();
    await background_store.write_user_keymap({ normal: { Z: { id: "msg.reply" } } });
    await settle();
    assert.notEqual(drawn_page(page), commands, "the Commands page was drawn again");
    assert.ok(reads.reads() > 0);
    assert.ok([...page.document.querySelectorAll(".desertfox-keycap")].some((cap) => cap.textContent === "Z"));
    win.location.hash = "#/settings";
    await settle();
    const settings = drawn_page(page);
    await background_store.write_user_keymap({ normal: { Y: { id: "msg.reply" } } });
    await settle();
    assert.equal(drawn_page(page), settings, "the Settings page was not drawn again");
    assert.ok([...page.document.querySelectorAll("#bindings_table input")].some((input) => (input as HTMLInputElement).value === "Y"), "the table shows the new binding");
    await page.close();
});

/** Holds the next read of storage that asks for `key` after `arm()`: it takes its value at once and hands it back only at `release()`. A read that began before a write but returns after it is the race. */
function gated_reads(api: ReturnType<Awaited<ReturnType<typeof shared_storage>>["api"]>, key: string) {
    const original = api.storage.local.get;
    let armed = false;
    let release = () => {};
    let gate = Promise.resolve();
    api.storage.local.get = async (keys?: string | string[]) => {
        const result = await original(keys);
        const asked = typeof keys === "string" ? [keys] : (keys ?? []);
        if (armed && asked.includes(key)) {
            armed = false;
            await gate;
        }
        return result;
    };
    return {
        arm() {
            armed = true;
            gate = new Promise<void>((resolve) => void (release = resolve));
        },
        release: () => release(),
    };
}

test("a slow keymap read that began before a binding save does not bring the older keymap back", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const gate = gated_reads(api, USER_KEYMAP_KEY);
    const page = await open_options(api);
    const { create_config_store } = await background_store_module();
    gate.arm();
    await create_config_store(storage.api()).write_user_keymap({ normal: { Y: { id: "msg.reply" } } });
    await settle();
    page.document.getElementById("add_binding")!.click();
    const rows = [...page.document.querySelectorAll("#bindings_table tr")];
    const [keys, command] = rows.at(-1)!.querySelectorAll("input");
    page.type_into(keys!, "Z");
    page.change(command!, "msg.reply");
    await settle();
    (page.document.activeElement as HTMLElement).blur();
    assert.deepEqual((storage.backing[USER_KEYMAP_KEY] as { normal: unknown }).normal, { Z: { id: "msg.reply" } }, "the save landed");
    gate.release();
    await settle();
    const shown = [...page.document.querySelectorAll("#bindings_table input")].map((input) => (input as HTMLInputElement).value);
    assert.ok(shown.includes("Z"), "the saved row stays");
    assert.ok(!shown.includes("Y"), "the older keymap does not come back");
    await page.close();
});

test("a keymap change off the Commands and Settings routes makes no read, and Commands reads it when it is shown", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const reads = counting(api);
    const page = await open_options(api);
    const win = page.document.defaultView!;
    win.location.hash = "#/";
    await settle();
    reads.reset();
    const { create_config_store } = await background_store_module();
    await create_config_store(storage.api()).write_user_keymap({ normal: { Z: { id: "msg.reply" } } });
    await settle();
    assert.equal(reads.reads(), 0, "no read on Home");
    win.location.hash = "#/commands";
    await settle();
    assert.ok([...page.document.querySelectorAll(".desertfox-keycap")].some((cap) => cap.textContent === "Z"));
    await page.close();
});

test("a keymap change on the Settings route costs one read", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const reads = counting(api);
    const page = await open_options(api);
    reads.reset();
    const { create_config_store } = await background_store_module();
    await create_config_store(storage.api()).write_user_keymap({ normal: { Z: { id: "msg.reply" } } });
    await settle();
    assert.equal(reads.reads(), 1);
    await page.close();
});

test("a Commands redraw that waited on a read does not draw over a route the person moved to", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const gate = gated_reads(api, USER_KEYMAP_KEY);
    const page = await open_options(api);
    const win = page.document.defaultView!;
    win.location.hash = "#/commands";
    await settle();
    gate.arm();
    const { create_config_store } = await background_store_module();
    await create_config_store(storage.api()).write_user_keymap({ normal: { Z: { id: "msg.reply" } } });
    await settle();
    win.location.hash = "#/settings";
    await settle();
    const settings = drawn_page(page);
    page.field("toast_ms").focus();
    gate.release();
    await settle();
    assert.equal(drawn_page(page), settings, "the Settings page was not drawn over");
    assert.equal(page.document.activeElement, page.field("toast_ms"));
    await page.close();
});

test("a settings change that arrives while the page is still loading is applied after the load", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const gate = gated_reads(api, QUICK_REPLY_STORAGE_KEY);
    gate.arm();
    const page = await open_options(api);
    await storage.edit((overrides) => plan_set(overrides, "toast_ms", "777"));
    await settle();
    gate.release();
    await settle();
    assert.equal(page.field("toast_ms").value, "777");
    await page.close();
});

test("a failed first read shows why instead of a blank page", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const original = api.storage.local.get;
    api.storage.local.get = async (keys?: string | string[]) => {
        if (Array.isArray(keys) && keys.includes(SETTINGS_KEY)) throw new Error("disk gone");
        return original(keys);
    };
    const page = await open_options(api);
    assert.match(page.status()!, /Could not load: disk gone/);
    await page.close();
});

/** Wraps the page's `sendMessage`: `around(message, send)` runs in place of the plain send. */
function around_send(api: ReturnType<Awaited<ReturnType<typeof shared_storage>>["api"]>, around: (type: string, send: () => Promise<unknown>) => Promise<unknown>) {
    const original = api.runtime.sendMessage;
    api.runtime.sendMessage = (message: unknown) => around((message as { type: string }).type, () => original(message) as Promise<unknown>) as ReturnType<typeof original>;
}

test("a keymap another tab saves while the page's own save is in flight is read again and shown", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const gate = gated_reads(api, USER_KEYMAP_KEY);
    const page = await open_options(api);
    const { create_config_store } = await background_store_module();
    around_send(api, async (type, send) => {
        const answer = await send();
        if (type !== "options.set_keymap") return answer;
        // The other tab saves after the page's write landed and before the page hears the answer. Its change event starts a read that the answer then overtakes.
        gate.arm();
        await create_config_store(storage.api()).write_user_keymap({ normal: { Y: { id: "msg.reply" } } });
        await settle();
        (page.document.activeElement as HTMLElement).blur();
        setTimeout(() => gate.release(), 0);
        return answer;
    });
    page.document.getElementById("add_binding")!.click();
    const [keys, command] = [...page.document.querySelectorAll("#bindings_table tr")].at(-1)!.querySelectorAll("input");
    page.type_into(keys!, "Z");
    page.change(command!, "msg.reply");
    await settle();
    await settle();
    const shown = [...page.document.querySelectorAll("#bindings_table input")].map((input) => (input as HTMLInputElement).value);
    assert.ok(shown.includes("Y"), "the other tab's keymap shows");
    assert.ok(!shown.includes("Z"), "and replaces the older table");
    await page.close();
});

test("a keymap read that began before a save and returns while its write is in flight is dropped", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const gate = gated_reads(api, USER_KEYMAP_KEY);
    const page = await open_options(api);
    const { create_config_store } = await background_store_module();
    gate.arm();
    await create_config_store(storage.api()).write_user_keymap({ normal: { Y: { id: "msg.reply" } } });
    await settle();
    around_send(api, async (type, send) => {
        if (type === "options.set_keymap") {
            // The held read began before this save and comes back while the write is open. The tables are not busy.
            (page.document.activeElement as HTMLElement).blur();
            gate.release();
            await settle();
        }
        return send();
    });
    page.document.getElementById("add_binding")!.click();
    const [keys, command] = [...page.document.querySelectorAll("#bindings_table tr")].at(-1)!.querySelectorAll("input");
    page.type_into(keys!, "Z");
    page.change(command!, "msg.reply");
    await settle();
    await settle();
    const shown = [...page.document.querySelectorAll("#bindings_table input")].map((input) => (input as HTMLInputElement).value);
    assert.ok(shown.includes("Z"), "the saved row stays");
    await page.close();
});

test("a failed read of the command rows is tried again on the next visit to Commands", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const page = await open_options(api);
    const win = page.document.defaultView!;
    win.location.hash = "#/";
    await settle();
    const { create_config_store } = await background_store_module();
    await create_config_store(storage.api()).write_user_keymap({ normal: { Z: { id: "msg.reply" } } });
    await settle();
    const original = api.storage.local.get;
    let fail_next = true;
    api.storage.local.get = async (keys?: string | string[]) => {
        if (fail_next && Array.isArray(keys) && keys.includes(USER_KEYMAP_KEY)) {
            fail_next = false;
            throw new Error("disk gone");
        }
        return original(keys);
    };
    const logged = console.error;
    console.error = () => {};
    win.location.hash = "#/commands";
    await settle();
    console.error = logged;
    assert.equal(fail_next, false, "the first visit read and failed");
    win.location.hash = "#/";
    await settle();
    win.location.hash = "#/commands";
    await settle();
    assert.ok([...page.document.querySelectorAll(".desertfox-keycap")].some((cap) => cap.textContent === "Z"), "the second visit reads again");
    await page.close();
});

test("two keymaps saved in a row elsewhere end on the second, whose read the first take overtook", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    const original = api.storage.local.get;
    let holding = false;
    const releases: (() => void)[] = [];
    // Every keymap read taken while holding takes its value at once and hands it back when released.
    api.storage.local.get = async (keys?: string | string[]) => {
        const result = await original(keys);
        if (holding && Array.isArray(keys) && keys.includes(USER_KEYMAP_KEY)) await new Promise<void>((resolve) => void releases.push(resolve));
        return result;
    };
    const page = await open_options(api);
    const { create_config_store } = await background_store_module();
    const other_tab = create_config_store(storage.api());
    holding = true;
    await other_tab.write_user_keymap({ normal: { Y1: { id: "msg.reply" } } });
    await settle();
    await other_tab.write_user_keymap({ normal: { Y2: { id: "msg.reply" } } });
    await settle();
    assert.equal(releases.length, 2, "both changes started a read");
    holding = false;
    // The first read takes Y1 and moves the epoch, so the second, which began before that take, is dropped and read again.
    releases[0]!();
    await settle();
    releases[1]!();
    await settle();
    const shown = [...page.document.querySelectorAll("#bindings_table input")].map((input) => (input as HTMLInputElement).value);
    assert.ok(shown.includes("Y2"), "the later keymap shows");
    assert.ok(!shown.includes("Y1"), "the earlier keymap is gone");
    await page.close();
});

type Page = Awaited<ReturnType<typeof open_options>>;
const preset_button = (page: Page, preset: "off" | "read" | "all") => page.document.getElementById(`bridge_preset_${preset}`) as HTMLButtonElement;
/** What the preset control shows: the pressed button, or `custom` for its text. */
function shown_preset(page: Page): string {
    const pressed = [...page.document.querySelectorAll('#bridge_preset button[aria-pressed="true"]')].map((button) => button.id.replace("bridge_preset_", ""));
    if (!page.document.getElementById("bridge_preset_custom")!.hidden) pressed.push("custom");
    return pressed.join(" ");
}
const BOTH_PERMISSIONS = ["nativeMessaging", "addressBooks"];

test("a preset asks for both permissions in one request inside the change event, writes once and moves the rows", async () => {
    const storage = await shared_storage({ [SETTINGS_KEY]: { bridge_confirm_actions: false, toast_ms: 1000 } });
    const page = await open_options(storage.api(true));
    assert.equal(shown_preset(page), "off");
    storage.writes.length = 0;
    preset_button(page, "all").click();
    assert.deepEqual(storage.permission_requests, [BOTH_PERMISSIONS], "asked before the event returned, so before any other await");
    await settle();
    assert.deepEqual(storage.writes.filter((key) => key === SETTINGS_KEY), [SETTINGS_KEY]);
    const stored = storage.backing[SETTINGS_KEY] as Record<string, unknown>;
    assert.equal(stored.bridge_allow_link_downloads, true);
    assert.equal(stored.bridge_confirm_actions, false);
    assert.equal(stored.toast_ms, 1000);
    assert.equal(shown_preset(page), "all");
    assert.equal(page.ticked("bridge_allow_actions"), "true");
    assert.match(page.status()!, /Saved\. Bridge preset is Everything/);
    await page.close();
});

test("a denied preset writes nothing, says why and shows the actual state again", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api(false));
    preset_button(page, "read").click();
    await settle();
    assert.equal(shown_preset(page), "off");
    assert.equal(storage.backing[SETTINGS_KEY], undefined);
    assert.match(page.document.getElementById("bridge_preset_message")!.textContent!, /Read mail needs the nativeMessaging and addressBooks permissions/);
    await page.close();
});

test("Off asks for no permission and keeps the other choices", async () => {
    const storage = await shared_storage({ [SETTINGS_KEY]: { bridge: true, bridge_share_tags: true } });
    const page = await open_options(storage.api(false));
    assert.equal(shown_preset(page), "custom");
    preset_button(page, "off").click();
    await settle();
    assert.deepEqual(storage.permission_requests, []);
    assert.deepEqual(storage.backing[SETTINGS_KEY], { bridge_share_tags: true });
    assert.equal(shown_preset(page), "off");
    await page.close();
});

test("the preset follows a row change and a :bridge made elsewhere, and Custom is text", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api(true));
    assert.equal(page.document.getElementById("bridge_preset_custom")!.tagName, "SPAN");
    await storage.edit((overrides) => plan_bridge_preset(overrides, "read"));
    await settle();
    assert.equal(shown_preset(page), "read");
    assert.equal(page.ticked("bridge_share_bodies"), "true");
    await page.commit("bridge_share_bodies", "false");
    assert.equal(shown_preset(page), "custom");
    await storage.edit((overrides) => plan_toggle(overrides, "bridge_share_bodies"));
    await settle();
    assert.equal(shown_preset(page), "read");
    await page.close();
});

test("a preset waiting on its prompt gives way to a later row change", async () => {
    const storage = await shared_storage();
    let answer_prompt = (_granted: boolean) => {};
    const page = await open_options(storage.api(() => new Promise((resolve) => void (answer_prompt = resolve))));
    preset_button(page, "all").click();
    assert.equal(shown_preset(page), "all", "the pick shows while the prompt does");
    page.change(page.field("bridge"), "false");
    await settle();
    answer_prompt(true);
    await settle();
    assert.equal((storage.backing[SETTINGS_KEY] as Record<string, unknown> | undefined)?.bridge_allow_actions, undefined);
    assert.equal(shown_preset(page), "off");
    await page.close();
});

test("a denied preset leaves no row showing a choice that was never stored", async () => {
    const storage = await shared_storage();
    const answers: ((granted: boolean) => void)[] = [];
    const page = await open_options(storage.api(() => new Promise((resolve) => void answers.push(resolve))));
    page.change(page.field("bridge"), "true");
    preset_button(page, "read").click();
    for (const answer of answers) answer(false);
    await settle();
    assert.equal(page.ticked("bridge"), "false");
    assert.equal(shown_preset(page), "off");
    await page.close();
});

test("the preset control holds buttons only, so no arrow key can pick a preset", async () => {
    const page = await open_options((await shared_storage()).api());
    const controls = [...page.document.querySelectorAll("#bridge_preset :is(select, input, button)")].map((control) => control.getAttribute("type"));
    assert.deepEqual(controls, ["button", "button", "button"]);
    await page.close();
});

test("pressing the current preset again asks for its permissions", async () => {
    const storage = await shared_storage();
    await storage.edit((overrides) => plan_bridge_preset(overrides, "all"));
    const page = await open_options(storage.api(true));
    assert.equal(shown_preset(page), "all");
    preset_button(page, "all").click();
    assert.deepEqual(storage.permission_requests, [BOTH_PERMISSIONS]);
    await settle();
    assert.equal(shown_preset(page), "all");
    await page.close();
});

test("a change of the confirm row leaves a waiting preset to be stored", async () => {
    const storage = await shared_storage();
    let answer_prompt = (_granted: boolean) => {};
    const page = await open_options(storage.api(() => new Promise((resolve) => void (answer_prompt = resolve))));
    preset_button(page, "read").click();
    await page.commit("bridge_confirm_actions", "false");
    assert.equal(shown_preset(page), "read");
    answer_prompt(true);
    await settle();
    const stored = storage.backing[SETTINGS_KEY] as Record<string, unknown>;
    assert.equal(stored.bridge_share_bodies, true);
    assert.equal(stored.bridge_confirm_actions, false);
    await page.close();
});

test("true/false settings are checkboxes and the other fixed choices stay selects", async () => {
    const page = await open_options((await shared_storage({ [SETTINGS_KEY]: { vim_wrapped_rows: !SETTING_DEFAULTS.vim_wrapped_rows } })).api());
    for (const name of SETTING_NAMES) assert.equal(page.field(name).type === "checkbox", SETTING_KINDS[name].kind === "boolean", name);
    assert.equal(page.field("which_key_border").tagName, "SELECT");
    assert.equal(page.ticked("vim_wrapped_rows"), String(!SETTING_DEFAULTS.vim_wrapped_rows));
    assert.equal(page.ticked("bridge_confirm_actions"), "true");
    await page.close();
});

test("the changed badge shows on exactly the settings that differ from their default, and is not part of the label", async () => {
    const page = await open_options((await shared_storage({ [SETTINGS_KEY]: { toast_ms: 600, vim_wrapped_rows: !SETTING_DEFAULTS.vim_wrapped_rows } })).api());
    assert.deepEqual(SETTING_NAMES.filter((name) => page.badged(name)).sort(), ["toast_ms", "vim_wrapped_rows"]);
    assert.doesNotMatch(page.document.querySelector("label[for=setting_toast_ms]")!.textContent!, /changed/);
    await page.close();
});

test("the box and the badge follow a save, :set, :toggle, :unset and a preset without a redraw", async () => {
    const storage = await shared_storage();
    const page = await open_options(storage.api(true));
    const before = drawn_page(page);
    const shows = (name: string) => [page.ticked(name), page.badged(name)];
    const flipped = String(!SETTING_DEFAULTS.vim_wrapped_rows);
    const usual = String(SETTING_DEFAULTS.vim_wrapped_rows);

    await page.commit("vim_wrapped_rows", flipped);
    assert.deepEqual(shows("vim_wrapped_rows"), [flipped, true]);
    await page.commit("vim_wrapped_rows", usual);
    assert.deepEqual(shows("vim_wrapped_rows"), [usual, false]);
    await storage.edit((overrides) => plan_set(overrides, "vim_wrapped_rows", flipped));
    await settle();
    assert.deepEqual(shows("vim_wrapped_rows"), [flipped, true]);
    await storage.edit((overrides) => plan_toggle(overrides, "vim_wrapped_rows"));
    await settle();
    assert.deepEqual(shows("vim_wrapped_rows"), [usual, false]);
    await storage.edit((overrides) => plan_toggle(overrides, "vim_wrapped_rows"));
    await storage.edit((overrides) => plan_unset(overrides, "vim_wrapped_rows"));
    await settle();
    assert.deepEqual(shows("vim_wrapped_rows"), [usual, false]);
    await storage.edit((overrides) => plan_bridge_preset(overrides, "read"));
    await settle();
    assert.deepEqual(shows("bridge_share_bodies"), ["true", true]);
    assert.equal(drawn_page(page), before);
    await page.close();
});

test("a failed save puts the checkbox back, says why and shows no badge", async () => {
    const storage = await shared_storage();
    const api = storage.api();
    around_send(api, async () => ({ ok: false, message: "the disk is full" }));
    const page = await open_options(api);
    await page.commit("vim_wrapped_rows", String(!SETTING_DEFAULTS.vim_wrapped_rows));
    assert.equal(page.ticked("vim_wrapped_rows"), String(SETTING_DEFAULTS.vim_wrapped_rows));
    assert.equal(page.badged("vim_wrapped_rows"), false);
    assert.match(page.message("vim_wrapped_rows")!, /the disk is full/);
    assert.match(page.status()!, /Not saved\. vim_wrapped_rows: the disk is full/);
    await page.close();
});

const host_record = (seen_version: string | null) => ({ record_version: HOST_VERSION_RECORD_VERSION, seen_version });
const host_line = (page: { document: Document }) => page.document.getElementById("host_outdated")!.textContent;
const host_command = (page: { document: Document }) => page.document.querySelector(".desertfox-help-code-body")!.textContent;

for (const [when, stored, granted] of [
    ["no version seen", { [SETTINGS_KEY]: { external_editor: true } }, true],
    ["both host features off", { [HOST_VERSION_STORAGE_KEY]: host_record("1.0.0") }, true],
    ["no native messaging permission", { [HOST_VERSION_STORAGE_KEY]: host_record("1.0.0"), [SETTINGS_KEY]: { bridge: true } }, false],
    ["a current host", { [HOST_VERSION_STORAGE_KEY]: host_record(HOST_TARGET_VERSION), [SETTINGS_KEY]: { external_editor: true } }, true],
    ["a development host", { [HOST_VERSION_STORAGE_KEY]: host_record("dev"), [SETTINGS_KEY]: { external_editor: true } }, true],
] as const) {
    test(`the Settings page shows the install command and claims nothing with ${when}`, async () => {
        const storage = await shared_storage(stored);
        const page = await open_options(storage.api(granted));
        assert.equal(host_command(page), HOST_INSTALL_COMMAND);
        assert.equal(host_line(page), "");
        await page.close();
    });
}

test("an outdated host is named with both versions, and the line follows each change while the page is open", async () => {
    const storage = await shared_storage({ [HOST_VERSION_STORAGE_KEY]: host_record("1.0.0"), [SETTINGS_KEY]: { bridge: true } });
    const api = storage.api();
    const page = await open_options(api);
    assert.equal(host_line(page), `Your native host is outdated: installed 1.0.0, DesertBird wants ${HOST_TARGET_VERSION}. After the update, restart Thunderbird.`);
    // The next reply of the updated host.
    await api.storage.local.set({ [HOST_VERSION_STORAGE_KEY]: host_record(HOST_TARGET_VERSION) });
    await settle();
    assert.equal(host_line(page), "");
    await api.storage.local.set({ [HOST_VERSION_STORAGE_KEY]: host_record(null) });
    await settle();
    assert.match(host_line(page)!, /it sent no version/);
    await storage.edit((overrides) => plan_set(overrides, "bridge", "false"));
    await settle();
    assert.equal(host_line(page), "");
    await page.close();
});

test("with the editor alone, an outdated host clears at the next Ctrl+E", async () => {
    const storage = await shared_storage({ [HOST_VERSION_STORAGE_KEY]: host_record("1.0.0"), [SETTINGS_KEY]: { external_editor: true } });
    const page = await open_options(storage.api());
    assert.equal(host_line(page), `Your native host is outdated: installed 1.0.0, DesertBird wants ${HOST_TARGET_VERSION}. DesertBird sees the new version at the next Ctrl+E.`);
    await page.close();
});

test("an open Settings page redraws the host line when the native messaging permission comes or goes", async () => {
    const storage = await shared_storage({ [HOST_VERSION_STORAGE_KEY]: host_record("1.0.0"), [SETTINGS_KEY]: { bridge: true } });
    const api = storage.api();
    let granted = false;
    api.permissions.contains = async () => granted;
    const page = await open_options(api);
    assert.equal(host_line(page), "");
    const change = async (now: boolean, listeners: typeof storage.permission_listeners.added) => {
        granted = now;
        for (const listener of listeners) listener({ permissions: ["nativeMessaging"] });
        await settle();
    };
    await change(true, storage.permission_listeners.added);
    assert.match(host_line(page)!, /outdated/);
    await change(false, storage.permission_listeners.removed);
    assert.equal(host_line(page), "");
    await page.close();
});
