// What a macro keeps of an insert of the vim session. The step format is in `vim_macro.ts`, and `vim_insert_replay.ts` runs the keys.
//
// A caret key, Enter and a word delete are kept as the key. Everything else is kept as what it did to the text, read from the box before and after: a typed character comes out as itself, and a paste, an IME, a completion or an indent as the text it put in.

import type { TextBox } from "./direct_adapter.ts";

// Stands for a click in an insert, which a macro cannot make again. The recorder drops it and tells the user.
export const CLICK_KEY = "<LeftMouse>";

export const INSERT_EVENTS = "keydown keyup mousedown mouseup beforeinput input paste compositionstart focusout".split(" ");

// The keys kept as themselves: the arrows, Home, End, Page Up and Down, Backspace, Delete, Enter and Tab, with Ctrl and Shift, and Ctrl-A. A chord with another modifier is kept as what it did.
const EXACT_KEY = /^<(C?S?-)?(Arr|Ho|En|Page|Ba|Del|Ta)|^<C-a>/;

const key_of = (event: KeyboardEvent): string => {
  // Firefox selects all with Caps Lock on too, and by the place of the key on a layout with no Latin letters.
  const key = event.key === "A" || (event.code === "KeyA" && event.key > "z") ? "a" : event.key;
  const mods = (event.altKey || event.metaKey ? "A" : "") + (event.ctrlKey ? "C" : "") + (event.shiftKey ? "S" : "");
  const token = `<${mods && `${mods}-`}${key}>`;
  return EXACT_KEY.test(token) ? token : "";
};

type Shown = { text_: string; start_: number; end_: number };
const shown_in = (box: TextBox): Shown => ({ text_: box.value, start_: box.selectionStart!, end_: box.selectionEnd! });

// A letter and its marks, as `after_base` of `text_motion.ts` reads them. That module's tables are too large for this bundle.
const CHARACTERS = /\n|[^\n]\p{M}*/gu;
const is_boundary = (text: string, at: number): boolean => !/^(?:[\udc00-\udfff]|\p{M})/u.test(text.slice(at, at + 2)) || text[at - 1] === "\n" || at === 0;
const key_per_character = (key: string, text: string, from: number, to: number): string[] => (text.slice(from, to).match(CHARACTERS) ?? []).map(() => key);

// How much of the start and of the end the two texts share, at most `head_limit` and `tail_limit` of them.
// A cut never lands inside a surrogate pair, so an emoji typed before an equal-looking one does not leave lone halves.
export function change_between(before: string, after: string, head_limit = Infinity, tail_limit = Infinity): [head: number, tail: number] {
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && head < head_limit && before[head] === after[head]) head++;
  if (/[\ud800-\udbff]/.test(after[head - 1]!)) head--;
  let tail = 0;
  while (tail < shortest - head && tail < tail_limit && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  if (/[\udc00-\udfff]/.test(after[after.length - tail]!)) tail--;
  return [head, tail];
}

// The keys that make `was` into `now`. The change is taken around the selection, where the user typed, since the text alone cannot tell which of two equal characters is new.
export function edit_keys(was: Shown, now: Shown): string[] {
  let [head, tail] = change_between(was.text_, now.text_, Math.min(was.start_, now.start_), Math.min(was.text_.length - was.end_, now.text_.length - now.start_));
  // A Backspace can take only the accent off a letter, which no replayed delete can do, so what goes is widened to whole characters.
  // Pure typing takes nothing and is not widened, or a typed mark would be recorded as its whole letter typed again.
  if (head + tail < was.text_.length) {
    while (head && !is_boundary(was.text_, head)) head--;
    while (tail && !is_boundary(was.text_, was.text_.length - tail)) tail--;
  }
  const typed_end = now.text_.length - tail;
  // A run without a blank is one token, so a paste replays in few edits. It never starts with `<`, which would read as a key, and 30 of them fit in a step.
  const typed = (now.text_.slice(head, typed_end).match(/ |<|[^ <]{1,30}/gu) ?? []).map((run) => (run === " " ? "<Space>" : run));
  const cuts = key_per_character("<Backspace>", was.text_, head, was.start_).concat(key_per_character("<Delete>", was.text_, was.end_, was.text_.length - tail));
  // Typing takes the place of a selection. Any other key has to delete it first.
  if (was.start_ < was.end_ && (cuts[0] || !typed[0])) cuts.unshift("<Backspace>");
  return cuts.concat(typed, key_per_character("<ArrowLeft>", now.text_, now.start_, typed_end), key_per_character("<S-ArrowRight>", now.text_, now.start_, now.end_));
}

