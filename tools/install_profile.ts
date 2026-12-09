// usage: node --no-warnings tools/install_profile.ts [--app betterbird|thunderbird] [--profile dir] [--xpi path] [--no-start]
// Puts dist/desertbird.xpi into the everyday profile of an app, keeps a backup of the old xpi and starts the app again. Unlike owner_test it works on a real profile, so it refuses while the target profile is in use.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

export const APPS = ["betterbird", "thunderbird"] as const;
export type App = (typeof APPS)[number];

const BACKUPS_KEPT = 5;
const APP_NAMES = ["betterbird", "thunderbird"];

export class Refusal extends Error {}

export interface InstallDeps {
  env: NodeJS.ProcessEnv;
  home: string;
  now_iso: () => string;
  read_text: (path: string) => string | null;
  exists: (path: string) => boolean;
  read_lock: (profile_dir: string) => string | null;
  pid_alive: (pid: number) => boolean;
  read_comm: (pid: number) => string | null;
  gecko_id: (xpi: string) => string;
  replace_file: (from: string, to: string) => void;
  copy_file: (from: string, to: string) => void;
  make_dir: (path: string) => void;
  list_dir: (path: string) => string[];
  remove_file: (path: string) => void;
  start_app: (argv: string[]) => Promise<void>;
  log: (line: string) => void;
}

// Both apps keep their profiles under ~/.thunderbird on Linux, and installs.ini there names the default of each install.
export function profile_root(home: string): string {
  return join(home, ".thunderbird");
}

// Every Default line of installs.ini. Betterbird and Thunderbird use different install hashes, so two lines mean two installs and the caller must not guess.
export function default_profile_dirs(installs_ini: string, root: string): string[] {
  const dirs: string[] = [];
  for (const line of installs_ini.split("\n")) {
    const match = /^Default=(.+)$/.exec(line.trim());
    if (match?.[1] !== undefined) dirs.push(resolve(root, match[1]));
  }
  return [...new Set(dirs)];
}

// The app holds a `lock` symlink in the profile whose target is `<ip>:+<pid>`, and a crash leaves it behind. Count the profile as in use only while that pid lives and is a Thunderbird family app, because a later unrelated process can reuse the pid of a crashed app. Other apps on other profiles never matter.
export function lock_holder_pid(lock_target: string | null): number | null {
  const match = lock_target === null ? null : /:\+(\d+)$/.exec(lock_target.trim());
  return match?.[1] === undefined ? null : Number(match[1]);
}

export function is_app_name(comm: string | null): boolean {
  return comm !== null && APP_NAMES.some((app_name) => comm.toLowerCase().includes(app_name));
}

// The hash of the full path keeps two profiles with one folder name apart, so one never prunes the other's backups.
export function backup_dir(state_home: string, profile_dir: string): string {
  const path_hash = createHash("sha256").update(resolve(profile_dir)).digest("hex").slice(0, 8);
  return join(state_home, "desertbird", "install-profile", "backups", `${basename(profile_dir)}-${path_hash}`);
}

// A timestamp in the name sorts as text, so the oldest backups come first.
export function backups_to_prune(names: string[], keep: number): string[] {
  const sorted = names.filter((name) => name.endsWith(".xpi")).sort();
  return sorted.slice(0, Math.max(0, sorted.length - keep));
}

export function backup_file_name(addon_id: string, now_iso: string): string {
  return `${addon_id}-${now_iso.replace(/[:.]/g, "-")}.xpi`;
}

export function start_argv(app: App, profile_dir: string): string[] {
  return [app, "-purgecaches", "-profile", profile_dir];
}

