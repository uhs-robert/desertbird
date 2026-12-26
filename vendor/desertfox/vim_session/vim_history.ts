// The undo history of vim mode: the texts between two commands, in one list, and the walk of the page's own history from one to the next.
//
// The page alone holds the edits. It can join two commands in one step, cut one in several, or hold a step this list knows nothing of, so a way between two places is a guess until a walk has taken it. The text the box shows decides where a walk ends.

import { flipped } from "./direct_adapter.ts";
import type { Direction, Exec, TextBox } from "./direct_adapter.ts";

// `form_` is the markup of a box with formats, and undefined in a box that has none or cannot tell.
export type Shot = { text_: string; form_: string | undefined };
// The page steps from the place before. `cap_` is the most a walk takes to look for the other end, and `exact_` the number once it is known.
// `starts_` counts the keys of the command that began at the text before it, where a Replace run can pass again. `sure_` steps need no reading.
// `least_` is how many it surely takes, in a box with the browser's own history: a deletion and the typing after it never join.
// `loose_` marks what the session did not make as one command: typing outside it, a paste, an insert that a caret key split. A walk takes one step of it at a time.
// `back_` marks a way whose undo is a redo of the page, as after a macro that only pressed `u`. `replay_` marks a macro, whose text is typed in where no walk finds it.
export type Way = { cap_: number; starts_?: number; least_?: number; exact_?: number; sure_?: number; loose_?: boolean; back_?: boolean; replay_?: boolean };
// `came_` is the form at the end of the command that led here, and `left_` the one at the start of the next. They differ by the formats that something else made in between.
export type Place = { text_: string; came_: string | undefined; left_: string | undefined; way_: Way };
// `floor_` is a text that a walk typed in, or one where the browser broke its undo off: the step below it would lose it again. `barred_` is the text at which an edit was taken back, which the page could still redo.
// `turn_` is the one of the box when the list began. Once another box has an edit on top, a walk to a place here could go through that box's steps.
// `hidden_` is all that a secret field keeps: the page's undo steps that the next `u` takes for the last macro, or the next `<C-r>` once `undone_` is set. Below 0 they are redo steps.
export type History = { places_: Place[]; at_: number; floor_?: string | undefined; barred_?: string | undefined; hidden_?: number; undone_?: boolean; turn_?: number | undefined };

const MAX_PLACES = 21;
// The texts and the markup of one field, in characters. A pasted image can put megabytes into the markup, and the list lives as long as the field.
const MAX_CHARS = 8_000_000;
const loose_way = (): Way => ({ cap_: 1, loose_: true });

export const shot_of = (box: TextBox): Shot => ({ text_: box.value, form_: box.form_ });
export const place_of = ({ text_, form_ }: Shot, way_: Way = loose_way()): Place => ({ text_, came_: form_, left_: form_, way_ });
export const history_at = (box: TextBox, shot = shot_of(box)): History => ({ places_: [place_of(shot)], at_: 0, turn_: box.turn_ });

// Brings the list to the text the box shows. A text it did not leave there is a place of its own, behind a loose way.
export function look(history: History, shot: Shot): void {
  if (history.places_[history.at_]!.text_ !== shot.text_) add_place(history, shot, loose_way());
}

// The two forms of a place are the same text most of the time, so they share one string.
// The side is no name of a property: the build shortens `left_` and `came_`, but not in a string.
export function set_form(place: Place, is_left: boolean, form: string | undefined): void {
  if (is_left) place.left_ = form === place.came_ ? place.came_ : form;
  else place.came_ = form === place.left_ ? place.left_ : form;
}

// The markup counts once where both forms are one string.
const chars_in = (places: Place[]): number => places.reduce((sum, { text_, came_ = "", left_ = "" }) => sum + text_.length + came_.length + (left_ === came_ ? 0 : left_.length), 0);

// Drops the places farthest from the one the box shows. That one and the command next to it stay whatever their size.
function keep_limits(history: History): void {
  const { places_: places } = history;
  while (places.length > MAX_PLACES || (places.length > 2 && chars_in(places) > MAX_CHARS)) {
    if (history.at_ * 2 < places.length) places.pop();
    else (places.shift(), history.at_--);
  }
}

export function add_place(history: History, shot: Shot, way_: Way): void {
  history.places_.splice(++history.at_, Infinity, place_of(shot, way_));
  keep_limits(history);
}

