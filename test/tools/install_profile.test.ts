import assert from "node:assert/strict";
import { test } from "node:test";
import { backup_file_name, backups_to_prune, backup_dir, default_profile_dirs, install_profile, Refusal, lock_holder_pid, start_argv, type InstallDeps } from "../../tools/install_profile.ts";

const HOME = "/home/fake";
const ROOT = `${HOME}/.thunderbird`;
const PROFILE = `${ROOT}/abc.default-default`;
const XPI = "/work/dist/desertbird.xpi";
const INSTALLS = "[F72D9E66FA3C07ED]\nDefault=abc.default-default\nLocked=1\n";

interface Fake {
  deps: InstallDeps;
  files: Map<string, string>;
  started: string[][];
  installed: string[];
  logs: string[];
}

function fake(options: { locks?: Record<string, string>; live_pids?: number[]; comms?: Record<number, string>; files?: Record<string, string>; env?: NodeJS.ProcessEnv; start_error?: string } = {}): Fake {
  const files = new Map<string, string>(Object.entries({ [`${ROOT}/installs.ini`]: INSTALLS, [PROFILE]: "", [XPI]: "new", ...options.files }));
  const started: string[][] = [];
  const installed: string[] = [];
  const logs: string[] = [];
  const deps: InstallDeps = {
    env: options.env ?? {},
    home: HOME,
    now_iso: () => "2026-12-07T10:00:00.000Z",
    read_text: (path) => files.get(path) ?? null,
    exists: (path) => files.has(path),
    read_lock: (profile_dir) => options.locks?.[profile_dir] ?? null,
    pid_alive: (pid) => options.live_pids?.includes(pid) ?? false,
    read_comm: (pid) => options.comms?.[pid] ?? null,
    gecko_id: () => "desertbird@example.invalid",
    replace_file: (from, to) => {
      installed.push(`${to}<-${from}`);
      files.set(to, files.get(from) ?? "");
    },
    copy_file: (from, to) => void files.set(to, files.get(from) ?? ""),
    make_dir: () => {},
    list_dir: (dir) => [...files.keys()].filter((path) => path.startsWith(`${dir}/`)).map((path) => path.slice(dir.length + 1)),
    remove_file: (path) => void files.delete(path),
    start_app: (argv) => (options.start_error ? Promise.reject(new Refusal(options.start_error)) : Promise.resolve(void started.push(argv))),
    log: (line) => void logs.push(line),
  };
  return { deps, files, started, installed, logs };
}

test("the default profiles come from the Default lines of installs.ini", async () => {
  assert.deepEqual(default_profile_dirs(INSTALLS, ROOT), [PROFILE]);
  assert.deepEqual(default_profile_dirs("[General]\n", ROOT), []);
});

test("the lock target names its holder by the pid after the plus sign", () => {
  assert.equal(lock_holder_pid("100.114.38.121:+3113147"), 3113147);
  assert.equal(lock_holder_pid(null), null);
  assert.equal(lock_holder_pid("garbage"), null);
});

test("no lock installs", async () => {
  const run = fake({ live_pids: [10] });
  await install_profile(["--xpi", XPI], run.deps);
  assert.equal(run.installed.length, 1);
});

test("a lock held by a live pid refuses, names the profile and pid, and changes nothing", async () => {
  const run = fake({ locks: { [PROFILE]: "10.0.0.1:+4242" }, live_pids: [4242], comms: { 4242: "betterbird-bin" } });
  await assert.rejects(install_profile(["--xpi", XPI], run.deps), (error: Error) => error instanceof Refusal && error.message.includes(PROFILE) && error.message.includes("4242"));
  assert.deepEqual(run.installed, []);
  assert.deepEqual(run.started, []);
});

test("a stale lock with a dead pid counts as free", async () => {
  const run = fake({ locks: { [PROFILE]: "10.0.0.1:+4242" }, live_pids: [7] });
  await install_profile(["--xpi", XPI], run.deps);
  assert.equal(run.installed.length, 1);
});

test("a lock whose live pid is not a Thunderbird family app counts as free", async () => {
  const run = fake({ locks: { [PROFILE]: "10.0.0.1:+4242" }, live_pids: [4242], comms: { 4242: "vim" } });
  await install_profile(["--xpi", XPI], run.deps);
  assert.equal(run.installed.length, 1);
});

