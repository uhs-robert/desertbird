// The contract between the Experiment (chrome side) and the background page. Both import this file and nothing else from each other.
// Every value crosses the Experiment boundary as structured-clone data. No verb takes a script, a URL or a free string to run.

import { COMPILED_KEYMAP_VERSION } from "../../vendor/desertfox/prefix_tree.ts";

export { COMPILED_KEYMAP_VERSION };

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Compiled keymap as data. Leaves name command ids. The parent looks them up in its fixed motion table and ignores unknown ids. */
export interface KeymapTree {
    version: typeof COMPILED_KEYMAP_VERSION;
    root: JsonValue;
}

/** The storage key of the record the background keeps: the compiled keymaps and the hash of the bindings they came from. The page script of the own pages reads its tree from here. */
export const KEYMAP_STORAGE_KEY = "desertbird_compiled_keymap";

/**
 * The handoff between the page script of an own page and the chrome runtimes. The page script sets this attribute on the root element of the page once it holds its keymap and listens for keys.
 * While the runtimes see it on the innermost focused document they can read, they leave the keys to the page script.
 * The handoff is a marker and not an Experiment verb, so the verb table stays fixed. A mail can carry the same attribute in its own markup, so the window handler does not read it in a message, where no own page shows.
 */
export const BODY_SCRIPT_LIVE_ATTRIBUTE = "data-desertbird-keys";

/** Set on the main window's root element while a hint pick of the `hints` Experiment shows labels. The page keys of `pages.js` listen on the same window root ahead of the pick, and they pass every key while it is set. A marker and not a call, because the two bundles share no state. */
export const HINTS_LIVE_ATTRIBUTE = "data-desertbird-hints";

/** Set on the main window's root element by the key runtime of `keys.js` to the mode its label shows. The page keys of `pages.js` see a key of the reading pane first, and they pass every key while it reads `resize`, so the resize mode the focus took into the pane keeps its keys. A marker and not a call, because the two bundles share no state. */
export const KEYS_MODE_ATTRIBUTE = "data-desertbird-mode";

/** Bumped on the main window's root element each time a hint pick ends, by a pick or a cancel, and never removed. The key runtimes of `keys.js` and `pages.js` read it to end their hold after `f`: the labels have taken and given back the keys, so a plain key is no longer a stray one. A counter and not a flag, so a runtime sees an end that happened after its own hold began. */
export const HINTS_DONE_ATTRIBUTE = "data-desertbird-hints-done";

/** Set on the main window's root element while a hint pick holds the keys after a typo, to the time in milliseconds the hold ends. The page keys see a key before the pick, so they read it and drop the same plain keys the pick drops. The pick removes it when it ends. A marker whose time has passed holds nothing, so one left behind is harmless. */
export const HINTS_HOLD_ATTRIBUTE = "data-desertbird-hints-hold";

/** The storage key of the settings the user changed. The page script of the own pages reads its scroll step from here. */
export const SETTINGS_STORAGE_KEY = "desertbird_settings";
/** The command line history: a list of lines, oldest first. The background writes it and the command line page reads it. */
export const CMDLINE_HISTORY_STORAGE_KEY = "desertbird_cmdline_history";
/** The lines typed after `/` and `?`, in the same shape as the command line history. */
export const SEARCH_HISTORY_STORAGE_KEY = "desertbird_search_history";
/** The quick filter the add-on last set for each mail tab, by tab id, in session storage. The API cannot read the filter back, so a restart of the background page would otherwise forget what Escape restores. */
export const APPLIED_FILTERS_STORAGE_KEY = "desertbird_applied_filters";
/** The `/` register: the last committed search, `{ text, direction }`. `n` and `N` read it, and it survives a restart of the add-on. */
export const SEARCH_REGISTER_STORAGE_KEY = "desertbird_search_register";

/** The start page, from the add-on's base URL. The `start_page` setting makes it Thunderbird's message pane start page (`mailnews.start_page.url`), and the mail tab treats that page as a reading pane. */
export const START_PAGE_PATH = "start/start.html";

/** The default of the `message_scroll_step_px` setting: one `j` or `k` in a message. */
export const MESSAGE_SCROLL_STEP_PX = 40;

/**
 * A key of an own page whose command runs in the background (`:` opens the command line). The page script sends the leaf it matched. The background takes the window and the displayed messages from the sender, never from this message, and runs the command through the router and its one validator.
 * Only a command that a key of a message or an own page binds is accepted.
 */
export interface BodyInvokeRequest {
    type: "body.invoke";
    command: string;
    args: Record<string, JsonValue>;
    count: number;
}

/** The keys typed so far in a half-typed sequence on an own page, counts left out. No keys means no sequence is pending. The background takes the window from the sender. `tree` names the keys the panel lists: the page script sends `own` and gets the page keys. */
export interface BodyPendingRequest {
    type: "body.pending";
    keys: string[];
    tree?: "own" | "window";
    /** A hold keeps the group of `keys` open. */
    held?: true | undefined;
}

/** Insert mode started or ended on an own page, for the mode label. The background takes the window from the sender. */
export interface BodyModeRequest {
    type: "body.mode";
    mode: "insert" | "normal";
}

/** Ctrl+E in a compose body. The background takes the window from the sender and runs `compose.edit_external` there. */
export interface ComposeEditRequest {
    type: "compose.edit";
}

/** The background asks the page script of an own page to find text and highlight it. The pattern is literal text, never a regular expression. */
export interface BodyFindRequest {
    type: "body.find";
    pattern: string;
}

