// The hud in the background: the which-key panel and the toasts of each main window and message window, and the mode label of the status bar of a main window and a message window. The page draws the panel and the toasts. The label is drawn by the Experiment, which this side tells what to show. This side decides what shows and when, and mounts the page while something shows.

import type { Settings } from "../config/settings.ts";
import type { TreeBranch } from "../../../vendor/desertfox/prefix_tree.ts";
import { CMDLINE_INITIAL_HEIGHT_PX, LIFT_GAP_PX, MAX_LIFT_PX } from "../../shared/protocol.ts";
import type { HudRequest, HudState, KeysEvent, KeysMode, OverlayApi, ToastView } from "../../shared/protocol.ts";
import { mode_look } from "../theme/label_looks.ts";
import { mode_label_colors, resolve_theme } from "../theme/palette.ts";
import { ui_style_folder } from "../../shared/ui_style_names.ts";
import { create_toasts } from "./toasts.ts";
import type { Timers, Toasts } from "./toasts.ts";
import { may_open_by_itself, which_key_panel, with_stored_marks } from "./which_key.ts";

export type WhichKeySource = "main" | "message" | "window" | "own" | "page" | "compose";

export interface HudDeps {
    /** Absent when the Experiment failed to load. Nothing shows then, and `toast` reports that it showed nothing. */
    overlay: OverlayApi | undefined;
    /** The live settings. The config store refills on a storage change, so each call sees the current values. */
    read_settings(): Promise<Settings>;
    /** The root of the keys a panel lists: the mail window keys, or the keys of a message document. */
    read_root(source: WhichKeySource): Promise<TreeBranch>;
    /** The stored folder marks by slot, for the rows under `M` and `'`. A failed read leaves the capture row. */
    read_marks(): Promise<Record<string, { path: string }>>;
    /** Tells the hud page of the window to ask for its state again. */
    send_changed(window_id: number): void;
    timers: Timers;
}

export interface HudService {
    /** Answers the page's `hud.state`, or returns undefined for a message that is not one. */
    handle(message: unknown): Promise<HudState> | undefined;
    /** Feeds the `pending` and `mode` events of the key runtime. Other events, and the events of a window the hud does not track, are ignored. */
    on_keys_event(event: KeysEvent): Promise<void>;
    /** Feeds the typed prefix of a message document in the window. The panel lists the message keys, or the page keys when `source` is `own` (an Settings or help page). A window the hud does not track is ignored. The newest report of either source wins. `held` is set while a hold keeps the group open. */
    on_body_pending(window_id: number, keys: string[], source: "message" | "window" | "own", held?: boolean): Promise<void>;
    /** Shows a toast in the window. Resolves to false when no toast can show (no window id, no Experiment, a zero time, or the page could not mount), so the caller falls back to a system notification. */
    toast(window_id: number, text: string, is_error: boolean): Promise<boolean>;
    /** The command line opened or closed in the window. Its box covers the bottom of the window, so the toasts move above it. */
    set_lifted(window_id: number, lifted: boolean): void;
    /** The page of the command line box reported its card height. The toasts above a prompt follow it. Ignored while the toasts are not lifted. */
    set_box_height(window_id: number, height_px: number): void;
    /** Shows the panel of the root keys in the window, with no typed prefix and no delay. It stays until the next key is reported, a tab change or a window blur. */
    show_root(window_id: number, source?: WhichKeySource): Promise<void>;
    /** Closes the which-key panel of every window, or of every window but one. A tab change or a window losing focus calls this. */
    close_which_key(except_window_id?: number): void;
    /** A main window, a message window or a compose window exists. A main window and a message window may need the mode label. A compose window makes no label call, because the compose runtime draws its own. A compose window shows the panel only: its toasts stay system notifications. */
    track(window_id: number, kind?: "main" | "message" | "compose"): Promise<void>;
    /** The window is gone, or its hud left on its own. */
    forget(window_id: number): void;
    /** The settings changed: the mode settings may add, remove or restyle the label, and the border may change. */
    settings_changed(): Promise<void>;
    /** A hint pick starts in the window: a held panel hides, so it does not cover the labels. The key runtime still holds the group. */
    suspend(window_id: number): void;
    /** The labels of the pick ended (`hints.onDone`), or none drew: the held panel shows again. Nothing draws when a key report, a tab change or a blur came in between. */
    resume(window_id: number): void;
    /** A message loaded in the mail tab of the window. A panel of the start page's keys (`own`) is stale then, since the message replaced the page. Every other panel stays: the thread list and the reading pane step through messages in a hold, a load with each key, and `pages.js` ends a panel of the reading pane that no hold keeps. */
    message_loaded(window_id: number): void;
    /** The mode the key runtime last reported for the window, `normal` before any report. */
    mode_of(window_id: number): KeysMode["mode"];
}

