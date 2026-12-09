import assert from "node:assert/strict";
import { test } from "node:test";
import { CMDLINE_STYLE } from "../vendor/desertfox/cmdline_style.ts";
import { LIST_ROWS, line_key_action, accepts_single_row, create_height_reporter, list_shown_after_answer, row_for_click, apply_pick, arrow_target, create_key_queue, cycle_index, enter_text, move_highlight, name_parts, name_width, NAME_SHARE, note_text, prompt_look, read_history, rows_fit_after_wait, settle_latest, shown_highlight, wheel_rows, window_top } from "../src/overlay/line_edit.ts";

test("a pick replaces its span and puts the caret after the insert", () => {
    assert.deepEqual(apply_pick("ta", { start: 0, end: 2, insert: "tag " }), { text: "tag ", caret: 4 });
    assert.deepEqual(apply_pick("filter --u now", { start: 7, end: 10, insert: "--unread " }), { text: "filter --unread now", caret: 16 });
});

test("a pick that ends in a space keeps one space before the text after the span", () => {
    assert.deepEqual(apply_pick("sort --ascending", { start: 0, end: 4, insert: "sort " }), { text: "sort --ascending", caret: 5 });
    assert.deepEqual(apply_pick("ta now", { start: 0, end: 2, insert: "tag" }), { text: "tag now", caret: 3 });
});

test("the highlight starts from the first or the last row and stops at the ends", () => {
    assert.equal(move_highlight(-1, 1, 3), 0);
    assert.equal(move_highlight(-1, -1, 3), 2);
    assert.equal(move_highlight(2, 1, 3), 2);
    assert.equal(move_highlight(0, -1, 3), 0);
    assert.equal(move_highlight(1, 1, 3), 2);
    assert.equal(move_highlight(0, 1, 0), -1);
});

test("a name splits at the matched letters", () => {
    assert.deepEqual(name_parts("msg.tag", [0, 4]), [
        { text: "m", matched: true },
        { text: "sg.", matched: false },
        { text: "t", matched: true },
        { text: "ag", matched: false },
    ]);
    assert.deepEqual(name_parts("tag", []), [{ text: "tag", matched: false }]);
});

test("Up and Down walk the history on a fresh line or with no rows, and the highlight otherwise", () => {
    assert.equal(arrow_target(true, 5), "history");
    assert.equal(arrow_target(true, 0), "history");
    assert.equal(arrow_target(false, 0), "history");
    assert.equal(arrow_target(false, 5), "highlight");
});

test("two C-n presses preview the second row, and C-p goes back", () => {
    const rows = ["--unread ", "--all ", "--starred "];
    const preview = (index: number) => apply_pick("filter ", { start: 7, end: 7, insert: rows[index]! }).text;
    let current = cycle_index(-1, 1, rows.length);
    assert.equal(preview(current), "filter --unread ");
    current = cycle_index(current, 1, rows.length);
    assert.equal(preview(current), "filter --all ");
    current = cycle_index(current, -1, rows.length);
    assert.equal(preview(current), "filter --unread ");
    assert.equal(cycle_index(0, -1, 3), 2);
    assert.equal(cycle_index(2, 1, 3), 0);
    assert.equal(cycle_index(-1, -1, 3), 2);
    assert.equal(cycle_index(-1, 1, 0), -1);
});

test("a history read that rejects or holds odd data gives an empty list", async () => {
    assert.deepEqual(await read_history(() => Promise.reject(new Error("storage closed"))), []);
    assert.deepEqual(await read_history(async () => ({ bad: true })), []);
    assert.deepEqual(await read_history(async () => ["a", 3, "b"]), ["a", "b"]);
});

test("the first row is shown highlighted only when the completion asks for it", () => {
    assert.equal(shown_highlight(-1, 3, true), 0);
    assert.equal(shown_highlight(-1, 3, undefined), -1);
    assert.equal(shown_highlight(-1, 0, true), -1);
    assert.equal(shown_highlight(2, 3, true), 2);
});

