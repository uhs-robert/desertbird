// Which contenteditable box the next step of the browser's undo history belongs to. Firefox keeps one history for all of them, and says only after a step which box it changed.

import type { RichBox } from "./box.ts";

// The edits of one box with none in another box between them.
// `before_` is the markup below the first of them, missing where nobody read it. `positions_` holds where each element of the box stood then, weakly, because the page can take one out. `node_` is where the last step stood: the steps on a node that the page took out change nothing.
// `sure_` counts the steps that are surely left to undo, and goes below 0 where typing made more than were counted. `whole_` is that count from before the first undo, so a redo is through once it is back.
// `is_typed_back_` marks one that typed an older text back, so `u` in its box never undoes it.
type Run = { box_: RichBox; before_?: string | undefined; positions_?: WeakMap<Element, number>; node_: Node; sure_: number; whole_?: number; is_typed_back_?: boolean };

const MAX_RUNS = 100;
// The markup of all runs, in characters. A pasted image can put megabytes into it.
const MAX_CHARS = 8_000_000;

// The next run to walk is the last one. A run with some steps undone is the last of both.
const to_undo: Run[] = [];
const to_redo: Run[] = [];
// Older runs were dropped, so below the first of `to_undo` lies another box.
let is_cut = false;
// The markup and the elements from before an edit that begins a run.
let run_start: Pick<Run, "box_" | "before_" | "positions_"> | undefined;
// What made the last step, undefined where the next edit may join it.
let last_maker: string | undefined;

// On while an editing command of vim mode runs. Such a command never joins the step before it.
export const own_edit = { is_on_: false };

