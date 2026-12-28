import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { COMPILED_KEYMAP_VERSION } from "../vendor/desertfox/prefix_tree.ts";
import { check_args } from "../vendor/desertfox/registry/check_args.ts";
import { create_registry, DefineError, type CommandInput } from "../vendor/desertfox/registry/define.ts";
import { create_matcher } from "../vendor/desertfox/keys/matcher.ts";
import { STYLE } from "../vendor/desertfox/whichkey_style.ts";
import { choose_columns, fit_title } from "../vendor/desertfox/whichkey_layout.ts";
import { CMDLINE_STYLE } from "../vendor/desertfox/cmdline_style.ts";
import { compile_keymap } from "../vendor/desertfox/keys/compiler.ts";
import { clock_angles } from "../vendor/desertfox/newtab/clock.ts";
import { digital_parts } from "../vendor/desertfox/newtab/digital_clock.ts";
import { draw_tile } from "../vendor/desertfox/newtab/tile.ts";
import { create_insert_press } from "../vendor/desertfox/vim_session/vim_insert_replay.ts";
import { create_replay_undo } from "../vendor/desertfox/vim_session/vim_replay_undo.ts";
import type { TextBox } from "../vendor/desertfox/vim_session/direct_adapter.ts";
import { adapt } from "../src/chrome/field_boxes.ts";
import { fake_body } from "./support/fake_body.ts";
import { fake_input } from "./support/compose_window.ts";
// Nothing else imports the vim code yet, so these put it under tsc.
import { create_session } from "../vendor/desertfox/vim_session/session.ts";
import "../vendor/desertfox/vim_session/payload.ts";
import "../vendor/desertfox/vim_session/vim_macro.ts";
import "../vendor/desertfox/vim_session/vim_insert_record.ts";
import "../vendor/desertfox/vim_rich/box.ts";
import "../vendor/desertfox/vim_rich/edit_order.ts";
import "../vendor/desertfox/vim_rich/text.ts";
import "../vendor/desertfox/vim_edit/index.ts";
import "../vendor/desertfox/vim_edit/block.ts";
import "../vendor/desertfox/vim_edit/block_draw.ts";
import "../vendor/desertfox/text_object.ts";

const vendor_dir = join(import.meta.dirname, "..", "vendor", "desertfox");
const vendor_notes = readFileSync(join(vendor_dir, "VENDOR.md"), "utf8");

const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

function vendored_files(dir = vendor_dir): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return vendored_files(path);
        return /\.(ts|css|ttf|woff2|txt)$/.test(entry.name) ? [path.slice(vendor_dir.length + 1)] : [];
    });
}

type HashRow = { file: string; role: string; pinned: string; local: string };

const hash_rows: HashRow[] = [...vendor_notes.matchAll(/^\| `([^`]+)` \| (copy|edited|stub) \| `([^`]+)` \| `([^`]+)` \|$/gm)].map(([, file, role, pinned, local]) => ({
    file: file as string,
    role: role as string,
    pinned: pinned as string,
    local: local as string,
}));

test("VENDOR.md lists every vendored file and no other", () => {
    assert.deepEqual(hash_rows.map((row) => row.file).sort(), vendored_files().sort());
});

test("every vendored file hashes to the local sha256 in VENDOR.md", () => {
    for (const row of hash_rows) assert.equal(sha256(join(vendor_dir, row.file)), row.local, `${row.file} changed without a new row in VENDOR.md`);
});

test("a file that differs from the pin is a listed edit or a stand-in", () => {
    for (const row of hash_rows) {
        if (row.role === "copy") assert.equal(row.local, row.pinned, `${row.file} is marked copy but differs from the pin`);
        if (row.role === "edited") assert.ok(vendor_notes.includes(`### \`${row.file}\``), `${row.file} differs from the pin and has no entry under Local edits`);
        if (row.role === "stub") assert.match(readFileSync(join(vendor_dir, row.file), "utf8"), /^\/\/ STUB:/, `${row.file} is a stand-in without a STUB header`);
    }
});

// The imports below also put the whole vendored tree under `tsc`.
const chrome_command: CommandInput = { runs_in: "chrome", label: "Down", intent: "Move the selection down." };

test("the registry accepts the three non-background sides and rejects the old content side", () => {
    for (const runs_in of ["chrome", "message", "compose"] as const) {
        assert.equal(create_registry().define("motion.down", { ...chrome_command, runs_in }).runs_in, runs_in);
    }
    assert.throws(() => create_registry().define("motion.down", { ...chrome_command, runs_in: "content" as "chrome" }), DefineError);
    assert.throws(() => create_registry().define("motion.down", { ...chrome_command, run: () => {} } as unknown as CommandInput), DefineError);
});

test("the registry accepts the tags value list", () => {
    const command: CommandInput = { ...chrome_command, params: [{ name: "tag", type: "string", values: { from: "tags" } }] };
    assert.equal(create_registry().define("tag.apply", command).id, "tag.apply");
});

