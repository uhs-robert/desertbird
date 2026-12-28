// The command line page. It draws the line and the completion rows and reads keys. Parsing, completion and running live in the background: this page sends the text and shows the answer.

import type { CmdlineCompletion, CmdlineHello, CmdlineRequest, CmdlineRunResult, CmdlineSearchNote, CmdlineWidgets, ConfirmAnswerRequest, ConfirmAnswerResult, ConfirmPrompt, SearchDirection, StatusWidget } from "../shared/protocol.ts";
import { create_history_cursor } from "../../vendor/desertfox/history_cursor.ts";
import type { HistoryCursor } from "../../vendor/desertfox/history_cursor.ts";
import { CMDLINE_HISTORY_STORAGE_KEY, OVERLAY_READY_TITLE, SEARCH_HISTORY_STORAGE_KEY } from "../shared/protocol.ts";
import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_file } from "../shared/follow_ui_style.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import { CMDLINE_STYLE } from "../../vendor/desertfox/cmdline_style.ts";
import { show_confirm } from "./confirm.ts";
import { LIST_ROWS, line_key_action, accepts_single_row, apply_pick, arrow_target, create_key_queue, create_height_reporter, cycle_index, enter_text, list_shown_after_answer, move_highlight, name_parts, name_width, NAME_SHARE, note_text, prompt_look, read_history, row_for_click, rows_fit_after_wait, settle_latest, shown_highlight, wheel_rows, window_top } from "./line_edit.ts";

declare const messenger: {
    runtime: { sendMessage(message: CmdlineRequest | ConfirmAnswerRequest): Promise<unknown> };
    storage: { local: { get(key: string): Promise<Record<string, unknown>> }; onChanged: { addListener(listener: (changes: Record<string, unknown>, area: string) => void): void } };
};

// The structure sheet goes in after cmdline.css, the look sheet before the theme sheet, so the theme beats the look sheet's hex fallbacks. An open line keeps its look until the next open.
document.head.append(Object.assign(document.createElement("style"), { textContent: CMDLINE_STYLE }));
follow_ui_style_file("cmdline.css", false, follow_theme(".desertfox-cmdline"));

const address_params = new URLSearchParams(location.search);
const window_id = Number(address_params.get("window"));
// The number of the mount that loaded this page. The Experiment drops a height that names another mount, so a message of an earlier page changes nothing.
const mount = Number(address_params.get("mount") ?? Number.NaN);
const input = document.getElementById("input") as HTMLInputElement;
const list_element = document.getElementById("list") as HTMLDivElement;
const note_element = document.getElementById("note") as HTMLDivElement;
const prompt_element = document.getElementById("prompt") as HTMLSpanElement;
const status_element = document.getElementById("status") as HTMLSpanElement;

// Set when the line opened as a search line (`/` forward, `?` backward). It has no completion rows, and the background filters the list as the text changes.
let search_direction: SearchDirection | undefined;
// The search lines and the command lines keep separate histories.
const history_key = (): string => (search_direction ? SEARCH_HISTORY_STORAGE_KEY : CMDLINE_HISTORY_STORAGE_KEY);
// A later note replaces an earlier one that arrives after it.
let latest_search = 0;
// Set when the background mounted this page for a confirm prompt. The command line keys, completion and history then do nothing.
let confirming = false;

let completion: CmdlineCompletion = { rows: [], start: 0, end: 0 };
// Escape closes the list and keeps the line. Typing, or a row key, shows it again.
let list_shown = true;
// How many Escapes hid the list. A completion request that started before one must not show the list again.
let list_hides = 0;
// What the note says in place of the usage: a parse error, a failed run or the count of a search. An edit of a command line clears it.
let message: { text: string; is_error: boolean } | undefined;
// The first ranked row the list draws, and what it drew last. The window follows the highlight only when the highlight moved or the ranking changed, so a wheel scroll is not undone by the next draw.
let list_top = 0;
let drawn_completion: CmdlineCompletion | undefined;
let drawn_shown = -1;
const wheel_state = { remainder_px: 0 };
// The text and caret the current completion was computed for. Enter uses a row only while the line still matches them.
let completion_for = { text: "", caret: 0 };
// The newest completion request, so Enter can wait for the answer to the text it runs.
let latest_refresh: Promise<void> = Promise.resolve();
let highlighted = -1;
// A later answer replaces an earlier one that arrives after it.
let latest_request = 0;
let closing = false;
// Set before the send, so a second Enter while the answer is on its way sends nothing.
let running = false;
// A copy of the stored history, oldest first. The background writes the list when a line runs, and the copy refills on `storage.onChanged`.
let history: string[] = [];
let history_cursor: HistoryCursor = create_history_cursor(history);
// Up and Down walk the history until the user types or uses a completion key. After that they put the next or previous row in the text, as in DesertFox.
let walking_history = true;