/** The background asks the page script to find the whole word the selection holds, which after a find is the current match. `backwards` is the direction of the search, and `n` then follows it. */
export interface BodyFindWordRequest {
    type: "body.find";
    source: "word";
    backwards: boolean;
}

/** `found` is false when the text is not in the message. For a word search `word` is empty when the message has no selection to take a word from, and `other` is false when the word has no match but the one it started on. */
export interface BodyFindReply {
    found: boolean;
    word?: string;
    other?: boolean;
}

/** The key matcher reads no setting: it walks the tree alone. The object stays so a setting can join without a new verb shape. */
export type MatcherSettings = Record<string, never>;

export interface KeysInstallArgs {
    tree: KeymapTree;
    settings: MatcherSettings;
    /** Ids of the commands that take the keyboard away from the list (they open the overlay). The runtime holds plain keys after one fires, until the focus moves. */
    holdCommands: string[];
    /** Ids of the commands that open a folder (see `opens_folder`). The runtime holds the keys behind one until `commandSettled`, and then runs them on the new folder. */
    jumpCommands: string[];
}

/** Where a key was typed, read in its own handler. The background runs the command later, and a pane key or a folder change may have come in between. Both are left out where no key was typed in the mail tab (the command line, the bridge, another tab), and for a step behind one the background runs, which acts on what that step leaves. The command then reads the live state. */
export interface KeyPosition {
    /** The focused pane: 0 the folder pane, 1 the thread list, 2 the reading pane. */
    keyPane?: number;
    /** The MailExtension id of the shown folder, empty when none was shown. */
    keyFolderId?: string;
}

/** Payload of the `keys.onInvocation` event: a background leaf fired in a window. */
export interface KeysInvocation extends KeyPosition {
    command: string;
    args: Record<string, JsonValue>;
    count: number;
    windowId: number;
    /** The MailExtension ids of the messages selected when the key was pressed. The command acts on these, not on what is selected when it arrives. */
    messageIds: number[];
    /** The key already tried this pane move and no pane took the focus. The background then only reports it: a second try would come after the keys that followed. */
    refused?: true;
    /** The key runtime holds the keys behind this command until `keys.commandSettled` comes with this number. */
    waitId?: number;
}

/** The other thing `keys.onInvocation` carries: the keys typed so far in a half-typed sequence, counts left out. No keys means no sequence is pending. It rides the invocation event to keep the key runtime small. */
export interface KeysPending {
    command: "pending";
    keys: string[];
    windowId: number;
    /** The tree the panel lists: a page tab names its own (`page`, `message` in a message tab, `window` in a message window). A report without one is the mail tab's. */
    source?: "page" | "message" | "window" | "compose";
    /** With no keys: show the root of the tree at once (`<A-?>`) and not end the panel. */
    root?: true;
    /** A hold keeps the group of `keys` open: the panel opens at once and says how to leave. */
    held?: true;
}

/** The third thing `keys.onInvocation` carries: visual mode, resize mode (`e r`) or manual insert mode (`i` in a page tab) started or ended in a window. Only the key runtimes know them. Insert from a focused text field is not sent: the status bar label reads the focus itself. */
export interface KeysMode {
    command: "mode";
    mode: ModeName;
    windowId: number;
}

export type KeysEvent = KeysInvocation | KeysPending | KeysMode;

export const MODE_NAMES = ["normal", "visual", "insert", "resize"] as const;
export type ModeName = (typeof MODE_NAMES)[number];

export const MODE_INDICATORS = ["always", "not_normal", "off"] as const;
export type ModeIndicator = (typeof MODE_INDICATORS)[number];

/** How the status bar label draws the mode: `classic` is colored text such as `-- NORMAL --`, `badge` is the mode name in a colored pill. */
export const MODE_LABEL_STYLES = ["classic", "badge"] as const;
export type ModeLabelStyle = (typeof MODE_LABEL_STYLES)[number];

/** The label colors of one color scheme, each as `#rrggbb`: one per mode, and the text on a badge. */
export interface ModeLabelScheme {
    normal: string;
    visual: string;
    insert: string;
    resize: string;
    on_badge: string;
}

/** Both schemes cross, and the parent picks the one Thunderbird itself uses. The background page sees the OS scheme, which Thunderbird can differ from. */
export interface ModeLabelColors {
    dark: ModeLabelScheme;
    light: ModeLabelScheme;
}

/** How the active look draws the mode label, as inline CSS declarations the background builds from its per-look table (`background/theme/label_looks.ts`): the bundles hold no table. `badge` is the font and shape of a badge, `classic` the font of classic text, and `bracketed` wraps the badge text in square brackets. */
export interface ModeLabelLook {
    badge: string;
    classic: string;
    bracketed: boolean;
}

/** What the status bar label of a window shows. `mode` is the mode the key runtime reports. The parent turns it into insert while a text field has the focus, and applies `indicator` to the result, which is why the setting travels with it. The parent maps mode and style to the text, and takes the colors from `colors`. */
export interface OverlaySetModeLabelArgs {
    windowId: number;
    mode: ModeName;
    indicator: ModeIndicator;
    style: ModeLabelStyle;
    colors: ModeLabelColors;
    look: ModeLabelLook;
}

/** The pages the overlay can show. The parent maps each name to a page of the extension, so a caller never names a path or an address. `cmdline` takes the keyboard. `hud` (the which-key panel and the toasts) never does and lets clicks through. */
export const OVERLAY_SURFACES = ["cmdline", "hud"] as const;
export type OverlaySurface = (typeof OVERLAY_SURFACES)[number];

