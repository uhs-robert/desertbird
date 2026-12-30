import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import * as stand_in from "../src/chrome/empty_edit_order.ts";
import type { RichBox } from "../vendor/desertfox/vim_rich/box.ts";
import * as vendored from "../vendor/desertfox/vim_rich/edit_order.ts";

// The build gives the vim module a stand-in for the vendored edit order. These tests fail when a new pin changes what that rests on.

const root = join(import.meta.dirname, "..");

// Each export the stand-in leaves out serves a host that notes edits, or `retype.ts`, which is not copied.
const LEFT_OUT = ["after_edit", "before_edit", "drop_run_above", "is_buried", "newest_run", "sure_steps_made"];

test("every export of the vendored edit order is in the stand-in or known to be left out", () => {
  assert.deepEqual(Object.keys(vendored).sort(), [...Object.keys(stand_in), ...LEFT_OUT].sort());
});

test("with no edit noted, the vendored edit order answers as the stand-in does", () => {
  const box = {} as RichBox;
  for (const command of ["undo", "redo"] as const) assert.equal(vendored.step_refusal(box, command), stand_in.step_refusal(box, command));
  vendored.keep_broken_step(box);
  stand_in.keep_broken_step(box);
  assert.deepEqual(box, {});
  assert.deepEqual(vendored.own_edit, stand_in.own_edit);
});

test("only the vendored rich box imports the edit order, so nothing can note an edit", () => {
  const sources = execFileSync("git", ["ls-files", "src", "vendor/desertfox"], { encoding: "utf8", cwd: root }).split("\n").filter((file) => file.endsWith(".ts"));
  const importers = sources.filter((file) => /^import (?!type\b)[^;]*\/edit_order\.ts"/m.test(readFileSync(join(root, file), "utf8")));
  assert.deepEqual(importers, ["vendor/desertfox/vim_rich/box.ts"]);
  const box_source = readFileSync(join(root, "vendor/desertfox/vim_rich/box.ts"), "utf8");
  assert.doesNotMatch(box_source, /\b(before_edit|after_edit)\b/);
});
