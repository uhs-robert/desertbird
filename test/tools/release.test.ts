import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const TOOL = resolve(import.meta.dirname, "../../tools/release.ts");
const TAG = "v1.0.0";

// `just` stands in for the check and the build. FAKE_FAIL names the recipe that fails.
const FAKE_JUST = `#!/usr/bin/env node
const fs = require("node:fs");
const recipe = process.argv[2];
if (process.env.FAKE_FAIL === recipe) process.exit(1);
if (recipe === "build") {
    fs.mkdirSync("dist", { recursive: true });
    fs.writeFileSync("dist/desertbird.xpi", fs.readFileSync("src/code.txt"));
}
`;

// `gh` keeps one release in the JSON file GH_STATE and logs every call that changes it.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const [area, verb, tag, ...rest] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.GH_STATE, "utf8"));
const fail = (text) => { console.error(text); process.exit(1); };
if (area === "auth") process.exit(0);
if (verb === "view") {
    if (state.release === null) fail("release not found");
    console.log(JSON.stringify(state.release));
    process.exit(0);
}
state.calls.push(process.argv.slice(2));
if (verb === "delete") state.release = null;
if (verb === "create") {
    if (state.release !== null) fail("a release for this tag exists");
    const assets = rest.slice(0, rest.indexOf("--verify-tag")).map((file) => ({ name: path.basename(file) }));
    if (process.env.FAKE_FAIL === "create_draft") state.release = { isDraft: true, assets: assets.slice(0, 1) };
    else if (process.env.FAKE_FAIL !== "create") state.release = { isDraft: false, assets };
}
fs.writeFileSync(process.env.GH_STATE, JSON.stringify(state));
if (String(process.env.FAKE_FAIL).startsWith("create")) fail("HTTP 502");
`;

function scratch_repo(t: TestContext) {
    const root = mkdtempSync(join(tmpdir(), "release-test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const [repo, origin, bin, gh_state] = [join(root, "repo"), join(root, "origin.git"), join(root, "bin"), join(root, "gh.json")];
    const env = { ...process.env, PATH: `${bin}:${process.env["PATH"]}`, GH_STATE: gh_state, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", RELEASE_FROM: root, RELEASE_DRY_RUN: "" };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const write = (path: string, text: string) => writeFileSync(join(root, path), text);

    for (const dir of [bin, join(repo, "src")]) mkdirSync(dir, { recursive: true });
    for (const [name, script] of [["just", FAKE_JUST], ["gh", FAKE_GH]] as const) {
        write(`bin/${name}`, script);
        chmodSync(join(bin, name), 0o755);
    }
    write("gh.json", JSON.stringify({ release: null, calls: [] }));
    write("notes.md", "First release.\n");
    write("repo/src/manifest.json", '{"version":"1.0.0"}');
    write("repo/package.json", '{"version":"1.0.0"}');
    write("repo/src/code.txt", "committed code");
    write("repo/.gitignore", "/release-assets/\n/dist/\n");
    execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin], { env });
    git("init", "--quiet", "-b", "main");
    git("add", ".");
    git("commit", "--quiet", "-m", "start");
    git("remote", "add", "origin", origin);
    git("push", "--quiet", "origin", "main");

    const head = git("rev-parse", "HEAD");
    const dir = `release-assets/${TAG}-${head.slice(0, 7)}`;
    return {
        root, repo, origin, git, write, head, dir,
        release: (extra_env: Record<string, string> = {}, notes = "notes.md") => spawnSync(process.execPath, ["--no-warnings", TOOL, notes], { cwd: repo, env: { ...env, ...extra_env }, encoding: "utf8" }),
        gh: () => JSON.parse(readFileSync(gh_state, "utf8")) as { release: unknown; calls: string[][] },
        /** Runs the indented commands of a refusal as a person would paste them. */
        finish: (advice: string) => execFileSync("bash", ["-euc", advice.split("\n").filter((line) => line.startsWith("  ")).join("\n")], { cwd: repo, env, stdio: "pipe" }),
        set_release: (release: unknown) => write("gh.json", JSON.stringify({ release, calls: [] })),
        remote_tag: () => git("ls-remote", "origin", `refs/tags/${TAG}`).split("\t")[0],
    };
}

type Scratch = ReturnType<typeof scratch_repo>;

function assert_refused(scratch: Scratch, result: ReturnType<Scratch["release"]>, reason: RegExp) {
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, reason);
    assert.equal(scratch.git("tag", "--list"), "");
    assert.equal(scratch.remote_tag(), "");
    assert.deepEqual(scratch.gh().calls, []);
}

test("a release tags the commit, pushes the tag and uploads the xpi and its sha256", (t) => {
    const scratch = scratch_repo(t);
    const result = scratch.release();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(scratch.remote_tag(), scratch.head);
    const xpi = `${scratch.dir}/desertbird-1.0.0.xpi`;
    assert.deepEqual(scratch.gh().calls, [["release", "create", TAG, xpi, `${xpi}.sha256`, "--verify-tag", "--title", TAG, "--notes-file", `${scratch.dir}/notes.md`]]);
    const hash = createHash("sha256").update("committed code").digest("hex");
    assert.equal(readFileSync(join(scratch.repo, `${xpi}.sha256`), "utf8"), `${hash}  desertbird-1.0.0.xpi\n`);
});

test("a dry run builds and prints the commands and changes nothing outside", (t) => {
    const scratch = scratch_repo(t);
    const result = scratch.release({ RELEASE_DRY_RUN: "1" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /git push origin refs\/tags\/v1\.0\.0\n {2}gh release create v1\.0\.0 /);
    assert.ok(existsSync(join(scratch.repo, scratch.dir, "desertbird-1.0.0.xpi.sha256")));
    assert.equal(scratch.git("tag", "--list"), "");
    assert.equal(scratch.remote_tag(), "");
    assert.deepEqual(scratch.gh().calls, []);
});

test("an untracked file refuses", (t) => {
    const scratch = scratch_repo(t);
    scratch.write("repo/stray.txt", "x");
    assert_refused(scratch, scratch.release(), /uncommitted or untracked/);
});

test("a branch other than main refuses", (t) => {
    const scratch = scratch_repo(t);
    scratch.git("switch", "--quiet", "-c", "topic");
    assert_refused(scratch, scratch.release(), /'topic', not main/);
});

test("a main ahead of origin refuses", (t) => {
    const scratch = scratch_repo(t);
    scratch.git("commit", "--quiet", "--allow-empty", "-m", "local only");
    assert_refused(scratch, scratch.release(), /not level with origin\/main/);
});

test("versions that disagree refuse", (t) => {
    const scratch = scratch_repo(t);
    scratch.write("repo/package.json", '{"version":"1.0.1"}');
    assert_refused(scratch, scratch.release(), /They must agree/);
});

test("a missing or blank notes file refuses", (t) => {
    const scratch = scratch_repo(t);
    assert_refused(scratch, scratch.release({}, "absent.md"), /missing or empty/);
    scratch.write("notes.md", " \n");
    assert_refused(scratch, scratch.release(), /missing or empty/);
});

test("a failing check or build refuses", (t) => {
    const scratch = scratch_repo(t);
    for (const recipe of ["test", "build"]) {
        const result = scratch.release({ FAKE_FAIL: recipe });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /the check or build failed/);
        assert.equal(scratch.git("tag", "--list"), "");
        assert.deepEqual(scratch.gh().calls, []);
    }
});

test("an existing release without a tag refuses", (t) => {
    const scratch = scratch_repo(t);
    scratch.set_release({ isDraft: true, assets: [] });
    assert_refused(scratch, scratch.release(), /exists without a tag/);
});

test("a tag only on origin gets its files built from the tagged commit, and the printed command publishes them", (t) => {
    const scratch = scratch_repo(t);
    const other = join(scratch.root, "other");
    scratch.git("clone", "--quiet", scratch.origin, other);
    scratch.write("other/src/code.txt", "tagged code");
    scratch.git("-C", other, "commit", "--quiet", "-am", "tagged elsewhere");
    scratch.git("-C", other, "push", "--quiet", "origin", `HEAD:refs/tags/${TAG}`);
    const tagged = scratch.git("-C", other, "rev-parse", "HEAD");
    scratch.write("repo/src/code.txt", "uncommitted code");

    const result = scratch.release();
    assert.equal(result.status, 1);
    const dir = `release-assets/${TAG}-${tagged.slice(0, 7)}`;
    const commands = result.stderr.split("\n").filter((line) => line.startsWith("  "));
    assert.deepEqual(commands, [`  gh release create ${TAG} ${dir}/desertbird-1.0.0.xpi ${dir}/desertbird-1.0.0.xpi.sha256 --verify-tag --title ${TAG} --notes-file ${dir}/notes.md`]);
    assert.equal(readFileSync(join(scratch.repo, dir, "desertbird-1.0.0.xpi"), "utf8"), "tagged code");
    assert.deepEqual(scratch.gh().calls, []);

    scratch.finish(result.stderr);
    execFileSync("sha256sum", ["--check", "--quiet", "desertbird-1.0.0.xpi.sha256"], { cwd: join(scratch.repo, dir) });
    assert.deepEqual(scratch.gh().release, { isDraft: false, assets: [{ name: "desertbird-1.0.0.xpi" }, { name: "desertbird-1.0.0.xpi.sha256" }] });
    assert.equal(scratch.remote_tag(), tagged);
    assert.equal(scratch.git("tag", "--list"), "");
});

test("a refused tag push prints the push and the create, and they finish the release", (t) => {
    const scratch = scratch_repo(t);
    const hook = join(scratch.origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const result = scratch.release();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /git push origin refs\/tags\/v1\.0\.0\n {2}gh release create v1\.0\.0 \S+\.xpi \S+\.sha256 --verify-tag/);
    assert.deepEqual(scratch.gh().calls, []);
    rmSync(hook);
    scratch.finish(result.stderr);
    assert.equal(scratch.remote_tag(), scratch.head);
    assert.equal(scratch.gh().calls.length, 1);
});

test("a failed release creation leaves the tag, and has the person look for a draft before creating", (t) => {
    const scratch = scratch_repo(t);
    const expected = `gh release create ${TAG} ${scratch.dir}/desertbird-1.0.0.xpi ${scratch.dir}/desertbird-1.0.0.xpi.sha256 --verify-tag --title ${TAG} --notes-file ${scratch.dir}/notes.md`;
    for (const result of [scratch.release({ FAKE_FAIL: "create" }), scratch.release()]) {
        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes(expected), result.stderr);
        assert.match(result.stderr, /First look for a draft v1\.0\.0 in 'gh release list'/);
        assert.ok(!result.stderr.includes("git push"), result.stderr);
    }
    assert.equal(scratch.remote_tag(), scratch.head);
    assert.equal(scratch.gh().calls.length, 1);
});

test("a draft left behind is deleted, keeping the tag, and created again whole", (t) => {
    const scratch = scratch_repo(t);
    const result = scratch.release({ FAKE_FAIL: "create_draft" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\n {2}gh release delete v1\.0\.0 --yes\n {2}gh release create v1\.0\.0 \S+\.xpi \S+\.sha256 /);
    scratch.finish(result.stderr);
    assert.equal((scratch.gh().release as { isDraft: boolean }).isDraft, false);
    assert.equal(scratch.remote_tag(), scratch.head);
});

test("a published release has nothing to finish", (t) => {
    const scratch = scratch_repo(t);
    assert.equal(scratch.release().status, 0);
    const result = scratch.release();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /already released/);
    assert.equal(scratch.gh().calls.length, 1);
});
