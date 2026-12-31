import assert from "node:assert/strict";
import { test } from "node:test";
import { GROUPS, check_bindings, field_rows, group_of, default_menu_rows, default_rows, edits_from_user_keymap, menu_edits_from_user_keymap, parse_setting_text, setting_to_text, is_changed } from "../src/help/settings_model.ts";
import { DEFAULT_KEYMAP } from "../src/background/commands/index.ts";
import { SETTING_DEFAULTS, SETTING_NAMES } from "../src/background/config/settings.ts";
import { SETTING_HELP } from "../src/background/config/setting_help.ts";
import { SETTING_DOCS } from "../src/background/config/setting_docs.ts";
import type { SettingName } from "../src/background/config/settings.ts";

test("form text parses by kind", () => {
    assert.deepEqual(parse_setting_text("toast_ms", " 2500 "), { value: 2500 });
    assert.deepEqual(parse_setting_text("vim_wrapped_rows", "false"), { value: false });
    assert.deepEqual(parse_setting_text("which_key_skip", "a, b"), { value: ["a", "b"] });
    assert.deepEqual(parse_setting_text("which_key_skip", ""), { value: [] });
    assert.deepEqual(parse_setting_text("mode_indicator", "off"), { value: "off" });
    assert.deepEqual(parse_setting_text("mode_indicator_style", "badge"), { value: "badge" });
});

// A choice of the DesertFox table can be true and false or a number, and the text must come back as that value, not as its text.
test("a choice reads back as the value it names, of any type", () => {
    assert.deepEqual(parse_setting_text("newtab_clock", "true"), { value: true });
    assert.deepEqual(parse_setting_text("newtab_clock", "digital"), { value: "digital" });
    assert.deepEqual(parse_setting_text("newtab_clock_format", " 24 "), { value: 24 });
    assert.ok("error" in parse_setting_text("newtab_clock_format", "13"));
    assert.ok("error" in parse_setting_text("newtab_clock", "yes"));
    for (const value of [true, false, "analog", "digital"]) assert.deepEqual(parse_setting_text("newtab_clock", setting_to_text("newtab_clock", value)), { value });
});

test("bad form text is an error", () => {
    for (const [name, text] of [["toast_ms", "soon"], ["toast_ms", ""], ["toast_ms", "-1"], ["vim_wrapped_rows", "maybe"], ["mode_indicator", "sometimes"], ["mode_indicator_style", "pill"]] as [SettingName, string][]) {
        assert.ok("error" in parse_setting_text(name, text), `${name} ${text}`);
    }
});

test("the default rows list every default key with its command", () => {
    const rows = default_rows();
    assert.equal(rows.length, Object.keys(DEFAULT_KEYMAP.normal ?? {}).length);
    assert.deepEqual(rows.find((row) => row.keys === "j"), { keys: "j", command: "motion.down", args: "" });
});

test("edits round-trip through the user keymap", () => {
    const edits = { removed: ["x"], rows: [{ keys: "Z", command: "msg.reply", args: '{"to":"sender"}' }] };
    const checked = check_bindings(edits);
    assert.equal(checked.row_errors.size, 0);
    assert.deepEqual(edits_from_user_keymap(checked.user_keymap), edits);
});

test("a row with missing keys or bad args has its own message and stays out of the keymap", () => {
    for (const row of [{ keys: "", command: "msg.reply", args: "" }, { keys: "Z", command: "msg.reply", args: "{" }, { keys: "Z", command: "msg.reply", args: "[1]" }]) {
        const checked = check_bindings({ removed: [], rows: [row] });
        assert.ok(checked.row_errors.get(row), JSON.stringify(row));
        assert.deepEqual(checked.user_keymap.normal, {});
    }
});

test("a binding the compiler skips is invalid, shows its message and is not saved", () => {
    const row = { keys: "Z", command: "no.such", args: "" };
    const checked = check_bindings({ removed: [], rows: [row] });
    assert.ok(checked.row_errors.has(row));
    assert.deepEqual(checked.user_keymap.normal, {});
});

test("an invalid binding row does not block a valid one", () => {
    const good = { keys: "Z", command: "msg.reply", args: "" };
    const skipped = { keys: "Q", command: "no.such", args: "" };
    const half_typed = { keys: "W", command: "", args: "" };
    const checked = check_bindings({ removed: ["x"], rows: [skipped, good, half_typed] });
    assert.deepEqual([...checked.row_errors.keys()], [half_typed, skipped]);
    assert.deepEqual(checked.user_keymap.normal, { x: null, Z: { id: "msg.reply" } });
});

test("a blank row the person just added is not saved and has no message", () => {
    const blank = { keys: "", command: "", args: "" };
    const checked = check_bindings({ removed: [], rows: [blank] });
    assert.equal(checked.row_errors.size, 0);
    assert.deepEqual(checked.user_keymap.normal, {});
});

test("a user key that makes a default key skip is saved, and the message stays", () => {
    const row = { keys: "g", command: "msg.archive", args: "" };
    const checked = check_bindings({ removed: [], rows: [row] });
    assert.equal(checked.row_errors.size, 0);
    assert.deepEqual(checked.user_keymap.normal, { g: { id: "msg.archive" } });
    assert.ok(checked.messages.some((message) => message.includes("skipped")));
});

