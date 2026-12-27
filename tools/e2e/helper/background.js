// Test-only add-on. It polls the e2e sink for a command and answers with state read through standard MailExtension APIs.
// config.js (written by the harness) defines SINK_URL.
const DESERTBIRD_ID = "desertbird@uhs-robert";

async function all_messages(first_page) {
  const found = [];
  let page = first_page;
  for (;;) {
    found.push(...page.messages);
    if (!page.id) return found;
    page = await browser.messages.continueList(page.id);
  }
}

const describe_message = (message) => ({
  header_id: message.headerMessageId,
  subject: message.subject,
  junk: message.junk,
  read: message.read,
  folder: message.folder?.path,
});

// into maps a folder path to its Message-IDs. flags maps a Message-ID to what the keys m, s, a and 1 would change, plus junk.
async function folder_contents(folders, into, flags) {
  for (const folder of folders) {
    // `messages.list` refuses a virtual folder. Its messages count in their own folders.
    if (folder.isVirtual) continue;
    const messages = await all_messages(await browser.messages.list(folder.id));
    // Two accounts can each have a /Trash.
    into[folder.path] = [...(into[folder.path] ?? []), ...messages.map((message) => message.headerMessageId)];
    for (const message of messages) flags[message.headerMessageId] = { read: message.read, flagged: message.flagged, junk: message.junk, tags: message.tags };
    await folder_contents(folder.subFolders ?? [], into, flags);
  }
}