const answer_for = (for_text: string, for_caret: number, extra: object = {}) => ({ for_text, for_caret, rows: [{ insert: "/Projects " }, { insert: "/Projects/2026 " }], start: 5, end: for_text.length, highlight_first: true, ...extra });

test("Enter swaps the typed word for the first row, unless a preview already did", () => {
    assert.equal(enter_text("move proj", 9, answer_for("move proj", 9), -1, false), "move /Projects ");
    assert.equal(enter_text("move /Projects ", 15, answer_for("move proj", 9), -1, true), "move /Projects ");
});

test("Enter ignores an answer for older text or another caret", () => {
    // Fast `o inb` Enter: the answer for `o i` must not splice into `open inb`.
    assert.equal(enter_text("open inb", 8, answer_for("open i", 6), -1, false), "open inb");
    // Tab then a fast Enter: the answer for `move proj` must not splice into `move /Projects `.
    assert.equal(enter_text("move /Projects ", 15, answer_for("move proj", 9), -1, false), "move /Projects ");
    assert.equal(enter_text("move arc", 8, answer_for("move pro", 8), -1, false), "move arc");
    assert.equal(enter_text("move proj", 5, answer_for("move proj", 9), -1, false), "move proj");
});

test("Enter takes a row reached with Down even when the completion did not highlight the first", () => {
    const answer = answer_for("move /Archive", 13, { highlight_first: undefined });
    assert.equal(enter_text("move /Archive", 13, answer, -1, false), "move /Archive");
    assert.equal(enter_text("move /Archive", 13, answer, 1, false), "move /Projects/2026 ");
});

test("settle_latest waits for a refresh started while it waited", async () => {
    const order: string[] = [];
    let latest: Promise<void> = new Promise((resolve) => setTimeout(() => { order.push("first"); resolve(); }, 5));
    const first = latest;
    first.then(() => { latest = new Promise((resolve) => setTimeout(() => { order.push("second"); resolve(); }, 5)); }).catch(() => undefined);
    await settle_latest(() => latest);
    assert.deepEqual(order, ["first", "second"]);
    const failed = Promise.reject(new Error("failed"));
    await settle_latest(() => failed);
});

test("a single row is accepted only while no row is selected", () => {
    assert.equal(accepts_single_row(1, -1), true);
    assert.equal(accepts_single_row(1, 0), false);
    assert.equal(accepts_single_row(2, -1), false);
    assert.equal(accepts_single_row(0, -1), false);
});

test("queued keys run in the order they arrive, and done waits for all of them", async () => {
    const order: string[] = [];
    const queue = create_key_queue();
    const slow = queue.add(() => new Promise((resolve) => setTimeout(() => { order.push("tab"); resolve(); }, 5)));
    const failing = queue.add(async () => { order.push("failing tab"); throw new Error("failed"); });
    void queue.add(async () => { order.push("down"); });
    await queue.done();
    order.push("enter");
    await slow;
    await assert.rejects(failing);
    assert.deepEqual(order, ["tab", "failing tab", "down", "enter"]);
});

test("a row key is dropped when the rows still do not fit the line after the wait", async () => {
    let fits = false;
    let waited = 0;
    assert.equal(await rows_fit_after_wait(() => fits, async () => { waited++; }), false);
    assert.equal(await rows_fit_after_wait(() => fits, async () => { waited++; fits = true; }), true);
    assert.equal(await rows_fit_after_wait(() => fits, async () => { waited++; }), true);
    assert.equal(waited, 2);
});

test("the list window moves the least that keeps the selected row inside it", () => {
    assert.equal(window_top(0, 3, 50), 0);
    assert.equal(window_top(0, LIST_ROWS, 50), 1);
    assert.equal(window_top(5, 2, 50), 2);
    assert.equal(window_top(7, -1, 50), 7);
    assert.equal(window_top(30, -1, 12), 2, "a shorter list pulls the window back");
    assert.equal(window_top(4, 0, 3), 0);
});

