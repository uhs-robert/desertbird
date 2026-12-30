// Builds dist/: background.js, the vendored library files, experiment/{keys,overlay,app}.{schema.json,js}, overlay/ (the command line and hud pages), help/, start/ (the start page), popup/ and icons/ (the toolbar button), manifest.json and an unsigned desertbird.xpi.
//   node tools/build.mjs [--out <dir>]
// The esbuild metafiles go to <out>/meta/ and stay out of the xpi. test/build.test.ts reads them.

import { build } from "esbuild";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out_index = process.argv.indexOf("--out");
const out_value = out_index === -1 ? join(root, "dist") : process.argv[out_index + 1];
if (!out_value) {
    console.error("build: --out needs a directory");
    process.exit(1);
}
const out_dir = resolve(out_value);
// The build empties the output directory first, so it must never be the checkout or a folder that holds it.
if (relative(out_dir, root).split(sep)[0] !== "..") {
    console.error(`build: refusing to empty ${out_dir}, which holds the checkout`);
    process.exit(1);
}

// Size guards, in bytes of the minified bundle (the build measures a minified copy in memory and writes the readable bundle, so dist stays reviewable). The build fails above a guard. A guard never rises past its ceiling, and every guard needs a ceiling. The raise history and the rules are in docs/design.md, "Bundle size guards", and AGENTS.md. test/build.test.ts reads each `NAME_MAX_BYTES = number;` line.
// `experiment/overlay.js`, the parent bundle. It keeps this default guard, and the `??` fallback below still covers any parent without its own.
const PARENT_MAX_BYTES = 14336;
const PARENT_CEILING_BYTES = 21504;

// `experiment/keys.js`, the key runtime that loads at startup. A verb module may not enter it (test/build.test.ts), so it stays near its measured size.
const KEYS_MAX_BYTES = 13824;
const KEYS_CEILING_BYTES = 17408;

// `experiment/app.js`, loaded on the first thread list, pane or app call.
const APP_MAX_BYTES = 8192;
const APP_CEILING_BYTES = 11264;

// `experiment/folderpane.js`, loaded on the first folder pane call.
const FOLDERPANE_MAX_BYTES = 4608;
const FOLDERPANE_CEILING_BYTES = 7168;

// `experiment/zoom.js`, loaded on the first zoom call.
const ZOOM_MAX_BYTES = 2048;
const ZOOM_CEILING_BYTES = 3072;

// `experiment/startpage.js`, loaded on the first start page call.
const STARTPAGE_MAX_BYTES = 2560;
const STARTPAGE_CEILING_BYTES = 4096;

// `experiment/hints.js`, its own bundle and not chrome runtime code.
const HINTS_MAX_BYTES = 10752;
const HINTS_CEILING_BYTES = 16384;

// `content/compose_keys.js`, registered into every compose body.
const COMPOSE_MAX_BYTES = 512;
const COMPOSE_CEILING_BYTES = 1024;

// `experiment/composewin.js`, the key runtime of the compose windows. See docs/design.md, "Compose window bundle".
const COMPOSEWIN_MAX_BYTES = 7680;
const COMPOSEWIN_CEILING_BYTES = 9216;

// `experiment/fieldvim.sys.mjs`, vim editing in the text fields of a compose window, which `composewin.js` loads on the first key that starts vim mode. See docs/design.md, "Field vim bundle".
const FIELDVIM_MAX_BYTES = 85504;
const FIELDVIM_CEILING_BYTES = 86016;

// `experiment/fieldvim_block.sys.mjs`, visual block mode for that module, which loads it on the first block key. See docs/design.md, "Field vim block bundle".
const FIELDVIM_BLOCK_MAX_BYTES = 11776;
const FIELDVIM_BLOCK_CEILING_BYTES = 17408;

// `experiment/fieldvim_macro.sys.mjs`, the macros of that module, which loads it on the first `q` or `@`. See docs/design.md, "Field vim macro bundle".
const FIELDVIM_MACRO_MAX_BYTES = 21504;
const FIELDVIM_MACRO_CEILING_BYTES = 22528;

