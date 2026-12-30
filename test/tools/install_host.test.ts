// Drives tools/install_host.sh as `curl | sh` does, offline. A stub curl serves a stand-in DesertFox release, and the
// copy under test has its four pinned hashes rewritten to match it. PATH holds only the tools named here, so the
// result never depends on the terminals and editors of the machine.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

const SCRIPT = readFileSync("tools/install_host.sh", "utf8");
const PINNED_VERSION = /^desertfox_version="(.+)"$/m.exec(SCRIPT)![1]!;
const SYSTEM_TOOLS = ["sh", "cat", "cp", "flock", "head", "mkdir", "mktemp", "python3", "rm", "sed", "sha256sum", "sort", "tail"];
const HOST_SCRIPT_NAMES = ["desertfox-host", "desertfox-bridge", "desertfox"];

const host_script = (version: string) => `#!/usr/bin/env python3\nRELEASE_VERSION = "${version}"\n`;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// Stands in for DesertFox's install.sh: it records its arguments and anything left on stdin, refuses a script that
// differs from the hash it was given, and only then writes the hosts and the manifest.
const FAKE_INSTALL = `set -eu
echo "$*" >"$HOME/install_args"
cat >"$HOME/install_stdin"
version=$1
shift
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
while [ $# -gt 0 ]; do
    name=\${2%%=*}
    curl -fsSL "https://github.com/uhs-robert/desertfox/releases/download/v$version/$name" -o "$work/$name"
    echo "\${2#*=}  $work/$name" | sha256sum -c >/dev/null 2>&1 || exit 1
    shift 2
done
data="\${XDG_DATA_HOME:-$HOME/.local/share}/desertfox"
mkdir -p "$data" "$HOME/.mozilla/native-messaging-hosts"
cp "$work"/desertfox* "$data/"
echo '{}' >"$HOME/.mozilla/native-messaging-hosts/desertbird_host.json"
`;

const release_assets: Record<string, string> = {
    "install.sh": FAKE_INSTALL,
    ...Object.fromEntries(HOST_SCRIPT_NAMES.map((name) => [name, host_script(PINNED_VERSION)])),
};

function pinned_to_fakes(script: string): string {
    const pins = { install_sha256: "install.sh", host_sha256: "desertfox-host", bridge_sha256: "desertfox-bridge", cli_sha256: "desertfox" };
    return Object.entries(pins).reduce((text, [variable, asset]) => text.replace(new RegExp(`^${variable}=".*"$`, "m"), `${variable}="${sha256(release_assets[asset]!)}"`), script);
}

function write_program(path: string, body: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
}

type Setup = { programs?: readonly string[]; without?: readonly string[]; assets?: Record<string, string> };

function sandbox(context: TestContext, { programs = ["foot", "nvim"], without = [], assets = {} }: Setup = {}) {
    const root = mkdtempSync(join(tmpdir(), "install-host-"));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const folders = Object.fromEntries(["bin", "home", "config", "data", "state", "tmp", "release"].map((name) => [name, join(root, name)])) as Record<"bin" | "home" | "config" | "data" | "state" | "tmp" | "release", string>;
    for (const folder of Object.values(folders)) mkdirSync(folder);
    for (const [name, text] of Object.entries({ ...release_assets, ...assets })) writeFileSync(join(folders.release, name), text);
    for (const tool of SYSTEM_TOOLS.filter((name) => !without.includes(name))) {
        symlinkSync(execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), join(folders.bin, tool));
    }
    write_program(join(folders.bin, "curl"), `echo "$2" >>'${root}/curl_log'\ncp '${folders.release}'/"\${2##*/}" "$4"`);
    for (const program of programs) write_program(join(folders.bin, program), "exit 0");

    const editor_toml = join(folders.config, "desertfox/editor.toml");
    const run = (env: Record<string, string> = {}, script = pinned_to_fakes(SCRIPT)) =>
        spawnSync(join(folders.bin, "sh"), [], {
            input: script,
            encoding: "utf8",
            env: { PATH: folders.bin, HOME: folders.home, XDG_CONFIG_HOME: folders.config, XDG_DATA_HOME: folders.data, XDG_STATE_HOME: folders.state, TMPDIR: folders.tmp, ...env },
        });
    return {
        ...folders,
        root,
        editor_toml,
        run,
        host_path: join(folders.data, "desertfox/desertfox-host"),
        downloads: () => (existsSync(join(root, "curl_log")) ? readFileSync(join(root, "curl_log"), "utf8").trim().split("\n") : []),
        argv: (key = "argv") => JSON.parse(new RegExp(`^${key} = (.*)$`, "m").exec(readFileSync(editor_toml, "utf8"))![1]!) as string[],
    };
}

