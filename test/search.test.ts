import assert from "node:assert/strict";
import { test } from "node:test";
import { compile_query, describe_match, nearest_match, opposite, step_match } from "../vendor/desertfox/find_match.ts";
import type { QuickFilter } from "../src/background/handlers/view.ts";
import { apply_filter } from "../src/background/handlers/view.ts";
import { create_search_register } from "../src/background/search/register.ts";
import { LIST_FILLED_LIMIT_MS, SEARCH_DEBOUNCE_MS, create_search_service } from "../src/background/search/service.ts";
import type { CmdlineSearchNote } from "../src/shared/protocol.ts";
import { APPLIED_FILTERS_STORAGE_KEY, SEARCH_REGISTER_STORAGE_KEY } from "../src/shared/protocol.ts";
import { fake_storage } from "./fake_api.ts";
import { fake_timers } from "./hud_fakes.ts";

// --- the vendored matcher

test("a plain lower case query is case folded and a capital makes it exact", () => {
    assert.equal(compile_query("")?.search, undefined);
    assert.equal(compile_query("foo")?.search.kind, "folded");
    assert.equal(compile_query("Foo")?.search.kind, "literal");
});

test("a regex runs as a regex, and an invalid or costly one falls back to its own characters", () => {
    assert.equal(compile_query("a.c")?.search.kind, "regex");
    const invalid = compile_query("a(");
    assert.deepEqual([invalid?.search.kind, invalid?.fallback], ["folded", "invalid"]);
    const costly = compile_query("(a+)+b");
    assert.deepEqual([costly?.search.kind, costly?.fallback], ["folded", "costly"]);
});

test("stepping wraps at both ends and the other direction reverses it", () => {
    assert.deepEqual(step_match(2, 3, "forward"), { index: 0, wrapped: true });
    assert.deepEqual(step_match(0, 3, "backward"), { index: 2, wrapped: true });
    assert.deepEqual(nearest_match([5, 9], 6, "forward"), { index: 1, wrapped: false });
    assert.equal(opposite("forward"), "backward");
    assert.equal(describe_match("x", 4, 1, undefined, true), "2 of 4, wrapped");
    assert.equal(describe_match("x", 0, 0, undefined), "Not found: x");
});

// --- a thread list the service can filter

interface Mail {
    id: number;
    subject: string;
    author: string;
}

const MAILS: Mail[] = [
    { id: 1, subject: "Invoice May", author: "Ann" },
    { id: 2, subject: "Lunch", author: "Bob" },
    { id: 3, subject: "Invoice June", author: "Cy" },
    { id: 4, subject: "Notes", author: "Invoice Bot" },
];

let next_tab = 100;

/** One window with one mail tab. `filters` records every filter set, in order. The visible rows follow the last text filter, the way Thunderbird narrows them. */
function setup(options: { folder?: string; root?: boolean; mails?: Mail[] } = {}) {
    const tab_id = next_tab++;
    const timers = fake_timers();
    const storage = fake_storage();
    const filters: QuickFilter[] = [];
    const said: string[] = [];
    const mails = options.mails ?? MAILS;
    const reads = { row_counts: 0, row_blocks: 0 };
    const state = { tab_folders: { [tab_id]: options.folder ?? "f1" } as Record<number, string>, tab: tab_id, selected: -1, filter: {} as QuickFilter, root: options.root ?? false, front: "mail" as "mail" | "none" | "loading", selected_tabs: [] as number[] };
    const visible = () => {
        const text = state.filter.text?.text.toLowerCase();
        return text === undefined ? mails : mails.filter((mail) => `${mail.subject} ${mail.author}`.toLowerCase().includes(text));
    };
    const api = {
        mailTabs: {
            query: async () => (state.front === "loading" ? Promise.reject(new Error("An unexpected error occurred.")) : state.front === "none" ? [] : [{ id: state.tab, displayedFolder: { id: state.tab_folders[state.tab] ?? "other", accountId: "a1", path: "/Inbox", isRoot: state.root } }]),
            get: async (id: number) => ({ displayedFolder: { id: state.tab_folders[id] ?? "other" } }),
            update: async () => undefined,
            setQuickFilter: async (id: number, filter: QuickFilter) => {
                filters.push(filter);
                if (id === tab_id) state.filter = filter;
            },
            setSelectedMessages: async (id: number, ids: number[]) => void (state.selected_tabs.push(id), state.selected = visible().findIndex((mail) => mail.id === ids[0])),
        },
        app: {
            viewRows: async ({ first, last }: { first: number; last: number }) => ({
                current: (reads.row_blocks++, state.selected),
                rows: visible().flatMap((mail, index) => (index >= first && index <= last ? [{ index, id: mail.id, depth: 0, collapsed: false, unread: false, flags: 0 }] : [])),
            }),
        },
        folderpane: { focused: async () => false, viewRowCount: async () => (reads.row_counts++, visible().length) },
    };
    const register = create_search_register(storage.api.local);
    const service = create_search_service({ api: api as never, register, timers, say: async (_window, text, is_error) => void said.push(`${is_error ? "error" : "ok"} ${text}`) });
    // Types one keystroke and lets the debounce pass, as the page does.
    const type = async (text: string, window_id = 3) => {
        const pending = service.type(window_id, text);
        await new Promise((resolve) => setImmediate(resolve));
        timers.advance(SEARCH_DEBOUNCE_MS);
        return pending;
    };
    return { service, type, filters, said, state, tab_id, timers, storage, register, api, visible, reads };
}