const FALLBACK_ROW_HEIGHT_PX = 20;
const PAGE_TITLE = OVERLAY_READY_TITLE;
let escapes_answered = 0;

const send = <Answer>(message: CmdlineRequest | ConfirmAnswerRequest): Promise<Answer> => messenger.runtime.sendMessage(message) as Promise<Answer>;

// The box around this page takes the height of the card. Nothing is reported before the first draw is done, because the box stays hidden until the first report. After that a resize observer reports every change of the card: rows, the note, the confirm prompt, and a font scale that changes while the line is open.
const report_height = create_height_reporter((height) => send({ type: "cmdline.resize", windowId: window_id, mount, height }));
let fitting = false;
const card_height = (): number => Math.max(0, ...[...document.querySelectorAll<HTMLElement>(".desertfox-cmdline")].map((card) => card.offsetHeight));
function fit_box(): void {
    if (fitting && !closing && mount >= 1) report_height.report(card_height());
}
// A window that changes size reclamps the box in the parent. The page asks again, and the answer carries the height the box has now, which the toasts above a prompt follow.
window.addEventListener("resize", () => {
    if (fitting && !closing && mount >= 1) report_height.report(card_height(), true);
});
function begin_fitting(): void {
    fitting = true;
    fit_box();
}
const card_watch = new ResizeObserver(fit_box);
for (const card of document.querySelectorAll(".desertfox-cmdline")) card_watch.observe(card);

function show_status(text: string, is_error: boolean): void {
    message = text === "" ? undefined : { text, is_error };
    draw_note();
}

function visible_rows(): CmdlineCompletion["rows"] {
    return list_shown ? completion.rows : [];
}

function selected_index(): number {
    return list_shown ? shown_highlight(highlighted, completion.rows.length, completion.highlight_first) : -1;
}

// The note is hidden when it has nothing to say, so it takes no height.
function draw_note(): void {
    const text = note_text(message?.text, completion.rows[selected_index()]?.usage, completion.usage, completion.rows.length, input.value);
    note_element.textContent = text;
    note_element.hidden = text === "";
    document.body.classList.toggle("desertfox-cmdline-error", message?.is_error === true);
}

function draw_rows(scroll_rows = 0): void {
    const rows = visible_rows();
    const shown = selected_index();
    const same_ranking = completion === drawn_completion;
    list_top = window_top(same_ranking ? list_top + scroll_rows : 0, !same_ranking || shown !== drawn_shown ? shown : -1, rows.length);
    drawn_completion = completion;
    drawn_shown = shown;
    const window = rows.slice(list_top, list_top + LIST_ROWS);
    list_element.hidden = window.length === 0;
    list_element.style.setProperty("--desertfox-name-width", `${name_width(window.map((row) => row.name))}ch`);
    list_element.style.setProperty("--desertfox-name-share", NAME_SHARE);
    // The keys column is filled by the background. It has no width while no row carries keys.
    list_element.style.setProperty("--desertfox-keys-width", `${Math.max(0, ...window.map((row) => row.keys?.length ?? 0))}ch`);
    list_element.replaceChildren(
        ...window.map((row, offset) => {
            const item = cell("item", "");
            if (list_top + offset === shown) item.className += " desertfox-cmdline-selected";
            // The index in the ranked rows, because a click picks by it and the window may be scrolled.
            item.dataset["index"] = String(list_top + offset);
            const name = cell("name", "");
            for (const part of name_parts(row.name, row.positions)) {
                const piece = part.matched ? document.createElement("b") : document.createElement("span");
                piece.textContent = part.text;
                name.append(piece);
            }
            const args = cell("args", "");
            args.append(cell("args-full", row.args), cell("args-short", row.args === "" ? "" : "\u2026"));
            item.append(name, cell("description", row.description), args, cell("keys", row.keys ?? ""));
            return item;
        }),
    );
    draw_note();
}