test("compiled keys walk through the matcher", () => {
    const registry = create_registry();
    registry.define("motion.down", { ...chrome_command, count: "repeat" });
    const resolve = (id: string) => {
        const command = registry.get(id);
        return command && { runs_in: command.runs_in, label: command.label, count: command.count ?? ("ignore" as const) };
    };
    const { compiled, warnings } = compile_keymap({ normal: { j: { id: "motion.down" } } }, {}, resolve);
    assert.deepEqual(warnings, []);
    assert.equal(compiled.format_version, COMPILED_KEYMAP_VERSION);
    const matcher = create_matcher(compiled);
    const result = matcher.feed("normal", "j");
    assert.equal(result.kind_, "match");
    assert.equal(matcher.feed("normal", "x").kind_, "no_match");
});

test("the setting-value rule never fires", () => {
    const command = { id: "x.y", params: [{ name: "name", type: "string" as const }, { name: "value", type: "string" as const, value_of: "name" }] };
    assert.equal(check_args(command, { name: "anything", value: "1" }).ok, true);
});

test("the style modules are pure text and layout", () => {
    assert.match(STYLE, /\.desertfox-whichkey/);
    assert.match(CMDLINE_STYLE, /\.desertfox-cmdline/);
    assert.equal(choose_columns(8, 800), 1);
    assert.equal(choose_columns(45, 800), 3);
    assert.equal(fit_title(["+Go"], () => false).text, "+Go");
});

// The card needs a DOM, so only its import is checked here: it puts `tile.ts` and its edited import under `tsc`.
test("the start page widgets read the time and the card resolves its row type", () => {
    const afternoon = new Date(2026, 0, 1, 13, 5, 0);
    assert.deepEqual(digital_parts(afternoon, 24), { digits: "13:05", meridiem: "" });
    assert.deepEqual(digital_parts(afternoon, 12), { digits: "01:05", meridiem: "PM" });
    assert.equal(clock_angles(afternoon).minute, 30);
    assert.equal(typeof draw_tile, "function");
});

test("a macro's insert Enter with Ctrl that the host refuses edits nothing and dispatches no key event", () => {
    for (const token of ["<C-Enter>", "<CS-Enter>"]) {
        const input = fake_input("msgSubject", "draft");
        const dispatched: unknown[] = [];
        const box = Object.assign(input, { dispatchEvent: (event: unknown) => dispatched.push(event) }) as unknown as TextBox;
        const edits: string[] = [];
        const press = create_insert_press({ exec_: (command) => edits.push(command), enter_: (_shift, ctrl) => !ctrl, is_editor_: () => false });
        assert.equal(press({ box, inputs: 0 }, token), false, token);
        assert.deepEqual([edits, input.ran, input.value, dispatched], [[], [], "draft", []], token);
    }
});

test("only the body box is rich to the undo of a macro, though the header inputs have writable_ too", () => {
    const body = fake_body("<div>abc</div>");
    const window = { document: { activeElement: null, execCommand: () => false } };
    const of = (field: unknown) => adapt(window, field as Element)!.box as TextBox & { rich_?: boolean };
    const input = of(fake_input("msgSubject"));
    assert.deepEqual([!!input.writable_, input.rich_], [true, undefined]);
    assert.equal(of(body.editor).rich_, true);
});

// The page below refuses every edit and takes no undo step, as where typing into a header cleared its history.
test("an undo with no way back types the wanted text into a box, unless the box is rich", async () => {
    for (const rich_ of [undefined, true]) {
        const field = {} as Element;
        const box = { value: "before", selectionStart: 0, selectionEnd: 0, readOnly: false, maxLength: -1, localName: "input", writable_: (text: string) => text, rich_, setSelectionRange: () => {} };
        const typed: string[] = [];
        const session = create_session<Element>({
            focused_: () => field,
            as_box_: () => box as unknown as TextBox,
            is_secret_: () => false,
            show_toast_: () => {},
            set_mode_: () => {},
            set_part_: () => {},
            block: () => undefined,
            load_block_: () => undefined,
            indent: () => ({ width: 2, expand: true }),
            exec: (command) => (/do$/.test(command) || typed.push(command), false),
            hold_keys_: () => {},
            drop_held_: () => {},
            read_register_: () => Promise.resolve(undefined),
            write_registers_: () => {},
        });
        const undo = create_replay_undo<Element>({ focused_: () => field, as_box_: () => box as unknown as TextBox, is_secret_: () => false, session_: () => session });
        undo.begin_();
        undo.before_edit_();
        box.value = "before and after";
        undo.count_("insertText");
        undo.end_();
        await session.run(["u"], undefined, undefined);
        assert.equal(typed.length > 0, !rich_, `rich_ ${rich_}`);
    }
});