interface WindowHud {
    /** Set by `track`: a window whose entry stays when a toast fails to mount. */
    tracked: boolean;
    /** False for a compose window: its runtime draws its own label. */
    has_label: boolean;
    /** False for a compose window, where a toast would draw over the body being typed. */
    shows_toasts: boolean;
    toasts: Toasts;
    /** Toasts a tall prompt holds back, oldest first. They show for their whole time once it is gone. */
    waiting_toasts: ToastView[];
    /** The typed keys the panel lists the continuations of, or null when no panel shows. */
    which_key_keys: string[] | null;
    /** A hold keeps the group of the keys open. */
    which_key_held: boolean;
    /** A hint pick hides the panel until its labels end. */
    suspended: boolean;
    /** Whose keys the panel lists. The redraw reads the same tree the panel opened from. */
    which_key_source: WhichKeySource;
    /** Whose keys the newest report typed, set as it arrives. A panel still waiting on its delay has no `which_key_source` yet. */
    reported_source: WhichKeySource;
    /** Counts each key event. A slower answer from an earlier event finds a newer number and stops. */
    sequence: number;
    lifted: boolean;
    /** The height of the command line box while `lifted`: the starting height until the page reports its card. */
    box_px: number;
    mode: KeysMode["mode"];
    delay_timer: unknown;
    mounted: boolean;
    /** Mount and unmount calls run one after another, so a quick show and hide cannot leave the page mounted. */
    queue: Promise<void>;
}

const is_integer = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);