function install_old_host(box: ReturnType<typeof sandbox>, text: string, file = box.host_path): void {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
}

test("installs the pinned release and writes a starter editor.toml", (context) => {
    const box = sandbox(context);
    const result = box.run();
    assert.equal(result.status, 0, result.stderr);
    const hashes = HOST_SCRIPT_NAMES.map((name) => `--sha256 ${name}=${sha256(release_assets[name]!)}`).join(" ");
    assert.equal(readFileSync(join(box.home, "install_args"), "utf8"), `${PINNED_VERSION} ${hashes}\n`);
    assert.equal(readFileSync(join(box.home, "install_stdin"), "utf8"), "", "install.sh could read the piped script");
    assert.ok(existsSync(box.host_path));
    assert.deepEqual(box.argv(), [join(box.bin, "foot"), "--app-id", "desertfox-editor", join(box.bin, "nvim"), "-n", "-c", "set noundofile nobackup", "-c", "autocmd BufWritePost <buffer> quit", "{file}"]);
    assert.deepEqual(box.argv("insert_argv"), ["-c", "normal! G", "-c", "startinsert!"]);
    assert.match(result.stdout, /Ctrl\+E opens nvim in foot/);
    assert.deepEqual(readdirSync(box.tmp), []);
});

test("a changed install.sh is not run", (context) => {
    const box = sandbox(context, { assets: { "install.sh": `${FAKE_INSTALL}\n# changed` } });
    const result = box.run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match its pinned hash/);
    assert.deepEqual(readdirSync(box.home), []);
    assert.ok(!existsSync(box.editor_toml));
    assert.deepEqual(readdirSync(box.tmp), []);
});

test("a changed host script stops the run before the editor step", (context) => {
    const box = sandbox(context, { assets: { "desertfox-bridge": "#!/usr/bin/env python3\n# changed\n" } });
    const result = box.run();
    assert.notEqual(result.status, 0);
    assert.ok(!existsSync(box.host_path));
    assert.ok(!existsSync(box.editor_toml));
    assert.deepEqual(readdirSync(box.tmp), []);
});

for (const [installed, file] of [["99.0.0", "desertfox-host"], [`${PINNED_VERSION}.1`, "desertfox-host"], ["99.0.0", "desertfox-bridge"], ["dev", "desertfox-host"], ["nightly", "desertfox-host"]] as const) {
    test(`a ${file} of version ${installed} is left alone`, (context) => {
        const box = sandbox(context);
        const host_file = join(dirname(box.host_path), file);
        install_old_host(box, host_script(installed), host_file);
        const result = box.run();
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /left alone/);
        assert.deepEqual(box.downloads(), []);
        assert.equal(readFileSync(host_file, "utf8"), host_script(installed));
        assert.ok(existsSync(box.editor_toml));
    });
}

for (const [label, text] of [["an older version", host_script("0.9.9")], ["the pinned version", host_script(PINNED_VERSION)], ["no version stamp", "#!/usr/bin/env python3\n"]] as const) {
    test(`a host with ${label} is installed over`, (context) => {
        const box = sandbox(context);
        install_old_host(box, text);
        const result = box.run();
        assert.equal(result.status, 0, result.stderr);
        assert.equal(readFileSync(box.host_path, "utf8"), host_script(PINNED_VERSION));
    });
}

test("an existing editor.toml is kept", (context) => {
    const box = sandbox(context);
    mkdirSync(dirname(box.editor_toml), { recursive: true });
    writeFileSync(box.editor_toml, "mine\n");
    const result = box.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(box.editor_toml, "utf8"), "mine\n");
});

test("a dangling editor.toml link is kept and not written through", (context) => {
    const box = sandbox(context);
    const target = join(box.root, "dotfiles.toml");
    mkdirSync(dirname(box.editor_toml), { recursive: true });
    symlinkSync(target, box.editor_toml);
    const result = box.run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Kept your/);
    assert.ok(!existsSync(target));
});

