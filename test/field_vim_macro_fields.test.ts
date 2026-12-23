// Macros that go from one field of a compose window to another, the text in an address field that no run may turn into a recipient, and the address suggestions that are off meanwhile. The fake window makes a recipient of any text that an address field holds as the focus leaves it, which is the most that Thunderbird does.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { compose_window, setup } from "./support/compose_window.ts";
import type { FakeInput } from "./support/compose_window.ts";
import { stub_copy_encoder } from "./support/fake_body.ts";
import { key_event, macro_window, settle, stop_clock } from "./support/macro_window.ts";
import type { MacroWindow } from "./support/macro_window.ts";
import { keys_of } from "../src/chrome/macro_keys.ts";

let stub: ReturnType<typeof stub_copy_encoder>;
let start_clock: () => void;
beforeEach(() => ((stub = stub_copy_encoder()), (start_clock = stop_clock())));
afterEach(() => (stub.restore(), start_clock()));
const clipboard_text = (text: string) => void (stub.clipboard.flavors = new Map([["text/plain", text]]));

type Field = "to" | "cc" | "bcc" | "subject" | "body";
const ROWS = ["to", "cc", "bcc"] as const;

// Puts a macro in register `a` with no key recorded for it, from another window.
async function hold(text: string): Promise<void> {
    const other = macro_window(text, { id: 9 });
    await other.type('"ay$');
    other.vim.exit(other.window, true);
}
function window_with({ shown = [], subject = "", html = "<div>body</div>" }: { shown?: ("cc" | "bcc")[]; subject?: string; html?: string } = {}) {
    const window = macro_window(subject, { html });
    for (const row of shown) window.compose.fields[row].in_hidden_row = false;
    window.compose.focus("subject");
    return window;
}
const focused = ({ compose }: MacroWindow) => Object.entries(compose.fields).find(([, field]) => field === compose.window.document.activeElement)?.[0];
const text_of = (window: MacroWindow, field: Field) => (field === "body" ? window.rows().join("\n") : window.compose.fields[field].value);
const set = (input: FakeInput, value: string, start = value.length, end = start) => (Object.assign(input, { value }), input.setSelectionRange(start, end));
/** Runs `text` from register `a`, begun in `field`. */
async function run_from(window: MacroWindow, field: Field, text: string): Promise<void> {
    await hold(text);
    window.compose.focus(field);
    await window.type("@a");
    await window.finish(30);
}
const suggestions = ({ compose }: MacroWindow) => ROWS.map((row) => [compose.fields[row].completeDefaultIndex, compose.fields[row].minResultsForPopup]);
const ON = ROWS.map(() => [true, 2]);
const OFF = ROWS.map(() => [false, 1_000_000]);
async function stored(name = "a"): Promise<string> {
    const other = macro_window("", { id: 8 });
    await other.type(`"${name}P`);
    other.vim.exit(other.window, true);
    return other.subject.value;
}

