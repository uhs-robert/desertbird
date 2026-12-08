import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ALLOW_KINDS, checkout_of, find_key_drift, load_desertfox_keys, ref_of, type AllowEntry } from "../../tools/check_key_parity.ts";

const keys = (...names: string[]) => new Set(names);
const entry = (kind: AllowEntry["kind"], ...names: string[]): AllowEntry => ({ keys: names, kind, reason: "a reason" });

test("matching tables and a listed difference on each side pass", () => {
    const problems = find_key_drift({
        desertfox: keys("j", "rr"),
        desertbird: keys("j", "gm"),
        allowed: [entry("desertfox_only", "rr"), entry("desertbird_only", "gm")],
    });
    assert.deepEqual(problems, []);
});

test("a key bound on one side only and not listed fails, naming the side", () => {
    const problems = find_key_drift({ desertfox: keys("j", "rr"), desertbird: keys("j", "gm"), allowed: [] });
    assert.deepEqual(problems, ["rr is bound in DesertFox only and not on the allow list", "gm is bound in DesertBird only and not on the allow list"]);
});

test("an entry that no longer differs is stale", () => {
    const problems = find_key_drift({ desertfox: keys("j", "rr"), desertbird: keys("j", "rr"), allowed: [entry("keep", "rr")] });
    assert.deepEqual(problems, ["rr is on the allow list but no longer differs (stale entry)"]);
});

test("an entry that names a key bound in neither table is stale", () => {
    const problems = find_key_drift({ desertfox: keys("j"), desertbird: keys("j"), allowed: [entry("owner", "zz")] });
    assert.deepEqual(problems, ["zz is on the allow list but no longer differs (stale entry)"]);
});

test("a one-sided kind on the wrong side fails", () => {
    const problems = find_key_drift({ desertfox: keys("rr"), desertbird: keys(), allowed: [entry("desertbird_only", "rr")] });
    assert.deepEqual(problems, ["rr is on the allow list as desertbird_only but only DesertFox binds it"]);
    const other = find_key_drift({ desertfox: keys(), desertbird: keys("gm"), allowed: [entry("desertfox_only", "gm")] });
    assert.deepEqual(other, ["gm is on the allow list as desertfox_only but only DesertBird binds it"]);
});

test("a key listed twice, an unknown kind and a blank reason fail", () => {
    const allowed = [entry("keep", "rr"), entry("owner", "rr"), { keys: ["gm"], kind: "made_up" as AllowEntry["kind"], reason: " " }];
    const problems = find_key_drift({ desertfox: keys("rr"), desertbird: keys("gm"), allowed });
    assert.ok(problems.includes("allow list names rr twice"));
    assert.ok(problems.some((line) => line.includes("kind made_up")));
    assert.ok(problems.some((line) => line.includes("gm has no reason")));
});

test("the allow list file is well formed and every entry has a reason", () => {
    const file = JSON.parse(readFileSync(join(import.meta.dirname, "../../tools/key_parity.json"), "utf8")) as { entries: AllowEntry[] };
    assert.ok(file.entries.length > 0);
    const problems = find_key_drift({ desertfox: new Set(), desertbird: new Set(), allowed: file.entries }).filter((line) => !line.endsWith("(stale entry)"));
    assert.deepEqual(problems, []);
    for (const one of file.entries) {
        assert.ok(ALLOW_KINDS.includes(one.kind), `kind of ${one.keys.join(" ")}`);
        assert.ok(one.keys.length > 0 && one.reason.length > 20, `reason of ${one.keys.join(" ")}`);
    }
});

test("--ref overrides the pin", () => {
    assert.equal(ref_of(["checkout"], "pin"), "pin");
    assert.equal(ref_of(["checkout", "--ref", "main"], "pin"), "main");
    assert.throws(() => ref_of(["--ref"], "pin"));
});

test("the checkout is found before or after --ref", () => {
    assert.equal(checkout_of(["dir"]), "dir");
    assert.equal(checkout_of(["dir", "--ref", "main"]), "dir");
    assert.equal(checkout_of(["--ref", "main", "dir"]), "dir");
    assert.equal(checkout_of(["--ref", "main"]), undefined);
    assert.equal(checkout_of([]), undefined);
});

test("the DesertFox keys are read from the commit and a null row is not a key", async () => {
    const repo = mkdtempSync(join(tmpdir(), "key-parity-fixture-"));
    try {
        const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
        mkdirSync(join(repo, "src/shared/keys"), { recursive: true });
        git("init", "-q");
        const table = join(repo, "src/shared/keys/default_keymap.ts");
        writeFileSync(table, "export const DEFAULT_KEYMAP = { normal: { j: { id: 'scroll' }, rr: { id: 'reload' }, x: null }, media: { m: { id: 'm' } } };\n");
        git("add", ".");
        git("commit", "-q", "-m", "pin");
        const pin = git("rev-parse", "HEAD").trim();
        writeFileSync(table, "export const DEFAULT_KEYMAP = { normal: { z: { id: 'z' } } };\n");
        assert.deepEqual([...(await load_desertfox_keys(repo, pin))].sort(), ["j", "rr"]);
    } finally {
        rmSync(repo, { recursive: true, force: true });
    }
});

test("without a checkout the script skips loudly and exits 0", () => {
    const script = join(import.meta.dirname, "../../tools/check_key_parity.ts");
    const env = { ...process.env };
    delete env.DESERTFOX_DIR;
    const result = spawnSync("node", ["--no-warnings", script], { env, encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.match(result.stderr, /SKIPPED/);
});