// What the `vim` bundle tells of its session.
export type InsertView = {
  // The insert of the session, while it is open in the focused box. None in a secret field, so nothing typed there is recorded.
  insert_: () => { box: TextBox } | undefined;
  // A macro plays in the page.
  is_playing_: () => boolean;
};

export function create_insert_record(view: () => InsertView | undefined, record: (keys: string) => void, focused: () => Element | null, is_secret: (field: Element | null) => boolean) {
  // What the box showed before the key or the edit at hand. A change that nothing announced, such as one of a page script, finds none and is not the user's.
  let pending: { field_: Element | null; box_: TextBox; was_: Shown; key_: string; event_: Event; played_: boolean | undefined } | undefined;

  // Records what came of the pending key, once it shows. `leaves` is true as the focus leaves the box, after which nothing more can come of a click.
  const settle_ = (leaves = false): void => {
    const page_took_it = pending?.event_.defaultPrevented;
    // An editor that cancels an edit of a macro and makes its own sends no `input`, so the edit is still pending when the macro has ended.
    // The page can make the field secret between the key and its text.
    if (!pending || (pending.played_ && page_took_it) || is_secret(pending.field_)) return void (pending = undefined);
    const { box_, was_, key_ } = pending;
    const now = shown_in(box_);
    const keys = edit_keys(was_, now);
    const moved = now.start_ !== was_.start_ || now.end_ !== was_.end_;
    const changed = now.text_ !== was_.text_;
    const is_exact = !changed
      ? // A key that did nothing is still the user's, unless the page took it for its own use, such as an arrow in a list of suggestions.
        moved || (key_ === CLICK_KEY ? leaves : !page_took_it)
      : /Enter/.test(key_)
        ? // The page took the text away, as a chat box does, or the line broke with no indent.
          !now.text_.trim() || `${keys}` === "\n"
        : // The browser deleted, or the user asked for a word. An editor takes back more than a character, such as an indent.
          (/C/.test(key_) || !page_took_it) && /^(<[BD]\w+>,?)+$/.test(`${keys}`);
    if (key_ && is_exact) record(key_);
    else if (changed || moved) while (keys[0]) record(keys.splice(0, 30).join(" "));
    else return;
    pending = undefined;
  };

  return {
    settle_,
    // Takes every event in `INSERT_EVENTS`, before the page's own listeners get it.
    on_event_(event: Event): void {
      const { type } = event;
      // The first letter tells keys, the mouse, `input` and the events ahead of a change (`beforeinput`, `paste`, `compositionstart`) apart.
      const kind = type[0]!;
      // An IME shows text it takes back, so only what it leaves counts. Firefox sends an `input` after the end of the composition.
      // The virtual caret of an email or number input sends `input` events of its own, which are not trusted.
      if ((event as KeyboardEvent).isComposing || !(event.isTrusted || kind === "i")) return;
      const is_before = /[bpc]/.test(kind);
      // At `input` the box has the user's edit and not yet what the page makes of it. A page that rewrites the text does so again on replay. A code editor takes the edit over later, and then the next event finds it.
      if (!is_before) settle_(kind === "f");
      const is_key = kind === "k";
      if (is_key) pending = undefined;
      if (!is_before && !/down/.test(type)) return;
      const key_ = is_before ? "" : is_key ? key_of(event as KeyboardEvent) : CLICK_KEY;
      const insert = view()?.insert_();
      const { ctrlKey, altKey, metaKey } = event as KeyboardEvent;
      // While a macro plays, the key flow has cancelled every key but a chord, which must not act between the keys of the macro. A plain key that comes through was pressed as the macro ended, and types.
      if (insert && is_key && view()!.is_playing_() && (event.defaultPrevented || ctrlKey || altKey || metaKey)) event.preventDefault();
      else if (key_ || !pending) pending = insert && { field_: focused(), box_: insert.box, was_: shown_in(insert.box), key_, event_: event, played_: is_before && view()?.is_playing_() };
    },
  };
}