export interface OverlayMountArgs {
    windowId: number;
    surface: OverlaySurface;
    /** Lets mouse clicks through the box to the window under it. The search line sets it: its page is transparent and the keyboard drives it. */
    clickThrough?: boolean;
}

export interface OverlayUnmountArgs {
    windowId: number;
    surface: OverlaySurface;
}

/** Sizes the command line box to its page. `mount` is the number the parent put in the page's address, so a message of an earlier page, which the background may still be relaying, finds no box. Only `cmdline` has a box that fits its content. */
export interface OverlayResizeArgs {
    windowId: number;
    surface: "cmdline";
    mount: number;
    /** The height of the page's card in CSS pixels. The parent keeps it inside the window. */
    height: number;
}

/** The height of the command line box from the mount until the page reports its card, in pixels. It shows the input line of every look at any font scale of one or less. The box stays at opacity 0 until the first report or a short failsafe (`src/chrome/overlay.ts`), so no frame shows at the wrong size. */
export const CMDLINE_INITIAL_HEIGHT_PX = 80;

/** The most the toasts rise above a confirm prompt. The hud box is 520 px high, and three stacked toasts need about 130 px of it, so a taller prompt (a font scale far above 1) overlaps its own top edge and never clips a toast. */
export const MAX_LIFT_PX = 380;

/** The space between the top of the command line box and the toasts that sit above it, in pixels. */
export const LIFT_GAP_PX = 12;

/** The title the command line page sets once its input has the focus. The overlay host reads it as "ready", so the page and the host name it from here. */
export const OVERLAY_READY_TITLE = "DesertBird command line";

/** Payload of the `overlay.onClosed` event: a surface left a window without an `unmount` call, because the front tab changed or the window closed. */
export interface OverlayClosed {
    windowId: number;
    surface: OverlaySurface;
    /** Set when the host closed the surface because its page was not ready in time. Absent for the other ways out. */
    reason?: "not_ready";
}

/** The Experiment namespaces and their verbs. A new verb needs a reason in the commit message. */
export const EXPERIMENT_VERBS = {
    keys: { functions: ["install", "act", "commandSettled"], events: ["onInvocation"] },
    overlay: { functions: ["mount", "unmount", "setModeLabel", "resize", "releaseStartPage"], events: ["onClosed"] },
    hints: { functions: ["pick"], events: ["onDone"] },
    pages: { functions: ["install", "waitForLoad", "find", "act"], events: ["onInvocation"] },
    // Loaded on first use, so the folder pane verbs stay out of the key script, which loads at startup.
    folderpane: { functions: ["fold", "focused", "viewRowCount", "viewFindRow", "indexFolder"], events: [] },
    // Loaded on first use, so the thread list, pane focus and app verbs stay out of the key script.
    app: { functions: ["viewRows", "viewThread", "viewAllThreads", "viewScroll", "paneFocus", "paneResize", "appCommand", "appOpenPage", "appCloseWindow", "listReady"], events: [] },
    // Loaded on first use, like `folderpane`. Opens the native context menu of what the focus is on.
    context: { functions: ["open"], events: [] },
    // Loaded on first use, like `folderpane`.
    zoom: { functions: ["get", "set"], events: [] },
    // Loaded on first use. The background calls it at each start while the `start_page` setting is on.
    startpage: { functions: ["holdStartPage", "goStartPage"], events: [] },
    // Loaded at startup by the first install, since it takes the keys of the compose windows.
    composewin: { functions: ["install", "act"], events: ["onInvocation"] },
    // Loaded on first use, like `folderpane`.
    filter: { functions: ["set", "searching"], events: [] },
    // Loaded on first use, like `folderpane`. Only the bridge's drafts call it.
    draftwin: { functions: ["open", "save", "close"], events: [] },
    // Loaded on first use, like `folderpane`. Only a send of the bridge calls it.
    sendwin: { functions: ["check", "open", "send", "close"], events: [] },
    // Loaded at startup by the first install, since it takes keys in every window, dialogs included.
    menukeys: { functions: ["install"], events: [] },
} as const;

/** Whether the command, run with these args, opens a folder. `] u` and `] U` are one command, and only the second leaves the shown folder. */
export const opens_folder = (jump_commands: readonly string[], { command, args }: Pick<KeysInvocation, "command" | "args">): boolean => jump_commands.includes(command) && (command !== "step.unread" || args.scope === "all_folders");

/** The motion and selection commands the bridge may start in the mail tab of a main window, each the id of a command the key runtime runs from its own table. The schema enum of `keys.act` lists the same ids. */
export const KEYS_ACT_IDS = ["motion.down", "motion.up", "motion.top", "motion.bottom", "visual.toggle", "select.toggle"] as const;

/** Runs one motion or selection command in the thread list of a window, as its key does. */
export interface KeysActArgs {
    windowId: number;
    id: (typeof KEYS_ACT_IDS)[number];
}

/** Ends the wait of the keys held behind a command. `ok` is false when the command failed or took too long. */
export interface KeysCommandSettledArgs {
    waitId: number;
    ok: boolean;
}

/** Call and event shapes as the background sees them on `browser.keys`. */
export interface KeysApi {
    install(args: KeysInstallArgs): Promise<void>;
    /** Answers nothing. Rejects when no hooked window has that id, its front tab is not the mail tab with a thread list, the folder pane or the reading pane has the focus, or insert or resize mode is active. */
    act(args: KeysActArgs): Promise<void>;
    /** Runs the keys held behind the command, or drops them when `ok` is false. True when it dropped keys. A number no hold waits for is ignored. */
    commandSettled(args: KeysCommandSettledArgs): Promise<boolean>;
    onInvocation: { addListener(listener: (event: KeysEvent) => void): void; removeListener(listener: (event: KeysEvent) => void): void };
}