// `experiment/menukeys.js`, the keys that move an open native menu, hooked into every window at startup. See docs/design.md, "Menu keys bundle".
const MENUKEYS_MAX_BYTES = 3072;
const MENUKEYS_CEILING_BYTES = 5120;

// `experiment/pages.js`, the key runtime of the tabs that are not the mail tab.
const PAGES_MAX_BYTES = 18432;
const PAGES_CEILING_BYTES = 18432;

// `content/page_keys.js`, the message key script that runs on the own pages (the help site).
const PAGE_KEYS_MAX_BYTES = 9728;
const PAGE_KEYS_CEILING_BYTES = 12288;

// `experiment/key_matcher.sys.mjs`, the one copy of the key matcher that `keys.js` and `pages.js` load at startup.
const KEY_MATCHER_MAX_BYTES = 3584;
const KEY_MATCHER_CEILING_BYTES = 6144;

// `experiment/pane_focus.sys.mjs`, the one copy of the pane moves that `keys.js`, `pages.js` and `app.js` load.
const PANE_FOCUS_MAX_BYTES = 2560;
const PANE_FOCUS_CEILING_BYTES = 3072;

// `content/key_matcher.js`, the one copy of the key matcher that `page_keys.js` reads from the global it sets.
const CONTENT_KEY_MATCHER_MAX_BYTES = 4096;
const CONTENT_KEY_MATCHER_CEILING_BYTES = 6144;

// `experiment/page_actor_child.sys.mjs`, the page actor's child, which runs in the process of every web page and other add-on's page a tab shows.
const ACTOR_CHILD_MAX_BYTES = 5120;
const ACTOR_CHILD_CEILING_BYTES = 8192;

// `experiment/page_actor_parent.sys.mjs`, the page actor's parent, loaded with the pages bundle.
const ACTOR_PARENT_MAX_BYTES = 3584;
const ACTOR_PARENT_CEILING_BYTES = 5120;

// `experiment/page_hints_child.sys.mjs`, the page actor's hint labels, which a child loads on the first hint pick in its process.
const ACTOR_HINTS_MAX_BYTES = 5632;
const ACTOR_HINTS_CEILING_BYTES = 8192;

// `experiment/context.js`, the context menu key (`, m`), loaded on the first call. It holds the row, header and compose field dispatch and the registration of the menu actor. See docs/design.md, "Context menu bundle".
const CONTEXT_MAX_BYTES = 3072;
const CONTEXT_CEILING_BYTES = 5120;

// `experiment/context_actor_child.sys.mjs`, the context menu actor. It has no parent half and no `matches`, so a window global loads it only when `, m` meets a message body, a compose body or a page tab.
const CONTEXT_ACTOR_MAX_BYTES = 1024;
const CONTEXT_ACTOR_CEILING_BYTES = 2048;

// `experiment/filter.js`, the add-on's own quick filter for the list and date terms, loaded on the first `filter.set` call: the first `b m l` or `b m d`, typed or keyed. See docs/design.md, "Filter bundle".
const FILTER_MAX_BYTES = 3072;
const FILTER_CEILING_BYTES = 5120;

// `experiment/draftwin.js`, the compose window that saves a bridge draft and is never shown, loaded on the first draft. See docs/design.md, "Draft window bundle".
const DRAFTWIN_MAX_BYTES = 7168;
const DRAFTWIN_CEILING_BYTES = 9216;

// `experiment/sendwin.js`, the hidden compose window that sends a saved draft for the bridge, loaded on the first send. See docs/design.md, "Send window bundle".
const SENDWIN_MAX_BYTES = 9216;
const SENDWIN_CEILING_BYTES = 13312;