test("the name column asks for the widest visible name, with no cap", () => {
    assert.equal(name_width([]), 0);
    assert.equal(name_width(["tag", "move"]), 4);
    assert.equal(name_width(["x".repeat(40)]), 40);
});

// The CSS (vendored cmdline_style.ts) does the sizing, so this models its rule: the name basis is its `ch` need, cut to the share of the row and never under min(need, 9ch).
const CH_PX = 8;
function name_px(row_px: number, need_chars: number): number {
    const need = need_chars * CH_PX;
    const share_px = (row_px * Number.parseInt(NAME_SHARE, 10)) / 100;
    return Math.max(Math.min(need, 9 * CH_PX), Math.min(need, share_px));
}

test("a 60 character tab title shows whole at 1366, 1920 and 2560 px", () => {
    for (const row_px of [1366, 1920, 2560]) {
        assert.equal(name_px(row_px, 60), 60 * CH_PX, `${row_px} px`);
        assert.ok(row_px - name_px(row_px, 60) >= row_px * 0.25, "the description keeps its quarter");
    }
});

test("a very long name stops at its share of the row", () => {
    for (const row_px of [1366, 1920, 2560]) assert.equal(name_px(row_px, 400), row_px * 0.6);
    assert.equal(name_px(100, 40), 9 * CH_PX, "a narrow row keeps the 9 character minimum");
    assert.equal(name_px(100, 4), 4 * CH_PX, "a short name keeps its own width");
});

test("the vendored style gives the name its share and the description its floor", () => {
    assert.match(CMDLINE_STYLE, /\.desertfox-cmdline-name \{[^}]*flex: 0 1 var\(--desertfox-name-width\)[^}]*min-width: min\(var\(--desertfox-name-width\), 9ch\)[^}]*max-width: var\(--desertfox-name-share, 60%\)/);
    assert.match(CMDLINE_STYLE, /\.desertfox-cmdline-description \{[^}]*min-width: 25%/);
});

test("the prompt is a caret, a colon or the custom text", () => {
    assert.deepEqual(prompt_look("caret"), { text: "> ", colon: false });
    assert.deepEqual(prompt_look("colon"), { text: ":", colon: true });
    assert.deepEqual(prompt_look("$ "), { text: "$ ", colon: false });
});

test("the note shows a message, else the selected row's usage, else the typed command's, else no match", () => {
    assert.equal(note_text("bad", "u", "t", 2, "x"), "bad");
    assert.equal(note_text(undefined, "u", "t", 2, "x"), "u");
    assert.equal(note_text(undefined, undefined, "t", 2, "x"), "t");
    assert.equal(note_text(undefined, undefined, undefined, 0, "zzz"), "no match");
    assert.equal(note_text(undefined, undefined, undefined, 0, " "), "");
    assert.equal(note_text(undefined, undefined, undefined, 3, "z"), "");
});

test("a wheel notch moves 3 rows and small pixel deltas add up to a row", () => {
    const state = { remainder_px: 0 };
    assert.equal(wheel_rows(state, 1, 1, 20), 3);
    assert.equal(wheel_rows(state, -3, 1, 20), -3);
    assert.equal(wheel_rows(state, 12, 0, 20), 0);
    assert.equal(wheel_rows(state, 12, 0, 20), 1);
    assert.equal(state.remainder_px, 4);
});

test("Enter with the list hidden runs the typed text, not a row of the hidden list", () => {
    const answer = { for_text: "move inb", for_caret: 8, rows: [{ insert: "/Inbox " }], start: 5, end: 8, highlight_first: true };
    assert.equal(enter_text("move inb", 8, answer, -1, false), "move /Inbox ");
    assert.equal(enter_text("move inb", 8, answer, -1, false, false), "move inb");
});

