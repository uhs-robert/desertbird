// DesertBird keys in a feed item that loads its web page (#270, find and link labels #282), in the mail tab's reading pane, a message tab and a message window. The `feed` profile kind holds 40 feed items whose `Content-Base` is a page of this piece's local server, and the page reports its keys, scroll and field text to the server. Each row runs on a fresh view of a fresh item. A key from the page's process never deletes, archives, moves, snoozes or undoes, so `d d` must leave the item in place.
// Run it alone with `E2E_KINDS=feed`, or one view with `E2E_ONLY=feed_pane` (`feed_tab`, `feed_window`, `feed_step`).
import http from "node:http";
import { sleep } from "../predicates.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";

export const areas = ["message_body", "web", "pages"];

// The page reports to `/log` on the port in its query. The items from FOCUS_ITEMS_FROM on focus the page's text field at load, since the item URL comes from the profile and takes no other parameter.
const FOCUS_ITEMS_FROM = 21;
const PAGE_SCRIPT = `
const query = new URLSearchParams(location.search);
const url = "http://127.0.0.1:" + query.get("log") + "/log";
const field = document.getElementById("field");
const report = (kind, extra = {}) => navigator.sendBeacon(url, JSON.stringify({ kind, item: query.get("item"), scroll_y: Math.round(scrollY), value: field.value, ...extra }));
addEventListener("keydown", (event) => report("keydown", { key: event.key }), true);
addEventListener("scroll", () => report("scroll"));
field.addEventListener("input", () => report("input"));
addEventListener("pageshow", () => report("pageshow"));
addEventListener("hashchange", () => report("hashchange", { hash: location.hash }));
// Gecko's finder selects its match in the page. The page reports a changed selection and the page position of its match, which tells the first marker from the second.
let last_selection = "";
setInterval(() => {
  const selection = getSelection();
  const sel_y = selection.rangeCount ? Math.round(selection.getRangeAt(0).getBoundingClientRect().top + scrollY) : -1;
  const now = String(selection) + "@" + sel_y;
  if (now !== last_selection) report("selection", { selected: String(selection), sel_y, scroll_y: Math.round(scrollY) });
  last_selection = now;
}, 200);
if (Number(query.get("item")) >= ${FOCUS_ITEMS_FROM}) field.focus();
`;
const page_html = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Feed page</title></head><body><a id="link" href="#hinted">Link</a> <input id="field"><p>The first marker sits here.</p><div style="height:5000px">Tall feed page.</div><p>The second marker sits here.</p><script>${PAGE_SCRIPT}</script></body></html>`;
const feed_xml = (port) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture feed</title><link>http://127.0.0.1:${port}/</link><description>x</description></channel></rss>`;

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

let fixture = null;
// The profile reads the port from E2E_FEED_PORT, so the server starts before the app and the items point at it.
async function start_server() {
  const log = [];
  const sockets = new Set();
  const server = http.createServer((request, response) => {
    const path = request.url.split("?")[0];
    if (request.method === "POST" && path === "/log") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        try { log.push({ ...JSON.parse(Buffer.concat(chunks).toString("utf8")), at: Date.now() }); } catch {}
        response.end();
      });
      return;
    }
    if (path === "/page") return void (response.setHeader("content-type", "text/html"), response.end(page_html()));
    if (path === "/feed.xml") return void (response.setHeader("content-type", "application/rss+xml"), response.end(feed_xml(server.address().port)));
    response.statusCode = 404;
    response.end();
  });
  server.on("connection", (socket) => (sockets.add(socket), socket.on("close", () => sockets.delete(socket))));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.E2E_FEED_PORT = String(server.address().port);
  return { log, close: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }) };
}

const item_id = (item) => `feed-${item}@fixture.invalid`;

