// The pane keys in the classic and the vertical layout, which the kinds pin with `mail.pane_config.dynamic` (see `profile.mjs`): the relative keys and `e j` and `e k` (see panes_checks.mjs).
import { run_pane_moves } from "../panes_checks.mjs";

export const areas = ["panes"];

const layout_piece = (layout) => ({
  kind: `panes_${layout}`,
  section: "main",
  only: ["panes"],
  run: async (instance, ctx) => {
    const opened = await ctx.open_inbox(instance);
    ctx.check(ctx.app, ctx.kind, "open the Inbox with keys", opened === "/Inbox", `displayed folder ${opened}`);
    await run_pane_moves(instance, ctx, { layout });
  },
});

export const pieces = [layout_piece("classic"), layout_piece("vertical")];