test("start refuses when no message list is shown", async () => {
    const { service } = setup({ root: true });
    await assert.rejects(service.start(3, "forward"), /No message list/);
});

test("typing narrows the list and counts the rows", async () => {
    const { service, type, filters } = setup();
    await service.start(3, "forward");
    assert.deepEqual(await type("invoice"), { note: "1 of 3", is_error: false });
    assert.deepEqual(filters.at(-1)?.text, { text: "invoice", subject: true, author: true });
    assert.deepEqual(await type("zzz"), { note: "Not found: zzz", is_error: true });
});

test("a keystroke typed during the wait replaces the one before: the first answers stale and only the last filters", async () => {
    const { service, filters, timers } = setup();
    await service.start(3, "forward");
    const first = service.type(3, "inv");
    await new Promise((resolve) => setImmediate(resolve));
    timers.advance(SEARCH_DEBOUNCE_MS - 10);
    const second = service.type(3, "invo");
    await new Promise((resolve) => setImmediate(resolve));
    timers.advance(SEARCH_DEBOUNCE_MS);
    assert.deepEqual(await first, { stale: true });
    assert.equal((await second as { note: string }).note, "1 of 3");
    assert.deepEqual(filters.map((filter) => filter.text?.text), ["invo"]);
});

test("a keystroke and n each count a large list with one row count call and read no blocks of rows", async () => {
    const mails = Array.from({ length: 3000 }, (_, index): Mail => ({ id: index + 1, subject: `Invoice ${index}`, author: "Ann" }));
    const { service, type, reads } = setup({ mails });
    await service.start(3, "forward");
    assert.deepEqual(await type("invoice"), { note: "1 of 3000", is_error: false });
    assert.deepEqual(reads, { row_counts: 1, row_blocks: 0 });
    await service.commit(3, "invoice");
    await service.step(3, "same");
    assert.equal(reads.row_counts, 3);
    // Enter and n each read the current row and the row they select, and no block of the list.
    assert.ok(reads.row_blocks <= 3, `read ${reads.row_blocks} blocks`);
});

// The Quick Filter bar can change the list while the search counts it. A count taken in one read is of one list, never part of one and part of the next.
test("the count is of the list as one read sees it, while a quick filter change lands during the count", async () => {
    const mails = Array.from({ length: 1200 }, (_, index): Mail => ({ id: index + 1, subject: index < 700 ? `Invoice ${index}` : `Lunch ${index}`, author: "Ann" }));
    const { service, type, state, api } = setup({ mails });
    await service.start(3, "forward");
    // The bar narrows the list to a single row right after the first read of the list.
    const read_rows = api.app.viewRows;
    const count_rows = api.folderpane.viewRowCount;
    let changed = false;
    const change_after = <T>(read: () => Promise<T>) => async () => {
        const answer = await read();
        if (!changed) (changed = true), (state.filter = { text: { text: "lunch 1199", subject: true, author: true } });
        return answer;
    };
    api.app.viewRows = (args) => change_after(() => read_rows(args))();
    api.folderpane.viewRowCount = () => change_after(count_rows)();
    const note = (await type("invoice")) as { note: string };
    assert.equal(note.note, "1 of 700");
});

// Thunderbird fills the filtered list after `setQuickFilter` returns. While `filter.searching` answers true the view holds part of the list, so a count then is short.
function filling_list(fixture: ReturnType<typeof setup>, polls: number) {
    const asked: string[] = [];
    const full_count = fixture.api.folderpane.viewRowCount;
    fixture.api.folderpane.viewRowCount = async () => (asked.push(polls > 0 ? "count while searching" : "count"), polls > 0 ? 1 : full_count());
    (fixture.api as { filter?: unknown }).filter = { set: async () => true, searching: async () => (asked.push("searching"), polls-- > 0) };
    return asked;
}

const drain_timers = async (timers: ReturnType<typeof fake_timers>, done: Promise<unknown>) => {
    let finished = false;
    void done.finally(() => (finished = true)).catch(() => undefined);
    for (let turn = 0; turn < 50 && !finished; turn++) {
        await new Promise((resolve) => setImmediate(resolve));
        timers.advance(100);
    }
};

test("a keystroke, Enter and n count only once Thunderbird has filled the list", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    let asked = filling_list(fixture, 2);
    const typed = fixture.service.type(3, "invoice");
    await drain_timers(fixture.timers, typed);
    assert.deepEqual(await typed, { note: "1 of 3", is_error: false });
    assert.deepEqual(asked, ["searching", "searching", "searching", "count"]);
    asked = filling_list(fixture, 1);
    const committed = fixture.service.commit(3, "invoice");
    await drain_timers(fixture.timers, committed);
    await committed;
    assert.ok(!asked.includes("count while searching"), asked.join(", "));
    // After Escape the list is whole again, so n applies the filter once more and waits for it.
    await fixture.service.start(3, "forward");
    await fixture.service.cancel(3);
    asked = filling_list(fixture, 2);
    const stepped = fixture.service.step(3, "same");
    await drain_timers(fixture.timers, stepped);
    await stepped;
    assert.deepEqual(asked.filter((entry) => entry.startsWith("count")), ["count"]);
});