describe("moves of a run", () => {
    for (const [from, key, shown, to] of [
        ["to", "<Tab>", [], "subject"], ["to", "<CR>", [], "subject"], ["to", "<Tab>", ["cc"], "cc"], ["to", "<Tab>", ["bcc"], "bcc"], ["cc", "<CR>", ["cc", "bcc"], "bcc"], ["bcc", "<Tab>", ["cc", "bcc"], "subject"],
        ["subject", "<Tab>", [], "body"], ["subject", "<CR>", [], "body"], ["subject", "<S-CR>", [], "body"], ["to", "<S-CR>", [], "to"],
        ["subject", "<S-Tab>", [], "to"], ["subject", "<S-Tab>", ["bcc"], "bcc"], ["bcc", "<S-Tab>", ["cc", "bcc"], "cc"], ["body", "<S-Tab>", [], "subject"],
    ] as const) {
        test(`${key} goes from ${from} to ${to} with ${shown.join(" and ") || "no other row"} shown, and the typing goes on there`, async () => {
            const window = window_with({ shown: [...shown] });
            await run_from(window, from, `i${key}xy`);
            assert.equal(focused(window), to);
            assert.match(text_of(window, to), to === "body" ? /^xybody$/ : /^xy$/);
            assert.equal(window.label(), "VIM [I]");
            assert.deepEqual(window.compose.recipients, []);
        });
    }

    test("Tab in normal mode moves and stays in normal mode, over a visual mode and a half-typed command too", async () => {
        for (const before of ["", "vl", "d", "2"]) {
            const window = window_with({ subject: "one two" });
            await run_from(window, "subject", `${before}<Tab>x`);
            assert.equal(focused(window), "body", before);
            assert.deepEqual([window.subject.value, window.rows(), window.label()], ["one two", ["ody"], "VIM [N]"], before);
        }
    });

    test("Tab takes the whole text of a line field, so what is typed next replaces it, and a jump leaves the caret where it was", async () => {
        const window = window_with({ subject: "old" });
        await run_from(window, "to", "i<Tab>new");
        assert.equal(window.subject.value, "new");
        window.press("<Esc>");
        set(window.subject, "old", 1);
        await run_from(window, "to", "gsnew");
        assert.equal(window.subject.value, "onewld");
    });

    test("a jump goes to its field from any other, shows a hidden row, and lands ready to type", async () => {
        for (const [letter, to] of [["t", "to"], ["c", "cc"], ["b", "bcc"], ["s", "subject"], ["m", "body"]] as const) {
            for (const from of ["to", "subject", "body"] as const) {
                const window = window_with();
                await run_from(window, from, `g${letter}z`);
                assert.equal(focused(window), to, `${from} ${letter}`);
                assert.equal(text_of(window, to), to === "body" ? "zbody" : "z");
                assert.equal(window.label(), "VIM [I]");
                assert.ok(to !== "cc" || !window.compose.fields.cc.in_hidden_row);
            }
        }
    });

    test("a key that leads nowhere stops the run", async () => {
        for (const [from, text] of [["to", "i<S-Tab>x"], ["body", "<Tab>x"], ["subject", "gix"], ["subject", "gzx"]] as const) {
            const window = window_with({ subject: "abc" });
            await run_from(window, from, text);
            assert.equal(focused(window), from, text);
            assert.match(window.last_message(), /Macro stopped at /, text);
            assert.deepEqual([window.subject.value, window.rows()], ["abc", ["body"]], text);
        }
    });

    test("Shift+Tab in a list stops the run, because there it changes the list", async () => {
        const window = window_with({ html: "<ul><li>one</li></ul>" });
        await run_from(window, "body", "i<S-Tab>x");
        assert.equal(focused(window), "body");
        assert.match(window.last_message(), /Macro stopped at <S-Tab>/);
    });

    test("a macro that yields after each key goes through every field, and its own moves do not stop it", async () => {
        const { now } = Date;
        let clock = 0;
        Date.now = () => (clock += 60);
        try {
            const window = window_with({ subject: "s" });
            await run_from(window, "to", "gsS<Esc>gmB<Esc>gb<Esc>gsT<Tab>C<S-Tab><Esc>x");
            await window.finish(60);
            assert.deepEqual([window.last_message(), focused(window)], ["", "subject"]);
        } finally {
            Date.now = now;
        }
    });
});