// The markup without the attributes that a page sets for itself and an undo leaves there. The browser's commands write none of them on an element that stays, so a format such as an alignment still shows. Tag by tag, because text can look like an attribute too.
const own_markup = (form: string | undefined): string | undefined => form && form.replace(/<[^>]+/g, (tag) => tag.replace(/ (class|id|(data|aria)-[^=]+)="[^"]*"/g, ""));

const elements_in = ({ host_ }: RichBox): Element[] => Array.from(host_.querySelectorAll("*"));

const next_of = (runs: Run[]): Run | undefined => runs.at(-1);
const is_next = (runs: Run[], box: RichBox): boolean => next_of(runs)?.box_ === box;
const last_own = (runs: Run[], box: RichBox): Run | undefined => runs.findLast((run) => run.box_ === box);
const is_gone = (run: Run | undefined): boolean => run?.node_.isConnected === false;

// A paste or a put row can change a class too, but it brings new elements. A page that sets one keeps the element, and where it draws a new one the run stays in the way.
const is_back = ({ box_, before_, positions_ }: Run): boolean => box_.form_ === before_ || (own_markup(box_.form_) === own_markup(before_) && elements_in(box_).every((element, at) => positions_!.get(element) === at));

// Ends the next run once an undo gave back the markup from before it. It is read as late as the next key, because the page can set a class back (an empty box with a placeholder) in its own listener for the undo.
// An editor with a history of its own can show the old markup while its steps are still here, so only a run with a step undone by the browser ends.
function end_if_undone(): void {
  const run = next_of(to_undo);
  if (run && run === next_of(to_redo) && run.sure_ < 1 && is_back(run)) to_undo.pop();
}

// For each `beforeinput` event.
export function before_edit(box: RichBox): void {
  end_if_undone();
  run_start = !is_next(to_undo, box) || is_gone(next_of(to_undo)) ? { box_: box, before_: box.form_, positions_: new WeakMap(elements_in(box).map((element, at) => [element, at])) } : undefined;
}

// Between two readings it grows by no more than the undo steps that were added and are still there, so `retype` can take its own back and none below. Firefox joins new rows and line breaks at one caret into one step, and deletions too, so only typing by a command, the edit right after it and the first edit above another box surely make one each. No two `insertText` commands joined in 2000 random runs of editing commands. An undo takes one off, whoever asked for it, and a redo adds none. An event that a listener of the page hides is not counted.
export let sure_steps_made = 0;

// For each `input` event. `caret` is the node the browser left the caret in.
export function after_edit(box: RichBox, input_type: string, caret: Node | null | undefined): void {
  const start = run_start?.box_ === box ? run_start : undefined;
  run_start = undefined;
  box.count_edit_();
  const node = caret && box.host_.contains(caret) ? caret : box.host_;
  if (/^history/.test(input_type)) return after_walk(box, input_type === "historyUndo", node);
  if (input_type === "insertText" || last_maker === "own" || !is_next(to_undo, box)) sure_steps_made++;
  // Again here, because the edit of a page script sends no `beforeinput`.
  end_if_undone();
  to_redo.length = 0;
  // A run whose nodes the page took out has nothing left to undo, so the new one takes its place.
  if (start && is_next(to_undo, box)) to_undo.pop();
  // Typing joins the typing before it, a Backspace or Delete joins the deletion before it, two new rows at one caret are one step, and other kinds of input are not known well enough. Too low a count can end a run early, and too high a one never ends it.
  const maker = /^(insertText|delete(?=Cont|Word|Soft|Hard))/.exec(input_type)?.[0];
  if (!is_next(to_undo, box)) to_undo.push({ box_: box, ...start, node_: node, sure_: 1 });
  else if (maker && (own_edit.is_on_ || (last_maker && maker !== last_maker))) next_of(to_undo)!.sure_++;
  next_of(to_undo)!.node_ = node;
  last_maker = own_edit.is_on_ && maker === "insertText" ? "own" : maker;
  while (to_undo.length > MAX_RUNS || (to_undo.length > 1 && to_undo.reduce((sum, { before_ }) => sum + (before_ || "").length, 0) > MAX_CHARS)) is_cut = !!to_undo.shift();
}

function after_walk(box: RichBox, is_undo: boolean, node: Node): void {
  const [from, to] = is_undo ? [to_undo, to_redo] : [to_redo, to_undo];
  last_maker = undefined;
  if (is_undo) sure_steps_made--;
  // Markup that showed too early ended this run before its last step.
  if (!is_next(from, box) && !is_gone(next_of(from)) && is_next(to, box)) from.push(next_of(to)!);
  if (!last_own(from, box)) {
    // An edit that nobody saw, such as one from before this script loaded. It lies below a run with some steps undone.
    if (next_of(from) === next_of(to)) from.pop();
    from.push({ box_: box, node_: node, sure_: 0 });
  }
  while (!is_next(from, box)) {
    const passed = from.pop()!;
    if (next_of(to) !== passed) to.push(passed);
  }
  const run = next_of(from)!;
  if (next_of(to) !== run) {
    to.push(run);
    if (is_undo) run.whole_ = run.sure_;
  }
  run.sure_ += is_undo ? -1 : 1;
  run.node_ = node;
  if (!is_undo && run.sure_ === run.whole_) from.pop();
}

// The step of a broken-off undo is still the next one, whatever the markup says and though its node can be gone.
export function keep_broken_step(box: RichBox): void {
  // Not always the last run: that one can be of a box that the page removed.
  const run = last_own(to_undo, box);
  if (!run) return;
  run.before_ = undefined;
  run.node_ = box.host_;
}

// Whether an edit that no undo takes out lies above the newest one of the box: typing in an editor with a history of its own, or a text that was typed back.
export const is_buried = (box: RichBox): boolean => to_undo.slice(to_undo.findLastIndex((run) => run.box_ === box) + 1).some((run) => !is_gone(run) && (run.is_typed_back_ || run.box_.own_history_));

export function newest_run(): Run | undefined {
  end_if_undone();
  return next_of(to_undo);
}

// Once edits that began above `run` are all taken back. The markup cannot tell where the page left an attribute behind, and a run that stays would let `u` take a step of the box below.
export function drop_run_above(run: Run | undefined): void {
  // Not `newest_run`, which can end `run` itself and so leave the box below on top.
  if (next_of(to_undo) !== run) to_undo.pop();
}

// Why the box must not take the next step, "" where it has none of its own left. Undefined where it may: the step is its own, or nobody knows whose it is.
export function step_refusal(box: RichBox, command: "undo" | "redo"): string | undefined {
  const is_undo = command === "undo";
  end_if_undone();
  const live = (is_undo ? to_undo : to_redo).filter((run) => !is_gone(run));
  const is_unknown = is_undo && is_cut;
  if (live.length ? is_next(live, box) : !is_unknown) return undefined;
  return is_unknown || last_own(live, box) ? "Edits in another box are in the way" : "";
}