function cell(class_name: string, text: string): HTMLSpanElement {
    const element = document.createElement("span");
    element.className = `desertfox-cmdline-${class_name}`;
    element.textContent = text;
    return element;
}

function refresh_completion(): Promise<void> {
    latest_refresh = request_completion();
    return latest_refresh;
}

async function request_completion(): Promise<void> {
    const request = ++latest_request;
    const text = input.value;
    const caret = input.selectionStart ?? text.length;
    const hides_at_request = list_hides;
    const answer = await send<CmdlineCompletion>({ type: "cmdline.complete", windowId: window_id, text, caret });
    if (request !== latest_request || closing) return;
    completion = answer;
    completion_for = { text, caret };
    highlighted = -1;
    list_shown = list_shown_after_answer(hides_at_request, list_hides, list_shown);
    draw_rows();
    // The first completion that draws is the first card worth showing. A later one may be taller than the one `start` waits on.
    begin_fitting();
}

// The background waits out a burst of typing, filters the list and answers with a count, or with `stale` when a newer keystroke took over.
async function refresh_search(): Promise<void> {
    const request = ++latest_search;
    const answer = await send<CmdlineSearchNote>({ type: "cmdline.search_type", windowId: window_id, text: input.value });
    if (request !== latest_search || closing || "stale" in answer) return;
    show_status(answer.note, answer.is_error);
}

const refresh_line = (): Promise<void> => (search_direction ? refresh_search() : refresh_completion());

async function load_history(): Promise<void> {
    history = await read_history(async () => (await messenger.storage.local.get(history_key()))[history_key()]);
    history_cursor = create_history_cursor(history);
}

function step_history(direction: 1 | -1): void {
    const entry = direction === -1 ? history_cursor.prev(input.value) : history_cursor.next();
    if (entry === undefined) return;
    input.value = entry;
    input.setSelectionRange(entry.length, entry.length);
    clear_message();
    refresh_line().catch(report_failure);
}

// While Tab, C-n, C-p and the arrow keys preview rows, the rows and the text they apply to stay as they were. A new completion would reset the highlight to the first row. Typing ends the preview.
let preview_base: string | null = null;

function preview_at(index: number): void {
    preview_base ??= input.value;
    highlighted = index;
    const picked = apply_pick(preview_base, { start: completion.start, end: completion.end, insert: completion.rows[index]!.insert });
    input.value = picked.text;
    input.setSelectionRange(picked.caret, picked.caret);
    draw_rows();
}

// The rows of an older text hold a span that no longer fits the line, so a row key waits for the answer to the text in the line, as DesertFox holds its row keys while the list loads. A previewed line keeps its saved rows.
const rows_fit_line = (): boolean => preview_base !== null || completion_for.text === input.value;
const rows_for_line = (): Promise<boolean> => rows_fit_after_wait(rows_fit_line, () => settle_latest(() => latest_refresh));
// Row keys run one at a time in the order they came, and Enter waits for the ones before it.
const row_keys = create_key_queue();

// Tab, C-n and A-Down step next, S-Tab, C-p and A-Up step back, and both wrap. A single match goes into the line at once and the rows are ranked for the new text.
async function cycle_rows(step: 1 | -1): Promise<void> {
    walking_history = false;
    list_shown = true;
    if (!(await rows_for_line())) return;
    const row_count = completion.rows.length;
    if (closing || row_count === 0) return;
    const accepts = accepts_single_row(row_count, highlighted);
    preview_at(cycle_index(highlighted, step, row_count));
    if (accepts) {
        preview_base = null;
        refresh_completion().catch(report_failure);
    }
}