/** Call shapes as the background sees them on `browser.app`: the thread list, pane focus and app verbs. Its script loads when the first call is made. */
export interface AppApi {
    viewRows(args: AppViewRowsArgs): Promise<AppViewRowsResult>;
    viewThread(args: AppViewThreadArgs): Promise<void>;
    viewAllThreads(args: AppViewAllThreadsArgs): Promise<void>;
    viewScroll(args: AppViewScrollArgs): Promise<void>;
    paneFocus(args: AppPaneFocusArgs): Promise<boolean>;
    paneResize(args: AppPaneResizeArgs): Promise<boolean>;
    appCommand(args: AppCommandArgs): Promise<boolean>;
    /** False when the page is not offered (chat while turned off). */
    appOpenPage(args: AppOpenPageArgs): Promise<boolean>;
    /** True when the window closed. False when it stayed open after its save prompts: Cancel was chosen, or the app hid the window instead. */
    appCloseWindow(args: AppCloseWindowArgs): Promise<boolean>;
    /** Resolves true once the thread list of the shown folder can take a key, and false when that takes over 2 seconds. */
    listReady(args: AppListReadyArgs): Promise<boolean>;
}

/** Installs the page keymap: the keys of the tabs that are not the mail tab. */
export interface PagesInstallArgs {
    pageTree: KeymapTree;
    /** The keys of a message tab and of the mail tab's reading pane, header and body. */
    messageTree: KeymapTree;
    /** The keys of a message window, cut from the message window tree as `messageTree` is cut from the message tree. */
    windowTree: KeymapTree;
    /** The keys that run while a text field has the focus (in the mail tab too) or manual insert mode is on. */
    typingTree: KeymapTree;
    /** Ids of the commands that open the overlay. The runtime holds plain keys after one fires, until the focus moves. */
    holdCommands: string[];
    /** The `message_scroll_step_px` setting: one `j` in a message tab or a message window. Absent takes the page step. */
    messageScrollStepPx?: number;
}

/** Opens the load wait of a message window or message tab for a command the command line runs next. */
export interface PagesWaitForLoadArgs {
    windowId: number;
    /** The command id. Only a command that loads another message opens a wait. */
    command: string;
}

/** Finds in the message of a message tab or a message window. With `pattern` it finds that text from the top, as `BodyFindRequest` does. Without one it finds the word of the selection in the direction `backwards` gives, as `BodyFindWordRequest` does. */
export interface PagesFindArgs {
    windowId: number;
    /** Null as well as absent on the chrome side: the schema passes an optional argument the caller left out as null. */
    pattern?: string | null;
    backwards?: boolean | null;
}

/** The reading actions the bridge may start in a shown message (`message.*`), or in the front tab of the main window when it is not the mail tab (`page.*`). Each is the id of a command that scrolls or finds. The schema enum of `pages.act` lists the same ids. */
export const PAGES_ACT_IDS = ["message.scroll_down", "message.scroll_up", "message.half_page_down", "message.half_page_up", "message.page_down", "message.page_up", "message.scroll_left", "message.scroll_right", "message.edge_left", "message.edge_right", "message.top", "message.bottom", "message.find_next", "message.find_prev", "page.scroll_down", "page.scroll_up", "page.half_down", "page.half_up", "page.page_down", "page.page_up", "page.scroll_left", "page.scroll_right", "page.edge_left", "page.edge_right", "page.top", "page.bottom"] as const;

/** Runs one reading action as its key does: in the message the front tab of a window shows, or for a `page.*` id in the page of its front tab. */
export interface PagesActArgs {
    windowId: number;
    id: (typeof PAGES_ACT_IDS)[number];
}

/** Call and event shapes as the background sees them on `browser.pages`. Its events carry the same payloads as `keys.onInvocation`. */
export interface PagesApi {
    install(args: PagesInstallArgs): Promise<void>;
    waitForLoad(args: PagesWaitForLoadArgs): Promise<void>;
    /** Answers as the page script answers `body.find`, or null when the front tab of the window shows no message body that `pages.js` can read: a mail tab with no message shown, any other tab, a body of another process that has no finder. A feed item's web page answers through Gecko's remote finder. */
    find(args: PagesFindArgs): Promise<BodyFindReply | null>;
    /** Answers nothing, never whether a find matched. Rejects when no window has that id, when a `message.*` id meets a front tab with no readable message, or when a `page.*` id meets the mail tab. */
    act(args: PagesActArgs): Promise<void>;
    onInvocation: KeysApi["onInvocation"];
}

/** Installs the keys of the compose windows: the tree of normal mode, and whether the send key may send. */
export interface ComposewinInstallArgs {
    composeTree: KeymapTree;
    /** The `compose_send` setting. While it is false the send key runs nothing. */
    allowSend: boolean;
    /** The `vim_on_escape` setting. While it is true, Escape from typing in a text field of the header starts vim mode. */
    vimOnEscape: boolean;
    /** The `vim_wrapped_rows` setting. While it is true, `j`, `k` and the arrows of vim mode in the body move by wrapped screen row. */
    vimWrappedRows: boolean;
    /** The look of the mode label in the status bar: the `mode_indicator_style` setting and the colors of the `theme` setting, as for the label of the main window. */
    labelStyle: ModeLabelStyle;
    labelColors: ModeLabelColors;
    labelLook: ModeLabelLook;
}

