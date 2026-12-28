// One `u` for all that a macro did in a field, and one `<C-r>` that brings it back. The host says when a replay begins and ends and what it changes, and the session's history (`vim_history.ts`) gets the replay as one way.

import type { TextBox } from "./direct_adapter.ts";
import type { create_session } from "./session.ts";
import { add_place, history_at, set_form, shot_of } from "./vim_history.ts";
import type { History } from "./vim_history.ts";

export type ReplayUndoDeps<Field> = {
  focused_: () => Field | null;
  as_box_: (field: Field | null) => TextBox | undefined;
  is_secret_: (field: Field) => boolean;
  session_: () => Pick<ReturnType<typeof create_session>, "history_" | "history_key_" | "end_replay_" | "drop_hidden_">;
};

// `older_` is the history up to the start of the replay. A secret field keeps no text, only the steps. `steps_` is undefined until the first one, because steps can add up to 0.
type Began = { box_: TextBox; key_: object; older_: History | undefined; steps_: number | undefined };

export type ReplayUndo = {
  begin_: () => void;
  // Called ahead of each edit. The first one in a field during the replay keeps what the field was.
  before_edit_: () => void;
  // Called after each step that a history took or got. `change` is the `inputType` of the event, or the command.
  count_: (change?: string) => void;
  // What the user edits from here on is no part of the replay.
  end_: () => void;
};

export function create_replay_undo<Field extends object>(deps: ReplayUndoDeps<Field>): ReplayUndo {
  let open: Map<Field, Began> | undefined;
  return {
    begin_: () => void (open = new Map()),
    // With no field focused, a lookup in the maps finds nothing, and `as_box_` gives no box.
    before_edit_: () => {
      const field = deps.focused_()!;
      const box = open && !open.has(field) && deps.as_box_(field);
      if (!box) return;
      const history = deps.session_().history_(box);
      const older = history && { ...history, places_: history.places_.slice(0, history.at_ + 1).map((place) => ({ ...place })) };
      // A format made since the last command is no part of the replay.
      if (older) set_form(older.places_[older.at_]!, true, box.form_);
      open!.set(field, { box_: box, key_: deps.session_().history_key_(), older_: older, steps_: undefined });
    },
    count_: (change) => {
      const field = deps.focused_()!;
      const began = open?.get(field);
      if (began) began.steps_ = (began.steps_ ?? 0) + (/undo/i.test(change!) ? -1 : 1);
      else deps.session_().drop_hidden_();
    },
    end_: () => {
      const ended = open;
      open = undefined;
      ended?.forEach(({ box_, key_, older_, steps_: counted }, field) => {
        try {
          const secret = deps.is_secret_(field) || !older_;
          const after = shot_of(box_);
          const steps_ = counted ?? 0;
          // The page still has what it could redo before a replay with no step, so the live history stays. A field that turned secret in the replay must not keep its texts.
          const is_untouched = counted === undefined && (secret ? !older_ : after.text_ === older_.places_.at(-1)!.text_);
          const history = secret ? { ...history_at(box_, { text_: "", form_: undefined }), hidden_: steps_ } : older_!;
          if (!secret && (steps_ || after.text_ !== history.places_.at(-1)!.text_)) add_place(history, after, { cap_: 2 * Math.abs(steps_) + 9, exact_: Math.abs(steps_), back_: steps_ < 0, replay_: true });
          deps.session_().end_replay_(key_, is_untouched ? undefined : history);
        } catch {
          // The editor of this field is gone, and its history with it.
        }
      });
    },
  };
}
