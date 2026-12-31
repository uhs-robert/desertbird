import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { SETTING_DOCS } from "../src/background/config/setting_docs.ts";
import { SETTING_HELP } from "../src/background/config/setting_help.ts";
import { SETTING_EXPECTATIONS } from "../src/background/config/settings.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const PARENT_MAX_BYTES = Number(/PARENT_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const KEYS_MAX_BYTES = Number(/KEYS_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const APP_MAX_BYTES = Number(/APP_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const HINTS_MAX_BYTES = Number(/HINTS_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const FOLDERPANE_MAX_BYTES = Number(/FOLDERPANE_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const PAGES_MAX_BYTES = Number(/PAGES_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const PAGE_KEYS_MAX_BYTES = Number(/PAGE_KEYS_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const ZOOM_MAX_BYTES = Number(/ZOOM_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const STARTPAGE_MAX_BYTES = Number(/STARTPAGE_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const COMPOSEWIN_MAX_BYTES = Number(/COMPOSEWIN_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const DRAFTWIN_MAX_BYTES = Number(/DRAFTWIN_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const SENDWIN_MAX_BYTES = Number(/SENDWIN_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const FILTER_MAX_BYTES = Number(/FILTER_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const MENUKEYS_MAX_BYTES = Number(/MENUKEYS_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const CONTEXT_MAX_BYTES = Number(/CONTEXT_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);
const COMPOSE_MAX_BYTES = Number(/COMPOSE_MAX_BYTES = (\d+);/.exec(readFileSync(join(root, "tools/build.mjs"), "utf8"))?.[1]);

// The matcher side of the vendored tree and the chrome runtime. Nothing else may reach the privileged bundle.
const PARENT_ALLOWED_INPUTS = [
    /^vendor\/desertfox\/keys\/matcher\.ts$/,
    /^vendor\/desertfox\/keys\/token\.ts$/,
    /^vendor\/desertfox\/prefix_tree\.ts$/,
    /^vendor\/desertfox\/register_names\.ts$/,
    /^src\/chrome\/[a-z_]+\.ts$/,
    // The tree reader both sides share, and the handoff names. Neither reaches the registry.
    /^src\/shared\/(keymap_tree|protocol)\.ts$/,
    // The finder, which the own page script and the pages bundle share. It reads no global and imports nothing.
    /^src\/shared\/find\.ts$/,
    // The hint labels and the on-screen check, which the own page script and the hints bundle share, and the rule of the hold after a hint typo, which the hints and pages bundles share.
    /^src\/shared\/hint_(labels|view|hold)\.ts$/,
    // The face of the Reticle look, which the label drawers (the mode label, the compose label and the hint labels) register in their document.
    /^src\/shared\/label_font\.ts$/,
];

// The own page script bundle may take the same matcher side and the shared files, plus its own folder and the typing check of the chrome runtime. It never takes the registry or the background.
// `swallow.ts` is the one helper the own page script takes from the dropped-error lint rule.
const CONTENT_ALLOWED_INPUTS = [...PARENT_ALLOWED_INPUTS, /^src\/content\/[a-z_]+\.ts$/, /^src\/shared\/swallow\.ts$/];