// A search that has not ended yet: `searching` answers true until the test lets it end, and every count is recorded.
function stuck_search(fixture: ReturnType<typeof setup>) {
    const control = { running: true, counts: 0 };
    const full_count = fixture.api.folderpane.viewRowCount;
    fixture.api.folderpane.viewRowCount = async () => (control.counts++, full_count());
    (fixture.api as { filter?: unknown }).filter = { set: async () => true, searching: async () => control.running };
    return control;
}

const turns = async (timers: ReturnType<typeof fake_timers>, count: number) => {
    for (let turn = 0; turn < count; turn++) {
        await new Promise((resolve) => setImmediate(resolve));
        timers.advance(100);
    }
};

test("a newer keystroke ends the wait of the one before, and only the newer one counts", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    const control = stuck_search(fixture);
    const first = fixture.service.type(3, "inv");
    await turns(fixture.timers, 5);
    const second = fixture.service.type(3, "invoice");
    await turns(fixture.timers, 3);
    assert.deepEqual(await first, { stale: true });
    control.running = false;
    await turns(fixture.timers, 5);
    assert.deepEqual(await second, { note: "1 of 3", is_error: false });
    assert.equal(control.counts, 1);
});

test("Escape during a keystroke's wait ends it with no count", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    const control = stuck_search(fixture);
    const typed = fixture.service.type(3, "invoice");
    await turns(fixture.timers, 5);
    const cancelled = fixture.service.cancel(3);
    await turns(fixture.timers, 5);
    assert.deepEqual(await typed, { stale: true });
    await cancelled;
    assert.equal(control.counts, 0);
});

test("a folder or tab change during a wait ends the search and counts nothing of the new list", async () => {
    const typing = setup();
    await typing.service.start(3, "forward");
    const typed_control = stuck_search(typing);
    const typed = typing.service.type(3, "invoice");
    await turns(typing.timers, 5);
    typing.state.tab_folders[typing.tab_id] = "f2";
    await turns(typing.timers, 3);
    assert.deepEqual(await typed, { note: "The tab or folder changed, so the search ended.", is_error: true });
    assert.equal(typed_control.counts, 0);
    // `n` after Escape waits for its own filter. A tab change in that wait stops it before it counts or selects.
    const stepping = setup();
    await stepping.register.write({ text: "invoice", direction: "forward", kind: "threads" });
    const step_control = stuck_search(stepping);
    const stepped = stepping.service.step(3, "same");
    void stepped.catch(() => undefined);
    await turns(stepping.timers, 5);
    stepping.state.tab = 1;
    await turns(stepping.timers, 3);
    await assert.rejects(stepped, /tab or folder changed/);
    assert.deepEqual([step_control.counts, stepping.state.selected], [0, -1]);
});

// A tab of another kind in front: `mailTabs.query` answers no tab at all.
const ENDED = "The tab or folder changed, so the search ended.";

test("a non-mail tab during the wait of a keystroke ends the search and counts nothing", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    const control = stuck_search(fixture);
    const typed = fixture.service.type(3, "invoice");
    await turns(fixture.timers, 5);
    fixture.state.front = "none";
    await turns(fixture.timers, 3);
    assert.deepEqual(await typed, { note: ENDED, is_error: true });
    assert.equal(control.counts, 0);
    await assert.rejects(fixture.service.type(3, "x"), /not open/);
});

test("a non-mail tab during the wait of Enter ends the search and selects nothing", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    const control = stuck_search(fixture);
    const committed = fixture.service.commit(3, "invoice");
    void committed.catch(() => undefined);
    await turns(fixture.timers, 5);
    fixture.state.front = "none";
    await turns(fixture.timers, 3);
    await assert.rejects(committed, /tab or folder changed/);
    assert.deepEqual([control.counts, fixture.state.selected_tabs], [0, []]);
    await assert.rejects(fixture.service.type(3, "x"), /not open/);
    await assert.rejects(fixture.service.commit(3, "x"), /ended/);
});

test("a non-mail tab during the wait of n names the tab and stops with no count or selection", async () => {
    const fixture = setup();
    await fixture.register.write({ text: "invoice", direction: "forward", kind: "threads" });
    const control = stuck_search(fixture);
    const stepped = fixture.service.step(3, "same");
    void stepped.catch(() => undefined);
    await turns(fixture.timers, 5);
    fixture.state.front = "none";
    await turns(fixture.timers, 3);
    await assert.rejects(stepped, /tab or folder changed, so n stopped/);
    assert.deepEqual([control.counts, fixture.state.selected_tabs], [0, []]);
});