describe("no run makes a recipient", () => {
    const LEAVES = ["<Tab>", "<S-Tab>", "<CR>", "<S-CR>", ",", "<Esc><Tab>", "<Esc><S-Tab>", "<Esc>gs", "<Esc>gm", "<Esc>gc", "<Esc>vgs<Esc>gs", "<Esc>@b"];
    test("typed text stays text, whatever comes after it", async () => {
        for (const field of ROWS) for (const typed of ["bob@example.org", "xyz", "a, b", "Bob <bob@example.org>", " x "]) for (const leave of LEAVES) {
            if ((typed.includes(",") && leave !== ",") || (field === "cc" && leave.endsWith("gc"))) continue;
            const window = window_with({ shown: ["cc", "bcc"], subject: "subject" });
            const other = macro_window("gs", { id: 9 });
            await other.type('"by$');
            await run_from(window, field, `i${typed}${leave}Z`);
            const where = `${field} ${typed}${leave}`;
            assert.deepEqual(window.compose.recipients, [], where);
            assert.equal(focused(window), field, where);
            assert.equal(window.subject.value, "subject", where);
            assert.match(window.last_message(), /cannot add a recipient. The text left in the field can still become one/, where);
        }
    });

    test("text that is put, repeated, replaced or was there before stops the run the same way", async () => {
        clipboard_text("bob@example.org, eve@example.org");
        for (const text of ['"+p<Tab>', '"+Pgs', 'i<Esc>"+pi<CR>', "gs", "<Tab>", "A<Tab>", "A,", "r,gs", "R,,<Esc>gm", "ix<Esc>.i<Tab>"]) {
            const window = window_with({ shown: ["cc", "bcc"] });
            set(window.compose.fields.to, "ann@example.org", 0);
            await run_from(window, "to", text);
            assert.deepEqual(window.compose.recipients, [], text);
            assert.equal(focused(window), "to", text);
            assert.match(window.last_message(), /cannot add a recipient/, text);
        }
    });

    test("a run that comes to an address field with text in it cannot leave it, but can jump to where it is", async () => {
        const window = window_with({ subject: "s" });
        set(window.compose.fields.to, "ann@example.org", 0);
        await run_from(window, "subject", "gtZ<Esc>gtY<Esc>gs");
        assert.deepEqual([window.compose.recipients, focused(window)], [[], "to"]);
        assert.match(window.compose.fields.to.value, /^YZann@|^ZYann@/);
    });

    test("with nothing unfinished the moves go on, and a comma or a blank in an empty field is none", async () => {
        const window = window_with({ shown: ["cc"] });
        await run_from(window, "to", "i, ,<Tab> ,<Tab>done");
        assert.equal(window.subject.value, "done");
        assert.deepEqual([window.compose.recipients, window.compose.fields.to.value, window.compose.fields.cc.value], [[], "", ""]);
        const emptied = window_with();
        await run_from(emptied, "to", "ibob<BS><BS><BS><Tab>done");
        assert.deepEqual([emptied.compose.recipients, emptied.subject.value], [[], "done"]);
    });

    test("keys that the user typed in the run do not leave the field with the text of the run", async () => {
        const window = window_with();
        clipboard_text("bob@example.org");
        await hold('"+P');
        window.compose.focus("to");
        stub.clipboard.on_read = () => {
            stub.clipboard.on_read = undefined;
            for (const key of ["i", "<Tab>", "<CR>"]) window.press(key);
        };
        await window.type("@a");
        await window.finish(10);
        assert.deepEqual([window.compose.recipients, focused(window), window.compose.fields.to.value], [[], "to", "bob@example.org"]);
    });

    test("the edit box of a recipient and a row that is none of the five are not left", async () => {
        for (const value of ["bob@example.org", ""]) {
            const window = window_with();
            const box = window.compose.fields.to;
            box.id = "";
            set(box, value);
            await run_from(window, "to", "A<Tab>");
            assert.equal(window.compose.window.document.activeElement, box);
            assert.match(window.last_message(), value ? /cannot add a recipient/ : /stopped at <Tab>/);
        }
    });
});

