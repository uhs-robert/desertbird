// Drives tools/measure/fetch_thunderbird.sh offline. A stub curl hands over a tiny stand-in tarball and a stub
// sha256sum accepts it. PATH holds only the tools named here.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const SCRIPT = "tools/measure/fetch_thunderbird.sh";
const PINNED_VERSION = /^version=(.+)$/m.exec(readFileSync(SCRIPT, "utf8"))![1]!;
const APP_VERSION = PINNED_VERSION.replace(/esr$/, "");
const SYSTEM_TOOLS = ["sh", "cat", "cp", "mkdir", "mv", "rmdir", "sed", "tar"];
const UPDATES_OFF = { policies: { DisableAppUpdate: true } };

function write_program(path: string, body: string): void {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
}

function sandbox(context: TestContext) {
    const root = mkdtempSync(join(tmpdir(), "fetch-thunderbird-"));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const bin = join(root, "bin");
    const release = join(root, "release/thunderbird");
    mkdirSync(bin);
    mkdirSync(release, { recursive: true });
    write_program(join(release, "thunderbird"), "exit 0");
    writeFileSync(join(release, "application.ini"), `[App]\nVersion=${APP_VERSION}\n`);
    const tarball = join(root, "release.tar");
    execFileSync("tar", ["cf", tarball, "-C", join(root, "release"), "thunderbird"]);
    for (const tool of SYSTEM_TOOLS) symlinkSync(execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), join(bin, tool));
    symlinkSync(process.execPath, join(bin, "node"));
    write_program(join(bin, "curl"), `cp '${tarball}' "\${2##*/}"`);
    write_program(join(bin, "sha256sum"), "cat >/dev/null");

    const copy = join(root, "measure", `thunderbird-${PINNED_VERSION}`, "thunderbird");
    return {
        application_ini: join(copy, "application.ini"),
        policy_file: join(copy, "distribution/policies.json"),
        fetch: () => spawnSync(join(bin, "sh"), [SCRIPT], { encoding: "utf8", env: { PATH: bin, MEASURE_DIR: join(root, "measure") } }),
    };
}

const read_policy = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

test("a fresh fetch turns app updates off", (context) => {
    const box = sandbox(context);
    const result = box.fetch();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(read_policy(box.policy_file), UPDATES_OFF);
});

test("a rerun restores a missing policy", (context) => {
    const box = sandbox(context);
    box.fetch();
    rmSync(box.policy_file, { force: true });
    const result = box.fetch();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(read_policy(box.policy_file), UPDATES_OFF);
});

for (const [label, application_ini, found] of [["another version", "[App]\nVersion=999.0\n", "999.0"], ["no readable version", "[App]\n", "unknown"]] as const) {
    test(`a rerun on a copy with ${label} is refused and changes nothing`, (context) => {
        const box = sandbox(context);
        box.fetch();
        rmSync(box.policy_file, { force: true });
        writeFileSync(box.application_ini, application_ini);
        const result = box.fetch();
        assert.equal(result.status, 1, result.stdout);
        assert.ok(result.stderr.includes(`version ${found}, not the pinned ${PINNED_VERSION}`), result.stderr);
        assert.ok(!existsSync(box.policy_file));
        assert.equal(readFileSync(box.application_ini, "utf8"), application_ini);
    });
}