test("a tab change before the debounce, or after the count finished, still ends the search", async () => {
    const before = setup();
    await before.service.start(3, "forward");
    const pending = before.service.type(3, "invoice");
    await new Promise((resolve) => setImmediate(resolve));
    before.state.front = "none";
    before.timers.advance(SEARCH_DEBOUNCE_MS);
    assert.deepEqual(await pending, { note: ENDED, is_error: true });
    assert.deepEqual(before.filters, []);
    await assert.rejects(before.service.type(3, "x"), /not open/);
    // The change lands after the count: that answer stands, and the next key ends the search.
    const after = setup();
    await after.service.start(3, "forward");
    assert.equal(((await after.type("invoice")) as { note: string }).note, "1 of 3");
    after.state.front = "none";
    assert.deepEqual(await after.type("invoice2"), { note: ENDED, is_error: true });
    await assert.rejects(after.service.type(3, "x"), /not open/);
});

test("Enter and n select in the tab the search began in", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    await fixture.service.commit(3, "invoice");
    await fixture.service.step(3, "same");
    assert.deepEqual(fixture.state.selected_tabs, [fixture.tab_id, fixture.tab_id]);
});

// The tab changes after the check before a filter change and before that change takes its turn in the apply chain: `owns_search` declines.
function tab_lost_at_the_apply(fixture: ReturnType<typeof setup>) {
    const query = fixture.api.mailTabs.query;
    let calls = 0;
    fixture.api.mailTabs.query = async () => (++calls >= 2 ? ((fixture.state.front = "none"), query()) : query());
}

test("a search that loses its tab inside the apply of a keystroke ends and is not left live", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    tab_lost_at_the_apply(fixture);
    assert.deepEqual(await fixture.type("invoice"), { note: ENDED, is_error: true });
    assert.deepEqual(fixture.filters, []);
    await assert.rejects(fixture.service.type(3, "x"), /not open/);
});

test("a search that loses its tab inside the apply of Enter ends and is not left live", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    tab_lost_at_the_apply(fixture);
    await assert.rejects(fixture.service.commit(3, "invoice"), /tab or folder changed/);
    assert.deepEqual(fixture.filters, []);
    await assert.rejects(fixture.service.type(3, "x"), /not open/);
});

// Runs `action` at the second tab query of the job, which is `owns_search` at its turn in the apply chain, and answers that one query with no mail tab. The apply declines while the action has already made the search cancelled or superseded.
function decline_at_the_apply(fixture: ReturnType<typeof setup>, action: () => void) {
    const query = fixture.api.mailTabs.query;
    let calls = 0;
    fixture.api.mailTabs.query = async () => (++calls === 2 ? (action(), []) : query());
}

test("Escape at the apply of a keystroke answers stale and does not end the search as a tab change", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    let cancelled: Promise<void> = Promise.resolve();
    decline_at_the_apply(fixture, () => void (cancelled = fixture.service.cancel(3)));
    assert.deepEqual(await fixture.type("invoice"), { stale: true });
    await cancelled;
    assert.deepEqual(fixture.filters.map((filter) => filter.text?.text ?? "none"), ["none"]);
    await assert.rejects(fixture.service.type(3, "x"), /not open/);
});

test("a newer keystroke at the apply of a keystroke answers stale and the search stays open", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    let newer: Promise<CmdlineSearchNote> = Promise.resolve({ stale: true });
    decline_at_the_apply(fixture, () => void (newer = fixture.service.type(3, "lunch")));
    assert.deepEqual(await fixture.type("invoice"), { stale: true });
    await new Promise((resolve) => setImmediate(resolve));
    fixture.timers.advance(SEARCH_DEBOUNCE_MS);
    assert.deepEqual(await newer, { note: "1 of 1", is_error: false });
});

test("Escape at the apply of Enter answers cancelled and does not end the search as a tab change", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    let cancelled: Promise<void> = Promise.resolve();
    decline_at_the_apply(fixture, () => void (cancelled = fixture.service.cancel(3)));
    await assert.rejects(fixture.service.commit(3, "invoice"), /cancelled/);
    await cancelled;
    assert.deepEqual(fixture.filters.map((filter) => filter.text?.text ?? "none"), ["none"]);
});

test("a folder still in its first display during the wait ends the search with the tab-changed text", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    const control = stuck_search(fixture);
    const typed = fixture.service.type(3, "invoice");
    await turns(fixture.timers, 5);
    fixture.state.front = "loading";
    await turns(fixture.timers, 3);
    assert.deepEqual(await typed, { note: ENDED, is_error: true });
    assert.equal(control.counts, 0);
    await assert.rejects(fixture.service.type(3, "x"), /not open/);
});

