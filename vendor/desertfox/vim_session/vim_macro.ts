// Macros of vim mode: what a recording keeps of a session's keys, and their replay.
//
// The step is `vim.keys { mode, keys }`.
// `mode` is the mode the keys were pressed in, `vim` for normal, visual and Replace mode, and `insert` for the insert of a session.
// `keys` holds the keys as the engine read them, one space between two tokens: `3 d w`, `" a p`, `f <Space>`, `v e d`. A count, a register name and a visual mode are keys like any other, so the step needs no field for them. A key token holds no space (Space is `<Space>`).
// In an insert a token that is no `<name>` is text, of one character or more, and can hold a tab or a line break: `h i <Backspace> <Space>`. Enter is `<Enter>` when the user pressed it and a line break when the editor or a paste put it there. `vim_insert_record.ts` says what is kept of an insert.
// A command is reported when it completes, so a step never ends inside one. The recorder puts a command onto the step before it (`joined_vim_keys`), so a long edit is one step.
//
// The session calls `key_read_` and `mouse_took_`, and the host asks `on_token_` before the session's own.

import type { BoundInvocation } from "../invocation.ts";
import type { Outcome } from "../messages/content.ts";
import { storage_name } from "../register_names.ts";
import type { create_session, SessionDeps } from "./session.ts";

const VIM_KEYS_COMMAND = "vim.keys";

// Stands where a command was left out because its character came from a secret field. A replay stops there, since the keys after it would act on other text.
const SECRET_GAP = "<Secret>";

// A recording holds a limited number of steps, and this limits each step.
export const MAX_VIM_KEYS_CHARS = 2000;

// Both steps as one, or undefined when they are not keys of the same mode or do not fit in one step.
export function joined_vim_keys(before: BoundInvocation | undefined, after: BoundInvocation): BoundInvocation | undefined {
  if (before?.id !== VIM_KEYS_COMMAND || after.id !== VIM_KEYS_COMMAND || before.args?.mode !== after.args?.mode) return undefined;
  const keys = `${String(before.args?.keys)} ${String(after.args?.keys)}`;
  return keys.length > MAX_VIM_KEYS_CHARS ? undefined : { ...before, args: { ...before.args, keys } };
}

export type VimMacroDeps = {
  session_: () => Pick<ReturnType<typeof create_session>, "peek_" | "feed_key_" | "on_token" | "open_insert_">;
  // Runs one key in the open insert (`vim_insert_replay.ts`). False when it had no effect.
  press_insert_key_: (key: string) => boolean;
  // The focused field while vim mode is on there.
  vim_field_: () => unknown;
  record_: (keys: string) => void;
  // Gives keys that a visual mode took back to the keymap, ahead of the keys that wait.
  hand_back_: (keys: readonly string[]) => void;
};

