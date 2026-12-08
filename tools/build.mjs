// Builds dist/: background.js, the vendored library files, experiment/{keys,overlay,app}.{schema.json,js}, overlay/ (the command line and hud pages), help/, start/ (the start page), popup/ and icons/ (the toolbar button), manifest.json and an unsigned desertbird.xpi.
//   node tools/build.mjs [--out <dir>]
// The esbuild metafiles go to <out>/meta/ and stay out of the xpi. test/build.test.ts reads them.

import { build } from "esbuild";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

// Size guards, in bytes of the bundle as written (the build does not minify). The build fails above a guard. A guard never rises past its ceiling, and every guard needs a ceiling. The raise history and the rules are in docs/design.md, "Bundle size guards", and AGENTS.md. test/build.test.ts reads each `NAME_MAX_BYTES = number;` line.
// `experiment/overlay.js`, the parent bundle. It keeps this default guard, and the `??` fallback below still covers any parent without its own.
const PARENT_MAX_BYTES = 27212;
const PARENT_CEILING_BYTES = 40960;

// `experiment/keys.js`, the key runtime that loads at startup. A verb module may not enter it (test/build.test.ts), so it stays near its measured size.
const KEYS_MAX_BYTES = 23040;
const KEYS_CEILING_BYTES = 40960;

// `experiment/app.js`, loaded on the first thread list, pane focus or app call.
const APP_MAX_BYTES = 12645;
const APP_CEILING_BYTES = 12800;

// `experiment/folderpane.js`, loaded on the first folder pane call.
const FOLDERPANE_MAX_BYTES = 7436;
const FOLDERPANE_CEILING_BYTES = 10240;

// `experiment/zoom.js`, loaded on the first zoom call.
const ZOOM_MAX_BYTES = 3544;
const ZOOM_CEILING_BYTES = 6144;

// `experiment/startpage.js`, loaded on the first start page call.
const STARTPAGE_MAX_BYTES = 4096;
const STARTPAGE_CEILING_BYTES = 6144;

// `content/message_display.js`, the body script that runs in every message document.
const CONTENT_MAX_BYTES = 15872;
const CONTENT_CEILING_BYTES = 24576;

// `experiment/hints.js`, its own bundle and not chrome runtime code.
const HINTS_MAX_BYTES = 20218;
const HINTS_CEILING_BYTES = 20480;

// `content/compose_keys.js`, registered into every compose body.
const COMPOSE_MAX_BYTES = 4012;
const COMPOSE_CEILING_BYTES = 8192;

// `experiment/composewin.js`, the key runtime of the compose windows. See docs/design.md, "Compose window bundle".
const COMPOSEWIN_MAX_BYTES = 11776;
const COMPOSEWIN_CEILING_BYTES = 15360;

// `experiment/menukeys.js`, the keys that move an open native menu, hooked into every window at startup. See docs/design.md, "Menu keys bundle".
const MENUKEYS_MAX_BYTES = 5632;
const MENUKEYS_CEILING_BYTES = 8192;

// `experiment/pages.js`, the key runtime of the tabs that are not the mail tab.
const PAGES_MAX_BYTES = 25088;
const PAGES_CEILING_BYTES = 34816;

// `content/page_keys.js`, the message key script that runs on the own pages (options, help).
const PAGE_KEYS_MAX_BYTES = 15872;
const PAGE_KEYS_CEILING_BYTES = 32768;

// `experiment/key_matcher.sys.mjs`, the one copy of the key matcher that `keys.js` and `pages.js` load at startup.
const KEY_MATCHER_MAX_BYTES = 7168;
const KEY_MATCHER_CEILING_BYTES = 10752;

// `content/key_matcher.js`, the one copy of the key matcher that `message_display.js` and `page_keys.js` read from the global it sets.
const CONTENT_KEY_MATCHER_MAX_BYTES = 8704;
const CONTENT_KEY_MATCHER_CEILING_BYTES = 12288;

// `experiment/page_actor_child.sys.mjs`, the page actor's child, which runs in the process of every web page and other add-on's page a tab shows.
const ACTOR_CHILD_MAX_BYTES = 8704;
const ACTOR_CHILD_CEILING_BYTES = 11264;

// `experiment/page_actor_parent.sys.mjs`, the page actor's parent, loaded with the pages bundle.
const ACTOR_PARENT_MAX_BYTES = 5632;
const ACTOR_PARENT_CEILING_BYTES = 9216;

