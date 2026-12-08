// The pane keys in the vertical layout, which the `panes_vertical` kind pins with `mail.pane_config.dynamic` (see `profile.mjs`): the relative keys and `e j` and `e k` (see panes_checks.mjs). The classic layout runs in `default.panes_chrome`.
import { run_pane_moves } from "../panes_checks.mjs";

export const areas = ["panes"];

export const piece = {
  kind: "panes_vertical",
  section: "main",
  only: ["panes"],
  run: async (instance, ctx) => {
    const opened = await ctx.open_inbox(instance);
    ctx.check(ctx.app, ctx.kind, "open the Inbox with keys", opened === "/Inbox", `displayed folder ${opened}`);
    await run_pane_moves(instance, ctx, { layout: "vertical" });
  },
};
