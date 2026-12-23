// Payloads of registers: what a host keeps beside the text of a register, such as images and links, and puts back in its own way. Only a host that has such content imports this file, so the bundles of the others do not grow. The contract of the hooks is in `docs/design/keys.md`, "Vim mode".

import { apply_edit, vim_key } from "../vim_edit/index.ts";
import type { Put, Register, Taken, VimResult, VimState, VimView } from "../vim_edit/index.ts";
import { real_exec, walk_history, with_one_blank } from "./direct_adapter.ts";
import type { Exec, Landing, TextBox } from "./direct_adapter.ts";
import { as_own_edit } from "./own_edit.ts";
import type { SessionDeps } from "./session.ts";

// `notice` tells the user why the register holds text only.
export type Captured = { payload?: unknown; notice?: string };
// Runs one edit of the editor and counts it for the undo walk. An edit that answers false or throws did nothing.
export type Step = <Result>(edit: () => Result) => Result;

export type PayloadHooks = {
  // Runs before the edit of a yank or delete lands. `appends_to` is the register an uppercase name adds to. That write keeps no payload, so the hook has only the notice to give. `to` names every register the key writes (`+` for the clipboard, the unnamed one `"`, `0` to `9`, `-`, `a` to `z`). A hook that ignores it sees what it saw before.
  capture?: (box: TextBox, taken: Taken, appends_to: Register | undefined, to: readonly string[]) => Captured | undefined;
  // Puts the payload in place of the text, over the range that is now selected, and answers whether it did. Every edit goes through `step`.
  // The undo walk knows the steps by their text, and cannot see one that changes the structure alone, as Enter in an empty list item does. So make the line breaks with the box's own guarded insert, and a put over the same text in one native edit, all copies of a count included, or answer no before the first edit.
  put?: (box: TextBox, put: Put, step: Step) => boolean;
};

// What the payloads of one key came to. `result_` is the engine's result where it holds as it is, and `landing_` is the put that already landed, or the reason why the command cannot go on. `steps_` is 0 when the put made no edit, and with no `landing_` that is ok its edits were taken back. `keep_` hands the captured payload to the registers, once the edit has landed.
export type PayloadRun = { result_: VimResult | undefined; landing_: Landing | undefined; steps_: number; keep_: (result: VimResult) => void };
export type PayloadPort = <Field>(deps: SessionDeps<Field>, box: TextBox, state: VimState, token: string, view: VimView) => PayloadRun;

const TEXT_ONLY = "Only the text was kept";
const refused = (message: string): Landing => ({ ok: false, why: "refused", message });

export const payload_port =
  (hooks: PayloadHooks): PayloadPort =>
  (deps, box, state, token, view) => {
    const has_focus = (): boolean => deps.as_box_(deps.focused_()) === box;
    // A hook that throws costs the payload, never the command.
    const ask = <Result>(hook: () => Result): Result | undefined => {
      try {
        return hook();
      } catch (error) {
        console.warn("desertfox: vim payload", error);
        deps.show_toast_(TEXT_ONLY);
        return undefined;
      }
    };

    // The put needs the whole text of its register, with the characters that stand for images. The session runs the key again where the text has to be filtered, so the user hears only then that a part stays out.
    let is_filtered = false;
    const whole = vim_key(state, token, { ...view, puts_payload_: true, writable_: (text) => ((is_filtered = true), text) });
    const { took_, put_, wrote } = whole;
    let steps_ = 0;

    function capture(): Captured | undefined {
      // A read-only box refuses the delete, so nothing is read for it.
      if (!hooks.capture || !took_ || !wrote.length || (whole.edit && box.readOnly)) return undefined;
      const { selectionStart, selectionEnd } = box;
      // Only an append writes another register than the one it took.
      const appends_to = wrote.at(-1)!.register === took_.register ? undefined : state.registers[wrote[0]!.name];
      const captured = ask(() => hooks.capture!(box, took_, appends_to, wrote.map(({ name }) => name)));
      box.setSelectionRange(selectionStart!, selectionEnd!);
      return captured;
    }

    // The landing of the payload, or undefined where the box is as it was and the put can go on as text.
    function land_payload({ register, edit_ }: Put): Landing | undefined {
      if (!hooks.put || register.payload === undefined || box.readOnly) return undefined;
      const before = box.value;
      const expected = apply_edit(before, edit_);
      box.setSelectionRange(edit_.start, edit_.end);
      const step: Step = (edit) => {
        const answer = edit();
        // Counted high, as the session does: an editor can take a guard character in and out for one edit.
        if (answer !== false) steps_ += 3;
        return answer;
      };
      const did_put = as_own_edit(() => ask(() => hooks.put!(box, put_!, step)));
      const after = box.value;
      if (did_put && after === expected) return { ok: true };
      if (did_put && deps.accept_changed_ && after !== before && with_one_blank(after) === with_one_blank(expected)) return { ok: true, changed_: true };
      const exec = deps.exec ?? real_exec;
      const exec_here: Exec = (kind) => has_focus() && exec(kind);
      const steps = walk_history(box, "undo", before, exec_here, steps_ + 9, false);
      // Over the same text the old text can show while an edit of the hook still stands. So the walk goes on for the edits left, and comes back to the last step that showed the old text: what is older than the put stays.
      if (!whole.edit && box.value === before) {
        let too_far = 0;
        for (let left = steps_ / 3 - steps; left > 0 && walk_history(box, "undo", 1, exec_here); left--) too_far = box.value === before ? 0 : too_far + 1;
        walk_history(box, "redo", too_far, exec_here);
      }
      if (box.value === before && has_focus()) {
        // The hook knows why it answered no. A put that the box changed on the way is news to the host too.
        if (did_put) deps.show_toast_(TEXT_ONLY);
        return undefined;
      }
      if (box.value === before) return refused("The focus left the field");
      // An editor that merged the put into the typing before it never shows the old text again, and that typing must not go.
      walk_history(box, "redo", after, exec_here, steps, false);
      return refused("The field changed the edit");
    }

    const captured = capture();
    const landing_ = (whole.edit || put_) && !has_focus() ? refused("The focus left the field") : put_ && land_payload(put_);
    return {
      // The engine reports no edit over the same text, but the payload can have changed more than that.
      result_: landing_ ? { ...whole, edit: whole.edit ?? put_?.edit_ } : is_filtered ? undefined : whole,
      landing_,
      steps_,
      keep_: ({ took_ }) => {
        if (took_ && captured?.payload !== undefined) took_.register.payload = captured.payload;
        if (captured?.notice) deps.show_toast_(captured.notice);
      },
    };
  };