export function create_vim_macro(deps: VimMacroDeps) {
  // Visual mode works on a mouse selection. A macro cannot make that selection again, so its commands are not recorded: on replay they would act on other text.
  let by_mouse = false;
  // The keys are the replay's own or this module's, not the user's.
  let muted = false;
  // The last key found nothing to act on. Live typing shows nothing for it, as Vim only beeps, and a replay stops.
  let refused: boolean | undefined;
  // The Replace run at hand has its `SECRET_GAP`.
  let run_has_gap = false;
  // How many of the next keys were handed back. The keymap reads the first keys of a session anyway, so a count left by dropped keys does no harm there.
  let handed_back = 0;

  // The key layer gives the target of `f` and `r` as the character itself, so a space there is spelled as its token.
  const report = (...keys: string[]): void => {
    if (!muted) deps.record_(keys.join(" ").replace("  ", " <Space>"));
  };

  return {
    key_read_: ((key, { mode, parse }, result, secret) => {
      refused = result.refused;
      if (mode === "normal") by_mouse = false;
      if (mode !== "replace") run_has_gap = false;
      if (result.status) return;
      // `f`, `t`, `r` and Replace mode take a typed character. In a secret field such a command is left out whole.
      const left_out = secret && (/replace/.test(mode + result.state.mode) || /^[ftr]$/i.test(parse.wait!));
      if (!by_mouse && !left_out) report(...parse.typed, key);
      // A Replace run has one gap, at its first left-out key, so the gaps do not count what was typed. That key can be the Escape, since the field can turn secret inside the run.
      // Elsewhere only a character leaves a gap, not an Escape that drops the command.
      else if (!by_mouse && (mode === "replace" ? !run_has_gap : /^(.|<Space>|<Enter>)$/u.test(key))) {
        report(SECRET_GAP);
        run_has_gap = result.state.mode === "replace";
      }
      // The mode it ended in is kept, or the steps after it would run in another one.
      else if (result.insert) report("i");
      else if (!by_mouse && /^v/.test(mode) && result.state.mode === "normal") report("<Escape>");
    }) satisfies SessionDeps["key_read_"],
    mouse_took_: ((mode) => {
      // The keys that started this visual mode are recorded, so the macro has to leave it too.
      if (mode !== "normal" && !by_mouse) report("<Escape>");
      by_mouse = true;
    }) satisfies SessionDeps["mouse_took_"],
    // `q` and `@` in a visual mode, where the session reads every key, go to the keymap with the count typed before them, as the tokens `<q>` and `<@>`, which run the macro commands whatever the user bound to the two letters (`visual_macro_keys.ts`).
    on_token_: (key: string): "handled" | "pass" => {
      if (handed_back) return (handed_back--, "pass");
      const session = deps.session_();
      const { mode, parse } = session.peek_();
      const keys = [...parse.typed, key];
      if (!/^visual(_line|_block)?\d*[q@]$/.test(mode + keys.join(""))) return session.on_token(key);
      // With a count typed, Escape drops the count and keeps the visual mode.
      muted = true;
      if (keys[1]) session.on_token("<Escape>");
      muted = false;
      handed_back = keys.length;
      deps.hand_back_([...parse.typed, `<${key}>`]);
      return "handled";
    },
    // Runs recorded keys as if typed, in the field that is in vim mode now, or in the open insert of its session. Fails with no message at the first key of vim mode that found nothing to act on, and with one when the field or the mode is gone before the last key.
    async replay_(keys: string, in_insert = false): Promise<Outcome> {
      const field = deps.vim_field_();
      const session = deps.session_();
      let outcome: Outcome = { ok: true };
      muted = true;
      try {
        for (const key of keys.split(" ")) {
          if (in_insert && session.open_insert_()) {
            // Awaited, because a framework reads the page's edit in a microtask, which has to come before the next key.
            outcome = await (deps.press_insert_key_(key) ? outcome : { ok: false, message: `Macro stopped at ${key}` });
          } else if (in_insert || !field || deps.vim_field_() !== field) outcome = { ok: false, message: "Macro needs Vim editing in a field" };
          else if (key === SECRET_GAP) {
            if (/^(visual|replace)/.test(session.peek_().mode)) await session.feed_key_("<Escape>", undefined, false);
            outcome = { ok: false, message: "Macro stopped: a character from a secret field was not recorded" };
          } else {
            // The store holds the registers, so the one this key reads is fetched first: the name after `"`, or the register of a put or of a repeated put.
            const { parse, last_change } = session.peek_();
            const change = key === "." ? last_change : undefined;
            const puts = !parse.wait && /^p$/i.test(`${change?.keys ?? key}`);
            const name = parse.wait === "register" ? key : puts ? ((change ?? parse).register ?? '"') : undefined;
            refused = false;
            // Never rejects: the session turns a page error into the end of the mode, and a register that cannot be read is empty.
            outcome = await session.feed_key_(key, name && storage_name(name), puts);
            if (refused) outcome = { ok: false, message: "" };
          }
          if (!outcome.ok || outcome.cancelled) break;
        }
      } finally {
        // An insert key throws where the page took the caret or the editor away.
        muted = false;
      }
      return outcome;
    },
  };
}