describe("suggestions", () => {
    // What Thunderbird shows after `typed`: the rest of the match, selected.
    function suggest(window: MacroWindow, typed: string, rest: string): void {
        const { to } = window.compose.fields;
        window.compose.focus("to");
        set(to, typed + rest, typed.length, typed.length + rest.length);
        Object.assign(to.controller!, { input: { wrappedJSObject: to.nsIAutocompleteInput }, searchString: typed, matchCount: 1 });
    }

    test("they are off in To, Cc and Bcc while a macro records and while one runs, and open ones close", async () => {
        const window = window_with();
        let closed = 0;
        for (const row of ROWS) window.compose.fields[row].closePopup = () => void closed++;
        await window.type("qa");
        assert.deepEqual([suggestions(window), closed], [OFF, 3]);
        await window.type("lh");
        assert.deepEqual(suggestions(window), OFF, "the keys of the recording leave them off");
        await window.type("qj");
        assert.deepEqual(suggestions(window), ON);
        clipboard_text("x");
        let during: unknown;
        stub.clipboard.on_read = () => (during = suggestions(window));
        await window.type("@+j");
        assert.deepEqual([during, suggestions(window)], [OFF, ON]);
    });

    test("a suggestion that shows as they go off is taken out, and no recipient comes of it", async () => {
        for (const start of ["qb", "@a"]) {
            const window = window_with();
            await hold("i<Tab>");
            suggest(window, "ali", "ce Example <alice@example.org>");
            await window.type(start);
            await window.finish(10);
            assert.equal(window.compose.fields.to.value, "ali", start);
            assert.deepEqual([window.compose.recipients, focused(window)], [[], "to"], start);
        }
    });

    test("a selection of the user stays as it is", async () => {
        for (const [start, matches, mine] of [[2, 1, true], [3, 0, true], [3, 1, false]] as const) {
            const window = window_with();
            suggest(window, "ali", "ce");
            const { to } = window.compose.fields;
            to.setSelectionRange(start, 5);
            to.controller!.matchCount = matches;
            if (!mine) to.controller!.input = null;
            await window.type("qa");
            assert.equal(to.value, "alice");
        }
    });

    test("every ending gives them back, at the latest with the user's next key", async () => {
        const endings: [string, string, (window: MacroWindow) => void | Promise<void>][] = [
            ["success", "l", () => {}],
            ["a failed motion", "lfzx", () => {}],
            ["a stop before a recipient", "gtix<Tab>", () => {}],
            ["Escape", "@a", (window) => void window.press("<Esc>")],
            ["a click", "@a", (window) => window.compose.fire("mousedown", { isTrusted: true })],
            ["a focus that moved", "@a", (window) => window.compose.move_focus(window.compose.fields.from)],
        ];
        for (const [what, text, act] of endings) {
            const window = window_with({ subject: "abc" });
            await hold(text);
            window.compose.focus("subject");
            await window.type("@a");
            assert.deepEqual(suggestions(window), OFF, what);
            await act(window);
            await window.finish(200);
            window.compose.focus("subject");
            window.press("<Esc>");
            assert.deepEqual(suggestions(window), ON, what);
        }
    });

    test("the end of vim mode and a closed window give them back at once, from a recording and from a run", async () => {
        for (const start of ["qb", "@a"]) for (const closed of [false, true]) {
            const window = window_with({ subject: "abc" });
            await hold("lh@a");
            window.compose.focus("subject");
            await window.type(start);
            assert.deepEqual(suggestions(window), OFF);
            window.vim.exit(window.window, closed);
            assert.deepEqual(suggestions(window), ON);
        }
    });

    test("a run that moved leaves them off until the next key too, when the timer of its blur comes after it", async () => {
        for (const text of ["gtali", "gtali<Esc>", "gt<Esc>iali<Esc>"]) {
            const window = window_with({ subject: "s" });
            window.compose.window.runs_timers_in_focus = false;
            await run_from(window, "subject", text);
            await window.finish(2);
            assert.deepEqual(suggestions(window), OFF, text);
            await window.type("j");
            assert.deepEqual(suggestions(window), ON, text);
        }
    });

    test("the answer to what a run typed cannot change the text after the run", async () => {
        const window = window_with();
        await run_from(window, "to", "iali<Esc>");
        // Thunderbird reads the switch as the answer comes, and by then no key was typed.
        assert.deepEqual(suggestions(window), OFF);
        await window.type("i");
        assert.deepEqual(suggestions(window), ON);
    });
});