// Up and Down stop at the ends, as in DesertFox, and put the row in the line like the cycle keys.
async function step_rows(step: 1 | -1): Promise<void> {
    if (!(await rows_for_line()) || closing) return;
    list_shown = true;
    const target = move_highlight(shown_highlight(highlighted, completion.rows.length, completion.highlight_first), step, completion.rows.length);
    if (target >= 0) preview_at(target);
}

function line_to_run(): string {
    const answer = { for_text: completion_for.text, for_caret: completion_for.caret, ...completion };
    return enter_text(input.value, input.selectionStart ?? input.value.length, answer, highlighted, preview_base !== null, list_shown);
}

async function run_line(): Promise<void> {
    if (running) return;
    running = true;
    try {
        if (!search_direction) {
            await row_keys.done();
            await settle_latest(() => latest_refresh);
            if (closing) return;
        }
        const result = await send<CmdlineRunResult>({ type: search_direction ? "cmdline.search_commit" : "cmdline.run", windowId: window_id, text: line_to_run() });
        if (result.ok) closing = true;
        else show_status(result.message, true);
    } finally {
        running = closing;
    }
}

function close_line(): void {
    closing = true;
    send({ type: "cmdline.close", windowId: window_id }).catch(report_failure);
}

function report_failure(error: unknown): void {
    show_status(error instanceof Error ? error.message : String(error), true);
}

// On the window and in the capture phase, so Escape closes the line whichever element has focus.
window.addEventListener(
    "keydown",
    (event) => {
        if (closing || confirming) return;
        if (event.key === "Escape") {
            event.preventDefault();
            // The first Escape closes the list and keeps the line, as in DesertFox.
            if (list_shown && completion.rows.length > 0) {
                list_shown = false;
                list_hides++;
                draw_rows();
                // The host closes the overlay on an Escape the page does not answer. A new title is the answer.
                document.title = `${PAGE_TITLE} ${++escapes_answered}`;
            } else close_line();
        } else if (event.key === "Enter") {
            event.preventDefault();
            run_line().catch(report_failure);
        } else if (!search_direction && (event.key === "Tab" || (event.ctrlKey && (event.key === "n" || event.key === "p")) || (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")))) {
            event.preventDefault();
            const forward = event.key === "Tab" ? !event.shiftKey : event.key === "n" || event.key === "ArrowDown";
            row_keys.add(() => cycle_rows(forward ? 1 : -1)).catch(report_failure);
        } else if (event.key === "Tab") {
            event.preventDefault();
        } else if (line_key_action(event, search_direction !== undefined) === "clear") {
            // The same path as typing: the input handler drops the message and the history position and ranks the empty line.
            event.preventDefault();
            input.value = "";
            input.dispatchEvent(new Event("input"));
        } else if (line_key_action(event, search_direction !== undefined) === "help") {
            // Runs `help` and so opens the help page, which lists every command with its usage.
            event.preventDefault();
            send<CmdlineRunResult>({ type: "cmdline.run", windowId: window_id, text: "help" }).then((result) => (result.ok ? void (closing = true) : show_status(result.message, true)), report_failure);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            if (search_direction || arrow_target(walking_history, completion.rows.length) === "history") step_history(step);
            else row_keys.add(() => step_rows(step)).catch(report_failure);
        } else if (search_direction && event.ctrlKey && (event.key === "n" || event.key === "p")) {
            event.preventDefault();
            step_history(event.key === "n" ? 1 : -1);
        }
    },
    true,
);

messenger.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && !confirming && history_key() in changes) load_history().catch(report_failure);
});

// An edit of a command line drops its message. A search line keeps its count until the next answer.
function clear_message(): void {
    if (search_direction || message === undefined) return;
    message = undefined;
    draw_note();
}

