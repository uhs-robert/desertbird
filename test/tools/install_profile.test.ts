import assert from "node:assert/strict";
import { test } from "node:test";
import { backup_file_name, backups_to_prune, default_profile_dir, install_profile, Refusal, running_app_pids, start_argv, type InstallDeps, type ProcessEntry } from "../../tools/install_profile.ts";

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

function fake(options: { processes?: ProcessEntry[]; files?: Record<string, string>; env?: NodeJS.ProcessEnv } = {}): Fake {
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
    list_processes: () => options.processes ?? [],
    gecko_id: () => "desertbird@example.invalid",
    install_xpi: (profile_dir, xpi) => {
      installed.push(`${profile_dir}<-${xpi}`);
      files.set(`${profile_dir}/extensions/desertbird@example.invalid.xpi`, files.get(xpi) ?? "");
      return "desertbird@example.invalid";
    },
    copy_file: (from, to) => void files.set(to, files.get(from) ?? ""),
    make_dir: () => {},
    list_dir: (dir) => [...files.keys()].filter((path) => path.startsWith(`${dir}/`)).map((path) => path.slice(dir.length + 1)),
    remove_file: (path) => void files.delete(path),
    start_app: (argv) => void started.push(argv),
    log: (line) => void logs.push(line),
  };
  return { deps, files, started, installed, logs };
}

test("the default profile comes from the first Default line of installs.ini", () => {
  assert.equal(default_profile_dir(INSTALLS, ROOT), PROFILE);
  assert.equal(default_profile_dir("[General]\n", ROOT), null);
});

test("a process counts by exe or comm, so an app without -profile counts and an argument match does not", () => {
  const entries: ProcessEntry[] = [
    { pid: 10, exe: "/usr/lib/betterbird/betterbird-bin", comm: "betterbird-bin" },
    { pid: 11, exe: null, comm: "thunderbird" },
    { pid: 12, exe: "/usr/bin/node", comm: "node" },
    { pid: 13, exe: "/usr/bin/vim", comm: "vim" },
  ];
  assert.deepEqual(running_app_pids(entries, 99), [10, 11]);
  assert.deepEqual(running_app_pids(entries, 10), [11], "the recipe's own pid is skipped");
});

test("a running app refuses the install and changes nothing, even with no lock file and no -profile", () => {
  const run = fake({ processes: [{ pid: 10, exe: "/usr/bin/betterbird", comm: "betterbird" }] });
  assert.throws(() => install_profile(["--xpi", XPI], run.deps, 99), Refusal);
  assert.deepEqual(run.installed, []);
  assert.deepEqual(run.started, []);
});

test("a stale lock file does not refuse when no app process runs", () => {
  const run = fake({ files: { [`${PROFILE}/lock`]: "" } });
  install_profile(["--xpi", XPI], run.deps, 99);
  assert.equal(run.installed.length, 1);
});

test("install backs up the old xpi outside the profile, installs and starts detached with -purgecaches", () => {
  const installed_path = `${PROFILE}/extensions/desertbird@example.invalid.xpi`;
  const run = fake({ files: { [installed_path]: "old" }, env: { XDG_STATE_HOME: "/state" } });
  install_profile(["--xpi", XPI], run.deps, 99);
  const backup = `/state/desertbird/install-profile/backups/abc.default-default/${backup_file_name("desertbird@example.invalid", "2026-12-07T10:00:00.000Z")}`;
  assert.equal(run.files.get(backup), "old");
  assert.ok(!backup.startsWith(PROFILE));
  assert.equal(run.files.get(installed_path), "new");
  assert.deepEqual(run.started, [["betterbird", "-purgecaches", "-profile", PROFILE]]);
});

test("the backup folder defaults under ~/.local/state and the first install makes no backup", () => {
  const run = fake();
  install_profile(["--xpi", XPI, "--no-start"], run.deps, 99);
  assert.ok(![...run.files.keys()].some((path) => path.includes("backups")));
  assert.deepEqual(run.started, []);
  const second = fake({ files: { [`${PROFILE}/extensions/desertbird@example.invalid.xpi`]: "old" } });
  install_profile(["--xpi", XPI, "--no-start"], second.deps, 99);
  assert.ok([...second.files.keys()].some((path) => path.startsWith(`${HOME}/.local/state/desertbird/install-profile/backups/abc.default-default/`)));
});

test("prune keeps the newest five backups", () => {
  const names = ["a-01.xpi", "a-02.xpi", "a-03.xpi", "a-04.xpi", "a-05.xpi", "a-06.xpi", "a-07.xpi", "notes.txt"];
  assert.deepEqual(backups_to_prune(names, 5), ["a-01.xpi", "a-02.xpi"]);
  assert.deepEqual(backups_to_prune(names.slice(0, 3), 5), []);
});

test("--profile overrides installs.ini, --app thunderbird starts thunderbird, bad input refuses", () => {
  const other = "/elsewhere/p";
  const run = fake({ files: { [other]: "" } });
  install_profile(["--xpi", XPI, "--profile", other, "--app", "thunderbird"], run.deps, 99);
  assert.deepEqual(run.started, [start_argv("thunderbird", other)]);
  assert.throws(() => install_profile(["--xpi", XPI, "--app", "outlook"], fake().deps, 99), Refusal);
  assert.throws(() => install_profile(["--xpi", XPI, "--profile", "/missing"], fake().deps, 99), Refusal);
  assert.throws(() => install_profile(["--xpi", "/work/none.xpi"], fake().deps, 99), Refusal);
  assert.throws(() => install_profile(["--xpi", XPI], fake({ files: { [`${ROOT}/installs.ini`]: "[General]\n" } }).deps, 99), Refusal);
});