describe("a recording over several fields", () => {
    // The stops between two fields, as Betterbird has them: a splitter, which gets keys that vim never sees.
    const on = (window: MacroWindow, field: Field) => (window.compose.move_focus(window.compose.fields[field]), window.finish(1));

    for (const splitter of [false, true]) {
        test(`the text of the keys is what was typed, and running it does the same${splitter ? ", with a splitter on the way" : ""}`, async () => {
            const window = window_with({ subject: "old" });
            window.compose.window.stops_at_splitter = splitter;
            window.compose.focus("to");
            await window.type("qai<Tab>new<Tab>");
            await window.finish(2);
            if (splitter) {
                assert.equal(window.label(), "VIM [I] recording @a");
                await on(window, "body");
            }
            await window.type("B<Esc>q");
            assert.deepEqual([window.subject.value, window.rows()], ["new", ["Bbody"]]);
            assert.equal(await stored(), "i<Tab>new<Tab>B<Esc>");
            const again = window_with({ subject: "old" });
            again.compose.focus("to");
            await again.type("@a");
            await again.finish(5);
            assert.deepEqual([again.subject.value, again.rows(), again.label()], ["new", ["Bbody"], "VIM [N]"]);
        });
    }

    test("Shift+Tab, Enter in the Subject and Tab in normal mode are recorded as themselves", async () => {
        const window = window_with({ subject: "s" });
        await window.type("qaA<CR>x<S-Tab>y<Esc><Tab>q");
        assert.equal(await stored(), "A<CR>x<S-Tab>y<Esc><Tab>");
        assert.deepEqual([window.subject.value, window.rows()], ["y", ["xbody"]]);
    });

    test("a key that lands in another field than the text of it would is written as the jump there", async () => {
        const window = window_with({ subject: "s" });
        const land = async (key: string, field: Field) => {
            window.vim.press(window.window, { ...key_event(keys_of(key)[0] ?? key), ...(key === "C-Tab" && { key: "Tab", ctrlKey: true }) }, false, []);
            await on(window, field);
        };
        window.compose.focus("subject");
        await window.type("qa");
        await land("C-Tab", "body");
        await window.type("i");
        await land("C-Tab", "subject");
        await window.type("<Esc>q");
        assert.equal(await stored(), "gm<Esc>i<Esc>gs<Esc>");
    });

    test("a jump by the compose keys stays in vim mode, is recorded and lands ready to type, and without a recording it leaves vim mode as before", async () => {
        const compose = compose_window(1, "<div>body</div>");
        const { Cc, Ci, Cu } = globalThis as unknown as Record<string, object>;
        const { done, api } = await setup([compose]);
        Object.assign(globalThis, { Cc: { ...(globalThis as never as { Cc: object }).Cc, ...Cc }, Ci: { ...(globalThis as never as { Ci: object }).Ci, ...Ci }, Cu });
        const type = async (keys: string) => {
            for (const key of keys_of(keys)) {
                const { key: name, ctrlKey, shiftKey } = key_event(key);
                compose.press(name, { ctrlKey, shiftKey, ...{ type: "keydown", isTrusted: true } });
                await settle();
            }
        };
        const { subject, cc } = compose.fields;
        try {
            compose.focus("subject");
            compose.press("n", { altKey: true });
            await type("qagc");
            assert.equal(compose.window.document.activeElement, cc);
            assert.equal(compose.label()!.replaceAll("-- ", "").replaceAll(" --", ""), "VIM [I] recording @a");
            await type("<Esc>gsq");
            assert.equal(compose.label()!.replaceAll("-- ", "").replaceAll(" --", ""), "VIM [I] recording @a", "q is text");
            await type("<Esc>q");
            await type('0"aP');
            assert.match(subject.value, /^gc<Esc>gs/);
            assert.equal(compose.label()!.replaceAll("-- ", "").replaceAll(" --", ""), "VIM [N]");
            await type("gc");
            assert.equal(compose.window.document.activeElement, cc);
            assert.equal(compose.label()!.replaceAll("-- ", "").replaceAll(" --", ""), "INSERT");
            // The bridge's jump is none of the keys that a macro can run.
            compose.press("n", { altKey: true });
            await type("qb");
            await api.act({ windowId: 1, action: "focus", field: "subject" } as never);
            assert.equal(compose.label()!.replaceAll("-- ", "").replaceAll(" --", ""), "INSERT");
            assert.match(compose.window.document.status.textContent, /^Recording ended/);
        } finally {
            done();
        }
    });

    test("finishing a recipient works as usual, the recording goes on and says that a replay stops there, and it does", async () => {
        for (const [key, text] of [["<CR>", "<CR>"], ["<Tab>", "<Tab>"], [",", ","]] as const) {
            const window = window_with({ subject: "s" });
            window.compose.focus("to");
            await window.type(`qaibob@example.org${key}`);
            await window.finish(1);
            assert.deepEqual([window.compose.recipients, window.compose.fields.to.value], [["bob@example.org"], ""], key);
            assert.equal(window.label(), "VIM [I] recording @a");
            await window.type("<Tab>x<Esc>q");
            assert.equal(await stored(), `ibob@example.org${text}<Tab>x<Esc>`);
            const again = window_with({ subject: "s" });
            again.compose.focus("to");
            await again.type("@a");
            await again.finish(5);
            assert.deepEqual([again.compose.recipients, again.compose.fields.to.value, again.subject.value], [[], "bob@example.org", "s"]);
            assert.match(again.last_message(), /cannot add a recipient/);
        }
    });

    test("the message about the replay comes with the key that finishes the recipient, and with no other", async () => {
        const window = window_with();
        window.compose.focus("to");
        await window.type("qaibob@example.org");
        assert.equal(window.last_message(), "");
        await window.type(",");
        assert.match(window.last_message(), /Still recording, but a replay stops here/);
    });

    test("a click in another field ends the recording, also between a Tab and where it leads", async () => {
        for (const before of ["", "A<Tab>"]) {
            const window = window_with({ subject: "s" });
            window.compose.window.stops_at_splitter = true;
            await window.type(`qa${before}`);
            window.compose.fire("mousedown", { isTrusted: true });
            await on(window, "to");
            assert.match(window.last_message(), /Recording ended: the focus left the field/, before);
            assert.equal(await stored(), before);
        }
    });

    test("a macro run while recording takes the recording along to its field", async () => {
        const window = window_with({ subject: "s" });
        await hold("gmx<Esc>");
        await window.type("qb@a");
        await window.finish(2);
        await window.type("iy<Esc>q");
        assert.deepEqual(window.rows(), ["yxbody"]);
        assert.equal(await stored("b"), "@aiy<Esc>");
    });
});