const BANNED_IN_PARENT: [string, RegExp][] = [
    ["eval", /\beval\b/],
    ["new Function", /new\s+Function\b/],
    ["Function called without new", /(?<![\w.])Function\s*\(/],
    ["evalInSandbox", /evalInSandbox/],
    ["Cu.import", /\bCu\.import\(/],
    ["Components.utils", /Components\.utils/],
    ["loadSubScript", /loadSubScript/],
    ["compileScript", /compileScript/],
    // Chrome code holds no HTML string. `field_body.ts` hands the markup of Gecko's copy encoder to the editor's paste or the clipboard unread, and the field vim test excepts one read (docs/design.md, "Field vim bundle").
    ["innerHTML", /innerHTML/],
    ["ChromeUtils.import", /ChromeUtils\.import\(/],
    // Seven computed urls are allowed: the page actor's parent, the shared key matcher, the shared pane focus module and the compose window's vim module, each under a `resource://` root named from a fixed prefix and the load time, the hint module beside the actor's child, and the block mode and the macros beside the vim module.
    ["importESModule with a computed url", /importESModule\(\s*(?!`resource:\/\/\$\{root\}\/experiment\/(page_actor_parent|key_matcher|pane_focus|fieldvim)\.sys\.mjs`|new URL\("(page_hints_child|fieldvim_block|fieldvim_macro)\.sys\.mjs", import\.meta\.url\)\.href\))[^"'\s]/],
];

let out_dir = "";
const PARENT_NAMES = ["keys", "overlay", "hints", "pages", "folderpane", "app", "zoom", "startpage", "composewin", "filter", "draftwin", "sendwin", "menukeys", "context"];
const sources: Record<string, string> = {};
const inputs: Record<string, string[]> = {};
// Minified bytes of each guarded bundle by path, written by the build. The files in `out_dir` stay readable, and the regex tests below run on them.
let minified_sizes: Record<string, number> = {};
const minified_size = (file: string) => {
    const size = minified_sizes[file];
    assert.ok(size !== undefined, `meta/sizes.json has no size for ${file}`);
    return size;
};

before(() => {
    out_dir = mkdtempSync(join(tmpdir(), "desertbird-build-"));
    execFileSync("node", ["tools/build.mjs", "--out", out_dir], { cwd: root, stdio: "pipe" });
    minified_sizes = JSON.parse(readFileSync(join(out_dir, "meta/sizes.json"), "utf8")) as Record<string, number>;
    for (const name of PARENT_NAMES) {
        sources[name] = readFileSync(join(out_dir, `experiment/${name}.js`), "utf8");
        inputs[name] = Object.keys((JSON.parse(readFileSync(join(out_dir, `meta/parent_${name}.json`), "utf8")) as { inputs: object }).inputs);
    }
});

after(() => rmSync(out_dir, { recursive: true, force: true }));

const build_source = () => readFileSync(join(root, "tools/build.mjs"), "utf8");
const guard_prefixes = () => [...build_source().matchAll(/^const (\w+)_MAX_BYTES = \d+;/gm)].map((match) => match[1]!);
const number_of = (name: string) => Number(new RegExp(`^const ${name} = (\\d+);`, "m").exec(build_source())?.[1]);

test("each size guard has a ceiling and is within it", () => {
    assert.ok(guard_prefixes().length >= 7);
    for (const prefix of guard_prefixes()) {
        const guard = number_of(`${prefix}_MAX_BYTES`);
        const ceiling = number_of(`${prefix}_CEILING_BYTES`);
        assert.ok(ceiling > 0, `${prefix}_MAX_BYTES has no ${prefix}_CEILING_BYTES`);
        assert.ok(guard <= ceiling, `${prefix} guard ${guard} is over its ceiling ${ceiling}`);
    }
});

test("each parent bundle takes only allowlisted inputs", () => {
    for (const name of PARENT_NAMES) {
        assert.ok(inputs[name]!.length > 0);
        for (const input of inputs[name]!) assert.ok(PARENT_ALLOWED_INPUTS.some((allowed) => allowed.test(input)), `${input} is not allowed in the ${name} bundle`);
    }
});

test("no parent bundle takes the registry or the background", () => {
    for (const name of PARENT_NAMES) assert.deepEqual(inputs[name]!.filter((input) => /registry/.test(input) || input.startsWith("src/background/")), [], name);
});

test("no parent bundle uses a banned API", () => {
    for (const name of PARENT_NAMES) for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(sources[name]!), `the ${name} bundle contains ${banned}`);
});

test("each parent bundle defines its API class", () => {
    for (const name of PARENT_NAMES) assert.match(sources[name]!, new RegExp(`^var ${name} = class extends ExtensionAPI`, "m"));
});

test("each parent bundle stays within the size guard", () => {
    assert.ok(PARENT_MAX_BYTES > 0);
    for (const name of PARENT_NAMES) {
        const size = minified_size(`experiment/${name}.js`);
        const max_bytes = { app: APP_MAX_BYTES, keys: KEYS_MAX_BYTES, folderpane: FOLDERPANE_MAX_BYTES, hints: HINTS_MAX_BYTES, pages: PAGES_MAX_BYTES, zoom: ZOOM_MAX_BYTES, startpage: STARTPAGE_MAX_BYTES, composewin: COMPOSEWIN_MAX_BYTES, filter: FILTER_MAX_BYTES, draftwin: DRAFTWIN_MAX_BYTES, sendwin: SENDWIN_MAX_BYTES, menukeys: MENUKEYS_MAX_BYTES, context: CONTEXT_MAX_BYTES }[name] ?? PARENT_MAX_BYTES;
        assert.ok(size <= max_bytes, `${name}.js is ${size} bytes, over ${max_bytes}`);
    }
});

// The verb modules load on the first `app` call. In the key script they would load at startup again, which is the growth this test stops.
test("the key script takes no verb module", () => {
    assert.deepEqual(inputs["keys"]!.filter((input) => /^src\/chrome\/(app_verbs|view_verbs|parent_app)\.ts$/.test(input)), []);
    assert.ok(inputs["app"]!.some((input) => input === "src/chrome/app_verbs.ts") && inputs["app"]!.some((input) => input === "src/chrome/view_verbs.ts"));
});

test("each manifest entry names its own script and schema", () => {
    const manifest = JSON.parse(readFileSync(join(out_dir, "manifest.json"), "utf8")) as { experiment_apis: Record<string, { schema: string; parent: { script: string } }> };
    for (const name of PARENT_NAMES) {
        assert.equal(manifest.experiment_apis[name]!.schema, `experiment/${name}.schema.json`);
        assert.equal(manifest.experiment_apis[name]!.parent.script, `experiment/${name}.js`);
    }
});

test("AGENTS.md records each size guard with its ceiling", () => {
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    for (const prefix of guard_prefixes()) {
        const line = `guard ${number_of(`${prefix}_MAX_BYTES`)}, ceiling ${number_of(`${prefix}_CEILING_BYTES`)} (\`${prefix}_MAX_BYTES\`)`;
        assert.ok(agents.includes(line), `AGENTS.md lacks ${prefix}: ${line}`);
    }
});

test("the own page script bundle takes only the matcher side, the shared files and its own folder", () => {
    const bundle_inputs = Object.keys((JSON.parse(readFileSync(join(out_dir, "meta/page_keys.json"), "utf8")) as { inputs: object }).inputs);
    assert.ok(bundle_inputs.length > 0);
    for (const input of bundle_inputs) assert.ok(CONTENT_ALLOWED_INPUTS.some((allowed) => allowed.test(input)), `${input} is not allowed in the own page script bundle`);
    assert.deepEqual(bundle_inputs.filter((input) => /registry/.test(input) || input.startsWith("src/background/")), []);
});

test("the pages bundle holds no code of the mail tab's key runtime, the hints or the folder pane", () => {
    assert.deepEqual(inputs["pages"]!.filter((input) => /^src\/chrome\/(runtime|motions|hint_[a-z]+|app_verbs|view_verbs|parent_(keys|hints|folderpane|app|overlay))\.ts$/.test(input)), []);
});

test("the own page script stays within its size guard", () => {
    assert.ok(PAGE_KEYS_MAX_BYTES > 0 && PAGE_KEYS_MAX_BYTES < 100000);
    const size = minified_size("content/page_keys.js");
    assert.ok(size <= PAGE_KEYS_MAX_BYTES, `page_keys.js is ${size} bytes, over ${PAGE_KEYS_MAX_BYTES}`);
});

test("the compose script bundle takes only its own files, the shared protocol and the swallow helpers (which names the matcher file for a type, shaken out of the bundle), and stays within its guard", () => {
    const bundle_inputs = Object.keys((JSON.parse(readFileSync(join(out_dir, "meta/compose_keys.json"), "utf8")) as { inputs: object }).inputs);
    assert.ok(bundle_inputs.length > 0);
    for (const input of bundle_inputs) assert.match(input, /^(src\/(content\/compose_[a-z_]+|shared\/(protocol|swallow))|vendor\/desertfox\/prefix_tree)\.ts$/);
    // The shared protocol names the matcher file for a type. A later value import of it would add bytes here.
    const outputs = (JSON.parse(readFileSync(join(out_dir, "meta/compose_keys.json"), "utf8")) as { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> }).outputs;
    const matcher_bytes = Object.values(outputs).flatMap((output) => Object.entries(output.inputs)).filter(([input]) => input === "vendor/desertfox/prefix_tree.ts").map(([, entry]) => entry.bytesInOutput);
    assert.deepEqual(matcher_bytes.filter((bytes) => bytes !== 0), []);
    assert.ok(COMPOSE_MAX_BYTES > 0 && COMPOSE_MAX_BYTES < 10000);
    const size = minified_size("content/compose_keys.js");
    assert.ok(size <= COMPOSE_MAX_BYTES, `compose_keys.js is ${size} bytes, over ${COMPOSE_MAX_BYTES}`);
    const listing = execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n");
    assert.ok(listing.includes("content/compose_keys.js"));
});

test("the manifest injects no script into message documents, since the window handler takes their keys", () => {
    const manifest = JSON.parse(readFileSync(join(out_dir, "manifest.json"), "utf8")) as { message_display_scripts?: unknown };
    assert.equal(manifest.message_display_scripts, undefined);
    const listing = execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n");
    assert.ok(!listing.includes("content/message_display.js"));
});

test("the command line script holds no setting text", () => {
    const script = readFileSync(join(out_dir, "overlay/cmdline.js"), "utf8");
    const texts = [...Object.values(SETTING_HELP).flatMap((help) => [help.label, help.summary]), ...Object.values(SETTING_DOCS), ...Object.values(SETTING_EXPECTATIONS)];
    assert.ok(texts.length > 0);
    for (const text of texts) assert.equal(script.includes(text), false, text);
});

// The background holds the expectation phrases for completion, so only the Settings page text is checked there. A short phrase such as "true or false" can sit in any bundle for another reason.
test("the background script holds no setting text of the Settings page", () => {
    const texts = [...Object.values(SETTING_HELP).flatMap((help) => [help.label, help.summary]), ...Object.values(SETTING_DOCS)];
    for (const file of ["background.js"]) {
        const script = readFileSync(join(out_dir, file), "utf8");
        for (const text of texts) assert.equal(script.includes(text), false, `${file}: ${text}`);
    }
});

// Every installed copy keeps this address for good, so a typo here would strand all of them.
test("the built manifest has the update address", () => {
    const manifest = JSON.parse(readFileSync(join(out_dir, "manifest.json"), "utf8")) as { browser_specific_settings: { gecko: { update_url?: string } } };
    assert.equal(manifest.browser_specific_settings.gecko.update_url, "https://github.com/uhs-robert/desertbird/releases/latest/download/updates.json");
});

test("the xpi holds the manifest and every file it names", () => {
    const listing = execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n");
    for (const file of ["manifest.json", "background.js", "experiment/keys.schema.json", "experiment/keys.js", "experiment/overlay.schema.json", "experiment/overlay.js", "experiment/folderpane.schema.json", "experiment/folderpane.js", "experiment/app.schema.json", "experiment/app.js", "experiment/hints.schema.json", "experiment/hints.js", "experiment/pages.schema.json", "experiment/pages.js", "experiment/zoom.schema.json", "experiment/zoom.js", "experiment/composewin.schema.json", "experiment/composewin.js", "experiment/filter.schema.json", "experiment/filter.js", "experiment/draftwin.schema.json", "experiment/draftwin.js", "experiment/sendwin.schema.json", "experiment/sendwin.js", "experiment/menukeys.schema.json", "experiment/menukeys.js", "experiment/context.schema.json", "experiment/context.js", "experiment/context_actor_child.sys.mjs", "overlay/cmdline.html", "overlay/cmdline.js", "overlay/cmdline.css", "overlay/hud.html", "overlay/hud.js", "overlay/hud.css", "overlay/ui_style/reticle/cmdline.css", "overlay/ui_style/reticle/panels.css", "overlay/ui_style/reticle/fonts/ShareTechMono-Regular.ttf", "overlay/ui_style/reticle/fonts/Jura-Variable.woff2", "overlay/ui_style/reticle/fonts/OFL-ShareTechMono.txt", "overlay/ui_style/reticle/fonts/OFL-Jura.txt", "overlay/ui_style/neovim/cmdline.css", "overlay/ui_style/neovim/panels.css", "overlay/ui_style/terminal/cmdline.css", "overlay/ui_style/terminal/panels.css", "overlay/ui_style/modern/cmdline.css", "overlay/ui_style/modern/panels.css", "overlay/ui_style/modern/fonts/Geist-Variable.woff2", "overlay/ui_style/modern/fonts/OFL-Geist.txt", "help/home.html", "help/home.js", "help/page_base.css", "help/page_layout.css", "popup/popup.html", "popup/popup.js", "popup/popup.css", "grant/grant.html", "grant/grant.js", "grant/grant.css", "icons/desertbird.svg"]) assert.ok(listing.includes(file), file);
    assert.ok(!listing.some((file) => file.startsWith("meta/")));
    for (const style of ["reticle", "neovim", "terminal", "modern"]) assert.ok(listing.includes(`overlay/ui_style/${style}/pages.css`), `${style} ships pages.css`);
});

test("every look ships pages.css with the fonts it loads, and each own page can reach its sheets", () => {
    for (const style of ["reticle", "neovim", "terminal", "modern"]) {
        const style_dir = join(out_dir, "overlay", "ui_style", style);
        const sheet = readFileSync(join(style_dir, "pages.css"), "utf8");
        assert.equal(sheet, readFileSync(join(root, "vendor", "desertfox", "ui_styles", style, "pages.css"), "utf8"), `${style} pages.css is the vendored copy`);
        for (const match of sheet.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) assert.ok(existsSync(join(style_dir, match[1]!)), `${style} pages.css loads ${match[1]}, which ships beside it`);
    }
    for (const page of ["help"]) {
        const html = readFileSync(join(out_dir, page, "home.html"), "utf8");
        const linked = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]!);
        assert.ok(linked.includes("page_base.css") && linked.includes("page_layout.css"), page);
        for (const href of linked) assert.ok(existsSync(join(out_dir, page, href)), `${page} links ${href}`);
        assert.ok(existsSync(join(out_dir, page, "..", "overlay", "ui_style", "reticle", "pages.css")), `${page} reaches ../overlay/ui_style/<look>/pages.css`);
        assert.ok(!/<style|style="/.test(html), `${page} has no inline style, which the extension CSP forbids`);
    }
});

// The child runs in every web page's process. It may hold the token reader and the scroll table and nothing else: no matcher, no focus reader of the chrome, no platform globals.
const ACTOR_ALLOWED_INPUTS: Record<string, RegExp[]> = {
    page_actor_child: [/^src\/chrome\/page_actor_child\.ts$/, /^src\/chrome\/page_actions\.ts$/, /^vendor\/desertfox\/keys\/token\.ts$/],
    page_actor_parent: [/^src\/chrome\/page_actor_parent\.ts$/],
    // The context menu actor holds its one file and nothing of the key runtime.
    context_actor_child: [/^src\/chrome\/context_actor_child\.ts$/],
    // The hint module a child loads on the first pick: the pick, the page controls, the shared labels and on-screen check, and the plain-key rule of the hold after a typo.
    page_hints_child: [/^src\/chrome\/(page_hints_child|hint_pick|hint_targets)\.ts$/, /^src\/shared\/(hint_(labels|view|hold)|label_font)\.ts$/],
};

const bytes_by_input = (name: string) => {
    const outputs = (JSON.parse(readFileSync(join(out_dir, `meta/${name}.json`), "utf8")) as { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> }).outputs;
    return Object.values(outputs).flatMap((output) => Object.entries(output.inputs)).filter(([, entry]) => entry.bytesInOutput > 0).map(([input]) => input);
};

test("the page actor halves are ES modules that export their class, hold only allowlisted code, use no banned API and stay within their guards", () => {
    const listing = execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n");
    for (const [name, class_name, guard] of [["page_actor_child", "DesertBirdPageChild", "ACTOR_CHILD_MAX_BYTES"], ["page_actor_parent", "DesertBirdPageParent", "ACTOR_PARENT_MAX_BYTES"]] as const) {
        const file = `experiment/${name}.sys.mjs`;
        const source = readFileSync(join(out_dir, file), "utf8");
        assert.match(source, new RegExp(`^export \\{[^}]*\\b${class_name}\\b`, "m"), `${file} exports ${class_name}`);
        assert.doesNotMatch(source, /^\(\(\) => \{/m, `${file} is no IIFE`);
        for (const input of bytes_by_input(name)) assert.ok(ACTOR_ALLOWED_INPUTS[name]!.some((allowed) => allowed.test(input)), `${input} is not allowed in ${file}`);
        for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(source), `${file} contains ${banned}`);
        assert.ok(minified_size(file) <= number_of(guard), `${file} is ${minified_size(file)} minified bytes, over ${number_of(guard)}`);
        assert.ok(listing.includes(file), `the xpi holds ${file}`);
    }
});

test("the context menu actor is an ES module with no `matches`, no key code and no parent half, within its guard, and the context bundle loads it by URL", () => {
    const file = "experiment/context_actor_child.sys.mjs";
    const source = readFileSync(join(out_dir, file), "utf8");
    assert.match(source, /^export \{[^}]*\bDesertBirdContextChild\b/m);
    assert.doesNotMatch(source, /^\(\(\) => \{/m);
    assert.doesNotMatch(source, /matches|JSWindowActorParent|importESModule/);
    for (const input of bytes_by_input("context_actor_child")) assert.ok(ACTOR_ALLOWED_INPUTS["context_actor_child"]!.some((allowed) => allowed.test(input)), `${input} is not allowed in ${file}`);
    for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(source), `${file} contains ${banned}`);
    assert.ok(minified_size(file) <= number_of("CONTEXT_ACTOR_MAX_BYTES"), `${file} is ${minified_size(file)} minified bytes, over ${number_of("CONTEXT_ACTOR_MAX_BYTES")}`);
    assert.doesNotMatch(sources["context"]!, /DesertBirdContextChild/);
    assert.deepEqual(inputs["context"]!.filter((input) => /context_actor_child|page_actor/.test(input)), []);
    for (const name of ["keys", "pages", "app"]) assert.deepEqual(inputs[name]!.filter((input) => /context_(menu|actor)|parent_context/.test(input)), [], name);
    assert.doesNotMatch(source, /page_actor/);
});

test("the hint module of the actor's child is an ES module that exports start, holds only allowlisted code, uses no banned API and stays within its guard", () => {
    const file = "experiment/page_hints_child.sys.mjs";
    const source = readFileSync(join(out_dir, file), "utf8");
    assert.match(source, /^export \{[^}]*\bstart\b/m);
    for (const input of bytes_by_input("page_hints_child")) assert.ok(ACTOR_ALLOWED_INPUTS["page_hints_child"]!.some((allowed) => allowed.test(input)), `${input} is not allowed in ${file}`);
    for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(source), `${file} contains ${banned}`);
    assert.ok(minified_size(file) <= number_of("ACTOR_HINTS_MAX_BYTES"), `${file} is ${minified_size(file)} minified bytes, over ${number_of("ACTOR_HINTS_MAX_BYTES")}`);
    assert.ok(execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n").includes(file));
});

// The vim module of the compose window: the vendored engine and session, the box adapters and the host. Nothing of the registry or the background.
const FIELDVIM_ALLOWED_INPUTS = [/^src\/chrome\/(field_vim|field_boxes|field_body|field_clipboard|empty_edit_order)\.ts$/, /^vendor\/desertfox\/vim_rich\/(box|text)\.ts$/, /^src\/shared\/swallow\.ts$/, /^vendor\/desertfox\/(text_motion|text_object|register_names)\.ts$/, /^vendor\/desertfox\/keys\/token\.ts$/, /^vendor\/desertfox\/vim_(edit|session)\/[a-z_]+\.ts$/];

// The one innerHTML read of the rich box, in its `form_` getter, which the undo history only compares. The pattern takes the whole getter, so a read elsewhere, or anything else done there, still fails the ban.
const FORM_GETTER = /get form_\(\) \{\s*return host\.innerHTML;\s*\}/;

test("the innerHTML ban excepts the compare-only form_ getter and no other use", () => {
    const getter = "get form_() {\n      return host.innerHTML;\n    }";
    const [, ban] = BANNED_IN_PARENT.find(([name]) => name === "innerHTML")!;
    assert.doesNotMatch(getter.replace(FORM_GETTER, ""), ban);
    for (const use of ["return host.innerHTML;", "host.innerHTML = markup;", getter.replace("innerHTML;", "innerHTML = markup;"), getter.replace("form_", "markup_"), `${getter}\n${getter}`]) assert.match(use.replace(FORM_GETTER, ""), ban, use);
});

test("the field vim module is an ES module that exports create_field_vim, holds only allowlisted code, uses no banned API, stays within its guard and ceiling, and composewin.js loads it by URL and holds none of it", () => {
    const file = "experiment/fieldvim.sys.mjs";
    const source = readFileSync(join(out_dir, file), "utf8");
    assert.match(source, /^export \{\s*create_field_vim\s*\};/m);
    assert.doesNotMatch(source, /^\(\(\) => \{/m);
    for (const input of bytes_by_input("fieldvim")) assert.ok(FIELDVIM_ALLOWED_INPUTS.some((allowed) => allowed.test(input)), `${input} is not allowed in ${file}`);
    assert.deepEqual(bytes_by_input("fieldvim").filter((input) => /registry|^src\/background\//.test(input)), []);
    assert.match(source, FORM_GETTER);
    // A build constant of the vendored session that nothing defines. Decide its value in tools/build.mjs.
    assert.doesNotMatch(source, /__VIM_/);
    const rest = source.replace(FORM_GETTER, "");
    for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(rest), `${file} contains ${banned}`);
    assert.equal(number_of("FIELDVIM_MAX_BYTES"), 85504);
    assert.equal(number_of("FIELDVIM_CEILING_BYTES"), 86016);
    assert.ok(minified_size(file) <= number_of("FIELDVIM_MAX_BYTES"), `${file} is ${minified_size(file)} minified bytes, over ${number_of("FIELDVIM_MAX_BYTES")}`);
    assert.ok(execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n").includes(file));
    assert.deepEqual(inputs["composewin"]!.filter((input) => /vim_(edit|session|rich)|field_(vim|boxes)|text_(motion|object)/.test(input)), []);
    assert.match(sources["composewin"]!, /importESModule\(`resource:\/\/\$\{root\}\/experiment\/fieldvim\.sys\.mjs`\)/);
    // The key script and the pages script never load it.
    for (const name of ["keys", "pages"]) assert.doesNotMatch(sources[name]!, /fieldvim/, name);
});

// The block operations, their drawing and the helpers of the engine they need. The session, the body box and the engine's keys stay in the vim module.
const FIELDVIM_BLOCK_ALLOWED_INPUTS = [/^src\/chrome\/field_vim_block\.ts$/, /^vendor\/desertfox\/vim_edit\/(block|block_draw|edits|lines|registers)\.ts$/, /^vendor\/desertfox\/(default_settings|register_names|text_motion)\.ts$/];

test("the block mode of the vim module is an ES module of its own, within its guard, which the vim module loads by URL and holds no copy of", () => {
    const file = "experiment/fieldvim_block.sys.mjs";
    const source = readFileSync(join(out_dir, file), "utf8");
    assert.match(source, /^export \{\s*create_field_block\s*\};/m);
    for (const input of bytes_by_input("fieldvim_block")) assert.ok(FIELDVIM_BLOCK_ALLOWED_INPUTS.some((allowed) => allowed.test(input)), `${input} is not allowed in ${file}`);
    for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(source), `${file} contains ${banned}`);
    assert.ok(minified_size(file) <= number_of("FIELDVIM_BLOCK_MAX_BYTES"), `${file} is ${minified_size(file)} minified bytes, over ${number_of("FIELDVIM_BLOCK_MAX_BYTES")}`);
    assert.ok(execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n").includes(file));
    assert.deepEqual(bytes_by_input("fieldvim").filter((input) => /field_vim_block|vim_edit\/block/.test(input)), []);
    assert.match(readFileSync(join(out_dir, "experiment/fieldvim.sys.mjs"), "utf8"), /importESModule\(new URL\("fieldvim_block\.sys\.mjs", import\.meta\.url\)\.href\)/);
});

// The notation, the recorder and the runner, with the helpers of the engine that the typing of a run needs. The session and the boxes stay in the vim module.
const FIELDVIM_MACRO_ALLOWED_INPUTS = [/^src\/chrome\/(field_vim_macro|macro_keys|field_moves)\.ts$/, /^src\/shared\/swallow\.ts$/, /^vendor\/desertfox\/vim_session\/(vim_macro|vim_insert_record|vim_insert_replay|vim_replay_undo|direct_adapter|own_edit|vim_history)\.ts$/, /^vendor\/desertfox\/vim_edit\/[a-z_]+\.ts$/, /^vendor\/desertfox\/(register_names|text_motion|text_object)\.ts$/];

test("the macros of the vim module are an ES module of their own, within their guard, which the vim module loads by URL and holds no copy of", () => {
    const file = "experiment/fieldvim_macro.sys.mjs";
    const source = readFileSync(join(out_dir, file), "utf8");
    assert.match(source, /^export \{\s*create_macros\s*\};/m);
    for (const input of bytes_by_input("fieldvim_macro")) assert.ok(FIELDVIM_MACRO_ALLOWED_INPUTS.some((allowed) => allowed.test(input)), `${input} is not allowed in ${file}`);
    for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(source), `${file} contains ${banned}`);
    assert.ok(minified_size(file) <= number_of("FIELDVIM_MACRO_MAX_BYTES"), `${file} is ${minified_size(file)} minified bytes, over ${number_of("FIELDVIM_MACRO_MAX_BYTES")}`);
    assert.ok(execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n").includes(file));
    assert.deepEqual(bytes_by_input("fieldvim").filter((input) => /field_vim_macro|macro_keys|field_moves|vim_(macro|insert_|replay_)/.test(input)), []);
    assert.match(readFileSync(join(out_dir, "experiment/fieldvim.sys.mjs"), "utf8"), /importESModule\(new URL\("fieldvim_macro\.sys\.mjs", import\.meta\.url\)\.href\)/);
});

// The build fails above the guard and above the ceiling of the vim module. Each case runs a copy of the build with one constant changed.
for (const [name, change, message] of [
    ["guard", [`FIELDVIM_MAX_BYTES = ${number_of("FIELDVIM_MAX_BYTES")}`, "FIELDVIM_MAX_BYTES = 20480"], /experiment\/fieldvim\.sys\.mjs is \d+ bytes, over the 20480 byte budget/],
    ["ceiling", ["FIELDVIM_CEILING_BYTES = 86016", "FIELDVIM_CEILING_BYTES = 40960"], new RegExp(`FIELDVIM_MAX_BYTES of ${number_of("FIELDVIM_MAX_BYTES")} bytes is over its 40960 byte ceiling`)],
] as const) {
    test(`the build fails when the vim module is over its ${name}`, () => {
        const copy = join(root, "tools", `build_${name}_copy.mjs`);
        writeFileSync(copy, build_source().replace(change[0], change[1]));
        try {
            const result = spawnSync("node", [copy, "--out", join(out_dir, `over_${name}`)], { cwd: root, encoding: "utf8" });
            assert.notEqual(result.status, 0);
            assert.match(result.stderr, message);
        } finally {
            rmSync(copy, { force: true });
        }
    });
}

// The key child runs in every web page's process. The hint code loads only on a pick, so a page that never sees one never pays for it.
test("the actor's key child never bundles the hint pick, the labels or the targets", () => {
    assert.deepEqual(bytes_by_input("page_actor_child").filter((input) => /hint_/.test(input)), []);
    assert.match(readFileSync(join(out_dir, "experiment/page_actor_child.sys.mjs"), "utf8"), /importESModule\(new URL\("page_hints_child\.sys\.mjs", import\.meta\.url\)\.href\)/);
});

test("the shared pane focus module is an ES module within its guard, and keys.js, pages.js and app.js load it by URL and hold no copy", () => {
    const file = "experiment/pane_focus.sys.mjs";
    const source = readFileSync(join(out_dir, file), "utf8");
    assert.match(source, /^export \{\s*key_position,\s*move_pane_focus,\s*run_pane_key\s*\};/m);
    for (const input of bytes_by_input("pane_focus")) assert.match(input, /^src\/chrome\/(pane_focus|focus|view|platform|overlay_id)\.ts$|^src\/shared\/protocol\.ts$/);
    for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(source), `${file} contains ${banned}`);
    assert.ok(minified_size(file) <= number_of("PANE_FOCUS_MAX_BYTES"), `${file} is ${minified_size(file)} minified bytes, over ${number_of("PANE_FOCUS_MAX_BYTES")}`);
    assert.ok(execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n").includes(file));
    for (const name of ["keys", "pages", "app"]) {
        assert.ok(!bytes_by_input(`parent_${name}`).includes("src/chrome/pane_focus.ts"), `${name}.js holds the pane moves`);
        assert.match(sources[name]!, /importESModule\(`resource:\/\/\$\{root\}\/experiment\/pane_focus\.sys\.mjs`\)/, `${name}.js loads the shared module`);
    }
});

// The matcher files that `experiment/key_matcher.sys.mjs` holds. A copy in a bundle that loads the module would count twice.
const KEY_MATCHER_INPUTS = [/^vendor\/desertfox\/keys\/(matcher|token)\.ts$/, /^vendor\/desertfox\/(prefix_tree|register_names)\.ts$/, /^src\/shared\/(keymap_tree|key_matcher)\.ts$/];

test("the shared key matcher is an ES module of the matcher files alone, within its guard, and keys.js and pages.js load it by URL and hold no copy", () => {
    const file = "experiment/key_matcher.sys.mjs";
    const source = readFileSync(join(out_dir, file), "utf8");
    assert.match(source, /^export \{\s*NORMAL_MODE,\s*event_to_token,\s*is_plain_printable,\s*matcher_for_tree,\s*report_of\s*\};/m);
    assert.doesNotMatch(source, /^\(\(\) => \{/m);
    for (const input of bytes_by_input("key_matcher")) assert.ok(KEY_MATCHER_INPUTS.some((allowed) => allowed.test(input)), `${input} is not allowed in ${file}`);
    for (const [banned, pattern] of BANNED_IN_PARENT) assert.ok(!pattern.test(source), `${file} contains ${banned}`);
    assert.ok(minified_size(file) <= number_of("KEY_MATCHER_MAX_BYTES"), `${file} is ${minified_size(file)} minified bytes, over ${number_of("KEY_MATCHER_MAX_BYTES")}`);
    assert.ok(execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n").includes(file));
    for (const name of ["keys", "pages"]) {
        assert.deepEqual(bytes_by_input(`parent_${name}`).filter((input) => KEY_MATCHER_INPUTS.some((matcher) => matcher.test(input))), [], `${name}.js holds matcher code`);
        assert.match(sources[name]!, /importESModule\(`resource:\/\/\$\{root\}\/experiment\/key_matcher\.sys\.mjs`\)/, `${name}.js loads the shared matcher`);
    }
});

test("the content key matcher is a script of the matcher files alone that sets its global, within its guard, and the own page script holds no copy", () => {
    const file = "content/key_matcher.js";
    const source = readFileSync(join(out_dir, file), "utf8");
    assert.match(source, /^var desertbird_key_matcher = \(\(\) => \{/m);
    for (const input of bytes_by_input("content_key_matcher")) assert.ok(KEY_MATCHER_INPUTS.some((allowed) => allowed.test(input)), `${input} is not allowed in ${file}`);
    assert.ok(minified_size(file) <= number_of("CONTENT_KEY_MATCHER_MAX_BYTES"), `${file} is ${minified_size(file)} minified bytes, over ${number_of("CONTENT_KEY_MATCHER_MAX_BYTES")}`);
    assert.ok(execFileSync("unzip", ["-Z1", join(out_dir, "desertbird.xpi")], { encoding: "utf8" }).split("\n").includes(file));
    for (const name of ["page_keys"]) {
        assert.deepEqual(bytes_by_input(name).filter((input) => KEY_MATCHER_INPUTS.some((matcher) => matcher.test(input))), [], `${name}.js holds matcher code`);
        assert.ok(bytes_by_input(name).includes("src/content/shared_key_matcher.ts"), `${name}.js reads the shared matcher`);
    }
});

test("the own pages load the content key matcher before the own page script", () => {
    for (const page of ["help/home.html"]) {
        const scripts = [...readFileSync(join(out_dir, page), "utf8").matchAll(/<script src="([^"]+)"/g)].map((match) => match[1]);
        const matcher_at = scripts.indexOf("../content/key_matcher.js");
        assert.ok(matcher_at !== -1 && matcher_at < scripts.indexOf("../content/page_keys.js"), `${page} loads ${scripts.join(", ")}`);
    }
});

// A script with no global matcher must stop before it takes a key and say why in the console. Run after the matcher in one global, as the pages run them, it says nothing.
test("the own page script stops at load and logs the missing content key matcher", () => {
    const matcher_missing = "desertbird: content/key_matcher.js did not load before this script";
    for (const name of ["page_keys"]) {
        const script = readFileSync(join(out_dir, `content/${name}.js`), "utf8");
        const logged: unknown[] = [];
        const console_stub = { error: (...args: unknown[]) => logged.push(...args) };
        assert.throws(() => runInContext(script, createContext({ console: console_stub })), { name: "ReferenceError" }, name);
        assert.deepEqual(logged, [matcher_missing], name);
        logged.length = 0;
        const loaded = createContext({ console: console_stub });
        runInContext(readFileSync(join(out_dir, "content/key_matcher.js"), "utf8"), loaded);
        try {
            runInContext(script, loaded);
        } catch {
            // The bundle goes on to read `window` and `browser`, which this context lacks. Only the matcher check matters here.
        }
        assert.deepEqual(logged, [], name);
    }
});

test("the pages bundle loads the actor parent by URL and never bundles either half", () => {
    assert.doesNotMatch(sources["pages"]!, /DesertBirdPage(Child|Parent)/);
    assert.deepEqual(inputs["pages"]!.filter((input) => /page_actor_/.test(input)), []);
});

test("--out with no value fails and empties nothing", () => {
    // Run from a scratch directory: the bug this guards against emptied the working directory.
    const scratch = mkdtempSync(join(tmpdir(), "desertbird-out-"));
    try {
        assert.throws(() => execFileSync("node", [join(root, "tools/build.mjs"), "--out"], { cwd: scratch, stdio: "pipe" }), /--out needs a directory/);
        assert.ok(existsSync(scratch));
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});
