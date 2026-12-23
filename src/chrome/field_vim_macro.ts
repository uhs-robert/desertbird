// Macros of the vim mode of a compose window, shipped as `experiment/fieldvim_macro.sys.mjs`, which `field_vim.ts` loads on the first `q` or `@`. `q` records keys into a register and `@` runs the text of any register as keys. A recorded macro is text in the notation of `macro_keys.ts`, in the same registers as yanked text.
//
// The text of a run can come from a received mail, so a run has a short list of things it can do: give a key to the vim session, edit the focused field, move between the five fields of the window, run another register, or stop. It sends no key event, and nothing here can reach the compose keys, a command of the window or the background page.

import { appended } from "../../vendor/desertfox/vim_edit/registers.ts";
import type { Register, VimState } from "../../vendor/desertfox/vim_edit/index.ts";
import { storage_name } from "../../vendor/desertfox/register_names.ts";
import type { Exec, TextBox } from "../../vendor/desertfox/vim_session/direct_adapter.ts";
import type { KeptGroups, create_session } from "../../vendor/desertfox/vim_session/session.ts";
import { CLICK_KEY, create_insert_record } from "../../vendor/desertfox/vim_session/vim_insert_record.ts";
import { create_insert_press } from "../../vendor/desertfox/vim_session/vim_insert_replay.ts";
import { create_vim_macro } from "../../vendor/desertfox/vim_session/vim_macro.ts";
import { create_replay_undo } from "../../vendor/desertfox/vim_session/vim_replay_undo.ts";
import { warn_and_go } from "../shared/swallow.ts";
import type { ComposeField } from "./compose_runtime.ts";
import type { FieldBox } from "./field_boxes.ts";
import { create_field_moves } from "./field_moves.ts";
import { MODIFIED_ENTER, keys_of, text_of_key } from "./macro_keys.ts";

/** What the macros need of the vim mode of one window. */
export interface MacroHost {
    document: Parameters<typeof create_field_moves>[0];
    session(): ReturnType<typeof create_session<Element>>;
    field(): FieldBox | undefined;
    /** The focused box, or the focused element where it has none. A recording and a run belong to the one they began in or moved to. */
    place(): unknown;
    /** Moves the focus as the field jumps of the compose keys do, before it returns. */
    focus_field(field: ComposeField): void;
    /** The registers that every window shares. */
    registers: Map<string, Register>;
    /** A register by its stored name, the clipboard and the session's own ones included. */
    read_register(name: string): Register | undefined;
    /** The editing command of the focused field, within the limits of `allow_edit`. */
    exec: Exec;
    is_typing(): boolean;
    /** Ends the typing as Escape does. */
    end_typing(): void;
    say(message: string): void;
    /** A recording began or ended, so the label changes. */
    label_changed(): void;
    /** An arrow as the letter of its motion, where the session is to read it so. */
    letter_of_arrow(token: string, state: Pick<VimState, "mode" | "parse">): string;
    /** The keys after `g` that are vim's. The others are the compose keys', which a run cannot reach. */
    vim_g_keys: RegExp;
    /** Lets the window take its events, so an Escape is read. */
    pause(): Promise<void>;
    /** A run ended, and `finished` is false for one that stopped before its last key. */
    run_ended(finished: boolean): void;
}