export function create_hud_service(deps: HudDeps): HudService {
    const windows = new Map<number, WindowHud>();

    function hud_of(window_id: number): WindowHud {
        let hud = windows.get(window_id);
        if (hud === undefined) {
            hud = { tracked: false, has_label: true, shows_toasts: true, toasts: create_toasts(deps.timers, () => void changed(window_id)), waiting_toasts: [], which_key_keys: null, which_key_held: false, suspended: false, which_key_source: "main", reported_source: "main", sequence: 0, lifted: false, box_px: CMDLINE_INITIAL_HEIGHT_PX, mode: "normal", delay_timer: undefined, mounted: false, queue: Promise.resolve() };
            windows.set(window_id, hud);
        }
        return hud;
    }

    const needed = (hud: WindowHud): boolean => hud.which_key_keys !== null || hud.toasts.list().length > 0;

    // Tells the Experiment what the label of the window shows now. It runs on the window's queue, so the last mode and setting always win.
    function sync_label(window_id: number): Promise<void> {
        const hud = windows.get(window_id);
        if (hud === undefined || !hud.has_label || deps.overlay === undefined) return Promise.resolve();
        const overlay = deps.overlay;
        hud.queue = hud.queue.then(async () => {
            const settings = await deps.read_settings();
            await overlay.setModeLabel({ windowId: window_id, mode: hud.mode, indicator: settings.mode_indicator, style: settings.mode_indicator_style, colors: mode_label_colors(resolve_theme(settings.theme)), look: mode_look(ui_style_folder(settings.ui_style)) }).catch((error: unknown) => console.error("desertbird:", error));
        });
        return hud.queue;
    }

    // Mounts the page while something shows and removes it when nothing does, then tells a mounted page to redraw.
    function changed(window_id: number): Promise<void> {
        const hud = windows.get(window_id);
        if (hud === undefined || deps.overlay === undefined) return Promise.resolve();
        const overlay = deps.overlay;
        hud.queue = hud.queue.then(async () => {
            const wanted = needed(hud);
            if (wanted && !hud.mounted) {
                hud.mounted = true;
                await overlay.mount({ windowId: window_id, surface: "hud" }).catch((error: unknown) => {
                    hud.mounted = false;
                    console.error("desertbird:", error);
                });
            } else if (!wanted && hud.mounted) {
                hud.mounted = false;
                await overlay.unmount({ windowId: window_id, surface: "hud" }).catch(console.error);
            } else if (wanted) {
                deps.send_changed(window_id);
            }
        });
        return hud.queue;
    }

    function end_which_key(window_id: number, hud: WindowHud): Promise<void> {
        hud.sequence++;
        hud.suspended = false;
        deps.timers.clear(hud.delay_timer);
        hud.delay_timer = undefined;
        if (hud.which_key_keys === null) return Promise.resolve();
        hud.which_key_keys = null;
        return changed(window_id);
    }

    // A held panel opens at once, whatever the delay and `which_key_skip` say: the hold is a mode, and the panel tells how to leave it.
    async function on_pending(window_id: number, keys: string[], source: WhichKeySource, held = false): Promise<void> {
        // A window with no id has no hud to mount.
        if (window_id < 0) return;
        const hud = hud_of(window_id);
        // An end report may come late from a closing window, so it must not close the panel of the window that has the sequence now.
        if (keys.length === 0) return end_which_key(window_id, hud);
        // The sequence moved to this window, so another window's panel is stale.
        for (const [other_id, other] of windows) if (other_id !== window_id) void end_which_key(other_id, other);
        const sequence = ++hud.sequence;
        hud.suspended = false;
        hud.reported_source = source;
        deps.timers.clear(hud.delay_timer);
        hud.delay_timer = undefined;
        const settings = await deps.read_settings();
        if (sequence !== hud.sequence) return;
        const panel_is_up = hud.which_key_keys !== null;
        if (!held && !may_open_by_itself(settings, keys, panel_is_up)) return panel_is_up ? end_which_key(window_id, hud) : undefined;
        const root = await deps.read_root(source);
        if (sequence !== hud.sequence) return;
        if (which_key_panel(root, keys, settings) === null) return end_which_key(window_id, hud);
        const show = () => {
            hud.delay_timer = undefined;
            hud.which_key_keys = keys;
            hud.which_key_held = held;
            hud.which_key_source = source;
            void changed(window_id);
        };
        if (panel_is_up || held) show();
        else hud.delay_timer = deps.timers.set(show, settings.which_key_delay_ms);
    }

    // A prompt taller than the highest lift would lie under a toast, which could hide a line the person approves.
    const covers_prompt = (hud: WindowHud): boolean => hud.lifted && hud.box_px + LIFT_GAP_PX > MAX_LIFT_PX;

    /** Follows a change of the lift: takes the toasts away from a prompt they would cover, or shows the ones that waited. */
    function hold_or_show_toasts(window_id: number, hud: WindowHud): void {
        if (covers_prompt(hud)) {
            hud.waiting_toasts.push(...hud.toasts.list());
            hud.toasts.clear();
        } else for (const { text, is_error } of hud.waiting_toasts.splice(0)) void toast(window_id, text, is_error);
        void changed(window_id);
    }

    async function toast(window_id: number, text: string, is_error: boolean): Promise<boolean> {
        if (deps.overlay === undefined || window_id < 0 || windows.get(window_id)?.shows_toasts === false) return false;
        const settings = await deps.read_settings();
        const ms = is_error ? settings.toast_error_ms : settings.toast_ms;
        if (ms <= 0) return false;
        const hud = hud_of(window_id);
        const id = hud.toasts.show(text, is_error, ms);
        if (covers_prompt(hud)) {
            hold_or_show_toasts(window_id, hud);
            return true;
        }
        // The toast counts as shown only when the page is up to draw it. A failed mount hands the message back to the caller.
        await changed(window_id);
        if (hud.mounted) return true;
        hud.toasts.dismiss(id);
        // A window that cannot mount the page must not stay in the table, or its prefixes would reach mount attempts. A tracked window keeps its entry.
        if (!hud.tracked && windows.get(window_id) === hud) windows.delete(window_id);
        return false;
    }

    async function state_of(window_id: number): Promise<HudState> {
        const hud = hud_of(window_id);
        const settings = await deps.read_settings();
        const keys = hud.which_key_keys;
        const base = { toasts: hud.toasts.list(), lift_px: hud.lifted ? Math.min(hud.box_px + LIFT_GAP_PX, MAX_LIFT_PX) : 0 };
        if (keys === null || hud.suspended) return { which_key: null, ...base };
        const root = await deps.read_root(hud.which_key_source);
        const panel = which_key_panel(root, keys, settings, hud.which_key_held);
        return { which_key: panel === null ? null : await with_stored_marks(panel, root, keys, deps.read_marks), ...base };
    }

    function read_request(message: unknown): HudRequest | undefined {
        const request = message as Partial<Record<string, unknown>> | null;
        return typeof request === "object" && request !== null && request["type"] === "hud.state" && is_integer(request["windowId"]) ? { type: "hud.state", windowId: request["windowId"] } : undefined;
    }

    async function show_root(window_id: number, source: WhichKeySource = "main"): Promise<void> {
        if (window_id < 0) return;
        // Any other window's panel is stale once this one shows.
        for (const [other_id, other] of windows) if (other_id !== window_id) void end_which_key(other_id, other);
        const hud = hud_of(window_id);
        hud.sequence++;
        hud.suspended = hud.which_key_held = false;
        deps.timers.clear(hud.delay_timer);
        hud.delay_timer = undefined;
        hud.which_key_keys = [];
        hud.which_key_source = hud.reported_source = source;
        await changed(window_id);
    }

    return {
        handle(message) {
            const request = read_request(message);
            return request === undefined ? undefined : state_of(request.windowId);
        },
        async on_keys_event(event) {
            if (!windows.has(event.windowId)) return;
            if (event.command === "mode" && "mode" in event) {
                if (event.windowId < 0) return;
                const hud = hud_of(event.windowId);
                if (hud.mode === event.mode) return;
                hud.mode = event.mode;
                return sync_label(event.windowId);
            }
            if (event.command !== "pending" || !("keys" in event)) return;
            const source = event.source ?? "main";
            if (event.root) return show_root(event.windowId, source);
            await on_pending(event.windowId, event.keys, source, event.held);
        },
        // Only a tracked window gets a hud page. `set_lifted` makes no entry, so the command line alone never starts one.
        on_body_pending: async (window_id, keys, source, held) => (windows.has(window_id) ? on_pending(window_id, keys, source, held) : undefined),
        toast,
        set_lifted(window_id, lifted) {
            // The command line opens in an untracked window too: it gets no entry here.
            const hud = windows.get(window_id);
            if (hud === undefined) return;
            hud.lifted = lifted;
            hud.box_px = CMDLINE_INITIAL_HEIGHT_PX;
            hold_or_show_toasts(window_id, hud);
        },
        set_box_height(window_id, height_px) {
            const hud = windows.get(window_id);
            if (hud === undefined || !hud.lifted || hud.box_px === height_px) return;
            hud.box_px = height_px;
            hold_or_show_toasts(window_id, hud);
        },
        show_root,
        close_which_key(except_window_id) {
            for (const [window_id, hud] of windows) if (window_id !== except_window_id) void end_which_key(window_id, hud);
        },
        async track(window_id, kind = "main") {
            const hud = hud_of(window_id);
            hud.tracked = true;
            hud.has_label = kind !== "compose";
            hud.shows_toasts = kind !== "compose";
            await Promise.all([changed(window_id), sync_label(window_id)]);
        },
        forget(window_id) {
            const hud = windows.get(window_id);
            if (hud === undefined) return;
            // The window leaves the table first, so the change `clear` reports finds nothing to mount.
            windows.delete(window_id);
            deps.timers.clear(hud.delay_timer);
            hud.toasts.clear();
        },
        async settings_changed() {
            await Promise.all([...windows.keys()].flatMap((window_id) => [changed(window_id), sync_label(window_id)]));
        },
        // Any window may start a pick, a held panel or not. The flag only hides: a later key report, a tab change or a blur clears it, so a late `onDone` finds nothing to show.
        suspend(window_id) {
            const hud = windows.get(window_id);
            if (hud === undefined || hud.suspended) return;
            hud.suspended = true;
            if (hud.which_key_keys !== null) void changed(window_id);
        },
        resume(window_id) {
            const hud = windows.get(window_id);
            if (!hud?.suspended) return;
            hud.suspended = false;
            if (hud.which_key_keys !== null) void changed(window_id);
        },
        message_loaded(window_id) {
            const hud = windows.get(window_id);
            // The end also stops a panel that still waits on its delay.
            if (hud?.reported_source === "own") void end_which_key(window_id, hud);
        },
        mode_of: (window_id) => windows.get(window_id)?.mode ?? "normal",
    };
}