describe("the first key after a run that ended in another field", () => {
    test("works on the selection and in the Replace mode that the run left, also after a run that failed", async () => {
        for (const [text, key, rows] of [["gm<Esc>vl", "d", "dy"], ["gm<Esc>vlfz", "d", "dy"], ["gm<Esc>R", "Z", "Zody"]] as const) {
            const window = window_with({ subject: "s" });
            await run_from(window, "subject", text);
            await window.type(key);
            assert.deepEqual(window.rows(), [rows], text);
        }
    });

    test("is still caught when the user moved the focus", async () => {
        const window = window_with({ subject: "subject" });
        await run_from(window, "subject", "gm<Esc>vl");
        window.compose.focus("subject");
        await window.type("d");
        assert.deepEqual([window.subject.value, window.rows()], ["subject", ["body"]]);
    });
});

describe("keys that waited for a run", () => {
    // Runs `text` from the Subject. `keys` are typed while the run reads the clipboard.
    async function run_with_keys(text: string, keys: string[], { record = false, shown = [] as "cc"[] } = {}): Promise<MacroWindow> {
        const window = window_with({ subject: "s", shown });
        clipboard_text("+");
        await hold(`"+P${text}`);
        window.compose.focus("subject");
        if (record) await window.type("qb");
        stub.clipboard.on_read = () => {
            stub.clipboard.on_read = undefined;
            keys.forEach((key) => window.press(key));
        };
        await window.type("@a");
        await window.finish(10);
        if (record) await window.type("<Esc>q");
        return window;
    }

    test("Tab, Shift+Tab and Enter move the focus, and what was typed after them goes to the new field", async () => {
        for (const [text, keys, to, value] of [
            ["i", ["<Tab>", "x"], "body", "xbody"], ["i", ["<CR>", "x"], "body", "xbody"], ["i", ["<S-Tab>", "x"], "to", "x"], ["", ["<Tab>", "x"], "body", "ody"],
            ["gt", ["<Tab>", "x"], "subject", "x"], ["gt", ["<CR>", "<CR>", "x"], "body", "xbody"], ["gmi", ["<S-Tab>", "x"], "subject", "x"],
        ] as const) {
            const window = await run_with_keys(text, [...keys]);
            assert.deepEqual([focused(window), text_of(window, to)], [to, value], `${text} ${keys.join("")}`);
            assert.deepEqual(window.compose.recipients, []);
        }
    });

    test("with an address unfinished the key and all after it are dropped, whatever would leave the field", async () => {
        for (const [text, keys] of [["gtbob@example.org", ["<Tab>", "x"]], ["gtbob@example.org", ["<CR>", "x"]], ["gtbob@example.org", ["<S-Tab>", "x"]], ["gtbob@example.org", ["<S-CR>", "x"]], ["gtbob@example.org<Esc>", ["<Tab>", "x"]]] as const) {
            for (const record of [false, true]) {
                const window = await run_with_keys(text, [...keys], { record });
                assert.deepEqual([window.compose.recipients, window.compose.fields.to.value, focused(window)], [[], "bob@example.org", "to"], keys.join(""));
                if (record) assert.equal(await stored("b"), "@a<Esc>".slice(0, text.endsWith("<Esc>") ? 2 : undefined));
            }
        }
    });

    test("a key that leads to no field takes what was typed after it along", async () => {
        const window = await run_with_keys("gt", ["<S-Tab>", "x"]);
        assert.deepEqual([focused(window), window.compose.fields.to.value], ["to", ""]);
    });

    test("they are recorded once, as what they did", async () => {
        const typed = await run_with_keys("i", ["<Tab>", "x"], { record: true });
        assert.deepEqual([await stored("b"), typed.rows()], ["@a<Tab>x<Esc>", ["xbody"]]);
        await run_with_keys("", ["<Tab>", "x"], { record: true });
        assert.equal(await stored("b"), "@a<Tab>x");
        // Tab does nothing in the body outside typing, and Shift+Enter nothing in an empty address field.
        await run_with_keys("gm<Esc>", ["<Tab>", "x"], { record: true });
        assert.equal(await stored("b"), "@ax");
        await run_with_keys("gt", ["<S-CR>"], { record: true });
        assert.equal(await stored("b"), "@a<Esc>");
    });
});