async function run_feed(instance, ctx, part) {
  const { app, kind, check, note, shot, open_inbox } = ctx;
  const { log } = fixture;
  const wait_log = async (from, wanted, ms = 15000) => {
    for (let waited = 0; waited < ms; waited += 250) {
      const found = log.slice(from).find(wanted);
      if (found) return found;
      await sleep(250);
    }
    return null;
  };
  const keys_since = (from) => log.slice(from).filter((entry) => entry.kind === "keydown" && !MODIFIER_KEYS.has(entry.key)).map((entry) => entry.key);
  const scroll_since = (from, item) => Math.max(0, ...log.slice(from).filter((entry) => entry.item === String(item)).map((entry) => entry.scroll_y ?? 0));
  const main_id = async () => (await instance.ask("state")).windows.find((window) => window.type === "normal")?.id;
  const message_windows = (state) => state.windows.filter((window) => window.type === "messageDisplay");
  // `listed` reads the front mail tab, which a message tab hides, so the folder contents tell whether the item is still in place.
  const in_fixture = (state, item) => Object.entries(state.folders).some(([path, ids]) => path.endsWith("/Fixture") && ids.includes(item_id(item)));
  const press_all = async (argvs, gap_ms = 150) => {
    for (const argv of argvs) (await instance.press(argv), await sleep(gap_ms));
  };

  check(app, kind, "open the Inbox with keys", (await open_inbox(instance)) === "/Inbox");

  async function fresh(item) {
    await instance.ask("focus_window", 20000, { windowId: await main_id() });
    await sleep(400);
    await instance.ask("reset_tabs", 20000);
    await instance.ask("close_message_windows", 20000);
    await sleep(400);
    await instance.ask(`select:${item_id(item)}`, 30000);
    await sleep(1000);
  }
  // Each view shows the item and puts the focus in its page. The pane needs F6 from the thread list, a tab and a window give the page the focus when they open.
  const views = {
    pane: async (item) => {
      await fresh(item);
      // A click on the thread list puts the focus there, so F6 moves it on to the reading pane.
      await instance.click(500, 128);
      await sleep(500);
      await instance.ask(`select:${item_id(item)}`, 30000);
      await sleep(800);
      await instance.press(["-k", "F6"]);
      return null;
    },
    tab: async (item) => {
      await fresh(item);
      await instance.ask("open_message_tab", 20000);
      return null;
    },
    window: async (item) => {
      await fresh(item);
      const id = (await instance.ask("open_message_window", 20000)).opened;
      await sleep(1200);
      await instance.ask("focus_window", 20000, { windowId: id });
      return id;
    },
  };

  let next_item = 0;
  // Opens the view on a fresh item and waits for its page. The child says hello at DOMContentLoaded, so a short wait lets the answer arrive. With `focus` it takes an item whose page focuses its field.
  async function open(view, { focus = false } = {}) {
    next_item += 1;
    const item = next_item + (focus ? FOCUS_ITEMS_FROM - 1 : 0);
    const from = log.length;
    const window_id = await views[view](item);
    const shown = await wait_log(from, (entry) => entry.kind === "pageshow" && entry.item === String(item));
    await sleep(1500);
    check(app, kind, `${view}: feed item ${item} shows its web page`, shown !== null);
    return { item, window_id };
  }

  for (const view of part === "step" ? [] : [part]) {
    {
      const { item } = await open(view);
      const from = log.length;
      await press_all([["j"], ["j"], ["j"]]);
      await sleep(1200);
      const seen = keys_since(from);
      check(app, kind, `${view}: j scrolls the feed page, and the page never sees it`, scroll_since(from, item) > 0 && !seen.includes("j"), `scroll ${scroll_since(from, item)}, page saw ${JSON.stringify(seen)}`);
      const unbound = log.length;
      await press_all([["x"]]);
      await sleep(800);
      check(app, kind, `${view}: an unbound x reaches the page`, keys_since(unbound).includes("x"), `page saw ${JSON.stringify(keys_since(unbound))}`);
    }
    {
      const { item } = await open(view);
      await press_all([["m"], ["s"]]);
      await sleep(1500);
      const state = await instance.ask("state");
      check(app, kind, `${view}: m s stars the feed item`, state.flags[item_id(item)]?.flagged === true, JSON.stringify(state.flags[item_id(item)]));
    }
    {
      const { item, window_id } = await open(view);
      const from = log.length;
      await press_all([["d"], ["d"]]);
      await sleep(2000);
      const state = await instance.ask("state");
      const still_shown = !log.slice(from).some((entry) => entry.kind === "pageshow");
      const window_kept = view !== "window" || message_windows(state).some((window) => window.id === window_id);
      // The page never sees d: the child takes it, and the parent runs nothing for it.
      const seen = keys_since(from);
      check(app, kind, `${view}: d d from the feed page deletes nothing`, in_fixture(state, item) && still_shown && window_kept && !seen.includes("d"), `in Fixture ${in_fixture(state, item)}, no new page ${still_shown}, window kept ${window_kept}, page saw ${JSON.stringify(seen)}`);
      if (view === "pane") await shot("feed_pane_after_dd", "the mail tab after d d in a feed page: the item still shows and is listed");
    }
    {
      // The first target of the page is its link, so its label is the first of the alphabet.
      const { item } = await open(view);
      const from = log.length;
      await press_all([["f"]]);
      await sleep(1000);
      if (view === "pane") await shot("feed_pane_labels", "the mail tab after f on a feed page: the page's link and field are labelled, the header has no labels");
      await press_all([["a"]]);
      const hit = await wait_log(from, (entry) => entry.kind === "hashchange" && entry.item === String(item), 8000);
      check(app, kind, `${view}: f and a label open the feed page's link`, hit !== null, `page saw ${JSON.stringify(keys_since(from))}`);
    }
    {
      const { item } = await open(view);
      const find_in_page = async (keys, wanted, what) => {
        const from = log.length;
        await press_all(keys, 150);
        const seen = await wait_log(from, (entry) => entry.kind === "selection" && entry.item === String(item) && wanted(entry), 8000);
        check(app, kind, `${view}: ${what}`, seen !== null, `selections ${JSON.stringify(log.slice(from).filter((entry) => entry.kind === "selection").map((entry) => [entry.selected, entry.sel_y]))}`);
        return seen;
      };
      const at_first = (entry) => entry.selected.toLowerCase() === "marker" && entry.sel_y >= 0 && entry.sel_y < 1000;
      const at_second = (entry) => entry.selected.toLowerCase() === "marker" && entry.sel_y > 3000;
      await press_all([["/"]]);
      await sleep(1500);
      await instance.press(["marker"]);
      await find_in_page([["-k", "Return"]], at_first, "/marker selects the first marker of the feed page");
      if (view === "pane") await shot("feed_pane_find", "the mail tab after /marker in a feed page: the first marker is selected");
      await find_in_page([["n"]], at_second, "n goes to the second marker");
      await find_in_page([["n"]], at_first, "n wraps to the first marker");
      await find_in_page([["N"]], at_second, "N wraps back to the second marker");
      await find_in_page([["*"]], at_first, "* takes the word of the match and goes on, wrapping to the first marker");
      await find_in_page([["#"]], at_second, "# goes back to the second marker");
    }
    {
      await open(view, { focus: true });
      const from = log.length;
      await press_all([["j"], ["k"], ["d"]], 100);
      await sleep(1200);
      const value = log.slice(from).filter((entry) => entry.kind === "input").at(-1)?.value;
      if (view === "pane") await shot("feed_pane_field", "the mail tab after j k d typed in the feed page's field: the field holds jkd");
      check(app, kind, `${view}: plain keys typed in a field of the feed page are text`, value === "jkd", `field ${JSON.stringify(value)}, page saw ${JSON.stringify(keys_since(from))}`);
    }
  }

  // A message window only: J steps, J j scrolls the page J loads, and Escape stays DesertBird's in insert mode and under a half-typed sequence.
  if (part === "step") {
    const { item, window_id } = await open("window");
    const from = log.length;
    await press_all([["J"]]);
    const next = await wait_log(from, (entry) => entry.kind === "pageshow" && entry.item !== String(item), 10000);
    check(app, kind, "window: J shows the web page of another feed item", next !== null, `page ${next?.item}`);
    await sleep(1500);
    const step_from = log.length;
    await press_all([["J"], ["j"], ["j"]], 40);
    const loaded = await wait_log(step_from, (entry) => entry.kind === "pageshow" && entry.item !== next?.item, 10000);
    await sleep(2500);
    const scrolled = loaded ? scroll_since(step_from, loaded.item) : 0;
    note(app, kind, "window: J j j typed fast", JSON.stringify({ loaded: loaded?.item ?? null, scrolled, old_page_scroll: scroll_since(step_from, next?.item), old_page_saw: log.slice(step_from).filter((entry) => entry.kind === "keydown" && entry.item === next?.item).map((entry) => entry.key) }));
    check(app, kind, "window: j typed while the next feed page loads scrolls that page", loaded !== null && scrolled > 0, `loaded ${loaded?.item}, scroll ${scrolled}`);
    await shot("feed_window_after_Jjj", "the message window after J j j: the next feed page, scrolled");
    // The finder stays with the browser when the page changes: a find on this page, J to the next, and n finds the last pattern on the page J loads.
    {
      const here = loaded?.item;
      await press_all([["/"]]);
      await sleep(1500);
      await instance.press(["marker"]);
      await press_all([["-k", "Return"]]);
      const first_find = await wait_log(step_from, (entry) => entry.kind === "selection" && entry.item === here && entry.selected.toLowerCase() === "marker", 8000);
      check(app, kind, "window: /marker finds in the page J loaded", first_find !== null);
      const swap_from = log.length;
      // The labels of the old page cannot be in the way here: a J typed under labels is a hint typo and steps nothing, so the swap under labels is the child's `pagehide`, which the unit tests of the child cover.
      await press_all([["J"]]);
      const swapped = await wait_log(swap_from, (entry) => entry.kind === "pageshow" && entry.item !== here, 10000);
      await sleep(2500);
      const n_from = log.length;
      await press_all([["n"]]);
      const found = await wait_log(n_from, (entry) => entry.kind === "selection" && entry.item === swapped?.item && entry.selected.toLowerCase() === "marker", 8000);
      check(app, kind, "window: n after J finds the last pattern on the next feed page", swapped !== null && found !== null, `swapped to ${swapped?.item}, selections ${JSON.stringify(log.slice(n_from).filter((entry) => entry.kind === "selection").map((entry) => [entry.item, entry.selected]))}`);
    }
    const window_open = async () => message_windows(await instance.ask("state")).some((window) => window.id === window_id);
    const insert_from = log.length;
    await press_all([["i"], ["j"], ["-k", "Escape"]]);
    await sleep(1200);
    check(app, kind, "window: in insert mode j reaches the page, and Escape leaves the window open", keys_since(insert_from).includes("j") && (await window_open()), `page saw ${JSON.stringify(keys_since(insert_from))}`);
    const normal_from = log.length;
    await press_all([["j"]]);
    await sleep(1000);
    check(app, kind, "window: after that Escape, j is DesertBird's again", !keys_since(normal_from).includes("j"), `page saw ${JSON.stringify(keys_since(normal_from))}`);
    await press_all([["g"], ["-k", "Escape"]]);
    await sleep(1200);
    check(app, kind, "window: Escape under a half-typed g leaves the window open", await window_open());
    await press_all([["-k", "Escape"]]);
    await sleep(1500);
    check(app, kind, "window: Escape with nothing open closes the window, as Thunderbird does", !(await window_open()));
  }
  await instance.ask("close_message_windows", 20000);
}

// One piece per view, plus the window's step and Escape rows, so no piece holds a sharded run back. Each starts its own server.
const piece_of = (part) => ({
  kind: "feed",
  section: `feed_${part}`,
  deadline_s: LONG_PIECE_DEADLINE_S,
  before_start: async () => {
    // A piece whose app failed to start never ran its `finally`, so its server would stay open beside this one.
    await fixture?.close();
    fixture = await start_server();
    return null;
  },
  run: async (instance, ctx) => {
    try {
      await run_feed(instance, ctx, part);
    } finally {
      await fixture?.close();
      fixture = null;
    }
  },
});

export const pieces = ["pane", "tab", "window", "step"].map(piece_of);