test("a search that runs past the limit stops the keystroke and n with a message, and Enter waits on until it ends or Escape", async () => {
    const fixture = setup();
    await fixture.service.start(3, "forward");
    const control = stuck_search(fixture);
    const limit_turns = LIST_FILLED_LIMIT_MS / 100 + 5;
    const typed = fixture.service.type(3, "invoice");
    await turns(fixture.timers, limit_turns);
    assert.deepEqual(await typed, { note: "Thunderbird's search still runs after 5 s, so there is no count yet. Try again when it ends.", is_error: true });
    // Enter keeps waiting past the limit, then counts the full list once the search ends.
    let committed_done = false;
    const committed = fixture.service.commit(3, "invoice").finally(() => (committed_done = true));
    await turns(fixture.timers, limit_turns * 2);
    assert.deepEqual([committed_done, control.counts], [false, 0]);
    control.running = false;
    await turns(fixture.timers, 5);
    await committed;
    assert.equal(control.counts, 1);
    assert.equal(fixture.said.at(-1), "ok 1 of 3");
    // Escape ends a wait of Enter that runs past the limit.
    await fixture.service.start(3, "forward");
    control.running = true;
    const held = fixture.service.commit(3, "invoice");
    void held.catch(() => undefined);
    await turns(fixture.timers, limit_turns);
    const cancelled = fixture.service.cancel(3);
    await turns(fixture.timers, 5);
    await assert.rejects(held, /cancelled/);
    await cancelled;
    assert.equal(control.counts, 1);
    await fixture.service.cancel(3);
    const stepped = fixture.service.step(3, "same");
    void stepped.catch(() => undefined);
    await turns(fixture.timers, limit_turns);
    await assert.rejects(stepped, /still runs after 5 s/);
    assert.equal(control.counts, 1);
});

test("a search with the backward direction counts from the last row", async () => {
    const { service, type } = setup();
    await service.start(3, "backward");
    assert.deepEqual(await type("invoice"), { note: "3 of 3", is_error: false });
});

test("the earlier filter survives under the typed text and Escape puts it back exactly", async () => {
    const { service, type, filters, api, tab_id } = setup();
    const unread: QuickFilter = { unread: true };
    await apply_filter(api, tab_id, unread);
    await service.start(3, "forward");
    await type("invoice");
    assert.deepEqual(filters.at(-1), { unread: true, text: { text: "invoice", subject: true, author: true } });
    await service.cancel(3);
    assert.deepEqual(filters.at(-1), unread);
});

test("with no earlier filter known, Escape restores a hidden empty bar", async () => {
    const { service, type, filters } = setup();
    await service.start(3, "forward");
    await type("invoice");
    await service.cancel(3);
    assert.deepEqual(filters.at(-1), { show: false });
});

test("clearing the text puts the earlier filter back before Escape", async () => {
    const { service, type, filters } = setup();
    await service.start(3, "forward");
    await type("invoice");
    await type("");
    assert.deepEqual(filters.at(-1), { show: false });
});

test("a cancel while a filter is still running waits for it, so the restore is the last change", async () => {
    const { service, filters, timers, api, state } = setup();
    await service.start(3, "forward");
    const slow = api.mailTabs.setQuickFilter;
    let release: () => void = () => {};
    api.mailTabs.setQuickFilter = async (id, filter) => {
        await new Promise<void>((resolve) => (release = resolve));
        await slow(id, filter);
    };
    const typed = service.type(3, "invoice");
    await new Promise((resolve) => setImmediate(resolve));
    timers.advance(SEARCH_DEBOUNCE_MS);
    await new Promise((resolve) => setImmediate(resolve));
    const cancelled = service.cancel(3);
    api.mailTabs.setQuickFilter = slow;
    release();
    await typed;
    await cancelled;
    assert.deepEqual(filters.map((filter) => filter.text?.text ?? "none"), ["invoice", "none"]);
    assert.equal(state.filter.text, undefined);
});

test("a folder that changes mid-search ends the search and touches no filter", async () => {
    const { service, type, filters, state, tab_id } = setup();
    await service.start(3, "forward");
    state.tab_folders[tab_id] = "f2";
    const answer = await type("invoice");
    assert.deepEqual(answer, { note: "The tab or folder changed, so the search ended.", is_error: true });
    assert.deepEqual(filters, []);
    await assert.rejects(service.type(3, "x"), /not open/);
    await assert.rejects(service.commit(3, "x"), /ended/);
});

test("Escape after a folder change restores nothing", async () => {
    const folder_case = setup();
    await folder_case.service.start(3, "forward");
    folder_case.state.tab_folders[folder_case.tab_id] = "f2";
    await folder_case.service.cancel(3);
    assert.deepEqual(folder_case.filters, []);
});

test("a tab switch mid-search still restores the tab the search narrowed", async () => {
    const { service, type, filters, state } = setup();
    await service.start(3, "forward");
    await type("inv");
    state.tab = 1;
    await service.cancel(3);
    assert.deepEqual(filters.at(-1), { show: false });
});

test("Enter keeps the filter, selects the first row, stores the register and says where it stands", async () => {
    const { service, type, said, state, storage } = setup();
    await service.start(3, "forward");
    await type("invoice");
    await service.commit(3, "invoice");
    assert.equal(state.selected, 0);
    assert.deepEqual(said, ["ok 1 of 3"]);
    assert.deepEqual(storage.data[SEARCH_REGISTER_STORAGE_KEY], { text: "invoice", direction: "forward", kind: "threads" });
    assert.equal(state.filter.text?.text, "invoice");
    // The search is over: a later Escape has nothing to restore.
    await service.cancel(3);
    assert.equal(state.filter.text?.text, "invoice");
});