/** Starts a field jump or close in one compose window, as its key does. Send has no action. */
export interface ComposewinActArgs {
    windowId: number;
    action: "focus" | "close";
    /** The field of a jump. Null as well as absent on the chrome side, as in `PagesFindArgs`. */
    field?: "to" | "cc" | "bcc" | "subject" | "body" | null;
}

/** Call and event shapes as the background sees them on `browser.composewin`. Its event carries only invocations: a compose window has no hud, so no pending keys and no mode go out. */
export interface ComposewinApi {
    install(args: ComposewinInstallArgs): Promise<void>;
    /** Rejects when no hooked compose window has that id, or a jump names no field. */
    act(args: ComposewinActArgs): Promise<void>;
    onInvocation: KeysApi["onInvocation"];
}

export const MENU_DIRECTIONS = ["down", "up", "left", "right"] as const;
export type MenuDirection = (typeof MENU_DIRECTIONS)[number];

/** One key that moves an open menu: a single typed character such as `j` and the way it moves. */
export interface MenuKey {
    key: string;
    direction: MenuDirection;
}

export interface MenukeysInstallArgs {
    keys: MenuKey[];
}

/** Call shape as the background sees it on `browser.menukeys`. It has no event: the arrow is sent in the window and nothing is reported. */
export interface MenukeysApi {
    install(args: MenukeysInstallArgs): Promise<void>;
}

/** One visible row of the thread list. `depth` 0 is a thread root. `collapsed` is true for a thread whose replies are hidden. `flags` is the `nsMsgMessageFlags` word of the row's own message, so a collapsed thread shows its root's. The background reads the bits it needs. `id` is null when the extension cannot name the message. */
export interface ViewRow {
    index: number;
    id: number | null;
    depth: number;
    collapsed: boolean;
    unread: boolean;
    flags: number;
}

export interface AppViewRowsArgs {
    windowId: number;
    first: number;
    last: number;
}

/** `current` is the current row, or -1. `rows` holds the rows from `first` to `last` that exist, at most 500. */
export interface AppViewRowsResult {
    current: number;
    rows: ViewRow[];
}

export interface AppViewThreadArgs {
    windowId: number;
    row: number;
    open: boolean;
}

export interface AppViewAllThreadsArgs {
    windowId: number;
    open: boolean;
}

export interface AppViewScrollArgs {
    windowId: number;
    row: number;
    position: "center" | "top" | "bottom";
}

/** Folds the folder tree. The answer is false, with nothing done, unless the folder pane has the focus, or `pane` (the pane a key was typed in, as in `KeyPosition`) names it. `row` opens or closes the selected folder. `all` opens or closes every folder. `parent` ignores `open`: it closes the selected folder if it is open, else closes its parent and selects that. */
export interface FolderpaneFoldArgs {
    windowId: number;
    open: boolean;
    extent: "row" | "all" | "parent";
    pane?: number;
}

export interface FolderpaneFocusedArgs {
    windowId: number;
}

export interface FolderpaneIndexFolderArgs {
    folderId: string;
}

export interface FolderpaneViewRowCountArgs {
    windowId: number;
}

/** The flag a step command looks for. `unread` is the absence of the read bit. */
export type RowFlag = "unread" | "flagged" | "attachment";

/** Whether a header's flags word has the flag. The chrome scan and the background check after it both use this test. The bits are those of `nsMsgMessageFlags`: unread is the read bit (0x1) unset, starred is 0x4 and attachment 0x10000000. The bits sit in the expression and not in a table object, because the scan's bundle has no bytes to spare under its guard. */
export const flags_have = (flags: number, flag: RowFlag): boolean => ((flags & (flag === "unread" ? 0x1 : flag === "flagged" ? 0x4 : 0x10000000)) === 0) === (flag === "unread");

/** Walks the list from row `from` (clamped to the last row going back) and answers the `wanted`th row with the flag, else the last one found, else index -1. */
export interface FolderpaneViewFindRowArgs {
    windowId: number;
    from: number;
    forward: boolean;
    flag: RowFlag;
    wanted: number;
}

/** The `browser.folderpane` API, the folder pane verbs. Its script loads when the first call is made. `focused` says whether the folder pane has the focus. `viewRowCount` answers how many rows the message list shows now (a closed thread counts its root only), which `app.viewRows` does not tell. `viewFindRow` finds a row by its flags in chrome, so a step over a long list is one call. `indexFolder` builds the summary of a local folder that has none or an old one, so a message query finds its mail, and answers true once the parse finished and false for a folder that is not local or a parse that outlasts the timeout. */
export interface FolderpaneApi {
    fold(args: FolderpaneFoldArgs): Promise<boolean>;
    focused(args: FolderpaneFocusedArgs): Promise<boolean>;
    viewRowCount(args: FolderpaneViewRowCountArgs): Promise<number>;
    viewFindRow(args: FolderpaneViewFindRowArgs): Promise<FoundRow>;
    indexFolder(args: FolderpaneIndexFolderArgs): Promise<boolean>;
}

/** A row the flag scan found: its index and its message id, so a reread can tell whether the list moved. Index -1 and id null when none. */
export interface FoundRow {
    index: number;
    id: number | null;
}

export interface ZoomGetArgs {
    windowId: number;
}

/** `level` is 1 for 100%, from 0.3 to 5. */
export interface ZoomSetArgs {
    windowId: number;
    level: number;
}

export interface ContextOpenArgs {
    windowId: number;
}

/** The `browser.context` API: the native context menu of what the focus is on in a main, message or compose window. Its script loads when the first call is made. `open` answers false, doing nothing, when the focus has no target. */
export interface ContextApi {
    open(args: ContextOpenArgs): Promise<boolean>;
}