export interface Macros extends Pick<ReturnType<typeof create_vim_macro>, "key_read_" | "mouse_took_"> {
    /** The register being recorded. */
    recording(): string | undefined;
    is_running(): boolean;
    /** Reads a key as a part of `q`, `@` or the name after them. False when it is none, and then it is the session's. A key that repeats while held (`repeats`) starts nothing. */
    take_key(token: string, repeats?: boolean): boolean;
    /** Records a caret key that the field handles itself, which the session never reads. */
    note_native_key(token: string): void;
    /** Records such a key and does what the field would, for one that waited. False for any other key. */
    press_native_key(token: string): boolean;
    /** Records a key of the typing before the field gets it, and the Escape that ends the typing. */
    note_typed_key(event: Event, token: string | null): void;
    note_escape(): void;
    /** Hears the other events of the field: the text of a paste or an input method comes with them, and a click ends a run. */
    on_event(event: Event): void;
    /** A field jump of the compose keys while a macro records: it stays in vim mode, ready to type. False while none records, and then the jump is not done. */
    jump(field: unknown): boolean;
    /** The undo groups that the runs left for the focused field while it shows `text`, handed out once. */
    kept_groups(text: string | undefined): KeptGroups | undefined;
    /** Does what a typed key does to the field, with an edit or a caret move of its own and no event. False when it had no effect. */
    press_key(token: string): boolean;
    /** Ends what goes on in another place than `place`. */
    check_place(place: unknown): void;
    /** The user's next key: the same check, and with nothing going on the address fields get their suggestions back. */
    note_key(place: unknown): void;
    /** Moves the focus as Tab or Enter would, with either Shift, for one that waited. False when it leads nowhere or would make a recipient, so what was typed after it has no field. Undefined for a key that does not move the focus there. */
    move_by_held_key(key: string): boolean | undefined;
    /** Whether the focused field holds the text of an address that is no recipient yet. */
    has_unfinished_address(): boolean;
    /** Whether the run may put in what a put or `.` would, and the edit command may insert `text`. */
    allow_put(register: Register | undefined): Register | undefined;
    allow_edit(box: TextBox, text: string | undefined): boolean;
    /** Stops the run on the user's Escape. */
    interrupt(): void;
    /** Vim mode ends, or the window closes (`silent`): the recording keeps what it has and the run stops. */
    end(silent: boolean): void;
}

const MAX_CHARS = 10_000;
// Per `@` that the user typed. A register that runs itself reaches one of the two.
const MAX_KEYS = 100_000;
const MAX_REGISTERS_RUN = 10_000;
const MAX_COUNT = 1000;
const MAX_RUN_COUNT = 10_000;
const MAX_GROWTH = 100_000;
const TOO_MUCH = "Macro stopped: too much text";
const TOO_LONG = "Macro stopped: it ran too long";
const COUNT_TOO_LARGE = "Macro stopped: the count is too large";
const FOCUS_LEFT = "the focus left the field";
// Short enough that an Escape feels immediate.
const SLICE_MS = 50;

// The caret keys that the field handles itself in the normal and visual modes.
const NATIVE_CARET_KEY = /^<(?:C?S?-)?(?:Home|End|Page\w+)>$|^<CS?-Arrow/;
// The named keys that have an effect while typing. Any other one must not go in as the letters of its name.
const TYPING_KEY = /^<(?:C?S?-)?(?:Arrow\w+|Home|End|Page\w+|Backspace|Delete|Enter)>$|^<(?:S-)?Space>$|^<C-a>$/;
const CLICKED = "A mouse click is not recorded";
// Thunderbird makes a recipient of the text in an address field on these keys, and as the focus leaves it.
const NO_RECIPIENT = "Macro stopped: it cannot add a recipient. The text left in the field can still become one";
const REPLAY_STOPS_HERE = "Still recording, but a replay stops here: a macro cannot add a recipient";
// The keys that can take the focus to another field. In the body only some of them do.
const MOVE_KEY = /^<(?:C?S?-)?Tab>$|^<(?:S-)?(?:F6|Enter)>$/;
const TYPES_IN_BODY = /^<(?:Tab|(?:S-)?Enter)>$/;

interface Recording {
    name: string;
    text: string;
    place: unknown;
    is_full?: true;
    /** A key that can move the focus was typed, and is written once it shows where the focus went. A live Tab can stop at a button or a splitter on its way. */
    leaving?: { key: string; expected: ComposeField | undefined; typing: boolean } | undefined;
}

// The text of a register that runs. `times` counts the turn it is in.
interface Turn {
    keys: string[];
    at: number;
    times: number;
}

interface Run {
    turns: Turn[];
    keys_left: number;
    registers_left: number;
    /** The keys of `turns`, so a macro that runs itself in the middle cannot pile them up. */
    waiting_keys: number;
    place: unknown;
    /** The length of each box before the run edited it. */
    lengths: Map<TextBox, number>;
    /** Why an edit was not allowed. The session reports it in its own words, or not at all. */
    refusal?: string;
    key: string;
}

