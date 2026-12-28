import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createContext, runInContext } from "node:vm";

const { start_app } = await import(join(import.meta.dirname, "..", "tools", "e2e", "harness.mjs"));
const helper_source = readFileSync(join(import.meta.dirname, "..", "tools", "e2e", "helper", "background.js"), "utf8");

type Reply = { mail_tab: { id: number }; selected: unknown[]; windows: { id: number; tabs: { subject: string | null }[] }[] };
type Instance = { sink_port: number; ask: (name: string) => Promise<Reply>; stop: () => Promise<void> };

const root = mkdtempSync(join(tmpdir(), "e2e-helper-state-test-"));
const server = net.createServer();
const children: number[] = [];
let instance: Instance;
let helper_stopped = false;

// The windows and tabs the helper reads. A test sets how often a read of a closing one is refused.
let refusals_left = 0;
let refused = 0;
let compose_closes = false;
const main_window = { id: 1, type: "normal", focused: true, tabs: [{ id: 10, type: "mail", title: "Inbox" }] };
const compose_window = { id: 2, type: "messageCompose", focused: false, tabs: [{ id: 20, type: "messageCompose", title: "Write" }] };
let compose_open = false;
const no_messages = { messages: [], id: null };
const browser = {
  runtime: { onMessage: { addListener: () => undefined } },
  mailTabs: {
    query: async () => [{ id: refusals_left > 0 ? 7 : 10 }],
    getSelectedMessages: async (id: number) => {
      if (refusals_left > 0) {
        refusals_left--;
        refused++;
        throw new Error(`Invalid tab ID: ${id}`);
      }
      return no_messages;
    },
    getListedMessages: async () => no_messages,
  },
  messageDisplay: { getDisplayedMessages: async () => [] },
  accounts: { list: async () => [] },
  windows: { getAll: async () => (compose_open ? [main_window, compose_window] : [main_window]) },
  compose: {
    getComposeDetails: async (id: number) => {
      if (compose_closes) {
        compose_closes = false;
        compose_open = false;
        throw new Error(`Invalid tab ID: ${id}`);
      }
      return { subject: "kept" };
    },
  },
  management: { get: async () => ({ enabled: true }) },
};

before(async () => {
  const runtime = join(root, "runtime");
  mkdirSync(runtime);
  await new Promise<void>((done) => server.listen(join(runtime, "wayland-0"), done));
  const fake_session = {
    env: { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: "wayland-0" },
    groups: children,
    press: async () => undefined,
    spawn_app: () => {
      const child = spawn("sleep", ["600"], { detached: true, stdio: "ignore" });
      child.unref();
      children.push(child.pid as number);
      return child;
    },
    stop: () => { for (const pid of children) try { process.kill(-pid, "SIGTERM"); } catch { /* gone */ } },
  };
  // With no xpi the start installs no helper, so the helper script runs here against the sink.
  instance = await start_app({ app: "betterbird", app_binary: "unused", work_dir: join(root, "work"), run_dir: root, startup_ms: 10, begin_session: async () => fake_session });
  const helper_fetch = (url: string, options?: RequestInit) => (helper_stopped ? new Promise(() => undefined) : fetch(url, options));
  runInContext(helper_source, createContext({ browser, fetch: helper_fetch, setTimeout, SINK_URL: `http://127.0.0.1:${instance.sink_port}`, localStorage: { getItem: () => "1" } }));
});

after(async () => {
  helper_stopped = true;
  for (const pid of children) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
  server.close();
  await instance?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("a read refused because a tab closed retakes the whole state", { timeout: 30_000 }, async () => {
  refusals_left = 1;
  const state = await instance.ask("state");
  assert.equal(state.mail_tab.id, 10, "the closed tab is not part of the answer");
  assert.equal(state.windows.length, 1);
});

test("a compose window that closes during the read is not answered half read", { timeout: 30_000 }, async () => {
  compose_open = true;
  compose_closes = true;
  const state = await instance.ask("state");
  assert.deepEqual(Array.from(state.windows, (window) => window.id), [1]);
});

test("a read refused every time throws the helper's error after a few attempts", { timeout: 30_000 }, async () => {
  refusals_left = Infinity;
  refused = 0;
  await assert.rejects(instance.ask("state"), /could not read the state: Error: Invalid tab ID: 7/);
  assert.ok(refused > 1 && refused <= 5, `refused ${refused} times`);
});