/** The overlay API with a window's toasts lifted above the command line box when `lifts` is true, and set back down when `lifts` is false or the surface goes. Wraps the calls that open and close the surface, so the commands that use the overlay need no knowledge of the hud. The confirm prompt lifts, since its card covers the bottom of the window. The command line does not lift, since its panel is short and sits at the bottom. Its mounts still set the lift down, because a command line can replace a prompt. */
export function lifting_toasts(overlay: OverlayApi, hud: Pick<HudService, "set_lifted" | "set_box_height">, lifts: boolean): OverlayApi {
    return {
        ...overlay,
        async mount(args) {
            if (args.surface === "cmdline") hud.set_lifted(args.windowId, lifts);
            try {
                await overlay.mount(args);
            } catch (error) {
                if (args.surface === "cmdline") hud.set_lifted(args.windowId, false);
                throw error;
            }
        },
        async unmount(args) {
            if (args.surface === "cmdline") hud.set_lifted(args.windowId, false);
            await overlay.unmount(args);
        },
        // Only a height the Experiment applied counts: a stale message of an earlier page is refused there.
        async resize(args) {
            const applied = await overlay.resize(args);
            // The height the box really has, so a box held inside a short window lifts the toasts by what it covers.
            if (applied > 0) hud.set_box_height(args.windowId, applied);
            return applied;
        },
    };
}