test("a live lock on another profile does not refuse", async () => {
  const run = fake({ locks: { "/tmp/other/profile": "10.0.0.1:+4242" }, live_pids: [4242] });
  await install_profile(["--xpi", XPI], run.deps);
  assert.equal(run.installed.length, 1);
});

test("install backs up the old xpi outside the profile, installs and starts detached with -purgecaches", async () => {
  const installed_path = `${PROFILE}/extensions/desertbird@example.invalid.xpi`;
  const run = fake({ files: { [installed_path]: "old" }, env: { XDG_STATE_HOME: "/state" } });
  await install_profile(["--xpi", XPI], run.deps);
  const basename_hash = backup_dir("/state", PROFILE).split("/").pop();
  const backup = `/state/desertbird/install-profile/backups/${basename_hash}/${backup_file_name("desertbird@example.invalid", "2026-12-07T10:00:00.000Z")}`;
  assert.equal(run.files.get(backup), "old");
  assert.ok(!backup.startsWith(PROFILE));
  assert.equal(run.files.get(installed_path), "new");
  assert.deepEqual(run.started, [["betterbird", "-purgecaches", "-profile", PROFILE]]);
});

test("the backup folder defaults under ~/.local/state and the first install makes no backup", async () => {
  const run = fake();
  await install_profile(["--xpi", XPI, "--no-start"], run.deps);
  assert.ok(![...run.files.keys()].some((path) => path.includes("backups")));
  assert.deepEqual(run.started, []);
  const second = fake({ files: { [`${PROFILE}/extensions/desertbird@example.invalid.xpi`]: "old" } });
  await install_profile(["--xpi", XPI, "--no-start"], second.deps);
  assert.ok([...second.files.keys()].some((path) => path.startsWith(`${backup_dir(`${HOME}/.local/state`, PROFILE)}/`)));
});

test("prune keeps the newest five backups", async () => {
  const names = ["a-01.xpi", "a-02.xpi", "a-03.xpi", "a-04.xpi", "a-05.xpi", "a-06.xpi", "a-07.xpi", "notes.txt"];
  assert.deepEqual(backups_to_prune(names, 5), ["a-01.xpi", "a-02.xpi"]);
  assert.deepEqual(backups_to_prune(names.slice(0, 3), 5), []);
});

test("--profile overrides installs.ini, --app thunderbird starts thunderbird, bad input refuses", async () => {
  const other = "/elsewhere/p";
  const run = fake({ files: { [other]: "" } });
  await install_profile(["--xpi", XPI, "--profile", other, "--app", "thunderbird"], run.deps);
  assert.deepEqual(run.started, [start_argv("thunderbird", other)]);
  await assert.rejects(install_profile(["--xpi", XPI, "--app", "outlook"], fake().deps), Refusal);
  await assert.rejects(install_profile(["--xpi", XPI, "--profile", "/missing"], fake().deps), Refusal);
  await assert.rejects(install_profile(["--xpi", "/work/none.xpi"], fake().deps), Refusal);
  await assert.rejects(install_profile(["--xpi", XPI], fake({ files: { [`${ROOT}/installs.ini`]: "[General]\n" } }).deps), Refusal);
});

test("two install sections without --profile refuse and name both candidates", async () => {
  const two = `${INSTALLS}\n[0123456789ABCDEF]\nDefault=other.default\n`;
  const run = fake({ files: { [`${ROOT}/installs.ini`]: two } });
  await assert.rejects(install_profile(["--xpi", XPI], run.deps), /abc\.default-default.*other\.default.*--profile/);
  assert.deepEqual(run.installed, []);
  await install_profile(["--xpi", XPI, "--profile", PROFILE, "--no-start"], run.deps);
  assert.equal(run.installed.length, 1);
});

test("profiles with one folder name get separate backup folders", () => {
  assert.notEqual(backup_dir("/s", "/a/x.default"), backup_dir("/s", "/b/x.default"));
  assert.equal(backup_dir("/s", "/a/x.default"), backup_dir("/s", "/a/x.default"));
});

test("a failed start is reported as a refusal and no started line is logged", async () => {
  const run = fake({ start_error: "could not start betterbird: spawn betterbird ENOENT" });
  await assert.rejects(install_profile(["--xpi", XPI], run.deps), /ENOENT/);
  assert.ok(!run.logs.some((line) => line.startsWith("started")));
});