test("Enter on a backward search selects the last row", async () => {
    const { service, state, said } = setup();
    await service.start(3, "backward");
    await service.commit(3, "invoice");
    assert.equal(state.selected, 2);
    assert.deepEqual(said, ["ok 3 of 3"]);
});

test("Enter with no match refuses, keeps the search open, and Escape still restores", async () => {
    const { service, filters, storage } = setup();
    await service.start(3, "forward");
    await assert.rejects(service.commit(3, "zzz"), /Not found: zzz/);
    assert.equal(storage.data[SEARCH_REGISTER_STORAGE_KEY], undefined);
    await service.commit(3, "lunch");
    assert.equal(filters.at(-1)?.text?.text, "lunch");
});

test("an empty line on Enter repeats the register, and with no register it refuses", async () => {
    const { service, register, state } = setup();
    await service.start(3, "forward");
    await assert.rejects(service.commit(3, ""), /No earlier search/);
    await register.write({ text: "lunch", direction: "backward", kind: "threads" });
    await service.commit(3, "");
    assert.equal(state.filter.text?.text, "lunch");
});

test("n and N step the narrowed rows and wrap, N against the register's direction", async () => {
    const { service, said, state } = setup();
    await service.start(3, "forward");
    await service.commit(3, "invoice");
    said.length = 0;
    await service.step(3, "same");
    assert.equal(state.selected, 1);
    await service.step(3, "same");
    await service.step(3, "same");
    assert.equal(state.selected, 0);
    assert.deepEqual(said, ["ok 2 of 3", "ok 3 of 3", "ok 1 of 3, wrapped"]);
    await service.step(3, "opposite");
    assert.equal(state.selected, 2);
    assert.equal(said.at(-1), "ok 3 of 3, wrapped");
});

test("n after Escape narrows the list to the register again", async () => {
    const { service, state, api, tab_id } = setup();
    await service.start(3, "forward");
    await service.commit(3, "invoice");
    await apply_filter(api, tab_id, { show: false });
    assert.equal(state.filter.text, undefined);
    await service.step(3, "same");
    assert.equal((state.filter as QuickFilter).text?.text, "invoice");
    // The selection stayed on the first row, so n moves to the second.
    assert.equal(state.selected, 1);
});

test("n with no register refuses", async () => {
    const { service } = setup();
    await assert.rejects(service.step(3, "same"), /No search to repeat/);
});

test("the register is shared by every window and survives a new service", async () => {
    const first = setup();
    await first.service.start(3, "backward");
    await first.service.commit(3, "invoice");
    // A second service over the same storage is the page after a restart.
    const second = setup();
    await second.storage.api.local.set({ [SEARCH_REGISTER_STORAGE_KEY]: first.storage.data[SEARCH_REGISTER_STORAGE_KEY] });
    await second.service.step(9, "same");
    assert.equal(second.state.filter.text?.text, "invoice");
    assert.equal(second.state.selected, 2);
});

test("a register of the wrong shape counts as none", async () => {
    const { storage, register } = setup();
    for (const bad of [null, "x", { text: "", direction: "forward" }, { text: "a", direction: "up" }, { text: 3, direction: "forward" }]) {
        await storage.api.local.set({ [SEARCH_REGISTER_STORAGE_KEY]: bad });
        assert.equal(await register.read(), undefined);
    }
});

test("a window with no Experiment cannot search", async () => {
    const { service, api } = setup();
    (api as { app?: unknown }).app = undefined;
    await assert.rejects(service.start(3, "forward"), /Experiment/);
});

// --- the command line side

import { create_cmdline_service } from "../src/background/cmdline/service.ts";
import { registry } from "../src/background/commands/index.ts";
import { create_router } from "../src/background/router.ts";
import { fake_api } from "./fake_api.ts";
import type { TreeBranch } from "../vendor/desertfox/prefix_tree.ts";

const no_keys = { kind: "branch", children: {} } as unknown as TreeBranch;

function line_setup(options: { commit_error?: string; commit_gate?: Promise<void> } = {}) {
    const log: string[] = [];
    const histories: string[] = [];
    const service = create_cmdline_service({
        registry,
        read_prompt: async () => "caret",
        read_widgets: async () => [],
        sources: { key_trees: async () => ({ mail: no_keys, message: no_keys }), folders: async () => [], tags: async () => [], tabs: async () => [] },
        overlay: { mount: async () => {}, unmount: async (args) => void log.push(`unmount ${args.windowId}`), resize: async (args) => args.height, setModeLabel: async () => {}, onClosed: { addListener: () => {}, removeListener: () => {} } },
        history: { record: async () => {} },
        search_history: { record: async (line) => void histories.push(line) },
        search: {
            type: async (_window, text) => (log.push(`type ${text}`), { note: "1 of 2", is_error: false }),
            commit: async (_window, text) => {
                log.push(`commit ${text}`);
                await options.commit_gate;
                if (options.commit_error) throw new Error(options.commit_error);
            },
            cancel: async (window_id) => void log.push(`cancel ${window_id}`),
        },
        run: async () => {},
    });
    return { service, log, histories };
}

