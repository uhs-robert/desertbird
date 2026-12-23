// The shape checks of the one validator: every rule except the text of a setting value. The command line
// page imports this directly because the setting rules (`settings_schema.ts`) are too big for its bundle.
// Everything else calls `check_args`, which adds the setting value check.

import { parse_sequence } from "../keys/notation.ts";
import type { CheckedArgs, CommandDef, DynamicValues, ParamDef, ParamValue } from "../command.ts";
import {
  default_of as applicable_default_of,
  possible_defaults,
  find_param,
  is_context_source,
  has_default_list,
  is_dynamic_values,
  join_alternatives,
  pattern_arm_error,
  static_values,
  value_rule_error,
} from "./params.ts";

// Lists for enum params whose values come from a runtime source. The caller
// (background page, native host, test) reads them from Firefox or the config.
// A missing list skips the membership check, so tools without Firefox can
// still check types.
export type EnumSources = Partial<Record<DynamicValues["from"], readonly string[]>>;

export type CheckResult =
  | { ok: true; args: CheckedArgs }
  | {
      ok: false;
      error: string;
      // Set when the only problem is a required param left out, so the command line can ask for it.
      missing_param?: string;
    };

export function check_args_shape(
  command: Pick<CommandDef, "id" | "params">,
  raw_args: Record<string, unknown> | undefined,
  sources: EnumSources = {},
): CheckResult {
  const raw = raw_args ?? {};
  const params = command.params ?? [];

  for (const key of Object.keys(raw)) {
    if (!find_param(command, key)) return fail(`${command.id}: unknown arg "${key}"`);
  }

  // A default list reads a sibling as the binding or line gave it, coerced (a bool or number arrives as text from the command line), else as that sibling's own default.
  const known: Record<string, unknown> = {};
  for (const param of params) {
    const given = raw[param.name];
    if (given === undefined) continue;
    const coerced = coerce(param, given, sources);
    known[param.name] = coerced.ok ? coerced.value : given;
  }
  const default_of = (param: ParamDef) => applicable_default_of(command, param, known);

  const args: CheckedArgs = {};
  for (const param of params) {
    const given = raw[param.name];
    if (given === undefined) continue;
    // An empty or whitespace-only text, such as the `offset=` a prompt leaves, counts as left out for a param with no default that applies. A key is exempt: a space is a key. So is a `blank` param.
    if (typeof given === "string" && given.trim() === "" && ((param.type !== "key" && !param.blank) || given === "") && default_of(param) === undefined && !param.when) {
      return { ok: false, error: `missing <${param.name}>`, missing_param: param.name };
    }
    const coerced = coerce(param, given, sources);
    if (!coerced.ok) return fail(coerced.error);
    args[param.name] = coerced.value;
  }

  // Params with `when` come last in this pass: their condition reads a sibling's final value, defaults included.
  for (const param of params) {
    const fallback = default_of(param);
    if (!param.when && args[param.name] === undefined && fallback !== undefined) args[param.name] = fallback;
  }
  for (const param of params) {
    if (!param.when) continue;
    const explicit = args[param.name] !== undefined;
    const error = when_error(param, args);
    if (error && explicit) return fail(error);
    if (error) continue;
    const value = explicit ? args[param.name] : default_of(param);
    // A default list that gives nothing under a holding `when` leaves the param required.
    if (value === undefined && has_default_list(param)) return { ok: false, error: `missing <${param.name}>`, missing_param: param.name };
    if (value !== undefined) args[param.name] = value;
  }
  for (const param of params) {
    const value = args[param.name];
    const error = param.pattern_arms && typeof value === "string" && !(param.optional && value === "") ? pattern_arm_error(param, value, args) : null;
    if (error) return fail(error);
  }
  for (const param of params) {
    const value = args[param.name];
    if (!param.value_when || typeof value !== "string") continue;
    const error = value_rule_error(param, value, args);
    if (error) return fail(error);
  }
  for (const param of params) {
    if (args[param.name] === undefined && !param.when && param.type !== "bool") {
      return { ok: false, error: `missing <${param.name}>`, missing_param: param.name };
    }
  }
  return { ok: true, args };
}

function fail(error: string): CheckResult {
  return { ok: false, error };
}

type Coerced = { ok: true; value: unknown } | { ok: false; error: string };

function coerce(param: ParamDef, given: unknown, sources: EnumSources): Coerced {
  const bad = (expected: string): Coerced => ({
    ok: false,
    error: `${param.name} expects ${expected}, got ${JSON.stringify(given)}`,
  });

  if (param.type === "string" && is_context_source(given)) return { ok: true, value: given };
  // An optional param left empty, or with only spaces, reads as "" whatever its other rules say of its text.
  if (param.optional && typeof given === "string" && given.trim() === "") return { ok: true, value: "" };

  switch (param.type) {
    case "key":
    case "string": {
      if (typeof given !== "string" || (param.type === "key" && [...given].length !== 1)) return bad(param.type === "key" ? "one key" : "text");
      const allowed = param.strict ? static_values(param) : undefined;
      if (allowed && !allowed.includes(given)) return bad(`one of ${allowed.join(", ")}`);
      if (param.pattern !== undefined && !param.pattern_arms && !new RegExp(param.pattern).test(given)) return param.pattern_message !== undefined ? { ok: false, error: param.pattern_message } : bad(`text matching ${param.pattern}`);
      if (param.format === "url" && !URL.canParse(given)) return bad("an address");
      const key_error = param.format === "keys" ? parse_sequence(given).error : undefined;
      if (key_error !== undefined) return bad(`keys in config notation (${key_error})`);
      return { ok: true, value: given };
    }
    case "int": {
      const number = typeof given === "string" && /^-?\d+$/.test(given) ? Number(given) : given;
      if (!Number.isInteger(number)) return bad("a whole number");
      if (param.min !== undefined && (number as number) < param.min) return bad(`a whole number, ${param.min} or more`);
      if (param.max !== undefined && (number as number) > param.max) return bad(`a whole number, ${param.max} or less`);
      return { ok: true, value: number };
    }
    case "float": {
      const number = typeof given === "string" && given.trim() !== "" ? Number(given) : given;
      return typeof number === "number" && Number.isFinite(number) ? { ok: true, value: number } : bad("a number");
    }
    case "bool": {
      if (typeof given === "boolean") return { ok: true, value: given };
      if (given === "true") return { ok: true, value: true };
      if (given === "false") return { ok: true, value: false };
      return bad("true or false");
    }
    case "enum": {
      if (typeof given !== "string") return bad("text");
      // The compile stores defaults in each key, so the router sees a default such as search's "" (no engine named) again.
      if (possible_defaults(param).includes(given)) return { ok: true, value: given };
      const allowed = enum_values(param, sources);
      if (allowed && !allowed.includes(given)) return bad(`one of ${allowed.join(", ")}`);
      return { ok: true, value: given };
    }
  }
}

function enum_values(param: ParamDef, sources: EnumSources): readonly string[] | undefined {
  return is_dynamic_values(param.values) ? sources[param.values.from] : static_values(param);
}

function when_error(param: ParamDef, args: CheckedArgs): string | null {
  const [sibling_name, allowed] = Object.entries(param.when ?? {})[0] as [string, readonly ParamValue[]];
  const sibling_value = args[sibling_name];
  if (is_context_source(sibling_value)) return null;
  if (sibling_value !== undefined && allowed.includes(sibling_value as ParamValue)) return null;
  return `${param.name} needs ${sibling_name} ${join_alternatives(allowed)}`;
}