// One `u` or `<C-r>`. True when it took one, false when there is none, and the wanted text when the page left no way to it and none back.
export function walk_place(history: History, box: TextBox, kind: Direction, exec: Exec, may_type_in: () => boolean): boolean | string {
  const places = history.places_;
  let at = history.at_;
  const is_undo = kind === "undo";
  const dir = is_undo ? -1 : 1;
  const from = places[at]!;
  const start = shot_of(box);
  if (!places[at + 1]) set_form(from, true, start.form_);
  const goal = places[at + dir];
  if (!goal && (is_undo ? history.floor_ : history.barred_) === start.text_) return false;
  const way = goal ? (is_undo ? from : goal).way_ : loose_way();
  // A format made since the last command is a step of its own. A box that cannot tell takes any first step with no change in the text for one.
  const may_be_format = start.form_ === undefined || start.form_ !== (is_undo ? from.came_ : from.left_);
  let known = way.exact_ ?? 0;
  let direction = way.back_ ? flipped(kind) : kind;
  let steps = 0;
  // The step that shows the goal, and whether its markup was the goal's too.
  let best = 0;
  let is_whole = false;
  // The step that shows another place, where the page joined the commands between into one step.
  let joined = 0;
  let joined_at = at;
  // An editor with a history of its own can join a deletion and typing. The box can learn that it has one from the first step.
  const least_of = (way: Way): number => (box.own_history_ ? 1 : way.least_ || 1);
  const nearest = (text: string, gap: number, below: boolean): number => (below ? places.findLastIndex((place, index) => index < at - gap && place.text_ === text) : places.findIndex((place, index) => index > at + gap && place.text_ === text));
  // Steps until the goal shows as often as the command passed it, and notes the best end so far in `best` or `joined`. It can end past that step, so the caller goes back.
  const search = (): void => {
    // How often the goal has still to show: with its markup in `starts`, by its text alone in `text_starts`, and `passes` for an older place that shows instead.
    let starts = known ? 1 : way.replay_ ? Infinity : (way.starts_ ?? 1);
    let text_starts = starts;
    let passes = 1;
    let text = start.text_;
    steps = joined = 0;
    box.sure_steps_ = Math.min(way.sure_!, way.cap_) || 0;
    try {
      while (steps < Math.max(known, way.cap_) && exec(direction)) {
        steps++;
        const skips = steps < Math.max(known, box.sure_steps_!);
        if (steps > 1 && skips) continue;
        const was = text;
        text = box.value;
        if (steps < 2 && may_be_format && text === was) break;
        if (skips || steps < least_of(way)) continue;
        if (text === goal!.text_) {
          if (best && goal!.came_ === undefined && text === was) break;
          if (box.form_ === (is_undo ? goal!.left_ : goal!.came_)) {
            best = steps;
            is_whole = true;
            if (!--starts) break;
          } else if (!is_whole && text !== was) {
            best = steps;
            text_starts--;
          }
          continue;
        }
        // The markup never matched, so the text alone has to do.
        if (best && !is_whole && text_starts < 1) break;
        const found = nearest(text, 1, is_undo);
        if (found < 0) continue;
        // The joined step holds the end of the command before, and the rest of that one comes first.
        if (is_undo && steps < least_of(goal!.way_)) continue;
        if (best) break;
        // In an editor with its own history the nearest one counts, since a command can pass the text of an older place on its way. Its own first text can show again too, as that of a Replace run.
        if (!joined || (box.own_history_ && (found - joined_at) * dir < 0)) {
          joined_at = found;
          passes = (is_undo && places[found + 1]!.way_.starts_) || 1;
        }
        if (found === joined_at && passes-- > 0) joined = steps;
        if (passes < 1 && (!box.own_history_ || found === at + 2 * dir)) break;
      }
    } finally {
      box.sure_steps_ = 0;
    }
  };
  const go_back = (count: number): void => {
    while (count-- > 0 && exec(flipped(direction)));
  };
  const turn_around = (): void => {
    go_back(steps);
    direction = flipped(direction);
  };
  // The walk ended at the place `index`. The way it took is known now, and the places it went past are no stops any more.
  function arrive(index: number, exact_: number): true {
    set_form(places[index]!, is_undo, box.form_);
    const low = Math.min(index, at);
    const high = Math.max(index, at);
    if (is_undo || index > at) {
      places[high]!.way_ = { ...(best ? way : { cap_: exact_ + 9 }), exact_ };
      places.splice(low + 1, high - low - 1);
      history.at_ = is_undo ? low : low + 1;
    } else {
      // The page's own undo had led here, so the list is behind and what stood between is no part of it.
      places.splice(low + 1, high - low);
      history.at_ = low;
    }
    keep_limits(history);
    return true;
  }
  if (!way.loose_) {
    search();
    if (known && !best && steps > 1) {
      // The editor took fewer steps than the count, as one that merges edits does. So the text alone has to show the place.
      go_back(steps);
      // The page can refuse a step on the way back too.
      if (box.value !== start.text_) return goal!.text_;
      known = 0;
      search();
    }
    if (steps === 1 && may_be_format && box.value === start.text_) return true;
    if (way.replay_ && !best) {
      // A macro can have gone back past its own start.
      turn_around();
      search();
      if (best) way.back_ = !way.back_;
      else {
        turn_around();
        steps = joined = 0;
        if (may_type_in()) return goal!.text_;
      }
    } else if (!steps) return false;
    const end = best || joined;
    const index = best ? at + dir : joined_at;
    go_back(steps - end);
    if (box.value !== (end ? places[index]! : start).text_) return goal!.text_;
    if (end) return arrive(index, end);
  }
  // One step of the page, wherever it leads.
  if (!exec(direction)) return false;
  const now = shot_of(box);
  if (now.text_ === start.text_) {
    // A format older than what the list knew of this place.
    set_form(from, !is_undo, now.form_);
    // The browser can take a step that shows nowhere in this box. An editor may draw it later.
    return now.form_ !== start.form_ || (!!goal && (now.form_ === undefined || !!box.own_history_));
  }
  let index = nearest(now.text_, 0, is_undo);
  // A redo of what the page's own undo took leads back to a place that the list has below.
  if (index < 0 && !is_undo) index = nearest(now.text_, 0, true);
  if (index < 0) {
    // A place inside the way. A goal that no step showed is not in the page's history any more, so this one takes its place.
    const gone = Number(is_undo && !way.loose_);
    index = at + Number(!is_undo) - gone;
    places.splice(index, gone, place_of(now, is_undo && !way.loose_ ? { cap_: way.cap_ } : loose_way()));
    if (is_undo) at += 1 - gone;
  }
  return arrive(index, 1);
}