const ask = (service: ReturnType<typeof line_setup>["service"], message: unknown) => service.handle(message) as Promise<unknown>;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("hello of a search line carries the direction, and a command line has none", async () => {
    const { service } = line_setup();
    service.begin(3, { message_ids: [], text: "", search: "backward" });
    assert.deepEqual(await ask(service, { type: "cmdline.hello", windowId: 3 }), { open: true, text: "", prompt: "caret", search: "backward" });
    service.begin(4, { message_ids: [], text: "tag " });
    assert.deepEqual(await ask(service, { type: "cmdline.hello", windowId: 4 }), { open: true, text: "tag ", prompt: "caret" });
});

test("search keystrokes reach the search service, and only for a search line", async () => {
    const { service } = line_setup();
    service.begin(3, { message_ids: [], text: "" });
    await assert.rejects(ask(service, { type: "cmdline.search_type", windowId: 3, text: "x" }), /not open/);
    service.begin(3, { message_ids: [], text: "", search: "forward" });
    assert.deepEqual(await ask(service, { type: "cmdline.search_type", windowId: 3, text: "x" }), { note: "1 of 2", is_error: false });
});

test("Enter commits first, then closes the overlay and records the line in the search history", async () => {
    const { service, log, histories } = line_setup();
    service.begin(3, { message_ids: [], text: "", search: "forward" });
    assert.deepEqual(await ask(service, { type: "cmdline.search_commit", windowId: 3, text: "foo" }), { ok: true });
    await settle();
    assert.deepEqual(log, ["commit foo", "cancel 3", "unmount 3"]);
    assert.deepEqual(histories, ["foo"]);
    // A second Enter finds no session.
    assert.deepEqual(await ask(service, { type: "cmdline.search_commit", windowId: 3, text: "foo" }), { ok: false, message: "The search line is not open." });
});

test("a search that cannot finish keeps the line open with the reason and records nothing", async () => {
    const { service, log, histories } = line_setup({ commit_error: "Not found: zzz" });
    service.begin(3, { message_ids: [], text: "", search: "forward" });
    assert.deepEqual(await ask(service, { type: "cmdline.search_commit", windowId: 3, text: "zzz" }), { ok: false, message: "Not found: zzz" });
    await settle();
    assert.deepEqual(log, ["commit zzz"]);
    assert.deepEqual(histories, []);
    // The line is still open: Escape cancels the search and unmounts.
    await ask(service, { type: "cmdline.close", windowId: 3 });
    assert.deepEqual(log, ["commit zzz", "cancel 3", "unmount 3"]);
});

test("Escape cancels the search before the overlay goes, and a command line asks for a cancel that finds no search", async () => {
    const { service, log } = line_setup();
    service.begin(3, { message_ids: [], text: "", search: "forward" });
    await ask(service, { type: "cmdline.close", windowId: 3 });
    service.begin(4, { message_ids: [], text: "" });
    await ask(service, { type: "cmdline.close", windowId: 4 });
    assert.deepEqual(log, ["cancel 3", "unmount 3", "cancel 4", "unmount 4"]);
});

test("an overlay that left on its own (a tab change) cancels the search through end", async () => {
    const { service, log } = line_setup();
    service.begin(3, { message_ids: [], text: "", search: "forward" });
    service.end(3);
    await settle();
    assert.deepEqual(log, ["cancel 3"]);
});

test("the search keys open the line as a search line and a failed mount drops the session", async () => {
    const { api, calls } = fake_api();
    const router = create_router(registry, api);
    await router.run({ command: "search.open", args: { direction: "backward" }, count: 1, windowId: 3, messageIds: [5] });
    assert.deepEqual(calls.filter((call) => /^(search|cmdline|overlay)/.test(call)), ["search.start 3 backward", 'cmdline.begin 3 {"message_ids":[5],"text":"","search":"backward"}', "overlay.mount 3 cmdline"]);
    api.overlay!.mount = async () => {
        throw new Error("no window");
    };
    await router.run({ command: "search.open", args: { direction: "forward" }, count: 1, windowId: 3, messageIds: [] });
    assert.ok(calls.includes("cmdline.end 3"));
    await router.run({ command: "search.next", args: {}, count: 1, windowId: 3, messageIds: [] });
    await router.run({ command: "search.prev", args: {}, count: 1, windowId: 3, messageIds: [] });
    assert.ok(calls.includes("search.step 3 same") && calls.includes("search.step 3 opposite"));
});

test("? is backward search and g? is help, / and n and N are bound in the mail tab and ? is free in no other place", async () => {
    const { DEFAULT_KEYMAP } = await import("../src/background/commands/index.ts");
    const { default_keymap_of } = await import("../src/background/commands/tab_keymaps.ts");
    const normal = DEFAULT_KEYMAP.normal as Record<string, { id: string; args?: Record<string, unknown> }>;
    assert.deepEqual(normal["?"], { id: "search.open", args: { direction: "backward" }, label: "Search list backward" });
    assert.deepEqual(normal["/"], { id: "search.open", args: { direction: "forward" }, label: "Search list" });
    assert.equal(normal["g?"]?.id, "help.open");
    assert.deepEqual([normal["n"]?.id, normal["N"]?.id], ["search.next", "search.prev"]);
    // The message pane keeps its own find on / n N.
    const message = default_keymap_of("message").normal as Record<string, { id: string }>;
    assert.deepEqual([message["/"]?.id, message["n"]?.id, message["?"]], ["cmdline.open", "message.find_next", undefined]);
});