export async function install_profile(argv: string[], deps: InstallDeps): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { app: { type: "string", default: "betterbird" }, profile: { type: "string" }, xpi: { type: "string", default: "dist/desertbird.xpi" }, "no-start": { type: "boolean", default: false } } });
  if (!APPS.includes(values.app as App)) throw new Refusal(`--app must be one of ${APPS.join(", ")}`);
  const app = values.app as App;

  const root = profile_root(deps.home);
  let profile_dir: string;
  if (values.profile !== undefined) {
    profile_dir = resolve(values.profile);
  } else {
    const candidates = default_profile_dirs(deps.read_text(join(root, "installs.ini")) ?? "", root);
    if (candidates.length === 0) throw new Refusal(`no default profile in ${join(root, "installs.ini")}. Pass --profile.`);
    if (candidates.length > 1) throw new Refusal(`installs.ini names more than one default profile: ${candidates.join(", ")}. Pass --profile to pick one.`);
    profile_dir = candidates[0] as string;
  }
  if (!deps.exists(profile_dir)) throw new Refusal(`the profile ${profile_dir} does not exist`);
  const holder = lock_holder_pid(deps.read_lock(profile_dir));
  if (holder !== null && deps.pid_alive(holder) && is_app_name(deps.read_comm(holder))) throw new Refusal(`the profile ${profile_dir} is in use by pid ${holder}. Close that app first, then run this again.`);
  const xpi = resolve(values.xpi);
  if (!deps.exists(xpi)) throw new Refusal(`${xpi} does not exist. Run the build first.`);

  const addon_id = deps.gecko_id(xpi);
  const extensions_dir = join(profile_dir, "extensions");
  const installed_xpi = join(extensions_dir, `${addon_id}.xpi`);
  deps.make_dir(extensions_dir);
  // The backup lives outside the profile: the app reads every xpi in extensions/.
  const state_home = deps.env.XDG_STATE_HOME || join(deps.home, ".local", "state");
  const backups = backup_dir(state_home, profile_dir);
  if (deps.exists(installed_xpi)) {
    deps.make_dir(backups);
    deps.copy_file(installed_xpi, join(backups, backup_file_name(addon_id, deps.now_iso())));
    for (const name of backups_to_prune(deps.list_dir(backups), BACKUPS_KEPT)) deps.remove_file(join(backups, name));
    deps.log(`backed up the old xpi to ${backups}`);
  }
  deps.replace_file(xpi, installed_xpi);
  deps.log(`installed ${xpi} as ${installed_xpi}`);

  if (values["no-start"]) return;
  await deps.start_app(start_argv(app, profile_dir));
  deps.log(`started ${app} with -purgecaches on ${profile_dir}`);
}

function pid_alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the pid exists under another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function real_deps(): Promise<InstallDeps> {
  const { xpi_gecko_id } = await import(join(import.meta.dirname, "e2e", "profile.mjs"));
  return {
    env: process.env,
    home: homedir(),
    now_iso: () => new Date().toISOString(),
    read_text: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
    exists: existsSync,
    read_lock: (profile_dir) => {
      try {
        return readlinkSync(join(profile_dir, "lock"));
      } catch {
        return null;
      }
    },
    pid_alive,
    read_comm: (pid) => {
      try {
        return readFileSync(`/proc/${pid}/comm`, "utf8").trim();
      } catch {
        return null;
      }
    },
    gecko_id: xpi_gecko_id,
    // The copy goes to a temp name beside the target and renames over it, so a failed copy leaves the installed xpi whole. The temp name does not end in .xpi, so the app never loads it.
    replace_file: (from, to) => {
      const temp = `${to}.tmp`;
      try {
        copyFileSync(from, temp);
        renameSync(temp, to);
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }
    },
    copy_file: copyFileSync,
    make_dir: (path) => void mkdirSync(path, { recursive: true }),
    list_dir: (path) => readdirSync(path),
    remove_file: (path) => rmSync(path, { force: true }),
    // Own session and no stdio: closing the terminal or pressing Ctrl+C must not take the app down. The promise settles on the spawn or its error, so a missing binary is reported and not thrown later.
    start_app: ([command = "", ...args]) =>
      new Promise<void>((done, fail) => {
        const child = spawn(command, args, { detached: true, stdio: "ignore" });
        child.once("error", (error) => fail(new Refusal(`could not start ${command}: ${error.message}`)));
        child.once("spawn", () => {
          child.unref();
          done();
        });
      }),
    log: (line) => console.log(`install-profile: ${line}`),
  };
}

if (import.meta.main) {
  try {
    await install_profile(process.argv.slice(2), await real_deps());
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(`install-profile: ${error.message}`);
    process.exit(1);
  }
}