// `experiment/page_hints_child.sys.mjs`, the page actor's hint labels, which a child loads on the first hint pick in its process.
const ACTOR_HINTS_MAX_BYTES = 9216;
const ACTOR_HINTS_CEILING_BYTES = 10240;

// `experiment/context.js`, the context menu key (`, m`), loaded on the first call. It holds the row, header and compose field dispatch and the registration of the menu actor. See docs/design.md, "Context menu bundle".
const CONTEXT_MAX_BYTES = 5691;
const CONTEXT_CEILING_BYTES = 9216;

// `experiment/context_actor_child.sys.mjs`, the context menu actor. It has no parent half and no `matches`, so a window global loads it only when `, m` meets a message body, a compose body or a page tab.
const CONTEXT_ACTOR_MAX_BYTES = 1898;
const CONTEXT_ACTOR_CEILING_BYTES = 3072;

// `experiment/filter.js`, the add-on's own quick filter for the list and date terms, loaded on the first `filter.set` call: the first `b m l` or `b m d`, typed or keyed. See docs/design.md, "Filter bundle".
const FILTER_MAX_BYTES = 5632;
const FILTER_CEILING_BYTES = 8192;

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
    { name: "composewin", entry: "src/chrome/parent_composewin.ts", max_bytes: COMPOSEWIN_MAX_BYTES },
    { name: "filter", entry: "src/chrome/parent_filter.ts", max_bytes: FILTER_MAX_BYTES },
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

// The ES modules the chrome loads by URL: the actor halves and their hint module, which the actor system finds by class name, and the shared key matcher. They build with no IIFE and no footer.
const ACTORS = [
    { name: "page_actor_child", entry: "src/chrome/page_actor_child.ts", max_bytes: ACTOR_CHILD_MAX_BYTES },
    { name: "page_actor_parent", entry: "src/chrome/page_actor_parent.ts", max_bytes: ACTOR_PARENT_MAX_BYTES },
    { name: "page_hints_child", entry: "src/chrome/page_hints_child.ts", max_bytes: ACTOR_HINTS_MAX_BYTES },
    { name: "context_actor_child", entry: "src/chrome/context_actor_child.ts", max_bytes: CONTEXT_ACTOR_MAX_BYTES },
    { name: "key_matcher", entry: "src/shared/key_matcher.ts", max_bytes: KEY_MATCHER_MAX_BYTES },
];

// The bundles that run keys take the matcher from one shared copy and not from a copy of their own: their imports of the matcher files resolve to a stand-in. `keys.js` and `pages.js` get the stand-in that loads `experiment/key_matcher.sys.mjs`. `message_display.js` and `page_keys.js` get the one that reads the global of `content/key_matcher.js`.
const SHARED_KEY_MATCHER_FILES = /(shared\/keymap_tree|keys\/token)\.ts$/;
const SHARED_KEY_MATCHER_PARENTS = new Set(["keys", "pages"]);
const shared_key_matcher_plugin = (stand_in) => ({
    name: "shared-key-matcher",
    setup(plugin_build) {
        plugin_build.onResolve({ filter: SHARED_KEY_MATCHER_FILES }, () => ({ path: join(root, stand_in) }));
    },
});
const PARENT_MATCHER_SWAP = shared_key_matcher_plugin("src/chrome/shared_key_matcher.ts");
const CONTENT_MATCHER_SWAP = shared_key_matcher_plugin("src/content/shared_key_matcher.ts");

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
    const result = await build({ ...shared_options, entryPoints: [parent.entry], outfile, globalName: parent.global_name, footer: { js: parent.footer }, plugins: SHARED_KEY_MATCHER_PARENTS.has(parent.name) ? [PARENT_MATCHER_SWAP] : [] });
    writeFileSync(join(out_dir, "meta", `parent_${parent.name}.json`), JSON.stringify(result.metafile));
    copyFileSync(join(root, "src", "experiment", `${parent.name}.schema.json`), join(out_dir, "experiment", `${parent.name}.schema.json`));
    parent_sizes.push([parent.name, statSync(outfile).size]);
}
const actor_sizes = [];
for (const actor of ACTORS) {
    const outfile = join(out_dir, "experiment", `${actor.name}.sys.mjs`);
    const result = await build({ ...shared_options, format: "esm", entryPoints: [actor.entry], outfile });
    writeFileSync(join(out_dir, "meta", `${actor.name}.json`), JSON.stringify(result.metafile));
    actor_sizes.push([actor, statSync(outfile).size]);
}
writeFileSync(join(out_dir, "meta", "background.json"), JSON.stringify(background.metafile));
// The manifest and the own pages load this before `message_display.js` and `page_keys.js`. Its `var` global is how they reach it: the scripts of one message document share a sandbox, and the scripts of a page share its window.
const content_key_matcher_file = join(out_dir, "content", "key_matcher.js");
const content_key_matcher = await build({ ...shared_options, entryPoints: ["src/shared/key_matcher.ts"], outfile: content_key_matcher_file, globalName: "desertbird_key_matcher" });
writeFileSync(join(out_dir, "meta", "content_key_matcher.json"), JSON.stringify(content_key_matcher.metafile));
const content_key_matcher_bytes = statSync(content_key_matcher_file).size;