for (const [label, programs] of [["no known editor", ["foot", "hx"]], ["no known terminal", ["nvim", "alacritty"]]] as const) {
    test(`with ${label} it prints the manual step and writes nothing`, (context) => {
        const box = sandbox(context, { programs });
        const result = box.run({ VISUAL: "hx", TERMINAL: "alacritty" });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /create .*editor\.toml yourself/);
        assert.ok(!existsSync(box.editor_toml));
    });
}

test("kitty and ghostty get their own flags", (context) => {
    for (const [terminal, flags] of [
        ["kitty", ["--class", "desertfox-editor"]],
        ["ghostty", ["--gtk-single-instance=false", "--wait-after-command=false", "--class=desertfox.editor", "-e"]],
    ] as const) {
        const box = sandbox(context, { programs: [terminal, "vim"] });
        assert.equal(box.run().status, 0);
        assert.deepEqual(box.argv().slice(0, flags.length + 3), [join(box.bin, terminal), ...flags, join(box.bin, "vim"), "-n"]);
    }
});

test("TERMINAL, VISUAL and EDITOR pick among the known programs", (context) => {
    const box = sandbox(context, { programs: ["foot", "kitty", "nvim", "vim"] });
    assert.equal(box.run({ TERMINAL: "kitty", VISUAL: "code -w", EDITOR: "vim -u NONE" }).status, 0);
    assert.deepEqual([box.argv()[0], box.argv()[3]], [join(box.bin, "kitty"), join(box.bin, "vim")]);
});

// Thunderbird started from the desktop may not have the shell's PATH.
test("editor.toml names each program by the path it was found at, links unfollowed", (context) => {
    const box = sandbox(context, { programs: ["foot"] });
    const shims = join(box.root, "shims");
    write_program(join(box.root, "cellar/nvim-1.0"), "exit 0");
    mkdirSync(shims);
    symlinkSync(join(box.root, "cellar/nvim-1.0"), join(shims, "nvim"));
    assert.equal(box.run({ PATH: `${shims}:${box.bin}` }).status, 0);
    assert.deepEqual([box.argv()[0], box.argv()[3]], [join(box.bin, "foot"), join(shims, "nvim")]);
});

test("a kept host names each missing DesertBird manifest and how to install the pinned one", (context) => {
    for (const present of [[], ["desertbird_host"], ["desertbird_bridge"], ["desertbird_host", "desertbird_bridge"]]) {
        const box = sandbox(context);
        install_old_host(box, host_script("99.0.0"));
        for (const name of present) install_old_host(box, "{}", join(box.home, ".mozilla/native-messaging-hosts", `${name}.json`));
        const { stdout } = box.run();
        for (const name of ["desertbird_host", "desertbird_bridge"]) assert.equal(stdout.includes(`${name}.json is missing`), !present.includes(name), stdout);
        const data = join(box.data, "desertfox");
        assert.equal(stdout.includes(`rm -f '${data}/desertfox-host' '${data}/desertfox-bridge'`), present.length < 2, stdout);
        assert.equal(stdout.includes(`older version ${PINNED_VERSION}`), present.length < 2, stdout);
    }
});

test("a missing tool is named before anything is downloaded", (context) => {
    const box = sandbox(context, { without: ["flock"] });
    const result = box.run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /flock is required/);
    assert.deepEqual(box.downloads(), []);
});

test("a download cut off at any line runs nothing", (context) => {
    const box = sandbox(context);
    const lines = pinned_to_fakes(SCRIPT).trimEnd().split("\n");
    assert.equal(lines.at(-1), "main </dev/null");
    for (let kept = 1; kept < lines.length; kept++) {
        box.run({}, lines.slice(0, kept).join("\n"));
    }
    assert.deepEqual(box.downloads(), []);
    assert.deepEqual(readdirSync(box.config), []);
});

test("the pins are four distinct SHA-256 values", () => {
    const pins = [...SCRIPT.matchAll(/^\w+_sha256="(.*)"$/gm)].map((match) => match[1]!);
    assert.equal(new Set(pins.filter((pin) => /^[0-9a-f]{64}$/.test(pin))).size, 4);
});

test("the README gives the command that runs this script", () => {
    assert.ok(readFileSync("README.md", "utf8").includes("curl -fsSL https://raw.githubusercontent.com/uhs-robert/desertbird/main/tools/install_host.sh | sh\n"));
});
