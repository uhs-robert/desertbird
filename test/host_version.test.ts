import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOST_INSTALL_COMMAND, HOST_TARGET_VERSION, is_host_outdated, readable_host_version } from "../src/shared/host_version.ts";

const root = join(import.meta.dirname, "..");
const file = (path: string) => readFileSync(join(root, path), "utf8");

test("the wanted host version is the one the install script pins", () => {
    assert.equal(HOST_TARGET_VERSION, /^desertfox_version="(.+)"$/m.exec(file("tools/install_host.sh"))?.[1]);
});

test("the shown command is the README's line and the script's own", () => {
    const readme_lines = file("README.md").split("\n").filter((line) => line.includes("install_host.sh |")).map((line) => line.trim());
    assert.deepEqual(readme_lines, [HOST_INSTALL_COMMAND]);
    assert.ok(file("tools/install_host.sh").includes(`#   ${HOST_INSTALL_COMMAND}\n`));
});

test("an older, missing or malformed version is outdated, and an equal, newer or development one is not", () => {
    const [major, minor, patch] = HOST_TARGET_VERSION.split(".").map(Number) as [number, number, number];
    const outdated = (version: unknown) => is_host_outdated(readable_host_version(version));
    for (const older of ["0.1.22", `${major}.${minor - 1}.99`, `${major - 1}.99.99`]) assert.equal(outdated(older), true, older);
    for (const not_older of [HOST_TARGET_VERSION, `${HOST_TARGET_VERSION}.1`, `${major}.${minor}.${patch + 1}`, `${major}.${minor + 10}.0`, `${major + 1}.0.0`, "dev"]) assert.equal(outdated(not_older), false, not_older);
    for (const unreadable of [undefined, null, 7, {}, "", "1.2", "1.2.x", "v1.3.0", "9.9.9\n", "9".repeat(20)]) {
        assert.equal(readable_host_version(unreadable), null, String(unreadable));
        assert.equal(outdated(unreadable), true, String(unreadable));
    }
});
