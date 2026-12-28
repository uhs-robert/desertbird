// An invisible Wayland session for the probe: headless labwc, with wtype as the keyboard. Nothing shows on the user's screen.
// Every process starts in its own process group and stops by that group, never by name, because the user may run the same programs.
import { spawn, execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The session has no input device of its own, and every wlrctl click and wtype run adds and drops a virtual one. A seat that loses its keyboard makes the app bind a new wl_keyboard, and that one sometimes gets no enter event, so every key is lost until the next click (issues #139 and #178). One wtype that sleeps for the whole session keeps a keyboard on the seat. It outlasts any run (the longest deadline is 7200 s).
// wtype multiplies each -s value by 1000 in an unsigned 32-bit int, so a value above 4,294,967 ms wraps (86400000 ended after about 510 s). The holder chains several safe sleeps instead.
export const HOLDER_SLEEP_MS = 4_000_000;
export const HOLDER_SLEEPS = 22;
export const holder_argv = () => ["wtype", ...Array.from({ length: HOLDER_SLEEPS }, () => ["-s", String(HOLDER_SLEEP_MS)]).flat()];
// Time for wtype to make its virtual keyboard before the session hands out, or the first key could still race the holder.
const HOLDER_SETTLE_MS = 300;

// Every program a link could start a browser through. With `block_openers` each one is a stub first on PATH that logs its call and does nothing, so a pick in a message cannot open the owner's browser. A program called by an absolute path is not caught, and the log shows only the calls that went through PATH.
export const OPENER_NAMES = ["xdg-open", "gio", "gvfs-open", "gnome-open", "kde-open", "kde-open5", "kde-open6", "exo-open", "sensible-browser", "x-www-browser", "www-browser", "firefox", "chromium", "google-chrome", "google-chrome-stable", "brave", "librewolf"];
export const BLOCKED_OPENERS_LOG = "blocked_openers.log";

function write_opener_stubs(work_dir) {
  const stub_dir = join(work_dir, "blocked_openers");
  mkdirSync(stub_dir, { recursive: true });
  const log = join(work_dir, BLOCKED_OPENERS_LOG);
  // A reused work dir must not carry the calls of an earlier run.
  writeFileSync(log, "");
  for (const name of OPENER_NAMES) {
    const path = join(stub_dir, name);
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit 0\n`);
    chmodSync(path, 0o755);
  }
  return stub_dir;
}

export async function start_session(work_dir, { block_openers = false } = {}) {
  const runtime_dir = join(work_dir, "runtime");
  mkdirSync(runtime_dir, { recursive: true, mode: 0o700 });
  const labwc_config = join(work_dir, "labwc");
  mkdirSync(labwc_config, { recursive: true });
  writeFileSync(join(labwc_config, "rc.xml"), "<labwc_config/>\n");
  const groups = [];
  const path = block_openers ? `${write_opener_stubs(work_dir)}:${process.env.PATH}` : process.env.PATH;
  // In a shared temp dir, a second app deletes the message file of an app that is sending (docs/thunderbird-behavior.md, "Hidden send window").
  const base_env = { PATH: path, XDG_RUNTIME_DIR: runtime_dir, HOME: join(work_dir, "home"), TMPDIR: join(work_dir, "tmp"), DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent", LANG: "C.UTF-8" };
  for (const dir of [base_env.HOME, base_env.TMPDIR]) mkdirSync(dir, { recursive: true });

  function start_child(argv, env, log_name) {
    const log = join(work_dir, log_name);
    const child = spawn("sh", ["-c", `exec "$@" >>"${log}" 2>&1`, "sh", ...argv], { env, detached: true, stdio: "ignore" });
    groups.push(child.pid);
    child.unref();
    return child;
  }

  // A failed start must not leave the compositor running.
  const stop_on_failure = (error) => { stop(); throw error; };
  start_child(["labwc", "-C", labwc_config], { ...base_env, WLR_BACKENDS: "headless", WLR_HEADLESS_OUTPUTS: "1", WLR_LIBINPUT_NO_DEVICES: "1", LABWC_UPDATE_ACTIVATION_ENV: "0" }, "labwc.log");
  const socket = () => readdirSync(runtime_dir).find((entry) => /^wayland-\d+$/.test(entry));
  for (let waited = 0; !socket(); waited += 100) {
    if (waited > 10000) stop_on_failure(new Error("labwc made no socket"));
    await sleep(100);
  }
  const env = { ...base_env, WAYLAND_DISPLAY: socket(), MOZ_ENABLE_WAYLAND: "1" };

  let holder_ended = false;
  start_child(holder_argv(), env, "keyboard_holder.log").on("exit", () => { holder_ended = true; });
  await sleep(HOLDER_SETTLE_MS);
  if (holder_ended) stop_on_failure(new Error("the keyboard holder (wtype -s) ended at start, see keyboard_holder.log"));

  const run = (command, args) => new Promise((resolve, reject) => execFile(command, args, { env, timeout: 15000 }, (error, stdout, stderr) => (error ? reject(new Error(`${command} ${args.join(" ")}: ${stderr || error.message}`)) : resolve(stdout))));

  function stop() {
    for (const group of groups) {
      try { process.kill(-group, "SIGTERM"); } catch {}
    }
    setTimeout(() => {
      for (const group of groups) {
        try { process.kill(-group, "SIGKILL"); } catch {}
      }
    }, 3000).unref();
  }

  return {
    env,
    home: base_env.HOME,
    // wtype-style args: "-k Escape", "-M shift x -m shift", or text.
    press: (args) => run("wtype", args),
    shot: (path) => run("grim", [path]),
    spawn_app: (argv, log_name) => start_child(argv, env, log_name),
    stop,
    groups,
  };
}