// Reads this file for every `*_MAX_BYTES` const, so a new guard without a `*_CEILING_BYTES` fails the build.
const own_source = readFileSync(fileURLToPath(import.meta.url), "utf8");
for (const [, prefix, guard] of own_source.matchAll(/^const (\w+)_MAX_BYTES = (\d+);/gm)) {
    const ceiling = own_source.match(new RegExp(`^const ${prefix}_CEILING_BYTES = (\\d+);`, "m"))?.[1];
    if (!ceiling) {
        console.error(`build: ${prefix}_MAX_BYTES has no ${prefix}_CEILING_BYTES`);
        process.exit(1);
    }
    if (Number(guard) > Number(ceiling)) {
        console.error(`build: ${prefix}_MAX_BYTES of ${guard} bytes is over its ${ceiling} byte ceiling`);
        process.exit(1);
    }
}

// The release files of `turndown` and `marked` and their licenses. Each folder's VENDOR.md holds the pin.
const VENDORED_LIBRARY_FILES = ["vendor/turndown/turndown.js", "vendor/turndown/LICENSE", "vendor/marked/marked.umd.js", "vendor/marked/LICENSE"];

// Thunderbird finds an Experiment API as a top-level `var` named after its manifest key. The IIFE hides the module exports, so the footer reaches them through its global.
// Each API needs its own script and schema: two entries that shared one script left the second API unloaded.
const PARENTS = [
    { name: "keys", entry: "src/chrome/parent_keys.ts", max_bytes: KEYS_MAX_BYTES },
    { name: "overlay", entry: "src/chrome/parent_overlay.ts", max_bytes: PARENT_MAX_BYTES },
    { name: "hints", entry: "src/chrome/parent_hints.ts", max_bytes: HINTS_MAX_BYTES },
    { name: "pages", entry: "src/chrome/parent_pages.ts", max_bytes: PAGES_MAX_BYTES },
    { name: "app", entry: "src/chrome/parent_app.ts", max_bytes: APP_MAX_BYTES },
    { name: "folderpane", entry: "src/chrome/parent_folderpane.ts", max_bytes: FOLDERPANE_MAX_BYTES },
    { name: "zoom", entry: "src/chrome/parent_zoom.ts", max_bytes: ZOOM_MAX_BYTES },
    { name: "startpage", entry: "src/chrome/parent_start.ts", max_bytes: STARTPAGE_MAX_BYTES },
    { name: "composewin", entry: "src/chrome/parent_composewin.ts", max_bytes: COMPOSEWIN_MAX_BYTES, plain_export: true },
    { name: "filter", entry: "src/chrome/parent_filter.ts", max_bytes: FILTER_MAX_BYTES },
    { name: "draftwin", entry: "src/chrome/parent_draftwin.ts", max_bytes: DRAFTWIN_MAX_BYTES },
    { name: "sendwin", entry: "src/chrome/parent_sendwin.ts", max_bytes: SENDWIN_MAX_BYTES },
    { name: "menukeys", entry: "src/chrome/parent_menukeys.ts", max_bytes: MENUKEYS_MAX_BYTES },
    { name: "context", entry: "src/chrome/parent_context.ts", max_bytes: CONTEXT_MAX_BYTES },
].map((parent) => ({
    ...parent,
    global_name: `desertbird_${parent.name}`,
    footer: `
var ${parent.name} = class extends ExtensionAPI {
    getAPI(context) { return desertbird_${parent.name}.get_${parent.name}_api(context); }
    onShutdown() { desertbird_${parent.name}.shutdown(); }
};
`,
}));

// A parent with `plain_export` sets its global from a stand-in entry that names the two functions the footer calls. The usual `globalName` build wraps a module's exports in helper code (about 430 minified bytes) so that the global holds the module namespace, and `composewin.js` has no bytes to spare for it.
const plain_export_entry = (parent) => ({
    contents: `import { get_${parent.name}_api, shutdown } from "./${parent.entry}"; globalThis.${parent.global_name} = { get_${parent.name}_api, shutdown };`,
    resolveDir: root,
    loader: "ts",
    sourcefile: `src/chrome/${parent.name}_entry.ts`,
});

