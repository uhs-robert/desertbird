// The register names and the one check every register user shares: the store, `:registers`, and later the `"<reg>`
// prefix, `q<reg>` and `@<reg>`. A name is one key, except the direction of the last search.
// Also the shape of a text register (`RegisterText`), which crosses messages and storage.

import type { Register } from "./vim_edit/types.ts";

export const UNNAMED_REGISTER = '"';
export const CLIPBOARD_REGISTER = "+";
// Firefox has no selection clipboard, so `*` is the clipboard register on every platform.
export const CLIPBOARD_ALIAS = "*";
export const BLACK_HOLE_REGISTER = "_";
export const SEARCH_QUERY_REGISTER = "/";
export const SEARCH_DIRECTION_REGISTER = "/:direction";

// `a-z` set a register, `A-Z` append to the lowercase one. The rest are the special registers.
export type RegisterKind = "named" | "append" | "unnamed" | "clipboard" | "black_hole" | "search_query" | "search_direction";

export function register_kind(name: string): RegisterKind | undefined {
  if (/^[a-z]$/.test(name)) return "named";
  if (/^[A-Z]$/.test(name)) return "append";
  if (name === UNNAMED_REGISTER) return "unnamed";
  if (name === CLIPBOARD_REGISTER || name === CLIPBOARD_ALIAS) return "clipboard";
  if (name === BLACK_HOLE_REGISTER) return "black_hole";
  if (name === SEARCH_QUERY_REGISTER) return "search_query";
  if (name === SEARCH_DIRECTION_REGISTER) return "search_direction";
  return undefined;
}

// What the store answers to a write of text from another add-on's page to the unnamed register. The editor page reads it to know that the clipboard is the place left.
export const UNNAMED_REFUSES_ADDON_TEXT = "The unnamed register keeps no text from another add-on's page";

// The register a name reads and writes: `A` appends to `a`, so both are `a`, and `*` is `+`. The one place that maps the alias.
export const storage_name = (name: string): string => (name === CLIPBOARD_ALIAS ? CLIPBOARD_REGISTER : name.toLowerCase());

// The text a register holds and its kind, kept together as vim keeps them: the vim engine's own `Register`. `linewise` is a register of whole lines, and `text` then leaves out the line break after the last line. `block` is the width of a block register, whose rows `text` joins with line breaks. Only vim mode in a text box reads it. The clipboard and every other reader see the text alone.
export type RegisterText = Register;
export const charwise = (text: string): RegisterText => ({ text, linewise: false });
// The text as a paste outside the vim engine types it, and as the clipboard holds it: whole lines end in a line break.
export const register_text = ({ text, linewise }: RegisterText): string => (linewise ? `${text}\n` : text);
// The clipboard has no kind, so text that ends in a line break reads as whole lines, as vim reads it.
export const text_with_guessed_kind = (text: string): RegisterText => (text.endsWith("\n") ? { text: text.slice(0, -1), linewise: true } : charwise(text));

// What the clipboard register holds: the register last written to it while the clipboard still holds that text, with the kind (and block width) the text itself cannot tell. Otherwise another program wrote it, and a trailing line break means whole lines. Each app keeps `last_written` in its own storage.
// Line breaks of another program (CRLF, a lone CR) are `\n` here, on both sides of the compare, because a text box stores them so.
export const clipboard_register = (clipboard: string, last_written: RegisterText | undefined): RegisterText => {
  const text = clipboard.replace(/\r\n?/g, "\n");
  return last_written && register_text(last_written).replace(/\r\n?/g, "\n") === text ? last_written : text_with_guessed_kind(text);
};

// The only names a macro may record into. The special registers are reserved, and so is `@`, which only a play takes, for the last macro played.
export const is_macro_register = (name: string): boolean => /^[a-zA-Z]$/.test(name);
// The same set as a param pattern. `macro.record` takes it.
export const MACRO_REGISTER_PATTERN = "^[a-zA-Z]$";
// What `macro.play` takes: a register, or `@` for the last one played.
export const MACRO_PLAY_PATTERN = "^[a-zA-Z@]$";
export const LAST_PLAYED_REGISTER = "@";

// For a param of the register commands, which check names in the schema.
export const REGISTER_NAME_PATTERN = '^\\s*(?:[A-Za-z"*+_/]|/:direction)\\s*$';

// The one key that names a register after `"` or `<C-r>`.
export const REGISTER_KEY = /^[A-Za-z"*+_/]$/;