/** The `browser.zoom` API: the zoom of the message pane or the page a main or message window shows. Its script loads when the first call is made. `get` answers null and `set` answers false when the front tab has nothing to zoom. */
export interface ZoomApi {
    get(args: ZoomGetArgs): Promise<number | null>;
    set(args: ZoomSetArgs): Promise<boolean>;
}

/** The start page restore of `browser.overlay`, kept apart from `OverlayApi` because only the background's start page code calls it. It lives in the overlay because that API loads at every start, so its shutdown restores in every session. */
export interface OverlayStartPageApi {
    /** Gives back the start page `StartPageApi.holdStartPage` backed up and drops the backup, unless the user set another start page since. Does nothing without a backup. The parent does the same at a disable, an uninstall and an update, never at a quit. */
    releaseStartPage(): Promise<void>;
}

/** The `browser.startpage` API. Its script loads when the first call is made. */
export interface StartPageApi {
    /** Makes the page at `START_PAGE_PATH` Thunderbird's message pane start page and turns the start page on, after backing up the old values in the add-on pref `extensions.desertbird.start_page_backup`. */
    holdStartPage(): Promise<void>;
    /** Shows the start page in the mail tab of the most recent main window. False when another tab is in front or Thunderbird has the command disabled. */
    goStartPage(): Promise<boolean>;
}

/** The list filters `mailTabs.setQuickFilter` cannot carry. `listId` is a List-Id with its angle brackets (`<dev.example.org>`). `dateUs` is a message date in microseconds, and the filter shows the messages of its local calendar day. */
export interface FilterSetArgs {
    tabId: number;
    listId?: string;
    dateUs?: number;
}

/** The `browser.filter` API: the add-on's own part of the quick filter of a mail tab. Its script loads when the first call is made. `set` adds the part to the filters the tab shows, shows the filter bar and answers once the search ends: true, or false when it still ran after 5 s and the rows can still change. `mailTabs.setQuickFilter` removes the part again. */
export interface FilterSearchingArgs {
    tabId: number;
}

/** `searching` answers whether the search of the tab's list still runs, so a caller can wait past the 5 s of `set`. */
export interface FilterApi {
    set(args: FilterSetArgs): Promise<boolean>;
    searching(args: FilterSearchingArgs): Promise<boolean>;
}

/** `identityId` is the identity the draft is written from. With `originalId`, a MailExtension message id, the draft is a reply to the sender of that message. */
export interface DraftwinOpenArgs {
    identityId: string;
    originalId?: number;
}

export interface OpenedDraft {
    tabId: number;
}

/** `unknown` means that a draft may exist: the window closed during the save, or a copy failed and the retry that reported success brought no message. */
export type DraftSaveResult = "saved" | "failed" | "unknown";

/** `messageId` is the Message-ID of the saved message without brackets, given only with `saved`. */
export interface DraftwinSave {
    result: DraftSaveResult;
    messageId?: string;
}

/** The `browser.draftwin` API: the one compose window that saves a draft of the bridge and is never shown. Its script loads when the first call is made. The caller fills the window through the compose API and closes it on every path. */
export interface DraftwinApi {
    /** Answers null, with no window left open, when this Thunderbird cannot open or save a hidden window. */
    open(args: DraftwinOpenArgs): Promise<OpenedDraft | null>;
    /** Saves to Drafts and never sends. Rejects when no save started. */
    save(): Promise<DraftwinSave>;
    /** Does nothing when no hidden window is open. */
    close(): Promise<void>;
}

/** `identityId` is the identity the draft is sent from. */
export interface SendwinDraftArgs {
    messageId: number;
    identityId: string;
}

/** Why a draft is not sent. The background holds the text of each. */
export type SendwinRefusal = "offline" | "no_server" | "open_elsewhere" | "sign_or_encrypt" | "changed" | "attachment_reminder" | "asked" | "not_started" | "server" | "certificate";

/** `sent_no_copy` means that the mail left and the Sent copy did not finish. `unknown` means that the mail may have left. The window shows after both. */
export type SendwinResult = { outcome: "sent" | "sent_no_copy" | "unknown" } | { outcome: "not_sent"; refusal: SendwinRefusal };

/** The `browser.sendwin` API: the one compose window that sends a saved draft of the bridge and stays hidden unless the user is needed. Its script loads when the first call is made. */
export interface SendwinApi {
    /** Answers why the draft cannot be sent now, or null. It opens nothing. */
    check(args: SendwinDraftArgs): Promise<SendwinRefusal | null>;
    /** Opens the draft in the hidden window and answers its tab once its editor is ready. Rejects when that failed, and then nothing was sent. */
    open(args: SendwinDraftArgs): Promise<{ tabId: number }>;
    /** Sends the open draft once. Every end is an answer, so a rejection says nothing about the mail. */
    send(): Promise<SendwinResult>;
    /** Closes the window of a draft that was not sent. Does nothing while a send is under way or no window is open. */
    close(): Promise<void>;
}

export type Pane = "folders" | "threads" | "message";

/** `left` and `right` name the pane beside the focused one, in the order folders, threads, message. `up` and `down` name the pane above or below it on screen, which no order gives. The answer is false, with the focus left where it was, when the target pane is hidden, shows neither a message nor the start page, or lies past the end. */
export interface AppPaneFocusArgs {
    windowId: number;
    pane: Pane | "left" | "right" | "up" | "down";
}

/** The way a pane border moves: the border of the focused pane goes left, right, up or down, or both splitters go back to their default sizes. */
export const PANE_RESIZE_DIRECTIONS = ["left", "right", "up", "down", "reset"] as const;
export type PaneResizeDirection = (typeof PANE_RESIZE_DIRECTIONS)[number];