// The ES modules the chrome loads by URL: the actor halves, which the actor system finds by class name, and their hint module, the compose window's vim module and its block mode, the shared key matcher and the shared pane moves. They build with no IIFE and no footer.
const ACTORS = [
    { name: "page_actor_child", entry: "src/chrome/page_actor_child.ts", max_bytes: ACTOR_CHILD_MAX_BYTES },
    { name: "page_actor_parent", entry: "src/chrome/page_actor_parent.ts", max_bytes: ACTOR_PARENT_MAX_BYTES },
    { name: "page_hints_child", entry: "src/chrome/page_hints_child.ts", max_bytes: ACTOR_HINTS_MAX_BYTES },
    { name: "context_actor_child", entry: "src/chrome/context_actor_child.ts", max_bytes: CONTEXT_ACTOR_MAX_BYTES },
    { name: "fieldvim", entry: "src/chrome/field_vim.ts", max_bytes: FIELDVIM_MAX_BYTES },
    { name: "fieldvim_block", entry: "src/chrome/field_vim_block.ts", max_bytes: FIELDVIM_BLOCK_MAX_BYTES },
    { name: "fieldvim_macro", entry: "src/chrome/field_vim_macro.ts", max_bytes: FIELDVIM_MACRO_MAX_BYTES },
    { name: "key_matcher", entry: "src/shared/key_matcher.ts", max_bytes: KEY_MATCHER_MAX_BYTES },
    { name: "pane_focus", entry: "src/chrome/pane_focus.ts", max_bytes: PANE_FOCUS_MAX_BYTES },
];

// The bundles that run keys take the matcher from one shared copy and not from a copy of their own: their imports of the matcher files resolve to a stand-in. `keys.js` and `pages.js` get the stand-in that loads `experiment/key_matcher.sys.mjs`. `page_keys.js` gets the one that reads the global of `content/key_matcher.js`.
const SHARED_KEY_MATCHER_FILES = /(shared\/keymap_tree|keys\/token)\.ts$/;
const SHARED_KEY_MATCHER_PARENTS = new Set(["keys", "pages"]);
const shared_key_matcher_plugin = (stand_in) => ({
    name: "shared-key-matcher",
    setup(plugin_build) {
        plugin_build.onResolve({ filter: SHARED_KEY_MATCHER_FILES }, () => ({ path: join(root, stand_in) }));
    },
});
// The bundles that move the pane focus share one copy of that code too, `experiment/pane_focus.sys.mjs`.
const SHARED_PANE_FOCUS_PARENTS = new Set(["keys", "pages", "app"]);
const PANE_FOCUS_SWAP = {
    name: "shared-pane-focus",
    setup(plugin_build) {
        plugin_build.onResolve({ filter: /\/pane_focus\.ts$/ }, () => ({ path: join(root, "src/chrome/shared_pane_focus.ts") }));
    },
};
const PARENT_MATCHER_SWAP = shared_key_matcher_plugin("src/chrome/shared_key_matcher.ts");
const CONTENT_MATCHER_SWAP = shared_key_matcher_plugin("src/content/shared_key_matcher.ts");

// What `fieldvim.sys.mjs` leaves out because no compose window needs it: the edit order of the vendored rich box (see the stand-in), and the tests for the two build constants of the vendored session. Each value is what the session does with that constant undefined. esbuild folds the first one only when the second is defined too.
const VIM_MODULE_TRIM = {
    define: { __VIM_PLAIN_BOXES__: "false", __VIM_SESSION_SAVES__: "true" },
    plugins: [
        {
            name: "empty-edit-order",
            setup(plugin_build) {
                plugin_build.onResolve({ filter: /\/edit_order\.ts$/ }, () => ({ path: join(root, "src/chrome/empty_edit_order.ts") }));
            },
        },
    ],
};

// The size an in-memory minified build of the same entry, plugins and footer comes to. The guards count these bytes. dist keeps the readable files, which the store review reads. `keepNames` stays off, since no code reads a function name.
const minified_bytes = async (options) => {
    const result = await build({ ...options, minify: true, write: false, metafile: false });
    return result.outputFiles[0].contents.length;
};