describe("focus that moves in a run", () => {
    test("a move of the run that lands somewhere else stops it there, and so does an Escape inside the move", async () => {
        for (const [act, says] of [
            [(window: MacroWindow) => window.compose.focus("cc"), /the focus left the field/],
            [(window: MacroWindow) => void window.press("<Esc>"), /^Macro stopped$/],
        ] as const) for (const text of ["gmxyz", "i<Tab>xyz"]) {
            const window = window_with({ subject: "s", shown: ["cc"] });
            const { focusMsgBody } = window.compose.window;
            window.compose.window.focusMsgBody = () => (focusMsgBody(), act(window));
            await run_from(window, "subject", text);
            assert.match(window.last_message(), says, text);
            if (says.test("Macro stopped")) assert.equal(window.label(), "VIM [N]", "the jump starts no typing after the Escape");
            assert.deepEqual([window.compose.fields.cc.value, window.rows(), window.subject.value], ["", ["body"], "s"], text);
        }
    });

    test("while a register is read, the run stops and edits neither field, and keys typed before it are dropped", async () => {
        clipboard_text("xx");
        for (const text of ['"+Px', "@+x", 'gm<Esc>"+Px']) for (const keys of [[], ["x", "x"]]) {
            const window = window_with({ subject: "abc" });
            set(window.compose.fields.to, "ann", 0);
            await hold(text);
            window.compose.focus("subject");
            window.subject.setSelectionRange(0, 0);
            stub.clipboard.on_read = () => {
                stub.clipboard.on_read = undefined;
                keys.forEach((key) => window.press(key));
                window.compose.focus("to");
                window.compose.fire("blur");
            };
            await window.type("@a");
            await window.finish(10);
            assert.deepEqual([window.compose.fields.to.value, window.subject.value, window.rows()], ["ann", "abc", ["body"]], text);
            assert.match(window.last_message(), /the focus left the field/, text);
        }
    });

    test("@+ from the keyboard is under the same check", async () => {
        const window = window_with({ subject: "abc" });
        set(window.compose.fields.to, "ann", 0);
        clipboard_text("xx");
        stub.clipboard.on_read = () => window.compose.focus("to");
        await window.type("@+");
        assert.deepEqual([window.compose.fields.to.value, window.subject.value], ["ann", "abc"]);
        assert.match(window.last_message(), /the focus left the field/);
    });

    test("a click in a run stops it, and what the click does to the clipboard read of a put is no edit of the run", async () => {
        const window = window_with({ subject: "abc" });
        // The unnamed register is what a put with its name dropped would take.
        await window.type("yl");
        clipboard_text("ZZ");
        await hold('"+Px');
        window.compose.focus("subject");
        stub.clipboard.on_read = () => window.compose.fire("mousedown", { isTrusted: true });
        await window.type("@a");
        await window.finish(5);
        assert.equal(window.subject.value, "abc");
        assert.equal(window.last_message(), "Macro stopped");
    });

    test("keys typed in a run go to the field it ends in, and are dropped once the focus is elsewhere", async () => {
        clipboard_text("+");
        const with_keys = async (keys: string[], on_second_read?: (window: MacroWindow) => void) => {
            const window = window_with({ subject: "abc" });
            set(window.compose.fields.to, "ann", 0);
            await hold('"+Pgm<Esc>');
            window.compose.focus("subject");
            window.subject.setSelectionRange(0, 0);
            stub.clipboard.on_read = () => {
                stub.clipboard.on_read = on_second_read && (() => on_second_read(window));
                keys.forEach((key) => window.press(key));
            };
            return window;
        };
        const followed = await with_keys(["x"]);
        await followed.type("@a");
        await followed.finish(5);
        assert.deepEqual([followed.subject.value, followed.rows()], ["+abc", ["ody"]]);
        // The put among them reads the clipboard, and the focus moves in that read.
        const left = await with_keys(['"', "+", "P", "x"], ({ compose }) => (compose.focus("to"), compose.fire("blur")));
        await left.type("@a");
        await left.finish(5);
        assert.equal(focused(left), "to");
        assert.equal(left.compose.fields.to.value, "ann");
        // A run among them takes the rest along.
        const back = macro_window("gs<Esc>", { id: 9 });
        await back.type('"by$');
        const second = await with_keys(["@", "b", "x"]);
        await second.type("@a");
        await second.finish(10);
        assert.deepEqual([focused(second), second.subject.value.length, second.rows()], ["subject", 3, ["body"]]);
    });
});