// DesertBird opens its help page in a tab on the first install, and every e2e profile is a first install. That tab hides the mail tab from the startup wait. On the first state request of a profile the helper therefore waits up to 15 s for that tab, closes it and keeps a flag in localStorage, so the tab is never raced and a help tab a piece opens later stays open. An app restart on the same profile is no install and skips the wait. first_run_help_seen tells the default piece that the tab opened. A profile that never opens it fails that check and waits only once.
let first_run_help_seen = localStorage.getItem("first_run_help_seen") === "1";
let first_run_wait_done = first_run_help_seen;
async function close_first_run_help() {
  if (first_run_wait_done) return;
  for (let waited = 0; waited < 15000 && !first_run_help_seen; waited += 200) {
    for (const tab of await browser.tabs.query({})) {
      if (!tab.url?.startsWith("moz-extension://") || !tab.url.includes("/help/home.html")) continue;
      first_run_help_seen = true;
      localStorage.setItem("first_run_help_seen", "1");
      await browser.tabs.remove(tab.id);
    }
    if (!first_run_help_seen) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  first_run_wait_done = true;
}

// A window or tab can close between two of the reads below, and the read that names it is then refused. The whole state is then read again, so a refused read is never answered as part of a state. So no read here turns a refusal into an empty value.
const STATE_ATTEMPTS = 3;
async function collect() {
  await close_first_run_help();
  for (let attempt = 1; ; attempt++) {
    try {
      return await collect_once();
    } catch (error) {
      if (attempt >= STATE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

async function collect_once() {
  const state = { time: Date.now(), first_run_help_seen };
  const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
  state.mail_tab = mail_tab ? { id: mail_tab.id, folder: mail_tab.displayedFolder?.path ?? null, message_pane_visible: mail_tab.messagePaneVisible, folder_pane_visible: mail_tab.folderPaneVisible, sort_type: mail_tab.sortType, sort_order: mail_tab.sortOrder } : null;
  state.selected = mail_tab ? (await all_messages(await browser.mailTabs.getSelectedMessages(mail_tab.id))).map(describe_message) : [];
  // Thunderbird never fires MsgLoaded for a feed item that loads its web page, so getDisplayedMessages would wait forever.
  const no_load_end = new Promise((resolve) => setTimeout(() => resolve([]), 500));
  state.displayed = mail_tab ? (await Promise.race([browser.messageDisplay.getDisplayedMessages(mail_tab.id), no_load_end])).map((message) => ({ header_id: message.headerMessageId, subject: message.subject, date: new Date(message.date).getTime() })) : [];
  state.listed = mail_tab ? (await all_messages(await browser.mailTabs.getListedMessages(mail_tab.id))).map((message) => message.headerMessageId) : [];
  state.folders = {};
  state.flags = {};
  await folder_contents((await browser.accounts.list(true)).flatMap((account) => account.folders ?? []), state.folders, state.flags);
  const windows = await browser.windows.getAll({ populate: true });
  state.windows = [];
  for (const window of windows) {
    const entry = { id: window.id, type: window.type, focused: window.focused, tabs: [] };
    for (const tab of window.tabs ?? []) {
      const detail = window.type === "messageCompose" ? await browser.compose.getComposeDetails(tab.id) : null;
      entry.tabs.push({ raw: tab, id: tab.id, index: tab.index, active: tab.active, type: tab.type, title: tab.title, identity_id: detail?.identityId ?? null, subject: detail?.subject ?? null, body: detail?.plainTextBody ?? detail?.body ?? null, is_plain: detail?.isPlainText ?? null, to: detail?.to ?? null, cc: detail?.cc ?? null, bcc: detail?.bcc ?? null, html: detail?.body ?? null, related_message_id: detail?.relatedMessageId ?? null });
    }
    state.windows.push(entry);
  }
  const desertbird = await browser.management.get(DESERTBIRD_ID).catch(() => null);
  state.body = latest_body;
  state.desertbird_enabled = desertbird?.enabled ?? null;
  return state;
}

async function close_compose_windows() {
  for (const window of await browser.windows.getAll({ windowTypes: ["messageCompose"] })) await browser.windows.remove(window.id);
}

// Thunderbird shows its send progress window during a draft save and closes it about 50 ms after `saveMessage` resolves. A key sent before the compose window has the focus back goes to that window and is lost (#322). The API does not list the progress window, but the compose window's focus changes show it: away (WINDOW_ID_NONE) and back.
const FOCUS_BACK_MS = 5000;
// No focus change this long after the save means the progress window never took the focus. The latest change seen came about 60 ms after the save.
const FOCUS_QUIET_MS = 300;

async function save_then_await_compose_focus(window_id, save) {
  // undefined until the first focus change during the save, then the id of the window that got the focus (WINDOW_ID_NONE when it went to a window the API does not list).
  let last_focused_id;
  const on_focus_changed = (focused_id) => (last_focused_id = focused_id);
  browser.windows.onFocusChanged.addListener(on_focus_changed);
  try {
    const was_focused = (await browser.windows.get(window_id)).focused;
    const saved = await save();
    const saved_at = Date.now();
    // A compose window behind another window has no focus to get back.
    if (!was_focused) return saved;
    while (Date.now() - saved_at < FOCUS_BACK_MS) {
      const focus_is_back = last_focused_id === undefined ? Date.now() - saved_at >= FOCUS_QUIET_MS : last_focused_id === window_id;
      if (focus_is_back && (await browser.windows.get(window_id)).focused) return saved;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`the compose window did not get the focus back within ${FOCUS_BACK_MS} ms of the draft save (last focus change to window ${last_focused_id ?? "none"})`);
  } finally {
    browser.windows.onFocusChanged.removeListener(on_focus_changed);
  }
}

// Saves the open compose window as a draft and returns the raw source of the saved message, to check what a draft holds. It answers once the compose window has the focus back, so the next key reaches it.
async function save_draft_raw() {
  const [window] = await browser.windows.getAll({ populate: true, windowTypes: ["messageCompose"] });
  const saved = await save_then_await_compose_focus(window.id, () => browser.compose.saveMessage(window.tabs[0].id, { mode: "draft" }));
  const raw = await browser.messages.getRaw(saved.messages[0].id, { data_format: "File" });
  return await raw.text();
}

// The MailExtension id of the message with this Message-ID, which the bridge's reply-to takes.
async function message_api_id(header_id) {
  return (await find_in_accounts(header_id))?.id ?? null;
}

async function all_drafts() {
  const drafts = [];
  for (const account of await browser.accounts.list(true)) for (const folder of account.folders ?? []) if (folder.type === "drafts") drafts.push(folder);
  return (await Promise.all(drafts.map(async (folder) => all_messages(await browser.messages.list(folder.id))))).flat();
}

async function newest_draft() {
  // A draft takes less than a second and the date counts whole seconds, so the later id decides between two of one second.
  return (await all_drafts()).sort((a, b) => new Date(b.date) - new Date(a.date) || b.id - a.id)[0] ?? null;
}

// The raw source of the newest message in a Drafts folder, for the draft that the bridge saved.
async function newest_draft_raw() {
  const newest = await newest_draft();
  if (!newest) return null;
  return await (await browser.messages.getRaw(newest.id, { data_format: "File" })).text();
}

// The raw source of every draft whose subject is exactly `subject`.
async function drafts_raw(subject) {
  const same_subject = (await all_drafts()).filter((draft) => draft.subject === subject);
  return await Promise.all(same_subject.map(async (draft) => await (await browser.messages.getRaw(draft.id, { data_format: "File" })).text()));
}

// Adds a recipient to the compose window with this subject as soon as it is open, for a draft that must correct its recipients. Answers false when no such window came within 5 s or it closed first.
async function add_recipient_when_open(subject, address) {
  for (const deadline = Date.now() + 5000; Date.now() < deadline; ) {
    for (const window of await browser.windows.getAll({ populate: true, windowTypes: ["messageCompose"] })) {
      const tab_id = window.tabs[0].id;
      const details = await browser.compose.getComposeDetails(tab_id).catch(() => null);
      if (details?.subject === subject) return browser.compose.setComposeDetails(tab_id, { to: [...details.to, address] }).then(() => true, () => false);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
}

// Shows the newest draft as a message in a window, to see how its HTML draws.
async function open_newest_draft() {
  const newest = await newest_draft();
  return newest ? (await browser.messageDisplay.open({ messageId: newest.id, location: "window" })).windowId ?? true : null;
}

// Writes an HTML draft holding `body`, saves it, closes it and opens the saved message again with `compose.beginNew`. Returns the body as Thunderbird gives it back, which shows how an embedded image comes back from a stored message.
async function draft_round_trip(body) {
  // Each step names itself when it hangs, so the NOTE says where.
  const step = (name, promise) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${name} did not return in 8 s`)), 8000))]);
  const tab = await step("beginNew", browser.compose.beginNew(undefined, { isPlainText: false, body, subject: "Draft image" }));
  const saved = await step("saveMessage", browser.compose.saveMessage(tab.id, { mode: "draft" }));
  await close_compose_windows();
  // Without an identity the call never returns when no account is the default, as with beginForward.
  const identity = (await browser.accounts.list()).flatMap((account) => account.identities)[0];
  const reopened = await step("beginNew of the draft", browser.compose.beginNew(saved.messages[0].id, { identityId: identity?.id }));
  return (await step("getComposeDetails", browser.compose.getComposeDetails(reopened.id))).body ?? "";
}

// Archive or delete what the mail tab has selected, through the API. It measures what Thunderbird leaves selected afterwards, independent of the keys.
async function act_on_selected(name) {
  // A main window by its type, the focused one when there are several, so a message window in front does not hide the mail tab.
  const main_windows = await browser.windows.getAll({ windowTypes: ["normal"] });
  const main_window = main_windows.find((window) => window.focused) ?? main_windows[0];
  const [mail_tab] = await browser.mailTabs.query({ active: true, windowId: main_window.id });
  const ids = (await all_messages(await browser.mailTabs.getSelectedMessages(mail_tab.id))).map((message) => message.id);
  if (name === "api_archive") await browser.messages.archive(ids);
  else await browser.messages.delete(ids);
}

// Shows the Views folder, tags two of its messages and returns the tab the view commands act on.
async function prepare_views() {
  const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
  const folders = (await browser.accounts.list(true)).flatMap((account) => account.folders ?? []);
  const views = folders.find((folder) => folder.path === "/Views");
  // The first display of a folder reports an error although the folder shows.
  await browser.mailTabs.update(mail_tab.id, { displayedFolder: views }).catch(() => {});
  // A folder shown for the first time lists no messages until Thunderbird has read its mbox.
  let messages = [];
  for (let attempt = 0; attempt < 20 && messages.length < 6; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    messages = await all_messages(await browser.messages.list(views.id));
  }
  const seen = [];
  for (const message of messages) {
    seen.push(message.headerMessageId);
    if (["views-4@fixture.invalid", "views-5@fixture.invalid"].includes(message.headerMessageId)) await browser.messages.update(message.id, { tags: ["$label1"] });
  }
  return seen;
}

// Applies a quick filter or a tab update straight through the API, for the commands that have no default key.
async function api_view(args) {
  const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
  if (args.filter) await browser.mailTabs.setQuickFilter(mail_tab.id, args.filter);
  if (args.update) await browser.mailTabs.update(mail_tab.id, args.update);
}

// Test-only read of the clipboard text. A write that failed in DesertBird leaves the earlier text, so the runner clears it first.
async function clipboard_text(set_to) {
  if (set_to !== undefined) await navigator.clipboard.writeText(set_to);
  return set_to === undefined ? await navigator.clipboard.readText() : null;
}

// messages.query by Message-ID found nothing on a fresh profile, and messages.list of a folder that was never shown is empty, because Thunderbird parses a folder when it first opens it.
// So the lookup shows each folder in the mail tab first, then walks the folders like state does.
async function find_message(header_id, folders, mail_tab_id) {
  for (const folder of folders) {
    if (folder.isVirtual) continue;
    await browser.mailTabs.update(mail_tab_id, { displayedFolder: folder }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const found = (await all_messages(await browser.messages.list(folder.id))).find((message) => message.headerMessageId === header_id);
    if (found) return found;
    const nested = await find_message(header_id, folder.subFolders ?? [], mail_tab_id);
    if (nested) return nested;
  }
  return null;
}
async function find_in_accounts(header_id) {
  const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
  return find_message(header_id, (await browser.accounts.list(true)).flatMap((account) => account.folders ?? []), mail_tab.id);
}

// Shows the folder of the message with this Message-ID in the mail tab and selects the message, so a key acts on it without folder-pane navigation.
async function select_message(header_id) {
  const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
  const message = await find_in_accounts(header_id);
  if (!message) throw new Error(`no message ${header_id}`);
  await browser.mailTabs.update(mail_tab.id, { displayedFolder: message.folder }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await browser.mailTabs.setSelectedMessages(mail_tab.id, [message.id]);
}

// DesertBird as the management API lists it.
async function own_addon() {
  return (await browser.management.getAll()).find((addon) => addon.name === "DesertBird");
}

// Tab commands for the tab checks. They drive tabs the way a mouse click does, with no key.
async function tab_command(command) {
  const [window] = await browser.windows.getAll({ populate: true, windowTypes: ["normal"] });
  const tabs = window.tabs;
  if (command.name === "open_content_tab") return { opened: (await browser.tabs.create({ url: "about:blank" })).id };
  // The `web` kind: a page of the local web fixture, and the helper's own page as another add-on's page. Both report to the fixture on `log`.
  if (command.name === "open_web_tab") return { opened: (await browser.tabs.create({ url: command.args.url })).id };
  if (command.name === "open_helper_page") return { opened: (await browser.tabs.create({ url: browser.runtime.getURL(`page.html?log=${command.args.log}`) })).id };
  // The tabs API refuses another add-on's page, so the own_pages kind installs a copy of DesertBird that opens its pages on this message.
  if (command.name === "open_own_page") {
    const own = await own_addon();
    return { opened: await browser.runtime.sendMessage(own.id, command.args.page) };
  }
  // The start_page kind installs a copy of DesertBird that uninstalls itself on this message. management.setEnabled is refused for it, and an uninstall runs the same shutdown (`isAppShutdown` false) as a disable.
  if (command.name === "uninstall_desertbird") {
    const own = await own_addon();
    return { sent: await browser.runtime.sendMessage(own.id, "uninstall").catch((error) => String(error)) };
  }
  if (command.name === "open_popup_window") return { opened: (await browser.windows.create({ type: "popup", url: "about:blank" })).id };
  if (command.name === "open_normal_window") return { opened: (await browser.windows.create({ type: "normal", ...command.args })).id };
  // The remove call can outlast the answer on a main window, so it is not awaited.
  if (command.name === "close_normal_window") return { closed: (browser.windows.remove(command.args.id).catch(console.error), true) };
  if (command.name === "close_popup_window") return { closed: await browser.windows.remove(command.args.id).then(() => true) };
  if (command.name === "open_mail_tab") return { opened: (await browser.mailTabs.create({})).id };
  if (command.name === "move_first_tab") return { moved: await browser.tabs.move(tabs[0].id, { index: 1 }).then((moved) => moved.map((tab) => tab.index)) };
  if (command.name === "open_message_tab") {
    const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
    const [message] = (await browser.mailTabs.getSelectedMessages(mail_tab.id)).messages;
    const before = new Set((await browser.tabs.query({})).map((tab) => tab.id));
    const opened = await open_and_wait(
      () => browser.messageDisplay.open({ location: "tab", messageId: message.id, active: true }),
      async () => (await browser.tabs.query({ type: "messageDisplay" })).find((tab) => !before.has(tab.id)),
    );
    return { opened: opened?.id ?? null };
  }
  if (command.name === "select_tab") return { updated: (await browser.tabs.update(tabs[command.args.index].id, { active: true })).id };
  if (command.name === "reset_tabs") {
    for (const tab of tabs.slice(1)) await browser.tabs.remove(tab.id);
    return { reset: true };
  }
  if (command.name === "remove_tab") return { removed: await browser.tabs.remove(tabs[command.args.index].id).then(() => true) };
  throw new Error(`unknown tab command ${command.name}`);
}

// What the body report script last sent: the scroll state of the message document that reported last, and whether DesertBird's body script had marked it.
let latest_body = null;
browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.kind === "body_report") latest_body = { ...message, tab_id: sender.tab?.id ?? null, window_id: sender.tab?.windowId ?? null, received: Date.now() };
});

// messageDisplay.open resolves when the message has loaded, which is the barrier callers rely on. Thunderbird never fires MsgLoaded for a feed item that loads its web page, so open() never settles there. After the limit the container itself is the answer, found by polling.
async function open_and_wait(open, find_added) {
  const opening = open();
  opening.catch(() => {});
  const limit = new Promise((resolve) => setTimeout(() => resolve(undefined), 4000));
  const result = await Promise.race([opening, limit]);
  if (result !== undefined) return result;
  // A rejection reached the race above and throws to the caller. Here open() is still pending, and the poll stops by 12 s so the whole wait stays under the 20 s ask timeout.
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const added = await find_added();
    if (added) return added;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

// Opens the selected message in its own window, as a key-less double click would.
async function open_message_window() {
  const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
  const [message] = (await browser.mailTabs.getSelectedMessages(mail_tab.id)).messages;
  const before = new Set((await browser.windows.getAll()).map((window) => window.id));
  const opened = await open_and_wait(
    () => browser.messageDisplay.open({ location: "window", messageId: message.id }),
    async () => (await browser.windows.getAll({ windowTypes: ["messageDisplay"] })).find((window) => !before.has(window.id)),
  );
  return opened ? (opened.windowId ?? opened.id) : null;
}

// Folder history probe. folder_events_start records every onDisplayedFolderChanged event with a clock stamp, folder_events_read returns them.
const folder_events = [];
let folder_events_listening = false;
function folder_events_start() {
  folder_events.length = 0;
  if (folder_events_listening) return;
  folder_events_listening = true;
  browser.mailTabs.onDisplayedFolderChanged.addListener((tab, folder) => folder_events.push({ at: Math.round(performance.now()), tab_id: tab?.id ?? null, account_id: folder?.accountId ?? null, path: folder?.path ?? null }));
}

const flat_folders = (folders) => folders.flatMap((folder) => [folder, ...flat_folders(folder.subFolders ?? [])]);

// Shows a folder by path through mailTabs.update and reports what the call did: whether it threw, how long it took, and what a query right after shows.
async function show_folder(path) {
  const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
  const folder = flat_folders((await browser.accounts.list(true)).flatMap((account) => account.folders ?? [])).find((candidate) => candidate.path === path);
  if (!folder) throw new Error(`no folder ${path}`);
  const started = Math.round(performance.now());
  let update_error = null;
  await browser.mailTabs.update(mail_tab.id, { displayedFolder: folder }).catch((error) => { update_error = String(error); });
  const returned = Math.round(performance.now());
  let query_error = null;
  let shown = null;
  await browser.mailTabs.query({ active: true, currentWindow: true }).then(([tab]) => { shown = tab?.displayedFolder?.path ?? null; }).catch((error) => { query_error = String(error); });
  return { started, returned, update_error, query_error, shown_right_after: shown };
}

// Looks a folder up by account id and path, as folder.open and the jump commands do.
async function query_folder(args) {
  const found = await browser.folders.query(args.query);
  return { found: found.map((folder) => ({ id: folder.id, path: folder.path, account_id: folder.accountId, special_use: folder.specialUse ?? [] })) };
}

async function post(body) {
  await fetch(`${SINK_URL}/state`, { method: "POST", body: JSON.stringify(body) });
}

async function poll_forever() {
  for (;;) {
    let command = { name: null, seq: -1 };
    try {
      command = await (await fetch(`${SINK_URL}/poll`)).json();
      if (command.name === "state") await post({ seq: command.seq, ...(await collect()) });
      else if (command.name === "api_archive" || command.name === "api_delete") {
        await act_on_selected(command.name);
        await post({ seq: command.seq, acted: command.name });
      } else if (command.name?.startsWith("select:")) {
        await select_message(command.name.slice(7));
        await post({ seq: command.seq, selected: true });
      } else if (command.name === "select_many") {
        // The first id's folder shows, and the rest are looked up in it, so every id must live in one folder.
        await select_message(command.args.header_ids[0]);
        const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
        const listed = await all_messages(await browser.mailTabs.getListedMessages(mail_tab.id));
        const wanted = listed.filter((message) => command.args.header_ids.includes(message.headerMessageId));
        if (wanted.length !== command.args.header_ids.length) throw new Error(`select_many found ${wanted.length} of ${command.args.header_ids.length} ids in the shown folder`);
        await browser.mailTabs.setSelectedMessages(mail_tab.id, wanted.map((message) => message.id));
        await post({ seq: command.seq, selected: wanted.length });
      } else if (command.name === "deselect_all") {
        const [mail_tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
        await browser.mailTabs.setSelectedMessages(mail_tab.id, []);
        await post({ seq: command.seq, deselected: true });
      } else if (command.name === "tell_desertbird") {
        // The seeded xpi of the piece listens for this message (`onMessageExternal`), as the own pages piece does.
        const own = await own_addon();
        await post({ seq: command.seq, answer: await browser.runtime.sendMessage(own.id, command.args.message) });
      } else if (command.name === "selection") {
        // A light read for timing: the shown folder and the selected ids, with none of the folder listing that "state" does.
        const [tab] = await browser.mailTabs.query({ active: true, currentWindow: true });
        const selected = await all_messages(await browser.mailTabs.getSelectedMessages(tab.id));
        await post({ seq: command.seq, folder: tab.displayedFolder?.path ?? null, ids: selected.map((message) => message.headerMessageId) });
      } else if (command.name === "folder_unread") {
        const counts = {};
        for (const folder of await browser.folders.query({})) counts[folder.path] = { special: folder.specialUse ?? [], virtual: folder.isVirtual ?? false, info: await browser.folders.getFolderInfo(folder.id).then((info) => info.unreadMessageCount, (error) => String(error)) };
        await post({ seq: command.seq, counts });
      } else if (command.name === "open_message_window") {
        await post({ seq: command.seq, opened: await open_message_window() });
      } else if (command.name === "focus_window") {
        await browser.windows.update(command.args.windowId, { focused: true });
        await post({ seq: command.seq, focused: true });
      } else if (command.name === "report_window") {
        // The message document of the window sends a fresh report, so a wait can read that window and no other.
        const [tab] = await browser.tabs.query({ windowId: command.args.windowId });
        await browser.tabs.sendMessage(tab.id, { kind: "report_now" });
        await post({ seq: command.seq, asked: true });
      } else if (command.name === "close_message_windows") {
        for (const window of await browser.windows.getAll({ windowTypes: ["messageDisplay"] })) await browser.windows.remove(window.id);
        await post({ seq: command.seq, closed: true });
      } else if (command.name === "save_draft_raw") {
        await post({ seq: command.seq, raw: await save_draft_raw() });
      } else if (command.name === "compose_set_html") {
        // Sets the body of the open HTML compose window, to put a list, a link or an image in it.
        const [window] = await browser.windows.getAll({ populate: true, windowTypes: ["messageCompose"] });
        await browser.compose.setComposeDetails(window.tabs[0].id, { body: command.args.body });
        await post({ seq: command.seq, set: true });
      } else if (command.name === "message_api_id") {
        await post({ seq: command.seq, id: await message_api_id(command.args.header_id) });
      } else if (command.name === "open_newest_draft") {
        await post({ seq: command.seq, opened: await open_newest_draft() });
      } else if (command.name === "newest_draft_raw") {
        await post({ seq: command.seq, raw: await newest_draft_raw() });
      } else if (command.name === "drafts_raw") {
        await post({ seq: command.seq, raw: await drafts_raw(command.args.subject) });
      } else if (command.name === "add_recipient_when_open") {
        await post({ seq: command.seq, added: await add_recipient_when_open(command.args.subject, command.args.address) });
      } else if (command.name === "draft_round_trip") {
        await post({ seq: command.seq, body: await draft_round_trip(command.args.body).catch((error) => `error: ${error.message}`) });
      } else if (command.name === "make_contacts") {
        const [book] = await browser.addressBooks.list();
        for (const first of ["Alice", "Alina", "Alison", "Alijah"]) await browser.contacts.create(book.id, { FirstName: first, LastName: "Fixture", DisplayName: `${first} Fixture`, PrimaryEmail: `${first.toLowerCase()}@fixture.invalid` });
        await post({ seq: command.seq, made: true });
      } else if (command.name === "close_compose") {
        await close_compose_windows();
        await post({ seq: command.seq, closed: true });
      } else if (command.name === "prepare_views") {
        const seen = await prepare_views();
        await post({ seq: command.seq, prepared: true, seen });
      } else if (command.name === "api_view") {
        await api_view(command.args);
        await post({ seq: command.seq, applied: true });
      } else if (command.name === "probe_plain_text") {
        const utils = browser.messengerUtilities;
        const converted = utils?.convertToPlainText ? await utils.convertToPlainText("<html><head><title>T</title></head><body><p>It&#39;s &eacute;</p><table><tr><td>A</td><td>B</td></tr></table></body></html>") : null;
        await post({ seq: command.seq, has_utils: Boolean(utils), has_convert: Boolean(utils?.convertToPlainText), converted });
      } else if (command.name === "read_clipboard") {
        await post({ seq: command.seq, text: await clipboard_text() });
      } else if (command.name === "clear_clipboard") {
        await clipboard_text("");
        await post({ seq: command.seq, cleared: true });
      } else if (["open_content_tab", "open_own_page", "open_popup_window", "close_popup_window", "open_normal_window", "close_normal_window", "open_message_tab", "open_mail_tab", "move_first_tab", "select_tab", "remove_tab", "reset_tabs", "open_web_tab", "open_helper_page", "uninstall_desertbird"].includes(command.name)) {
        await post({ seq: command.seq, ...(await tab_command(command)) });
      } else if (command.name === "click_link") {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        await post({ seq: command.seq, ...(await browser.tabs.sendMessage(tab.id, { kind: "click_link", text: command.args.text })) });
      } else if (command.name === "folder_events_start") {
        folder_events_start();
        await post({ seq: command.seq, started: true });
      } else if (command.name === "folder_events_read") {
        await post({ seq: command.seq, events: folder_events, now: Math.round(performance.now()) });
      } else if (command.name === "show_folder") {
        await post({ seq: command.seq, ...(await show_folder(command.args.path)) });
      } else if (command.name === "import_mail") {
        // New mail arriving in a folder, for the demo film: each text is one message file, imported unread.
        const folder = flat_folders((await browser.accounts.list(true)).flatMap((account) => account.folders ?? [])).find((candidate) => candidate.path === command.args.path);
        for (const text of command.args.messages) await browser.messages.import(new File([text], "arrival.eml"), folder, { read: false });
        await post({ seq: command.seq, imported: command.args.messages.length });
      } else if (command.name === "set_favorite") {
        // The start page lists favorite folders, and the fixture marks none.
        const folder = flat_folders((await browser.accounts.list(true)).flatMap((account) => account.folders ?? [])).find((candidate) => candidate.path === command.args.path);
        await browser.folders.update(folder, { isFavorite: true });
        await post({ seq: command.seq, favorite: folder.path });
      } else if (command.name === "compose_probe" || command.name === "app_pause") {
        const { verb, args = [] } = command.args;
        await post({ seq: command.seq, answer: await browser[command.name][verb](...args) });
      } else if (command.name === "begin_new") {
        await post({ seq: command.seq, tab_id: (await browser.compose.beginNew(undefined, command.args)).id });
      } else if (command.name === "refill_body_when_empty") {
        // The script writes the text into the page itself: Gecko refuses an editing command inside the input event of another one. It goes away with the window.
        const [window] = await browser.windows.getAll({ populate: true, windowTypes: ["messageCompose"] });
        const refill = `document.addEventListener("input", () => { if (!document.body.textContent.trim()) (document.querySelector("p") ?? document.body).textContent = ${JSON.stringify(command.args.text)}; }); true`;
        await browser.tabs.executeScript(window.tabs[0].id, { code: refill });
        await post({ seq: command.seq, set: true });
      } else if (command.name === "query_folder") {
        await post({ seq: command.seq, ...(await query_folder(command.args)) });
      }
    } catch (error) {
      await post({ seq: command.seq, error: String(error) }).catch(() => {});
    }
    // A short gap, because every wait in run.mjs is a loop of commands and this gap is the floor of each one.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

poll_forever();