const shared_options = {
    bundle: true,
    format: "iife",
    target: "firefox128",
    metafile: true,
    logLevel: "warning",
    absWorkingDir: root,
};

rmSync(out_dir, { recursive: true, force: true });
mkdirSync(join(out_dir, "experiment"), { recursive: true });
mkdirSync(join(out_dir, "overlay"), { recursive: true });
mkdirSync(join(out_dir, "content"), { recursive: true });
mkdirSync(join(out_dir, "meta"), { recursive: true });

const background = await build({ ...shared_options, entryPoints: ["src/background/main.ts"], outfile: join(out_dir, "background.js") });
const parent_sizes = [];
for (const parent of PARENTS) {
    const outfile = join(out_dir, "experiment", `${parent.name}.js`);
    const options = { ...shared_options, ...(parent.plain_export ? { stdin: plain_export_entry(parent) } : { entryPoints: [parent.entry], globalName: parent.global_name }), outfile, footer: { js: parent.footer }, plugins: [...(SHARED_KEY_MATCHER_PARENTS.has(parent.name) ? [PARENT_MATCHER_SWAP] : []), ...(SHARED_PANE_FOCUS_PARENTS.has(parent.name) ? [PANE_FOCUS_SWAP] : [])] };
    const result = await build(options);
    writeFileSync(join(out_dir, "meta", `parent_${parent.name}.json`), JSON.stringify(result.metafile));
    copyFileSync(join(root, "src", "experiment", `${parent.name}.schema.json`), join(out_dir, "experiment", `${parent.name}.schema.json`));
    parent_sizes.push([parent.name, await minified_bytes(options)]);
}
const actor_sizes = [];
for (const actor of ACTORS) {
    const outfile = join(out_dir, "experiment", `${actor.name}.sys.mjs`);
    const options = { ...shared_options, format: "esm", entryPoints: [actor.entry], outfile, ...(actor.name === "fieldvim" ? VIM_MODULE_TRIM : {}) };
    const result = await build(options);
    writeFileSync(join(out_dir, "meta", `${actor.name}.json`), JSON.stringify(result.metafile));
    actor_sizes.push([actor, await minified_bytes(options)]);
}
writeFileSync(join(out_dir, "meta", "background.json"), JSON.stringify(background.metafile));
// The own pages load this before `page_keys.js`. Its `var` global is how that reaches it: the scripts of a page share its window.
const content_key_matcher_file = join(out_dir, "content", "key_matcher.js");
const content_key_matcher_options = { ...shared_options, entryPoints: ["src/shared/key_matcher.ts"], outfile: content_key_matcher_file, globalName: "desertbird_key_matcher" };
const content_key_matcher = await build(content_key_matcher_options);
writeFileSync(join(out_dir, "meta", "content_key_matcher.json"), JSON.stringify(content_key_matcher.metafile));
const content_key_matcher_bytes = await minified_bytes(content_key_matcher_options);

// The own pages (the help site and the start page) run the page key script from one shared bundle, since a content tab gets no script from the manifest.
const page_keys_file = join(out_dir, "content", "page_keys.js");
const page_keys_options = { ...shared_options, entryPoints: ["src/content/page_keys.ts"], outfile: page_keys_file, plugins: [CONTENT_MATCHER_SWAP] };
const page_keys = await build(page_keys_options);
writeFileSync(join(out_dir, "meta", "page_keys.json"), JSON.stringify(page_keys.metafile));
const page_keys_bytes = await minified_bytes(page_keys_options);

// The compose script is registered by the background with `composeScripts.register`, so the manifest does not name it.
const compose_keys_file = join(out_dir, "content", "compose_keys.js");
const compose_keys_options = { ...shared_options, entryPoints: ["src/content/compose_keys.ts"], outfile: compose_keys_file };
const compose_keys = await build(compose_keys_options);
writeFileSync(join(out_dir, "meta", "compose_keys.json"), JSON.stringify(compose_keys.metafile));
const compose_keys_bytes = await minified_bytes(compose_keys_options);

