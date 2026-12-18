// The register names and the one check every register user shares: the store, `:registers`, and later the `"<reg>`
// prefix, `q<reg>` and `@<reg>`. A name is one key, except the direction of the last search.
// Also the shape of a text register (`RegisterText`), which crosses messages and storage.

import type { Register } from "./vim_edit/types.ts";

export const UNNAMED_REGISTER = '"';
export const CLIPBOARD_REGISTER = "+";
export const BLACK_HOLE_REGISTER = "_";
export const SEARCH_QUERY_REGISTER = "/";
export const SEARCH_DIRECTION_REGISTER = "/:direction";

// `a-z` set a register, `A-Z` append to the lowercase one. The rest are the special registers.
export type RegisterKind = "named" | "append" | "unnamed" | "clipboard" | "black_hole" | "search_query" | "search_direction";

export function register_kind(name: string): RegisterKind | undefined {
  if (/^[a-z]$/.test(name)) return "named";
  if (/^[A-Z]$/.test(name)) return "append";
  if (name === UNNAMED_REGISTER) return "unnamed";
  if (name === CLIPBOARD_REGISTER) return "clipboard";
  if (name === BLACK_HOLE_REGISTER) return "black_hole";
  if (name === SEARCH_QUERY_REGISTER) return "search_query";
  if (name === SEARCH_DIRECTION_REGISTER) return "search_direction";
  return undefined;
}

// What the store answers to a write of text from another add-on's page to the unnamed register. The editor page reads it to know that the clipboard is the place left.
export const UNNAMED_REFUSES_ADDON_TEXT = "The unnamed register keeps no text from another add-on's page";

// The register a name reads and writes: `A` appends to `a`, so both are `a`.
export const storage_name = (name: string): string => name.toLowerCase();

// The text a register holds and its kind, kept together as vim keeps them: the vim engine's own `Register`. `linewise` is a register of whole lines, and `text` then leaves out the line break after the last line. `block` is the width of a block register, whose rows `text` joins with line breaks. Only vim mode in a text box reads it. The clipboard and every other reader see the text alone.
export type RegisterText = Register;
export const charwise = (text: string): RegisterText => ({ text, linewise: false });
// The text as a paste outside the vim engine types it, and as the clipboard holds it: whole lines end in a line break.
export const register_text = ({ text, linewise }: RegisterText): string => (linewise ? `${text}\n` : text);
// The clipboard has no kind, so text that ends in a line break reads as whole lines, as vim reads it.
export const text_with_guessed_kind = (text: string): RegisterText => (text.endsWith("\n") ? { text: text.slice(0, -1), linewise: true } : charwise(text));

// The only names a macro may record into. The special registers are reserved, and so is `@`, which only a play takes, for the last macro played.
export const is_macro_register = (name: string): boolean => /^[a-zA-Z]$/.test(name);
// The same set as a param pattern. `macro.record` takes it.
export const MACRO_REGISTER_PATTERN = "^[a-zA-Z]$";
// What `macro.play` takes: a register, or `@` for the last one played.
export const MACRO_PLAY_PATTERN = "^[a-zA-Z@]$";
export const LAST_PLAYED_REGISTER = "@";

// For a param of the register commands, which check names in the schema.
export const REGISTER_NAME_PATTERN = '^\\s*(?:[A-Za-z"+_/]|/:direction)\\s*$';

// The one key that names a register after `"` or `<C-r>`.
export const REGISTER_KEY = /^[A-Za-z"+_/]$/;
