// One `u` for all that a macro did in a field, and one `<C-r>` that brings it back. The host says when a replay begins and ends and what it changes. The session asks for the undo groups of a field as it reads one (`kept_groups_`).
//
// The group walks the page's own history by the number of steps the replay took. An editor that merges edits, or a page that writes the value and so clears its history, does not fit that number, so the text decides: the walk looks for it on both sides, and a field that has no way back gets the text put in again.

import { walk_history } from "./direct_adapter.ts";
import type { TextBox } from "./direct_adapter.ts";
import type { create_session, Group, KeptGroups, WalkGroup } from "./session.ts";

type Direction = "undo" | "redo";
const flipped = (way: Direction): Direction => (way === "undo" ? "redo" : "undo");

export type ReplayUndoDeps<Field> = {
  focused_: () => Field | null;
  as_box_: (field: Field | null) => TextBox | undefined;
  is_secret_: (field: Field) => boolean;
  session_: () => Pick<ReturnType<typeof create_session>, "groups_at_" | "end_replay_">;
};

// `older_` holds the groups from before the replay. A secret field keeps no text, only the steps.
type Began = { box_: TextBox; before_: string | undefined; older_: Group[]; steps_: number };

export type ReplayUndo = {
  begin_: () => void;
  // Called ahead of each edit. The first one in a field during the replay keeps what the field was.
  before_edit_: () => void;
  // Called after each step that a history took or got. `change` is the `inputType` of the event, or the command.
  count_: (change?: string) => void;
  // What the user edits from here on is no part of the replay.
  end_: () => void;
  // The groups for the focused field, handed out once: they are the session's from then on.
  take_: (text: string | undefined) => KeptGroups | undefined;
};

export function create_replay_undo<Field extends object>(deps: ReplayUndoDeps<Field>): ReplayUndo {
  let open: Map<Field, Began> | undefined;
  // What the replay left for each field, good while the field shows the text `after_`. By field and not by box, because an email or number input gets a new box, with no history, each time it takes the focus. In a secret field it is good until the next edit.
  const kept = new WeakMap<Field, KeptGroups & { after_?: string | undefined }>();

  // `steps` leads from `after` to `before`, below 0 where the way is a redo, as after a macro that only pressed `u`.
  function group_of(field: Field, before: string | undefined, after: string | undefined, steps: number): WalkGroup {
    const group: WalkGroup = {
      walk_: (target, kind, exec, land, from) => {
        const [goal, start] = kind === "undo" ? [before, after] : [after, before];
        const is_off = () => target.value !== goal;
        const walk_to = (text: string, direction: Direction, cap: number): number => walk_history(target, direction, text, exec, cap, false);
        let way = steps < 0 ? flipped(kind) : kind;
        const count = Math.abs(steps);
        let took = walk_history(target, way, count, exec);
        if (goal === undefined) {
          // The session drops the groups of a secret field at its next key, so the way back waits here.
          kept.set(field, kind === "undo" ? { undo_: [], redo_: [group] } : { undo_: [group], redo_: [] });
          return took ? group : undefined;
        }
        // Where the editor merged steps, that many lead past the text.
        if (is_off()) took -= walk_to(goal, flipped(way), took);
        // The other way only for a replay that went back past its start: an editor with nothing to redo can take the redo key for something else.
        for (const next of steps > 0 ? [kind] : [kind, flipped(kind)]) {
          if (is_off()) {
            took = walk_to(goal, (way = next), 2 * count + 9);
            if (is_off()) walk_to(start!, flipped(way), took);
          }
        }
        if (is_off()) {
          if (target.value !== start) return start!;
          // Text put into a rich box would lose the formats around it.
          if ((target as TextBox & { rich_?: boolean }).rich_) {
            from.length = 0;
            return walk_history(target, kind, 1, exec) || undefined;
          }
          let at = 0;
          while (goal[at] && goal[at] === start[at]) at++;
          // Not between the halves of an emoji, where the first is 0xd800 to 0xdbff.
          if (goal.charCodeAt(at - 1) >> 10 === 54) at--;
          if (!land(target, { start: at, end: start.length, insert: goal.slice(at) }).ok) return target.value === start ? undefined : start;
          target.setSelectionRange(at, at);
          // The groups below no longer fit the history, and the next step of it would only take this edit back.
          from.splice(0, from.length - 1, { walk_: () => undefined });
          way = kind;
          took = -1;
        }
        steps = way === kind ? took : -took;
        return group;
      },
    };
    return group;
  }

  return {
    begin_: () => void (open = new Map()),
    // With no field focused, a lookup in the maps finds nothing, and `as_box_` gives no box.
    before_edit_: () => {
      const field = deps.focused_()!;
      const box = open && !open.has(field) && deps.as_box_(field);
      if (!box) return;
      const before_ = deps.is_secret_(field) ? undefined : box.value;
      open!.set(field, { box_: box, before_, older_: deps.session_().groups_at_(box, before_).slice(-19), steps_: 0 });
    },
    count_: (change) => {
      const field = deps.focused_()!;
      const began = open?.get(field);
      if (began) began.steps_ += /undo/i.test(change!) ? -1 : 1;
      else if (kept.get(field)?.after_ === undefined) kept.delete(field);
    },
    end_: () => {
      const ended = open;
      open = undefined;
      ended?.forEach(({ box_, before_, older_, steps_ }, field) => {
        try {
          const secret = deps.is_secret_(field);
          const before = secret ? undefined : before_;
          const after_ = secret ? undefined : box_.value;
          kept.set(field, { after_, undo_: steps_ || after_ !== before ? older_.concat(group_of(field, before, after_, steps_)) : older_, redo_: [] });
          deps.session_().end_replay_();
        } catch {
          // The editor of this field is gone, and its history with it.
        }
      });
    },
    take_: (text) => {
      const field = deps.focused_()!;
      const found = kept.get(field);
      if ((found?.after_ ?? text) !== text) return undefined;
      kept.delete(field);
      return found;
    },
  };
}