class Stop extends Error {}
const stop: (message: string) => never = (message) => {
    throw new Stop(message);
};

// The registers that hold text to run.
const RUNNABLE = /^[a-zA-Z0-9"+*-]$/;

// The register that `@@` runs, of any window. Memory only, like the registers.
let last_run: string | undefined;

export function create_macros(host: MacroHost): Macros {
    let recording: Recording | undefined;
    let run: Run | undefined;
    // `q` or `@` was typed and waits for the name of a register.
    let asking: { key: string; count: number; place: unknown } | undefined;
    let typed_text = create_typed_text();
    // Set by a key that was recorded as itself: what it did to the text is no key.
    let ignores_edits = false;
    // The Escape that drops a count and the `i` that opens an insert are no keys of the user.
    let is_dropping = false;
    // Timers that are due go off inside the focus call, and what they see of the focus is the macro's own move.
    let is_moving = false;
    const moves = create_field_moves(host.document, host.exec);
    const undo = create_replay_undo<TextBox>({ focused_: () => host.field()?.box ?? null, as_box_: (box) => box ?? undefined, is_secret_: () => false, session_: host.session });

    const address_text = (): string => {
        const found = host.field();
        return found?.address ? found.box.value.trim() : "";
    };

    function write(text: string): void {
        if (!recording || recording.is_full) return;
        if (recording.text.length + text.length > MAX_CHARS) {
            recording.is_full = true;
            stop_recording("Recording ended: the macro is too long");
        } else recording.text += text;
    }

    // The recorder of the typing, which reads from the box what each key came to.
    function create_typed_text(): ReturnType<typeof create_insert_record> {
        const insert_ = () => (host.is_typing() ? host.field() : undefined);
        return create_insert_record(() => ({ insert_, is_playing_: () => false }), record, () => null, () => false);
    }

    // `tokens` is one key of vim, or what came of a key of the typing: named keys and runs of text.
    function record(tokens: string): void {
        if (is_dropping) return;
        for (const token of tokens.split(" ")) {
            if (token === CLICK_KEY) host.say(CLICKED);
            else write(token[0] === "<" ? text_of_key(token) : [...token].map(text_of_key).join(""));
        }
    }

    const press = create_insert_press({
        exec_: host.exec,
        // Enter with Ctrl sends the mail in Thunderbird, so here it does nothing.
        enter_: (shift, ctrl) => !ctrl && !!host.field()?.break_line?.(shift),
        is_editor_: () => false,
    });

    function press_key(key: string): boolean {
        const found = host.field();
        if (!found) return false;
        // A field of one line takes the page keys as its ends, and no Tab.
        const token = found.body ? key.replace("<Tab>", "\t") : key.replace("PageUp", "Home").replace("PageDown", "End");
        if ([...token].length > 1 && !TYPING_KEY.test(token)) return false;
        const insert: Parameters<typeof press>[0] = host.session().open_insert_() ?? { box: found.box, inputs: 0 };
        if (!found.move_by_layout?.(token)) return press(insert, token);
        insert.moved = true;
        return true;
    }

    const vim = create_vim_macro({
        session_: host.session,
        press_insert_key_: () => false,
        vim_field_: host.place,
        record_: record,
        hand_back_: () => {},
    });

    const typed_keys = () => host.session().peek_().parse.typed;

    function drop_typed_keys(): void {
        is_dropping = true;
        if (typed_keys().length) host.session().on_token("<Escape>");
        is_dropping = false;
    }

    function start_recording(name: string): void {
        if (!/^[a-zA-Z]$/.test(name)) return;
        moves.set_suggestions(false);
        recording = { name, text: "", place: host.place() };
        typed_text = create_typed_text();
        host.label_changed();
    }

    function stop_recording(message?: string): void {
        if (!recording) return;
        write_leaving_key();
        // A text that got too long with that key has ended it.
        if (!recording) return;
        const { name, text } = recording;
        recording = undefined;
        const stored = storage_name(name);
        const made: Register = { text, linewise: false };
        if (name === stored) host.registers.set(stored, made);
        else if (text) host.registers.set(stored, appended(host.registers.get(stored), made));
        if (message) host.say(message);
        host.label_changed();
    }

    // The key at hand can move the focus, which shows only after it.
    function note_leaving_key(key: string): void {
        recording!.leaving = { key, expected: moves.field_after(key), typing: host.is_typing() };
        void host.pause().then(() => check_place(host.place()));
    }

    function write_leaving_key(landed?: ComposeField): void {
        const { leaving } = recording!;
        if (!leaving) return;
        recording!.leaving = undefined;
        const { key, expected, typing } = leaving;
        const letter = landed && landed !== expected && moves.letter_of_field(landed);
        // A jump leaves the typing or starts it, and the key did neither.
        if (letter) write(typing ? `<Esc>g${letter}` : `g${letter}<Esc>`);
        // Ctrl+Tab and F6 have no text of their own.
        else if (!/C|F6/.test(key)) write(text_of_key(key));
    }

    // Moves the focus for the macro, and what goes on belongs to the new field from then on.
    function move_focus(target: ComposeField): void {
        is_moving = true;
        try {
            host.focus_field(target);
        } finally {
            is_moving = false;
        }
        for (const each of [recording, run]) if (each) each.place = host.place();
    }

    // The mode in the field that the focus came to. A visual range or a half-typed command belongs to the old one, and Replace mode is typing.
    function settle_mode(jumped: boolean): void {
        if (host.is_typing()) return;
        const { mode } = host.session().peek_();
        if (jumped || mode !== "normal") host.session().start();
        if (jumped || mode === "replace") open_insert();
    }

    // An insert that the session knows, so what is typed in it is one change for `u` and `.`.
    function open_insert(): void {
        const box = host.field()?.box;
        if (!box) return;
        const { selectionStart, selectionEnd } = box;
        is_dropping = true;
        void host.session().run(["i"], undefined, undefined);
        is_dropping = false;
        if (selectionStart !== selectionEnd) box.setSelectionRange(selectionStart!, selectionEnd!);
    }

    // False when the focus is not there after it.
    function go_to(target: ComposeField, key: string): boolean {
        move_focus(target);
        if (moves.current() !== target) return false;
        const box = host.field()?.box;
        // As Tab does in a field of one line.
        if (/Tab/.test(key) && target !== "body") box?.setSelectionRange(0, box.value.length);
        return true;
    }

    // Moves the focus of the run. Text in an address field stops it before Thunderbird can make a recipient of it.
    function move_run(target: ComposeField | undefined, key: string, jumped: boolean): void {
        const from = moves.current();
        if (address_text() && !(jumped && target === from)) stop(NO_RECIPIENT);
        if (!target || !from) return stop(`Macro stopped at ${text_of_key(key)}`);
        if (target !== from) {
            const mine = run;
            const is_there = go_to(target, key);
            // An Escape or the end of vim mode can come in the move.
            if (run !== mine) return;
            if (!is_there) stop(`Macro stopped: ${FOCUS_LEFT}`);
        }
        settle_mode(jumped);
    }

    function keys_of_register(name: string): string[] {
        if (/^[_/:.]$/.test(name)) stop(`Register ${name} cannot run`);
        if (!RUNNABLE.test(name)) stop("");
        const register = host.read_register(storage_name(name));
        if (!register?.text) return stop(`Register ${name} is empty`);
        if (register.text.length > MAX_CHARS) stop(`Register ${name} is too long to run`);
        return keys_of(register.linewise ? `${register.text}\n` : register.text);
    }

    // Puts the keys of a register ahead of the ones that wait, as Vim does. A turn with nothing left goes first, so a macro that ends by running itself piles up nothing.
    function run_register(mine: Run, name: string, count: number): void {
        const known = name === "@" ? (last_run ?? stop("No macro has run yet")) : name;
        if (count > MAX_RUN_COUNT) stop(COUNT_TOO_LARGE);
        const keys = keys_of_register(known);
        last_run = known;
        const top = mine.turns.at(-1);
        if (top && top.at === top.keys.length && top.times === 1) end_turn(mine);
        mine.turns.push({ keys, at: 0, times: count });
        count_register(mine);
        if ((mine.waiting_keys += keys.length) > MAX_KEYS) stop(TOO_LONG);
    }

    const count_register = (mine: Run): void => void (--mine.registers_left < 0 && stop(TOO_LONG));
    const end_turn = (mine: Run): void => void (mine.waiting_keys -= mine.turns.pop()!.keys.length);

    function next_key(mine: Run): string | undefined {
        for (let turn; (turn = mine.turns.at(-1)); ) {
            if (turn.at < turn.keys.length) return turn.keys[turn.at++];
            if (--turn.times) (count_register(mine), (turn.at = 0));
            else end_turn(mine);
        }
        return undefined;
    }

    function take_key(token: string, repeats = false): boolean {
        if (asking) {
            if (repeats) return true;
            const { key, count, place } = asking;
            asking = undefined;
            // A focus in another field drops the command, and the key is a plain key there.
            if (place !== host.place()) return false;
            if (key === "q") start_recording(token);
            else if (run) run_register(run, token, count);
            else void start_run(token, count).catch(warn_and_go("vim macro"));
            return true;
        }
        if (token !== "q" && token !== "@") return false;
        const { mode, parse } = host.session().peek_();
        const typed = parse.typed.join("");
        if (mode === "replace" || parse.wait || parse.operator || /\D/.test(typed)) return false;
        if (repeats) return true;
        if (token === "q" && run) stop("Macro stopped at q");
        drop_typed_keys();
        if (token === "q" && recording) stop_recording();
        else asking = { key: token, count: Number(typed) || 1, place: host.place() };
        return true;
    }

    // A digit goes on with a count, which can be the one of `@`.
    function check_count(key: string): void {
        const { wait, count = 1, operator_count = 1 } = host.session().peek_().parse;
        const limit = !wait && /[\d@]/.test(key) ? MAX_RUN_COUNT : MAX_COUNT;
        if (count * operator_count > limit) stop(COUNT_TOO_LARGE);
    }

    function type_key(key: string): void {
        if (key !== "<Escape>") {
            const found = host.field();
            // Thunderbird takes neither in an address field with no text.
            if (found?.address && !address_text() && /^(?:,|<Space>)$/.test(key)) return;
            if (found?.address && key === ",") stop(NO_RECIPIENT);
            if (/^<(?:S-)?(?:Tab|Enter)>$/.test(key) && !(found?.body && TYPES_IN_BODY.test(key))) return move_run(moves.field_after(key), key, false);
            if (!press_key(key)) stop(`Macro stopped at ${text_of_key(key)}`);
            return;
        }
        const insert = host.session().open_insert_();
        if (insert && insert.count > 1 && (insert.box.value.length - insert.length) * insert.count > MAX_GROWTH) stop(TOO_MUCH);
        host.end_typing();
    }

    async function run_key(key: string): Promise<void> {
        if (key === MODIFIED_ENTER) stop("Macro stopped: a macro never sends");
        if (host.is_typing()) return type_key(key);
        check_count(key);
        if (take_key(key)) return;
        const { mode, parse, last_change } = host.session().peek_();
        // Typed, it would leave vim mode.
        if (key === "<Escape>" && mode === "normal" && !parse.typed.length) return;
        const is_compose_key = parse.wait === "g" && mode === "normal" && !parse.operator && !host.vim_g_keys.test(key);
        if (NATIVE_CARET_KEY.test(key) && press_key(key)) return;
        if (is_compose_key) {
            drop_typed_keys();
            return move_run(moves.field_of_letter(key), key, true);
        }
        if (/Tab>$/.test(key)) return move_run(host.field()?.body ? undefined : moves.field_after(key), key, false);
        if (key === "." && !parse.wait) {
            const typed = Math.max(host.session().save().typed?.text.length ?? 0, last_change?.typed?.length ?? 0);
            if (typed * (parse.count ?? last_change?.count ?? 1) > MAX_GROWTH) stop(TOO_MUCH);
        }
        const outcome = await vim.replay_(host.letter_of_arrow(key, { mode, parse }));
        if (!outcome.ok) stop(outcome.message);
        if (outcome.cancelled) {
            // The focus can have moved while a register was read.
            check_place(host.place());
            stop("");
        }
    }

    async function pause(mine: Run): Promise<void> {
        const text = host.field()?.box.value;
        await host.pause();
        if (run !== mine) return;
        check_place(host.place());
        if (run === mine && host.field()?.box.value !== text) stop("Macro stopped: the text changed");
    }

    async function start_run(name: string, count: number): Promise<void> {
        const mine: Run = { turns: [], keys_left: MAX_KEYS, registers_left: MAX_REGISTERS_RUN, waiting_keys: 0, place: host.place(), lengths: new Map(), key: "" };
        run = mine;
        // Before the look at the register, because a macro that runs itself is recorded while its register is empty.
        if (name === "@" || RUNNABLE.test(name)) write(`${count > 1 ? count : ""}@${text_of_key(name)}`);
        try {
            moves.set_suggestions(false);
            undo.begin_();
            // The read of the clipboard lets events in, so the run is on by now, and it can be gone or without its field after it.
            run_register(mine, name, count);
            if (run === mine) check_place(host.place());
            if (run !== mine) return;
            let slice_began = Date.now();
            for (let key; (key = next_key(mine)); ) {
                if (--mine.keys_left < 0) stop(TOO_LONG);
                mine.key = key;
                undo.before_edit_();
                await run_key(key);
                if (run === mine) check_place(host.place());
                if (run === mine && mine.refusal) stop(mine.refusal);
                if (run === mine && Date.now() - slice_began > SLICE_MS) {
                    await pause(mine);
                    slice_began = Date.now();
                }
                // It was stopped from outside, which has cleaned up.
                if (run !== mine) return;
            }
            run = undefined;
            undo.end_();
            keep_typing();
            host.run_ended(true);
        } catch (error) {
            if (run !== mine) return;
            if (!(error instanceof Stop)) console.warn("desertbird: vim macro", error);
            fail(mine.refusal ?? (error instanceof Stop ? error.message : "Macro stopped"));
            keep_typing();
        }
    }

    // The user can go on typing where the run ended, and that is a change of its own, so the `u` after the one for it takes back the run.
    function keep_typing(): void {
        if (host.is_typing() && !host.session().open_insert_()) open_insert();
    }

    function note_native_key(token: string): boolean {
        const is_native = NATIVE_CARET_KEY.test(token);
        if (is_native) write(text_of_key(token));
        else if (recording && MOVE_KEY.test(token) && !/Enter/.test(token) && !(host.field()?.body && /^<(?:S-)?Tab>$/.test(token))) {
            if (address_text()) host.say(REPLAY_STOPS_HERE);
            note_leaving_key(token);
        }
        return is_native;
    }

    // Stops the run and leaves no half-typed command for the user's next key.
    function fail(message: string): void {
        run = asking = undefined;
        drop_typed_keys();
        // The Escape after it must not repeat what the run typed.
        const insert = host.session().open_insert_();
        if (insert) Object.assign(insert, { count: 1, fill: undefined });
        undo.end_();
        host.run_ended(false);
        if (message) host.say(message);
    }

    function check_place(place: unknown): void {
        if (is_moving) return;
        const landed = moves.current();
        if (recording?.leaving && (landed || !host.field())) {
            const has_moved = recording.place !== place;
            recording.place = place;
            if (landed) write_leaving_key(has_moved ? landed : undefined);
            if (landed && has_moved) settle_mode(false);
        }
        if (recording && recording.place !== place) stop_recording(`Recording ended: ${FOCUS_LEFT}`);
        if (run && run.place !== place) fail(`Macro stopped: ${FOCUS_LEFT}`);
    }

    function refuse(message: string): void {
        if (run) run.refusal = message;
    }

    // How much longer the box would be than before the run.
    function growth_with(box: TextBox, added: number): number {
        if (!run!.lengths.has(box)) run!.lengths.set(box, box.value.length);
        return box.value.length + added - run!.lengths.get(box)!;
    }

    return {
        key_read_: vim.key_read_,
        mouse_took_: vim.mouse_took_,
        recording: () => recording?.name,
        is_running: () => !!run,
        take_key,
        note_native_key,
        press_native_key: (token) => note_native_key(token) && (press_key(token), true),
        note_typed_key(event, token) {
            if (!recording) return;
            // What Enter, Tab and a comma in an address field do is Thunderbird's, and can take the text away. So the key itself is kept.
            const is_move = MOVE_KEY.test(token!);
            ignores_edits = is_move || (token === "," && !!host.field()?.address);
            if (!ignores_edits) return typed_text.on_event_(event);
            typed_text.settle_();
            typed_text = create_typed_text();
            if (address_text()) host.say(REPLAY_STOPS_HERE);
            if (is_move && !(host.field()?.body && TYPES_IN_BODY.test(token!))) note_leaving_key(token!);
            else write(text_of_key(token!));
        },
        note_escape() {
            if (!recording) return;
            typed_text.settle_();
            write("<Esc>");
        },
        on_event(event) {
            const { type } = event;
            // A count of what the undo of the field took.
            if (run && type === "input" && (event as InputEvent).inputType) undo.count_((event as InputEvent).inputType);
            if (type === "mousedown") {
                // The focus that a click moves is not the key's.
                if (recording) write_leaving_key();
                else if (!run) moves.set_suggestions(true);
            }
            if (run && event.isTrusted && /^(?:mousedown|compositionstart)$/.test(type)) {
                fail("Macro stopped");
                // A put that still reads its register finds another session, and puts nothing.
                if (!host.is_typing()) host.session().start();
            }
            if (run || !recording) return;
            if (type === "mouseup" && !host.is_typing()) host.say(CLICKED);
            if (!/^(?:beforeinput|input|keyup)$/.test(type)) ignores_edits = false;
            if (!ignores_edits) typed_text.on_event_(event);
        },
        press_key,
        check_place,
        note_key(place) {
            // Not before this key, because the answer to what a run typed can still be on its way and would change the text after it.
            if (!recording && !run) moves.set_suggestions(true);
            check_place(place);
        },
        has_unfinished_address: () => !!address_text(),
        move_by_held_key(key) {
            const in_body = host.field()?.body;
            if (host.is_typing() ? in_body && TYPES_IN_BODY.test(key) : in_body || /Enter/.test(key)) return undefined;
            const target = moves.field_after(key);
            if (address_text() || !target) return !!in_body;
            if (target === moves.current()) return true;
            write(text_of_key(key));
            const is_there = go_to(target, key);
            settle_mode(false);
            return is_there;
        },
        kept_groups: undo.take_,
        jump(field) {
            const letter = moves.letter_of_field(field);
            if (!recording || !letter) return false;
            if (address_text() && field !== moves.current()) host.say(REPLAY_STOPS_HERE);
            write(`${host.session().peek_().mode === "normal" ? "" : "<Esc>"}g${letter}`);
            move_focus(field as ComposeField);
            settle_mode(true);
            return true;
        },
        allow_put(register) {
            if (!run || !register) return register;
            const { parse, last_change } = host.session().peek_();
            const box = host.field()?.box;
            // The read at the name of a register puts nothing.
            if (parse.wait || !box) return register;
            const count = parse.count ?? (run.key === "." ? last_change?.count : undefined) ?? 1;
            if (growth_with(box, register.text.length * count) <= MAX_GROWTH) return register;
            refuse(TOO_MUCH);
            return undefined;
        },
        allow_edit(box, text = "") {
            if (!run || growth_with(box, text.length - (box.selectionEnd! - box.selectionStart!)) <= MAX_GROWTH || !text) return true;
            refuse(TOO_MUCH);
            return false;
        },
        interrupt() {
            fail("Macro stopped");
            if (host.is_typing()) host.end_typing();
            else host.session().start();
        },
        end(silent) {
            run = asking = undefined;
            undo.end_();
            stop_recording(silent ? undefined : "Recording ended: vim mode ended");
            moves.set_suggestions(true);
        },
    };
}