const message_display_file = join(out_dir, "content", "message_display.js");
const message_display = await build({ ...shared_options, entryPoints: ["src/content/message_display.ts"], outfile: message_display_file, plugins: [CONTENT_MATCHER_SWAP] });
writeFileSync(join(out_dir, "meta", "message_display.json"), JSON.stringify(message_display.metafile));
const message_display_bytes = statSync(message_display_file).size;

// The own pages (options, help) run the message key script from one shared bundle, since a content tab gets no script from the manifest.
const page_keys_file = join(out_dir, "content", "page_keys.js");
const page_keys = await build({ ...shared_options, entryPoints: ["src/content/page_keys.ts"], outfile: page_keys_file, plugins: [CONTENT_MATCHER_SWAP] });
writeFileSync(join(out_dir, "meta", "page_keys.json"), JSON.stringify(page_keys.metafile));
const page_keys_bytes = statSync(page_keys_file).size;

// The compose script is registered by the background with `composeScripts.register`, so the manifest does not name it.
const compose_keys_file = join(out_dir, "content", "compose_keys.js");
const compose_keys = await build({ ...shared_options, entryPoints: ["src/content/compose_keys.ts"], outfile: compose_keys_file });
writeFileSync(join(out_dir, "meta", "compose_keys.json"), JSON.stringify(compose_keys.metafile));
const compose_keys_bytes = statSync(compose_keys_file).size;

// The options page is an extension page: it bundles the settings code and the command table, and stays out of the parent bundle.
mkdirSync(join(out_dir, "options"), { recursive: true });
await build({ ...shared_options, entryPoints: ["src/options/options.ts"], outfile: join(out_dir, "options", "options.js") });
for (const name of ["options.html", "options.css"]) copyFileSync(join(root, "src", "options", name), join(out_dir, "options", name));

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

// The help site draws the Commands page at run time from the command registry, so it bundles the registry as the options page does.
mkdirSync(join(out_dir, "help"), { recursive: true });
await build({ ...shared_options, entryPoints: ["src/help/main.ts"], outfile: join(out_dir, "help", "home.js") });
copyFileSync(join(root, "src", "help", "home.html"), join(out_dir, "help", "home.html"));
// The two own pages link the page base sheet and the shared layout sheet from their folders. The look sheet comes from `overlay/ui_style/<look>/pages.css` (`follow_ui_style_pages`).
for (const dir of ["options", "help"]) for (const [from, name] of [[join(root, "vendor", "desertfox", "page_base.css"), "page_base.css"], [join(root, "src", "shared", "page_layout.css"), "page_layout.css"]]) copyFileSync(from, join(out_dir, dir, name));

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

if (message_display_bytes > CONTENT_MAX_BYTES) {
    console.error(`build: content/message_display.js is ${message_display_bytes} bytes, over the ${CONTENT_MAX_BYTES} byte message script budget`);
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

execFileSync("zip", ["-q", "-X", "-D", "-r", "desertbird.xpi", "manifest.json", "background.js", "experiment", "content", "options", "overlay", "help", "popup", "grant", "start", "icons", "vendor"], { cwd: out_dir });
console.log(`build: ${out_dir} (${[...parent_sizes.map(([name, bytes]) => `${name}.js ${bytes} bytes`), ...actor_sizes.map(([actor, bytes]) => `${actor.name}.sys.mjs ${bytes} bytes`), `content/key_matcher.js ${content_key_matcher_bytes} bytes`, `message_display.js ${message_display_bytes} bytes`, `page_keys.js ${page_keys_bytes} bytes`, `compose_keys.js ${compose_keys_bytes} bytes`].join(", ")})`);