// --- lifecycle races

test("Escape while an Enter is still counting cancels the search and the late commit does not keep its text", async () => {
    const { service, filters, api, state } = setup();
    await service.start(3, "forward");
    const count_rows = api.folderpane.viewRowCount;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    api.folderpane.viewRowCount = async () => (await held, count_rows());
    const committed = service.commit(3, "invoice");
    await new Promise((resolve) => setImmediate(resolve));
    const cancelled = service.cancel(3);
    release();
    await assert.rejects(committed, /cancelled/);
    await cancelled;
    assert.deepEqual(filters.at(-1), { show: false });
    assert.equal(state.filter.text, undefined);
    assert.equal(state.selected, -1);
});

test("Enter that fails to store the register or select leaves the search open for another Enter", async () => {
    const { service, storage, state } = setup();
    await service.start(3, "forward");
    const write = storage.api.local.set;
    storage.api.local.set = async () => {
        throw new Error("disk full");
    };
    await assert.rejects(service.commit(3, "invoice"), /disk full/);
    storage.api.local.set = write;
    await service.commit(3, "invoice");
    assert.equal(state.selected, 0);
});

test("keystrokes that settle after Enter cannot overwrite the committed filter", async () => {
    const { service, filters, timers, state } = setup();
    await service.start(3, "forward");
    const first = service.type(3, "inv");
    const second = service.type(3, "invoice");
    await new Promise((resolve) => setImmediate(resolve));
    await service.commit(3, "invoice");
    timers.advance(SEARCH_DEBOUNCE_MS);
    assert.deepEqual([await first, await second], [{ stale: true }, { stale: true }]);
    assert.deepEqual(filters.map((filter) => filter.text?.text), ["invoice"]);
    assert.equal(state.filter.text?.text, "invoice");
});

test("a keystroke already filtering when Enter comes lands before the commit and never after it", async () => {
    const { service, filters, timers, api } = setup();
    await service.start(3, "forward");
    const slow = api.mailTabs.setQuickFilter;
    let release: () => void = () => {};
    api.mailTabs.setQuickFilter = async (id, filter) => {
        if (filter.text?.text === "inv") await new Promise<void>((resolve) => (release = resolve));
        await slow(id, filter);
    };
    const typed = service.type(3, "inv");
    await new Promise((resolve) => setImmediate(resolve));
    timers.advance(SEARCH_DEBOUNCE_MS);
    await new Promise((resolve) => setImmediate(resolve));
    const committed = service.commit(3, "invoice");
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await typed;
    await committed;
    assert.equal(filters.at(-1)?.text?.text, "invoice");
});

test("the remembered filters come back from session storage after a restart of the page", async () => {
    const { keep_filters, remembered_filter, filters_ready, apply_filter, forget_filter } = await import("../src/background/handlers/view.ts");
    const stored: Record<string, unknown> = { [APPLIED_FILTERS_STORAGE_KEY]: { 777: { unread: true } } };
    const writes: unknown[] = [];
    keep_filters({ get: async () => stored, set: async (items) => void writes.push(items) });
    await filters_ready();
    assert.deepEqual(remembered_filter(777), { unread: true });
    await apply_filter({ mailTabs: { setQuickFilter: async () => {} } }, 778, { flagged: true });
    // Other tests leave filters of their own tabs in the same map, so only these two tabs are compared.
    const written = (writes.at(-1) as Record<string, Record<string, unknown>>)[APPLIED_FILTERS_STORAGE_KEY]!;
    assert.deepEqual([written["777"], written["778"]], [{ unread: true }, { flagged: true }]);
    forget_filter(777);
    forget_filter(778);
    keep_filters(undefined);
});

test("Escape while an Enter is still committing cancels the search, and the late failure keeps no session", async () => {
    let release: () => void = () => {};
    const { service, log } = line_setup({ commit_error: "Not found: zzz", commit_gate: new Promise<void>((resolve) => (release = resolve)) });
    service.begin(3, { message_ids: [], text: "", search: "forward" });
    const pending = ask(service, { type: "cmdline.search_commit", windowId: 3, text: "zzz" });
    await settle();
    await ask(service, { type: "cmdline.close", windowId: 3 });
    release();
    assert.deepEqual(await pending, { ok: false, message: "Not found: zzz" });
    assert.deepEqual(log, ["commit zzz", "cancel 3", "unmount 3"]);
    assert.deepEqual(await ask(service, { type: "cmdline.hello", windowId: 3 }), { open: false });
});

test("a register stored before folder search has no kind and counts as a thread search", async () => {
    const { storage, register } = setup();
    storage.data[SEARCH_REGISTER_STORAGE_KEY] = { text: "x", direction: "forward" };
    assert.deepEqual(await register.read(), { text: "x", direction: "forward", kind: "threads" });
});
