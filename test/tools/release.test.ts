import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const TOOL = resolve(import.meta.dirname, "../../tools/release.ts");
const TAG = "v1.0.0";
// Spelled out, not imported: these are the addresses installed copies hold, and a change to them must fail here.
const UPDATE_URL = "https://github.com/uhs-robert/desertbird/releases/latest/download/updates.json";
const XPI_LINK = "https://github.com/uhs-robert/desertbird/releases/download/v1.0.0/desertbird-1.0.0.xpi";
const ID = "desertbird@uhs-robert";

const manifest_text = (gecko: Record<string, string> = {}, version = "1.0.0") =>
    JSON.stringify({ version, browser_specific_settings: { gecko: { id: ID, strict_min_version: "153.0", update_url: UPDATE_URL, ...gecko } } });
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

// `just` stands in for the check and the build. FAKE_FAIL names the recipe that fails.
const FAKE_JUST = `#!/usr/bin/env node
const fs = require("node:fs");
const recipe = process.argv[2];
if (process.env.FAKE_FAIL === recipe) process.exit(1);
if (recipe === "build") {
    fs.mkdirSync("dist", { recursive: true });
    fs.writeFileSync("dist/desertbird.xpi", fs.readFileSync("src/code.txt"));
    fs.copyFileSync("src/manifest.json", "dist/manifest.json");
    if (process.env.LATEST_AFTER_BUILD) fs.writeFileSync(process.env.GH_STATE, JSON.stringify({ release: null, latest: process.env.LATEST_AFTER_BUILD, calls: [] }));
}
`;

// `gh` keeps one release in the JSON file GH_STATE, with the tag of the latest one, and logs every call that changes it. The assets of a published release are kept beside it, for `curl` to serve.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const [area, verb, tag, ...rest] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.GH_STATE, "utf8"));
const fail = (text) => { console.error(text); process.exit(1); };
if (area === "auth") process.exit(0);
if (verb === "view" && tag === "--json") {
    if (process.env.FAKE_FAIL === "latest_lookup") fail("HTTP 502");
    if (!state.latest) fail("release not found");
    console.log(JSON.stringify({ tagName: state.latest }));
    process.exit(0);
}
if (verb === "view") {
    if (state.release === null) fail("release not found");
    console.log(JSON.stringify(state.release));
    process.exit(0);
}
state.calls.push(process.argv.slice(2));
if (verb === "delete") state.release = null;
if (verb === "create") {
    if (state.release !== null) fail("a release for this tag exists");
    const files = rest.slice(0, rest.indexOf("--verify-tag"));
    const assets = files.map((file) => ({ name: path.basename(file) }));
    if (process.env.FAKE_FAIL === "create_draft") state.release = { isDraft: true, assets: assets.slice(0, 1) };
    else if (process.env.FAKE_FAIL !== "create") {
        state.release = { isDraft: false, assets };
        const published = path.join(process.env.GH_STATE + ".assets", tag);
        fs.mkdirSync(published, { recursive: true });
        for (const file of files) fs.copyFileSync(file, path.join(published, path.basename(file)));
        if (rest.includes("--latest")) state.latest = tag;
    }
}
fs.writeFileSync(process.env.GH_STATE, JSON.stringify(state));
if (String(process.env.FAKE_FAIL).startsWith("create")) fail("HTTP 502");
`;

// `curl` serves the published assets at their public addresses. FAKE_CURL names what is wrong with them: `down`, `stale <n>` (the previous updates.json for the first n fetches), `not_json`, `body <json>`, `entry <json>` (fields laid over the published entry), `other_xpi` or `no_xpi`.
const FAKE_CURL = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const url = args.at(-1);
const destination = args[args.indexOf("--output") + 1];
const [mode, ...words] = String(process.env.FAKE_CURL || "").split(" ");
const value = words.join(" ");
const log = process.env.GH_STATE + ".curl";
fs.appendFileSync(log, url + "\\n");
const fail = (code, text) => { console.error(text); process.exit(code); };
if (mode === "down") fail(6, "Could not resolve host");
const state = JSON.parse(fs.readFileSync(process.env.GH_STATE, "utf8"));
const match = /releases\\/(?:latest\\/download|download\\/([^/]+))\\/([^/]+)$/.exec(url);
const file = path.join(process.env.GH_STATE + ".assets", match[1] || state.latest || "none", match[2]);
if (match[2] === "updates.json") {
    const fetches = fs.readFileSync(log, "utf8").split("\\n").filter((line) => line.endsWith("updates.json")).length;
    if (mode === "stale" && fetches <= Number(value)) {
        fs.writeFileSync(destination, JSON.stringify({ addons: { "desertbird@uhs-robert": { updates: [{ version: "0.9.0" }] } } }));
        process.exit(0);
    }
    if (mode === "not_json") { fs.writeFileSync(destination, "<html>"); process.exit(0); }
    if (mode === "body") { fs.writeFileSync(destination, value); process.exit(0); }
    if (mode === "entry") {
        const published = JSON.parse(fs.readFileSync(file, "utf8"));
        Object.assign(published.addons["desertbird@uhs-robert"].updates[0], JSON.parse(value));
        fs.writeFileSync(destination, JSON.stringify(published));
        process.exit(0);
    }
}
if (!fs.existsSync(file) || (mode === "no_xpi" && file.endsWith(".xpi"))) fail(22, "The requested URL returned error: 404");
fs.copyFileSync(file, destination);
if (mode === "other_xpi" && file.endsWith(".xpi")) fs.appendFileSync(destination, "x");
`;

