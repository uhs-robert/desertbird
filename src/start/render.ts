// The page: the clock (analog or digital), the date, the lists of folders and tabs, and the command hint.

import type { Settings, StartPageSettingName } from "../background/config/settings.ts";
import { draw_clock } from "../../vendor/desertfox/newtab/clock.ts";
import { draw_digital_clock } from "../../vendor/desertfox/newtab/digital_clock.ts";
import { draw_tile } from "../../vendor/desertfox/newtab/tile.ts";
import { warn_and_go } from "../shared/swallow.ts";
import type { CommandKeyReader } from "./command_key.ts";
import { read_sections } from "./lists.ts";
import type { ListRow, ListSection, PageReaders, ReadFolder } from "./lists.ts";

export type PageSettings = Pick<Settings, Exclude<StartPageSettingName, "start_page">>;

/** What a click on a list row asks of Thunderbird. The page script wires them to `messenger`. */
export type RowActions = {
    show_folder: (folder: ReadFolder) => Promise<unknown>;
    show_tab: (tab_id: number, window_id: number) => Promise<unknown>;
};

// Each widget needs only to be not `false`. The clock is analog unless set to "digital".
export function enabled_widgets(settings: Pick<PageSettings, "newtab_clock" | "newtab_date">) {
    return {
        clock: settings.newtab_clock !== false,
        clock_style: settings.newtab_clock === "digital" ? ("digital" as const) : ("analog" as const),
        date: settings.newtab_date !== false,
    };
}

export function date_text(time: Date): string {
    return time.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function bind_click(anchor: HTMLAnchorElement, row: ListRow, actions: RowActions): void {
    const target = row.target;
    if (!target) return;
    anchor.addEventListener("click", (event) => {
        event.preventDefault();
        const shown = target.kind === "folder" ? actions.show_folder(target.folder) : actions.show_tab(target.tab_id, target.window_id);
        shown.catch(warn_and_go(`start page ${target.kind} click`));
    });
}

// Every row is one card that is one anchor, so hints reach it once.
export function draw_sections(sections: readonly ListSection[], actions: RowActions): HTMLElement {
    const lists = document.createElement("div");
    lists.className = "lists";
    for (const section of sections) {
        const list = document.createElement("section");
        const heading = document.createElement("h4");
        heading.textContent = section.title;
        const items = document.createElement("div");
        items.className = "tiles";
        for (const row of section.rows) {
            const anchor = draw_tile(row);
            bind_click(anchor, row, actions);
            items.append(anchor);
        }
        list.append(heading, items);
        lists.append(list);
    }
    return lists;
}

// The key the hint names until the keymap has been read: the one the add-on ships with.
const DEFAULT_COMMAND_KEY = ":";

/** The hint is text and not a button: a click has no way to reach the background yet, and a button that does nothing misleads. */
export function show_command_key(hint: HTMLElement, key: string | undefined): void {
    const words = (text: string) => {
        const span = document.createElement("span");
        span.textContent = text;
        return span;
    };
    if (key === undefined) {
        hint.replaceChildren(words("the command line has no key"));
        return;
    }
    const kbd = document.createElement("kbd");
    kbd.textContent = key;
    hint.replaceChildren(words("press "), kbd, words(" for the command line"));
}

export function draw_command_hint(key: string | undefined = DEFAULT_COMMAND_KEY): HTMLElement {
    const hint = document.createElement("div");
    hint.className = "command-hint";
    show_command_key(hint, key);
    return hint;
}

// Calls `tick` now and every second while the page is visible. A hidden page stops ticking. The first tick after it shows again lands past the animation gap, so the hands jump to the time. Returns the stop, which also removes the page listener.
export function run_ticker(tick: () => void): () => void {
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
        tick();
        timer = setInterval(tick, 1000);
    };
    const on_visibility = () => {
        clearInterval(timer);
        if (!document.hidden) start();
    };
    document.addEventListener("visibilitychange", on_visibility);
    if (!document.hidden) start();
    return () => {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", on_visibility);
    };
}

// The page now on screen and how to stop its clock. A redraw stops it before the new page takes its place, so two clocks never tick.
let drawn: { page: HTMLElement; stop_ticker: () => void } | undefined;

function build_page(settings: PageSettings): { page: HTMLElement; stop_ticker: () => void } {
    const page = document.createElement("main");
    page.className = "desertfox-newtab";
    const enabled = enabled_widgets(settings);
    if (!enabled.clock && !enabled.date) return { page, stop_ticker: () => {} };
    const time_block = document.createElement("div");
    time_block.className = "time";
    const slot = document.createElement("div");
    slot.className = "time-area";
    slot.append(time_block);
    page.append(slot);

    const clock = !enabled.clock ? null : enabled.clock_style === "digital" ? draw_digital_clock(settings.newtab_clock_format) : draw_clock();
    if (clock) time_block.append(clock.element);
    const date = document.createElement("h3");
    date.className = "date";
    if (enabled.date) time_block.append(date);

    // The tick also rewrites the date, so a page left open past midnight shows the new day.
    const stop_ticker = run_ticker(() => {
        const now = new Date();
        clock?.update(now);
        if (enabled.date) date.textContent = date_text(now);
    });
    return { page, stop_ticker };
}

/** The first call puts the page in at once and fills the lists when they arrive. A later call builds the new page off screen and swaps it in with its lists, so the page height holds and the scroll position stays. The returned promise settles after the swap. Calls must not overlap. */
export async function render_start_page(body: HTMLElement, settings: PageSettings, readers: PageReaders, read_command_key: CommandKeyReader, actions: RowActions): Promise<void> {
    const next = build_page(settings);
    // Started now so it runs beside the lists. A failed read is logged and leaves the default key on the hint.
    const bound = settings.newtab_command_hint ? read_command_key().then((key) => ({ key }), warn_and_go("start page command line key read")) : undefined;
    const previous = drawn;
    if (!previous) {
        drawn = next;
        body.prepend(next.page);
    }
    let sections: ListSection[];
    try {
        sections = await read_sections(settings, readers);
    } catch (error) {
        // The old page stays on screen, so its clock keeps running and the new one stops.
        if (previous) next.stop_ticker();
        throw error;
    }
    if (sections.length > 0) next.page.append(draw_sections(sections, actions));
    if (bound) {
        const hint = draw_command_hint();
        // Hidden, not absent, so the page does not shift when the key arrives. Until then it names no key, because the default may be the wrong one.
        hint.style.visibility = "hidden";
        next.page.append(hint);
        const named = bound.then((found) => {
            show_command_key(hint, found ? found.key : DEFAULT_COMMAND_KEY);
            hint.style.visibility = "";
        });
        // A redraw swaps in only after the key is known. The first draw is already on screen and shows the hint when the key arrives.
        if (previous) await named;
    }
    if (previous) {
        previous.stop_ticker();
        previous.page.replaceWith(next.page);
        drawn = next;
    }
}
