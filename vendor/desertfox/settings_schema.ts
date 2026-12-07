// STUB: DesertBird stand-in, not a DesertFox file. Stands in for src/shared/settings_schema.ts.
// DesertBird keeps its settings table in src/background/config/settings.ts. This file hands the two functions `check_args` and `define` call to that table, so the setting-value rule of the validator checks a value in the one place that knows the kinds.

import { is_setting_name as is_known_setting_name, parse_setting_text as parse_known_setting_text } from "../../src/background/config/settings.ts";

export const is_setting_name = (name: string): boolean => is_known_setting_name(name);

export const parse_setting_text = (name: string, text: string): { value: unknown } | { error: string } =>
  is_known_setting_name(name) ? parse_known_setting_text(name, text) : { error: `${name} is not a setting` };