// The command line page is an ordinary extension page. The overlay parent loads it into the window.
await build({ ...shared_options, entryPoints: ["src/overlay/cmdline.ts"], outfile: join(out_dir, "overlay", "cmdline.js") });
for (const file of ["cmdline.html", "cmdline.css"]) copyFileSync(join(root, "src", "overlay", file), join(out_dir, "overlay", file));
// The vendored look sheets of the command line and the which-key panel, one folder per look. The pages link them (`cmdline.ts`, `hud.ts`), after their structure sheets. A look's `fonts/` folder ships beside its sheets: a `cmdline.css` loads a font by a relative address and the hud page loads the fonts of `UI_STYLE_FONTS`.
// The looks are the folders of the vendored copy. A test ties them to `UI_STYLE_NAMES`.
for (const style of readdirSync(join(root, "vendor", "desertfox", "ui_styles"))) {
    const style_dir = join(out_dir, "overlay", "ui_style", style);
    mkdirSync(style_dir, { recursive: true });
    for (const file of ["cmdline.css", "panels.css", "pages.css"]) copyFileSync(join(root, "vendor", "desertfox", "ui_styles", style, file), join(style_dir, file));
    const fonts_dir = join(root, "vendor", "desertfox", "ui_styles", style, "fonts");
    if (existsSync(fonts_dir)) cpSync(fonts_dir, join(style_dir, "fonts"), { recursive: true });
}

// The hud page draws the which-key panel, the toasts and the mode badge. The overlay parent loads it into the window.
await build({ ...shared_options, entryPoints: ["src/overlay/hud.ts"], outfile: join(out_dir, "overlay", "hud.js") });
for (const file of ["hud.html", "hud.css"]) copyFileSync(join(root, "src", "overlay", file), join(out_dir, "overlay", file));

// The toolbar popup is an extension page that sends one message, so it bundles only the type import.
mkdirSync(join(out_dir, "popup"), { recursive: true });
await build({ ...shared_options, entryPoints: ["src/popup/popup.ts"], outfile: join(out_dir, "popup", "popup.js") });
for (const file of ["popup.html", "popup.css"]) copyFileSync(join(root, "src", "popup", file), join(out_dir, "popup", file));
// The grant page is an extension page that asks Thunderbird for an optional permission.
mkdirSync(join(out_dir, "grant"), { recursive: true });
await build({ ...shared_options, entryPoints: ["src/grant/grant.ts"], outfile: join(out_dir, "grant", "grant.js") });
for (const file of ["grant.html", "grant.css"]) copyFileSync(join(root, "src", "grant", file), join(out_dir, "grant", file));
mkdirSync(join(out_dir, "icons"), { recursive: true });
copyFileSync(join(root, "src", "icons", "desertbird.svg"), join(out_dir, "icons", "desertbird.svg"));
copyFileSync(join(root, "src", "icons", "desertbird-128.png"), join(out_dir, "icons", "desertbird-128.png"));

// The help site draws the Commands page at run time from the command registry and the Settings page from the setting table, so it bundles both.
mkdirSync(join(out_dir, "help"), { recursive: true });
await build({ ...shared_options, entryPoints: ["src/help/main.ts"], outfile: join(out_dir, "help", "home.js") });
copyFileSync(join(root, "src", "help", "home.html"), join(out_dir, "help", "home.html"));
// The two own pages link the page base sheet and the shared layout sheet from their folders. The look sheet comes from `overlay/ui_style/<look>/pages.css` (`follow_ui_style_pages`).
for (const dir of ["help"]) for (const [from, name] of [[join(root, "vendor", "desertfox", "page_base.css"), "page_base.css"], [join(root, "src", "shared", "page_layout.css"), "page_layout.css"]]) copyFileSync(from, join(out_dir, dir, name));