test("an answer that was on its way when Escape hid the list does not show it again", () => {
    assert.equal(list_shown_after_answer(0, 0, false), true, "no Escape since the request");
    assert.equal(list_shown_after_answer(0, 1, false), false, "an Escape since the request");
    assert.equal(list_shown_after_answer(0, 1, true), true);
});

test("a click picks the row it showed, and is dropped when the rows changed", () => {
    const drawn = { rows: [1] };
    assert.equal(row_for_click(drawn, drawn, 0, 1), 0);
    assert.equal(row_for_click(drawn, { rows: [2] }, 0, 1), -1);
    assert.equal(row_for_click(drawn, drawn, 3, 1), -1);
});

test("Ctrl+U clears the line and Ctrl+H runs help, and a search line, other modifiers and other keys leave them", () => {
    const key = (name: string, mods: { ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean } = { ctrlKey: true }) => ({ key: name, ctrlKey: false, altKey: false, metaKey: false, ...mods });
    assert.equal(line_key_action(key("u"), false), "clear");
    assert.equal(line_key_action(key("u"), true), "clear", "a search line clears too");
    assert.equal(line_key_action(key("h"), false), "help");
    assert.equal(line_key_action(key("h"), true), undefined, "a search line has no command to ask about");
    assert.equal(line_key_action(key("u", {}), false), undefined, "a plain u is text");
    assert.equal(line_key_action(key("h", { ctrlKey: true, altKey: true }), false), undefined);
    assert.equal(line_key_action(key("u", { ctrlKey: true, metaKey: true }), false), undefined);
    assert.equal(line_key_action(key("k"), false), undefined);
});

test("the height reporter sends one message at a time, in order, and ends on the last height", async () => {
    const sent: number[] = [];
    const releases: (() => void)[] = [];
    const reporter = create_height_reporter((height) => new Promise<void>((resolve) => (sent.push(height), releases.push(resolve))));
    reporter.report(100);
    reporter.report(180);
    reporter.report(260);
    reporter.report(300);
    // Rapid heights while the first is on its way wait and collapse to the newest.
    assert.deepEqual(sent, [100]);
    releases[0]!();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [100, 300]);
    releases[1]!();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [100, 300]);
});

test("the height reporter sends a height again after its send failed, and stops instead of retrying in a loop", async () => {
    const sent: number[] = [];
    let refuse = true;
    const reporter = create_height_reporter(async (height) => {
        sent.push(height);
        if (refuse) throw new Error("background not ready");
    });
    reporter.report(300);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [300], "one try, no loop");
    refuse = false;
    reporter.report(300);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [300, 300], "the same height goes again");
    reporter.report(300);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [300, 300], "and is then known");
});

test("the height reporter sends nothing for an unchanged height, survives a refused send and sends again after it", async () => {
    const sent: number[] = [];
    let refuse = true;
    const reporter = create_height_reporter(async (height) => {
        sent.push(height);
        if (refuse) throw new Error("page closing");
    });
    reporter.report(120);
    await new Promise((resolve) => setImmediate(resolve));
    reporter.report(120);
    await new Promise((resolve) => setImmediate(resolve));
    refuse = false;
    reporter.report(140);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [120, 120, 140]);
});

test("a height queued while a send fails is still sent, and only the failed height is forgotten", async () => {
    const sent: number[] = [];
    let fail_first: () => void = () => {};
    const reporter = create_height_reporter((height) => {
        sent.push(height);
        return sent.length === 1 ? new Promise<void>((_, reject) => (fail_first = () => reject(new Error("gone")))) : Promise.resolve();
    });
    reporter.report(100);
    reporter.report(300);
    fail_first();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [100, 300]);
});

test("a forced report sends the same height again", async () => {
    const sent: number[] = [];
    const reporter = create_height_reporter(async (height) => void sent.push(height));
    reporter.report(200);
    await new Promise((resolve) => setImmediate(resolve));
    reporter.report(200);
    reporter.report(200, true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [200, 200]);
});