// A press on a row must not take the focus from the input, which would lose the caret.
list_element.addEventListener("mousedown", (event) => event.preventDefault());
// A click on a row is the same as moving to it with Tab: the line takes the row and the list ranks the new text.
list_element.addEventListener("click", (event) => {
    const index = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-index]")?.dataset["index"];
    if (index === undefined || confirming) return;
    const drawn = completion;
    row_keys.add(() => pick_row(drawn, Number(index))).catch(report_failure);
});
// Not passive, so the mail window behind the list never scrolls while the pointer is over it.
list_element.addEventListener(
    "wheel",
    (event) => {
        event.preventDefault();
        const row_height_px = (list_element.firstElementChild as HTMLElement | null)?.offsetHeight || FALLBACK_ROW_HEIGHT_PX;
        const rows = wheel_rows(wheel_state, event.deltaY, event.deltaMode, row_height_px);
        if (rows !== 0) draw_rows(rows);
    },
    { passive: false },
);

async function pick_row(drawn: CmdlineCompletion, index: number): Promise<void> {
    if (!(await rows_for_line()) || closing || !list_shown || row_for_click(drawn, completion, index, completion.rows.length) < 0) return;
    walking_history = false;
    preview_at(index);
    preview_base = null;
    refresh_completion().catch(report_failure);
}

input.addEventListener("input", () => {
    if (confirming) return;
    clear_message();
    walking_history = false;
    preview_base = null;
    history_cursor = create_history_cursor(history);
    refresh_line().catch(report_failure);
});

// The host counts the overlay's browser as a typing target only once the page has a title. A key typed before the input has the focus goes to Thunderbird's shortcuts, so the title comes after the focus.
function mark_ready(): void {
    document.title = PAGE_TITLE;
}

function start_confirm(prompt: ConfirmPrompt): void {
    confirming = true;
    document.body.classList.add("confirming");
    input.blur();
    window.focus();
    let prompt_box: HTMLElement | undefined;
    show_confirm(prompt, {
        create: (tag) => document.createElement(tag),
        // The prompt wears the panel's class, so it takes the panel's colors and the theme reaches it.
        show: (box) => {
            prompt_box = box;
            box.classList.add("desertfox-cmdline");
            document.body.append(box);
            card_watch.observe(box);
        },
        on_key: (listener) => window.addEventListener("keydown", listener, true),
        now_ms: () => performance.now(),
        send_answer: (answer) => send<ConfirmAnswerResult>({ type: "confirm.answer", windowId: window_id, token: prompt.token, answer }),
        is_whole: () => prompt_box !== undefined && prompt_box.offsetHeight <= window.innerHeight,
        on_resize: (listener) => {
            window.addEventListener("resize", listener);
            if (prompt_box) new ResizeObserver(listener).observe(prompt_box);
        },
        close: close_line,
    });
    mark_ready();
    begin_fitting();
}

function show_prompt(setting: string): void {
    const look = prompt_look(setting);
    prompt_element.textContent = look.text;
    prompt_element.classList.toggle("desertfox-cmdline-prompt-colon", look.colon);
}

// Drawn once, a moment after the line opens: each widget is a snapshot. A failed read leaves the area hidden, because the widgets only decorate the line.
function show_widgets(widgets: StatusWidget[]): void {
    status_element.replaceChildren(...widgets.map((widget) => Object.assign(document.createElement("span"), { textContent: widget.text, className: `widget-${widget.kind}` })));
    status_element.hidden = widgets.length === 0;
}

async function start(): Promise<void> {
    const hello = await send<CmdlineHello>({ type: "cmdline.hello", windowId: window_id });
    if (!hello.open) {
        if (hello.confirm) start_confirm(hello.confirm);
        // The background has no session for this window, so nothing here can run.
        else close_line();
        return;
    }
    input.value = hello.text;
    search_direction = hello.search;
    show_prompt(search_direction ? (search_direction === "forward" ? "/ " : "? ") : hello.prompt);
    if (search_direction) document.body.classList.add("search");
    window.focus();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    mark_ready();
    // History is a local read, so it goes first: a failed completion request must not skip it.
    try {
        await load_history();
        if (!search_direction) await refresh_completion();
    } finally {
        begin_fitting();
    }
    // Last: the first read loads the folder pane script, which must not delay the focus or the completion rows.
    if (!search_direction) void ignore_refusal(send<CmdlineWidgets>({ type: "cmdline.widgets", windowId: window_id })).then((reply) => reply === undefined ? undefined : show_widgets(reply.widgets));
}

start().catch((error: unknown) => (report_failure(error), begin_fitting()));