/** `steps` is how many steps of 24 CSS pixels the border moves. `pane` is the pane a key was typed in (as in `KeyPosition`), and left out it is the focused one. The answer is false, changing nothing, when the focused pane has no border on that axis, is collapsed, or the folder pane has no splitter in this view. A move that stops at the size limit answers true. */
export interface AppPaneResizeArgs {
    windowId: number;
    direction: PaneResizeDirection;
    steps: number;
    pane?: number;
}

/** The Thunderbird commands the Experiment runs, one name each. The two fetch names run on the controller of the top window, and the rest on the controller of the page that shows the message. The answer is false when Thunderbird has the command disabled. For the four step commands it is also false when the view has no message to step to, because Thunderbird stays put (next, previous) or wraps (next unread) there and does not say so. */
export const APP_COMMANDS = ["cmd_openConversation", "cmd_nextMsg", "cmd_previousMsg", "cmd_nextUnreadMsg", "cmd_previousUnreadMsg", "cmd_getNewMessages", "cmd_getMsgsForAuthAccounts"] as const;

export type AppCommandName = (typeof APP_COMMANDS)[number];

export interface AppCommandArgs {
    windowId: number;
    name: AppCommandName;
}

/** The pages the Experiment opens. The parent holds the addresses and no caller names one. */
export const APP_PAGES = ["addons", "themes", "config", "mail", "addressbook", "calendar", "tasks", "chat", "settings", "accountsettings", "activity", "downloads", "support"] as const;

export interface AppOpenPageArgs {
    windowId: number;
    page: (typeof APP_PAGES)[number];
}

export interface AppListReadyArgs {
    windowId: number;
}

/** A main window or a message window, closed as its own close button does. */
export interface AppCloseWindowArgs {
    windowId: number;
}

export interface OverlayApi {
    /** Shows the surface in the window and gives it the focus. A second call for the same window replaces the first. */
    mount(args: OverlayMountArgs): Promise<void>;
    /** Removes the overlay and returns the focus to the thread list. Does nothing when no overlay is mounted. */
    unmount(args: OverlayUnmountArgs): Promise<void>;
    /** Puts the mode label at the start of the window's status bar, or removes it when the indicator is `off`. One window never holds two labels. */
    setModeLabel(args: OverlaySetModeLabelArgs): Promise<void>;
    /** Sets the height of the command line box to the page's card. Resolves to the height the box has now, kept inside the window, or 0 when nothing was applied: no such box exists any more (the line closed or was replaced, so the message was stale), or the height was not above zero. */
    resize(args: OverlayResizeArgs): Promise<number>;
    onClosed: { addListener(listener: (closed: OverlayClosed) => void): void; removeListener(listener: (closed: OverlayClosed) => void): void };
}

/** The key in `storage.local` that holds the CSS declarations of a message hint label: its colors as literal values for both color schemes. The page script of the own pages puts them in the inline style of each label, which no style sheet of the page can override. */
export const HINT_STYLE_STORAGE_KEY = "desertbird_hint_style";

/** The two colors of a hint label, each as `#rrggbb`: the box and the letters. `shape` is the rest of the look as inline declarations (font, case, border, corners, shadow), built from the same colors. */
export interface HintLabelScheme {
    fill: string;
    text: string;
    shape: string;
}

/** Both schemes cross, and the parent picks the one Thunderbird itself shows, as for the mode label. */
export interface HintLabelColors {
    dark: HintLabelScheme;
    light: HintLabelScheme;
}

/** Labels the targets of the front tab of the window: the mail tab, the header and body of the message in a message tab or a message window or of the mail tab's reading pane that holds the focus, or the window and the readable page of any other tab. The answer is how many it labelled, and with none no hint mode starts. The typed label, Escape and the end of the labels are the parent's own, so no further call is needed. */
export interface HintsPickArgs {
    windowId: number;
    colors: HintLabelColors;
    /** What a typed label does. Absent means `activate`. */
    action?: HintAction;
    /** The key sequences bound to a pick, as tokens. After a typo ends the labels, they pass the hold that drops the other plain keys. */
    hintKeys?: string[][];
    /** The `hint_letters` setting: the alphabet of the labels. Absent means the default alphabet. */
    hintLetters?: string;
}

/** `focus` focuses the target (a row is selected), `activate` clicks it, `yank` copies its address or text, `context_menu` focuses it and then opens its context menu. */
export type HintAction = "focus" | "activate" | "yank" | "context_menu";

export interface HintsApi {
    pick(args: HintsPickArgs): Promise<number>;
    /** The labels of a pick in the window ended: a label was typed, Escape, a typo or a disturbance. A pick that a new pick replaced does not fire it. */
    onDone: { addListener(listener: (done: HintsDone) => void): void };
}

export interface HintsDone {
    windowId: number;
    /** Set when the pick was a `context_menu` pick that chose a target: the background then opens the menu of the focused element. */
    context?: true;
}

/** The page script asks the background to copy the address or text of the link its hint pick chose. */
export interface BodyYankRequest {
    type: "body.yank";
    text: string;
}

/** Messages from the command line page to the background, sent with `runtime.sendMessage`. The page learns its `windowId` from the address the overlay loaded it with. */
export type CmdlineRequest =
    | { type: "cmdline.hello"; windowId: number }
    | { type: "cmdline.widgets"; windowId: number }
    | { type: "cmdline.complete"; windowId: number; text: string; caret: number }
    | { type: "cmdline.run"; windowId: number; text: string }
    | { type: "cmdline.close"; windowId: number }
    | { type: "cmdline.resize"; windowId: number; mount: number; height: number }
    | { type: "cmdline.search_type"; windowId: number; text: string }
    | { type: "cmdline.search_commit"; windowId: number; text: string };