test("a custom prompt keeps its leading and trailing spaces, and a list setting is still trimmed", () => {
    assert.deepEqual(parse_setting_text("cmdline_prompt", " $ "), { value: " $ " });
    assert.deepEqual(parse_setting_text("cmdline_prompt", ""), { error: "expected 1 to 8 characters" });
    assert.deepEqual(parse_setting_text("which_key_skip", " gu , x "), { value: ["gu", "x"] });
    assert.deepEqual(parse_setting_text("statusbar_widgets", " position , folder "), { value: ["position", "folder"] });
    assert.deepEqual(parse_setting_text("statusbar_widgets", ""), { value: [] });
    assert.deepEqual(parse_setting_text("statusbar_widgets", "folder, url"), { error: "expected a list of folder, position" });
    assert.equal(setting_to_text("statusbar_widgets", ["folder", "position"]), "folder, position");
});

const no_edits = { removed: [], rows: [] };

test("the default menu rows list j, k, h and l apart from the thread list rows", () => {
    assert.deepEqual(default_menu_rows().map((row) => [row.keys, row.command]), [["j", "menu.down"], ["k", "menu.up"], ["h", "menu.left"], ["l", "menu.right"]]);
    assert.equal(default_rows().some((row) => row.command.startsWith("menu.")), false);
});

test("menu edits round-trip through the menu section and leave the list keys alone", () => {
    const menu_edits = { removed: ["j"], rows: [{ keys: "n", command: "menu.down", args: "" }] };
    const checked = check_bindings(no_edits, {}, menu_edits);
    assert.equal(checked.row_errors.size, 0);
    assert.deepEqual(menu_edits_from_user_keymap(checked.user_keymap), menu_edits);
    assert.deepEqual(checked.user_keymap.normal, {});
});

test("menu.left and menu.right rows are rebindable and save into the menu section", () => {
    const menu_edits = { removed: ["h", "l"], rows: [{ keys: "a", command: "menu.left", args: "" }, { keys: "d", command: "menu.right", args: "" }] };
    const checked = check_bindings(no_edits, {}, menu_edits);
    assert.equal(checked.row_errors.size, 0);
    assert.deepEqual(checked.user_keymap.menu, { h: null, l: null, a: { id: "menu.left" }, d: { id: "menu.right" } });
    assert.deepEqual(menu_edits_from_user_keymap(checked.user_keymap), menu_edits);
});

test("a menu key that is not one typed character, or not a menu command, is an error, and a menu command in the key bindings is too", () => {
    for (const row of [{ keys: "gn", command: "menu.down", args: "" }, { keys: "<C-n>", command: "menu.down", args: "" }, { keys: "\u{1F600}", command: "menu.down", args: "" }, { keys: "n", command: "msg.archive", args: "" }, { keys: "", command: "menu.up", args: "" }]) {
        const checked = check_bindings(no_edits, {}, { removed: [], rows: [row] });
        assert.ok(checked.row_errors.has(row), JSON.stringify(row));
        assert.equal(checked.user_keymap.menu, undefined);
    }
    const in_list = { keys: "n", command: "menu.down", args: "" };
    assert.ok(check_bindings({ removed: [], rows: [in_list] }).row_errors.has(in_list));
});

test("toast times are whole numbers from 500 to 30000, which_key_skip holds key sequences and hint_letters holds distinct letters", () => {
    for (const [name, text] of [["toast_ms", "1"], ["toast_ms", "1e9"], ["toast_error_ms", "499"], ["toast_ms", "600.5"], ["which_key_skip", "g,,u"], ["hint_letters", "a"], ["hint_letters", "aab"], ["hint_letters", "aA"], ["hint_letters", "ab/"]] as [SettingName, string][]) {
        assert.ok("error" in parse_setting_text(name, text), `${name} ${text}`);
    }
    for (const [name, text, value] of [["toast_ms", "500", 500], ["toast_error_ms", "30000", 30000], ["which_key_skip", "gu, <C-w>", ["gu", "<C-w>"]], ["hint_letters", "jfkdls", "jfkdls"]] as [SettingName, string, unknown][]) {
        assert.deepEqual(parse_setting_text(name, text), { value }, `${name} ${text}`);
    }
});

test("field_rows gives every setting in form order with its label, summary and long text", () => {
    const rows = field_rows();
    assert.deepEqual(rows.map((row) => row.name), [...SETTING_NAMES]);
    for (const row of rows) {
        assert.equal(row.label, SETTING_HELP[row.name].label);
        assert.equal(row.summary, SETTING_HELP[row.name].summary);
        assert.equal(row.long_text, SETTING_DOCS[row.name]);
        assert.ok(row.label !== "" && row.summary !== "" && row.long_text !== "", row.name);
    }
});

// A new setting fails here until a group prefix names it: there is no catch-all group.
test("every setting has a group, and each group holds at least one setting", () => {
    assert.deepEqual(SETTING_NAMES.filter((name) => group_of(name) === undefined), []);
    for (const group of GROUPS) assert.ok(SETTING_NAMES.some((name) => group_of(name) === group), `${group.title} holds no setting`);
    assert.equal(new Set(GROUPS.map((group) => group.title)).size, GROUPS.length);
    assert.ok(GROUPS.every((group) => group.intro.endsWith(".")));
});

test("a setting is changed when its form text is not its default's", () => {
    for (const name of SETTING_NAMES) assert.equal(is_changed(name, setting_to_text(name, SETTING_DEFAULTS[name])), false, name);
    assert.equal(is_changed("toast_ms", "600"), true);
});