// The start page is an extension page that Thunderbird shows in the message pane (`START_PAGE_PATH`). Like the own pages it links the page base sheet from its folder and the look sheet from `../overlay/ui_style/<look>/pages.css`.
mkdirSync(join(out_dir, "start"), { recursive: true });
await build({ ...shared_options, entryPoints: ["src/start/main.ts"], outfile: join(out_dir, "start", "start.js") });
copyFileSync(join(root, "src", "start", "start.html"), join(out_dir, "start", "start.html"));
copyFileSync(join(root, "vendor", "desertfox", "page_base.css"), join(out_dir, "start", "page_base.css"));
// The font ships as it is with its license, beside the page as in DesertFox: the license reserves the name "DSEG", so a converted font could not keep it.
for (const file of ["DSEG7Classic-Regular.ttf", "OFL-DSEG.txt"]) copyFileSync(join(root, "vendor", "desertfox", "newtab", "fonts", file), join(out_dir, "start", file));

// The vendored libraries ship as their exact release files, beside the bundle and never in it, so the store can match them against the release. The manifest loads them before `background.js`.
for (const file of VENDORED_LIBRARY_FILES) {
    mkdirSync(dirname(join(out_dir, file)), { recursive: true });
    copyFileSync(join(root, file), join(out_dir, file));
}

copyFileSync(join(root, "src", "manifest.json"), join(out_dir, "manifest.json"));

// The minified sizes by bundle path, for test/build.test.ts. meta/ stays out of the xpi.
writeFileSync(join(out_dir, "meta", "sizes.json"), JSON.stringify(Object.fromEntries([
    ...parent_sizes.map(([name, bytes]) => [`experiment/${name}.js`, bytes]),
    ...actor_sizes.map(([actor, bytes]) => [`experiment/${actor.name}.sys.mjs`, bytes]),
    ["content/key_matcher.js", content_key_matcher_bytes],
    ["content/page_keys.js", page_keys_bytes],
    ["content/compose_keys.js", compose_keys_bytes],
])));

for (const [name, bytes] of parent_sizes) {
    const max_bytes = PARENTS.find((parent) => parent.name === name)?.max_bytes ?? PARENT_MAX_BYTES;
    if (bytes > max_bytes) {
        console.error(`build: experiment/${name}.js is ${bytes} bytes, over the ${max_bytes} byte budget`);
        process.exit(1);
    }
}

for (const [actor, bytes] of actor_sizes) {
    if (bytes > actor.max_bytes) {
        console.error(`build: experiment/${actor.name}.sys.mjs is ${bytes} bytes, over the ${actor.max_bytes} byte budget`);
        process.exit(1);
    }
}

if (content_key_matcher_bytes > CONTENT_KEY_MATCHER_MAX_BYTES) {
    console.error(`build: content/key_matcher.js is ${content_key_matcher_bytes} bytes, over the ${CONTENT_KEY_MATCHER_MAX_BYTES} byte budget`);
    process.exit(1);
}

if (page_keys_bytes > PAGE_KEYS_MAX_BYTES) {
    console.error(`build: content/page_keys.js is ${page_keys_bytes} bytes, over the ${PAGE_KEYS_MAX_BYTES} byte own page script budget`);
    process.exit(1);
}

if (compose_keys_bytes > COMPOSE_MAX_BYTES) {
    console.error(`build: content/compose_keys.js is ${compose_keys_bytes} bytes, over the ${COMPOSE_MAX_BYTES} byte compose script budget`);
    process.exit(1);
}

execFileSync("zip", ["-q", "-X", "-D", "-r", "desertbird.xpi", "manifest.json", "background.js", "experiment", "content", "overlay", "help", "popup", "grant", "start", "icons", "vendor"], { cwd: out_dir });
console.log(`build: ${out_dir} (${[...parent_sizes.map(([name, bytes]) => `${name}.js ${bytes} bytes`), ...actor_sizes.map(([actor, bytes]) => `${actor.name}.sys.mjs ${bytes} bytes`), `content/key_matcher.js ${content_key_matcher_bytes} bytes`, `page_keys.js ${page_keys_bytes} bytes`, `compose_keys.js ${compose_keys_bytes} bytes`].join(", ")})`);