/** One row of the list, as plain data. `positions` are the letters of `name` the query matched. `usage` is what the note shows while the row is selected, and `keys` fills the last column. Both are absent when the row has nothing to say. */
export interface CmdlineRow {
    name: string;
    insert: string;
    description: string;
    args: string;
    positions: number[];
    usage?: string;
    keys?: string;
}

export interface CmdlineCompletion {
    rows: CmdlineRow[];
    start: number;
    end: number;
    usage?: string;
    highlight_first?: true;
}

export type SearchDirection = "forward" | "backward";

/** One status widget at the right end of the command line. `kind` names the widget for its style. */
export interface StatusWidget {
    kind: "folder" | "position";
    text: string;
}

/** The answer to `cmdline.widgets`: the widgets drawn once, as the line opens. Empty for a search line or a line that is closed. */
export interface CmdlineWidgets {
    widgets: StatusWidget[];
}

/** `prompt` is the `cmdline_prompt` setting. `search` is set when the line opened as a search line (`/` or `?`): the page then shows that prompt and asks for no completion. `confirm` is set when the background mounted the page for a confirm prompt and not for a command line. */
export type CmdlineHello = { open: true; text: string; prompt: string; search?: SearchDirection } | { open: false; confirm?: ConfirmPrompt };

export type ConfirmAction = "archive" | "trash" | "move";

/** The prompt before a draft is sent. Every line is shown whole, one address to a line, and `y` counts only while the window has room for all of them. */
export interface SendPrompt {
    token: string;
    action: "send";
    lines: string[];
}

export type ConfirmPrompt = ActPrompt | SendPrompt;

/** An act prompt as the page draws it. Every string is cleaned and cut in the background. The page shows them as plain text. */
export interface ActPrompt {
    /** Made by the background for this prompt. An answer counts only with it. */
    token: string;
    action: ConfirmAction;
    count: number;
    items: { subject: string; from: string }[];
    /** How many of `count` the list leaves out. */
    more: number;
    target_folder_name?: string;
}

/** The page ignores every key for this long after it draws a prompt, and the background ignores answers for this long after the mount, so a key held from before cannot answer. */
export const CONFIRM_KEY_GRACE_MS = 300;

/** The confirm page's answer. Only `y` sends `yes`. */
export type ConfirmAnswerRequest = { type: "confirm.answer"; windowId: number; token: string; answer: "yes" | "no" };

/** `stale` means the background holds no prompt with this token (it timed out, or the background restarted), so the page closes itself. */
export type ConfirmAnswerResult = { outcome: "settled" | "ignored" | "stale" };

/** The note under the search line after a keystroke. `stale` means a newer keystroke replaced this one, so the page draws nothing. */
export type CmdlineSearchNote = { note: string; is_error: boolean } | { stale: true };

/** `ok` is false when the line is not a command, with the reason in `message`. The line stays open then. A usage line from `-h` comes back the same way. */
export type CmdlineRunResult = { ok: true } | { ok: false; message: string };

export type HudRequest = { type: "hud.state"; windowId: number };

/** The title of the panel at the root. A group in a chain starts with `+`, so no chain equals it. */
export const WHICH_KEY_ROOT_TITLE = "keys";

/** The which-key panel as the page draws it: the chain of group names as a title (`["+Go", "+Pages"]`, or `["keys"]` at the root) and one row per key that can follow. */
export interface WhichKeyPanel {
    title: string[];
    rows: { key: string; label: string; is_group: boolean }[];
    border: "square" | "round" | "chamfer";
    /** A hold keeps the group open, so the footer says how to leave it. */
    held?: true;
}

export interface ToastView {
    id: number;
    text: string;
    is_error: boolean;
}

/** Everything the hud page draws. The page keeps no state: it asks again each time the background sends `hud.changed`. */
export interface HudState {
    which_key: WhichKeyPanel | null;
    toasts: ToastView[];
    /** Pixels the toasts sit above the bottom of the window so they clear the command line box, or 0 when they stay at the bottom. Set while a confirm prompt shows: its card fills the box. */
    lift_px: number;
}

/** Sent by the background to every extension page when the state of a window's hud changed. */
export interface HudChanged {
    type: "hud.changed";
    windowId: number;
}

/** The commands the toolbar popup may run, in the order its entries show. */
export const POPUP_COMMANDS = ["options.open", "help.open"] as const;
export type PopupCommand = (typeof POPUP_COMMANDS)[number];

/** A click on an entry of the toolbar popup. The background runs the command in the last focused main window, since the popup has no tab to take a window from. */
export interface PopupRunRequest {
    type: "popup.run";
    command: PopupCommand;
}

/** A change on the Settings page. The page sends it and the background writes it, so it joins the one edit queue that `:set`, `:toggle`, `:unset` and `notify.toggle` use. `text` of a setting is its form text, parsed as `:set` parses it. `slot` of a quick reply runs from 1 to 9. */
export type OptionsWriteRequest = { type: "options.set_setting"; name: string; text: string } | { type: "options.set_bridge_preset"; preset: string } | { type: "options.set_keymap"; user_keymap: unknown } | { type: "options.set_quick_reply"; slot: number; text: string };

/** The answer to an `OptionsWriteRequest`. `message` says why nothing was written, ready to show under the field. */
export type OptionsWriteAnswer = { ok: true } | { ok: false; message: string };
