// The register file: the unnamed register `"`, the yank register `0`, the delete registers `1` to `9` and `-`, the named registers `a` to `z`, and the black hole `_`.

import { storage_name } from "../register_names.ts";
import type { Register, RegisterWrite, Registers, VimView } from "./types.ts";

export const is_register_name = (name: string): boolean => /^[a-zA-Z0-9"_+*-]$/.test(name);

// The register a put reads. `writable` is the field's filter of the text (see `VimView.writable_`). The register file itself keeps the whole text.
export function read_register(registers: Registers, name: string | undefined, writable: VimView["writable_"]): Register | undefined {
  if (name === "_") return undefined;
  const found = registers[name === undefined ? '"' : storage_name(name)];
  return found && writable ? { ...found, text: writable(found.text, found.block !== undefined) } : found;
}

// Appending to a register with an uppercase name. It has no payload, since two payloads do not join. The result is linewise when either side is, and the parts then meet at a line break. Rows join a block register as new rows, and it keeps its width, unless whole lines join it.
export function appended(old: Register | undefined, added: Register): Register {
  if (!old) return added;
  const linewise = old.linewise || added.linewise;
  const block = linewise ? undefined : old.block;
  return { text: old.text + (linewise || block !== undefined ? "\n" : "") + added.text, linewise, ...(block !== undefined && { block }) };
}

// A yank fills `0`. A delete that spans lines shifts `1` to `9`, a smaller one fills `-`. A named register takes the text instead of those. The unnamed register always points at the last write, except for `_`.
export function write_register(registers: Registers, name: string | undefined, value: Register, kind: "yank" | "delete"): { registers: Registers; wrote: RegisterWrite[] } {
  if (name === "_") return { registers, wrote: [] };
  const next: Record<string, Register | undefined> = { ...registers };
  const wrote: RegisterWrite[] = [];
  const store = (at: string, register: Register) => {
    next[at] = register;
    wrote.push({ name: at, register });
  };
  let stored = value;
  if (name !== undefined && name !== '"') {
    stored = /[A-Z]/.test(name) ? appended(registers[name.toLowerCase()], value) : value;
    store(storage_name(name), stored);
  } else if (kind === "yank") {
    store("0", value);
  } else if (value.linewise || value.text.includes("\n")) {
    for (let at = 9; at > 1; at--) next[String(at)] = next[String(at - 1)];
    store("1", value);
  } else {
    store("-", value);
  }
  store('"', stored);
  return { registers: next, wrote };
}