function scratch_repo(t: TestContext) {
    const root = mkdtempSync(join(tmpdir(), "release-test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const [repo, origin, bin, gh_state] = [join(root, "repo"), join(root, "origin.git"), join(root, "bin"), join(root, "gh.json")];
    const env = { ...process.env, PATH: `${bin}:${process.env["PATH"]}`, GH_STATE: gh_state, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", RELEASE_FROM: root, RELEASE_DRY_RUN: "" };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const write = (path: string, text: string) => writeFileSync(join(root, path), text);

    for (const dir of [bin, join(repo, "src")]) mkdirSync(dir, { recursive: true });
    for (const [name, script] of [["just", FAKE_JUST], ["gh", FAKE_GH], ["curl", FAKE_CURL], ["sleep", "#!/bin/sh\n"]] as const) {
        write(`bin/${name}`, script);
        chmodSync(join(bin, name), 0o755);
    }
    write("gh.json", JSON.stringify({ release: null, latest: "v0.9.0", calls: [] }));
    write("notes.md", "First release.\n");
    write("repo/src/manifest.json", manifest_text());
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
        gh: () => JSON.parse(readFileSync(gh_state, "utf8")) as { release: unknown; latest?: string; calls: string[][] },
        fetched: () => (existsSync(`${gh_state}.curl`) ? readFileSync(`${gh_state}.curl`, "utf8").split("\n").filter(Boolean) : []),
        /** Runs the indented commands of a refusal as a person would paste them. */
        finish: (advice: string) => execFileSync("bash", ["-euc", advice.split("\n").filter((line) => line.startsWith("  ")).join("\n")], { cwd: repo, env, stdio: "pipe" }),
        set_release: (release: unknown) => write("gh.json", JSON.stringify({ release, latest: "v0.9.0", calls: [] })),
        set_latest: (latest: string) => write("gh.json", JSON.stringify({ release: null, latest, calls: [] })),
        /** Commits a change to the checkout and pushes it, so a run sees a clean main. */
        commit: (path: string, text: string) => {
            write(`repo/${path}`, text);
            git("commit", "--quiet", "-am", "change");
            git("push", "--quiet", "origin", "main");
        },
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

const updates_of = (scratch: Scratch, dir: string) => JSON.parse(readFileSync(join(scratch.repo, dir, "updates.json"), "utf8")) as unknown;
const expected_updates = (xpi_content: string) => ({ addons: { [ID]: { updates: [{ version: "1.0.0", update_link: XPI_LINK, update_hash: `sha256:${sha256(xpi_content)}`, applications: { gecko: { strict_min_version: "153.0" } } }] } } });

test("a release tags the commit, pushes the tag, uploads the three files at once and checks what installed copies get", (t) => {
    const scratch = scratch_repo(t);
    const result = scratch.release();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(scratch.remote_tag(), scratch.head);
    const xpi = `${scratch.dir}/desertbird-1.0.0.xpi`;
    assert.deepEqual(scratch.gh().calls, [["release", "create", TAG, xpi, `${xpi}.sha256`, `${scratch.dir}/updates.json`, "--verify-tag", "--latest", "--title", TAG, "--notes-file", `${scratch.dir}/notes.md`]]);
    assert.equal(readFileSync(join(scratch.repo, `${xpi}.sha256`), "utf8"), `${sha256("committed code")}  desertbird-1.0.0.xpi\n`);
    assert.deepEqual(updates_of(scratch, scratch.dir), expected_updates("committed code"));
    assert.match(result.stdout, /checked: installed copies are offered 1\.0\.0/);
    assert.deepEqual(scratch.fetched(), [UPDATE_URL, XPI_LINK]);
});

test("a dry run builds and prints the commands and changes nothing outside", (t) => {
    const scratch = scratch_repo(t);
    const result = scratch.release({ RELEASE_DRY_RUN: "1" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /git push origin refs\/tags\/v1\.0\.0\n {2}gh release create v1\.0\.0 /);
    assert.ok(existsSync(join(scratch.repo, scratch.dir, "desertbird-1.0.0.xpi.sha256")));
    assert.match(result.stdout, / \S+\/updates\.json --verify-tag --latest /);
    assert.deepEqual(updates_of(scratch, scratch.dir), expected_updates("committed code"));
    assert.deepEqual(scratch.fetched(), []);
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
    assert.deepEqual(commands, [`  gh release create ${TAG} ${dir}/desertbird-1.0.0.xpi ${dir}/desertbird-1.0.0.xpi.sha256 ${dir}/updates.json --verify-tag --latest --title ${TAG} --notes-file ${dir}/notes.md`]);
    assert.match(result.stderr, /run 'just release <notes file>' again, which checks/);
    assert.deepEqual(updates_of(scratch, dir), expected_updates("tagged code"));
    assert.equal(readFileSync(join(scratch.repo, dir, "desertbird-1.0.0.xpi"), "utf8"), "tagged code");
    assert.deepEqual(scratch.gh().calls, []);

    scratch.finish(result.stderr);
    execFileSync("sha256sum", ["--check", "--quiet", "desertbird-1.0.0.xpi.sha256"], { cwd: join(scratch.repo, dir) });
    assert.match(scratch.release().stdout, /checked:/);
    assert.deepEqual(scratch.gh().release, { isDraft: false, assets: [{ name: "desertbird-1.0.0.xpi" }, { name: "desertbird-1.0.0.xpi.sha256" }, { name: "updates.json" }] });
    assert.equal(scratch.remote_tag(), tagged);
    assert.equal(scratch.git("tag", "--list"), "");
});

test("a refused tag push prints the push and the create, and they finish the release", (t) => {
    const scratch = scratch_repo(t);
    const hook = join(scratch.origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const result = scratch.release();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /git push origin refs\/tags\/v1\.0\.0\n {2}gh release create v1\.0\.0 \S+\.xpi \S+\.sha256 \S+\/updates\.json --verify-tag --latest/);
    assert.deepEqual(scratch.gh().calls, []);
    rmSync(hook);
    scratch.finish(result.stderr);
    assert.equal(scratch.remote_tag(), scratch.head);
    assert.equal(scratch.gh().calls.length, 1);
});

test("a failed release creation leaves the tag, and has the person look for a draft before creating", (t) => {
    const scratch = scratch_repo(t);
    const expected = `gh release create ${TAG} ${scratch.dir}/desertbird-1.0.0.xpi ${scratch.dir}/desertbird-1.0.0.xpi.sha256 ${scratch.dir}/updates.json --verify-tag --latest --title ${TAG} --notes-file ${scratch.dir}/notes.md`;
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
    assert.match(result.stderr, /\n {2}gh release delete v1\.0\.0 --yes\n {2}gh release create v1\.0\.0 \S+\.xpi \S+\.sha256 \S+\/updates\.json /);
    assert.equal(scratch.gh().latest, "v0.9.0", "a draft is never what installed copies read");
    scratch.finish(result.stderr);
    assert.match(scratch.release().stdout, /checked:/);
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

test("a manifest with a missing or different update_url refuses before anything is tagged", (t) => {
    for (const update_url of ["", UPDATE_URL.replace("latest/download", "download/v1.0.0")]) {
        const scratch = scratch_repo(t);
        const gecko = { id: ID, strict_min_version: "153.0", ...(update_url && { update_url }) };
        scratch.commit("src/manifest.json", JSON.stringify({ version: "1.0.0", browser_specific_settings: { gecko } }));
        assert_refused(scratch, scratch.release(), /the built manifest has update_url/);
    }
});

test("a version that is not higher than the latest release refuses", (t) => {
    const scratch = scratch_repo(t);
    for (const latest of ["v1.0.0", "v1.2.0", "v10.0.0"]) {
        scratch.set_latest(latest);
        assert_refused(scratch, scratch.release(), /is not higher than the latest release/);
    }
    scratch.write("gh.json", JSON.stringify({ release: null, calls: [] }));
    assert_refused(scratch, scratch.release(), /could not look up the latest release: release not found/);
    scratch.set_latest("nightly");
    assert_refused(scratch, scratch.release(), /the latest release is 'nightly'/);
    assert_refused(scratch, scratch.release({ FAKE_FAIL: "latest_lookup" }), /could not look up the latest release/);
});

test("versions compare as numbers, not as text", (t) => {
    const scratch = scratch_repo(t);
    scratch.write("repo/package.json", '{"version":"1.10.0"}');
    scratch.write("repo/src/manifest.json", manifest_text({}, "1.10.0"));
    scratch.git("commit", "--quiet", "-am", "1.10.0");
    scratch.git("push", "--quiet", "origin", "main");
    scratch.set_latest("v1.9.0");
    const result = scratch.release();
    assert.equal(result.status, 0, result.stderr);
});

test("a release that comes out during the build stops this one before its tag", (t) => {
    const scratch = scratch_repo(t);
    assert_refused(scratch, scratch.release({ LATEST_AFTER_BUILD: "v1.2.0" }), /not higher than the latest release 1\.2\.0/);
});

test("a stopped release is not finished once a later one is out", (t) => {
    const scratch = scratch_repo(t);
    scratch.git("push", "--quiet", "origin", `HEAD:refs/tags/${TAG}`);
    scratch.set_latest("v1.1.0");
    const result = scratch.release();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not higher than the latest release 1\.1\.0/);
    assert.ok(!result.stderr.includes("gh release create"), result.stderr);
});

test("a rebuild that fails leaves no updates.json for an earlier printed command to upload", (t) => {
    const scratch = scratch_repo(t);
    assert.equal(scratch.release({ FAKE_FAIL: "create" }).status, 1);
    assert.equal(scratch.release({ FAKE_FAIL: "build" }).status, 1);
    for (const name of ["desertbird-1.0.0.xpi", "desertbird-1.0.0.xpi.sha256", "updates.json"]) assert.ok(!existsSync(join(scratch.repo, scratch.dir, name)), name);
});

test("a release that GitHub serves late passes the check after waiting", (t) => {
    const scratch = scratch_repo(t);
    const result = scratch.release({ FAKE_CURL: "stale 2" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /checked:/);
});

function assert_not_checked_out(t: TestContext, mode: string, reason: RegExp) {
    const scratch = scratch_repo(t);
    const result = scratch.release({ FAKE_CURL: mode });
    assert.equal(result.status, 1, mode);
    assert.match(result.stderr, reason, mode);
    assert.match(result.stderr, /gh release edit v1\.0\.0 --prerelease --latest=false/, mode);
    assert.ok(!result.stdout.includes("checked:"), mode);
    assert.deepEqual(scratch.gh().calls.map(([, verb]) => verb), ["create"], mode);
    assert.equal(scratch.remote_tag(), scratch.head);
}

// GitHub being slow and a file being gone look the same from here.
test("a release that cannot be confirmed within the wait says to run again before withdrawing it", (t) => {
    const cases: [string, RegExp][] = [
        ["stale 100", /offers 0\.9\.0/],
        ["no_xpi", /could not fetch .*\.xpi: .*404/],
        ["down", /could not fetch .*updates\.json/],
    ];
    for (const [mode, reason] of cases) {
        assert_not_checked_out(t, mode, new RegExp(`could not be confirmed within the wait: .*${reason.source}.*\\n.*again in a few minutes.*If that run does not print `));
    }
});

test("published files that do not match the release say so and change nothing", (t) => {
    const cases: [string, RegExp][] = [
        ["not_json", /is not JSON/],
        ["body null", /no list of updates/],
        [`body {"addons":{"${ID}":{"updates":{}}}}`, /no list of updates/],
        [`body {"addons":{"${ID}":{"updates":[null]}}}`, /no list of updates/],
        ['entry {"version":"1.2.0"}', /offers 1\.2\.0, not 1\.0\.0/],
        ['entry {"update_link":"https://example.invalid/x.xpi"}', /names https:\/\/example\.invalid/],
        ['entry {"applications":{}}', /strict_min_version/],
        ['entry {"applications":{"gecko":{"strict_min_version":"999.0"}}}', /strict_min_version 999\.0, not 153\.0/],
        ["other_xpi", /the published xpi is sha256:/],
    ];
    for (const [mode, reason] of cases) assert_not_checked_out(t, mode, new RegExp(`do NOT get .*${reason.source}`));
});

test("a failure gh reports after GitHub has published is checked like a release", (t) => {
    const scratch = scratch_repo(t);
    const result = scratch.release({ FAKE_FAIL: "create_after_publish" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /gh reported a failure, but v1\.0\.0 is published/);
    assert.match(result.stdout, /checked:/);
});

test("running again on a published release checks the published files against each other", (t) => {
    const scratch = scratch_repo(t);
    assert.equal(scratch.release().status, 0);
    // A later build of the same commit has other bytes, which must not count as a mismatch.
    const again = scratch.release();
    assert.equal(again.status, 1);
    assert.match(again.stdout, /checked:/);
    assert.match(again.stderr, /already released/);
    const broken = scratch.release({ FAKE_CURL: "other_xpi" });
    assert.match(broken.stderr, /do NOT get/);
    assert.equal(scratch.gh().calls.length, 1);
});

test("running again on a published release that is not the latest one says the check was skipped", (t) => {
    const scratch = scratch_repo(t);
    scratch.write("gh.json", JSON.stringify({ release: { isDraft: false }, latest: "v0.9.0", calls: [] }));
    scratch.git("push", "--quiet", "origin", `HEAD:refs/tags/${TAG}`);
    const result = scratch.release();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not checked: the latest release is 0\.9\.0, so installed copies read that one/);
    assert.deepEqual(scratch.fetched(), []);
});

test("the advice to withdraw names the line that a passing rerun prints", (t) => {
    const scratch = scratch_repo(t);
    const quoted = /If that run does not print '([^']+)'/.exec(scratch.release({ FAKE_CURL: "down" }).stderr)?.[1];
    assert.ok(quoted);
    const again = scratch.release();
    assert.equal(again.status, 1);
    assert.ok(again.stdout.includes(quoted), again.stdout);
});

test("a rerun holds a published release against the manifest of its tag, not of the checkout", (t) => {
    const scratch = scratch_repo(t);
    assert.equal(scratch.release().status, 0);
    scratch.commit("src/manifest.json", manifest_text({ strict_min_version: "200.0" }));
    const again = scratch.release();
    assert.match(again.stdout, /checked:/, again.stderr);
    assert.doesNotMatch(again.stderr, /do NOT get/);
});
