import assert from "node:assert/strict";
import { test } from "node:test";
import { MODIFIED_ENTER, keys_of, text_of_key } from "../src/chrome/macro_keys.ts";

const round_trip = (token: string) => keys_of(text_of_key(token));

test("every key a recording can hold comes back as the same key", () => {
    const named = ["Escape", "Enter", "Backspace", "Delete", "Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];
    const tokens = named.flatMap((name) => (name === "Enter" ? ["<Enter>", "<S-Enter>"] : [`<${name}>`, `<S-${name}>`, `<C-${name}>`, `<CS-${name}>`]));
    for (const token of [...tokens, "<C-r>", "<C-v>", "<C-h>", "<C-a>", "<Space>", "<", ">", "a", "Z", '"', "\u00e9", "\u{1f600}", "\u00a0"]) assert.deepEqual(round_trip(token), [token], token);
});

test("a macro reads as Vim writes it", () => {
    assert.equal(["d", "w", "i", "<", "b", ">", "<Space>", "<Escape>", "<Enter>", "<S-Enter>", "<Backspace>", "<Delete>", "<CS-ArrowLeft>", "<C-r>", "\n", "\t"].map(text_of_key).join(""), "dwi<lt>b> <Esc><CR><S-CR><BS><Del><C-S-Left><C-r><CR><Tab>");
});

test("a key with no name in the notation is written as nothing, not as text that would run as other keys", () => {
    for (const token of ["<Insert>", "<ContextMenu>", "<A-x>", "<C-x>", "<F5>", "<CS-Enter>"]) assert.equal(text_of_key(token), "", token);
});

test("names ignore case and have their usual spellings", () => {
    assert.deepEqual(keys_of("<esc><ESCAPE><cr><Enter><RETURN><bs><c-R><s-c-left><C-[><LT><space>"), ["<Escape>", "<Escape>", "<Enter>", "<Enter>", "<Enter>", "<Backspace>", "<C-r>", "<CS-ArrowLeft>", "<Escape>", "<", "<Space>"]);
});

test("a blank, a line break and a tab are keys, and the line breaks of every program are one key", () => {
    assert.deepEqual(keys_of("a b\tc\nd\r\ne\rf"), ["a", "<Space>", "b", "<Tab>", "c", "<Enter>", "d", "<Enter>", "e", "<Enter>", "f"]);
});

test("text in angle brackets that names no key is its characters", () => {
    for (const text of ["<bob@example.org>", "<A-x>", "<", "<>", "<<", "<C-", "<C-C-Left>", "<constructor>", "<C-lt>", "<C-x>", "<A-Left>"]) assert.deepEqual(keys_of(text), [...text], text);
    assert.deepEqual(keys_of("<<Esc>"), ["<", "<Escape>"]);
});

test("Enter with any modifier but Shift is one key of its own, whatever its spelling", () => {
    for (const text of ["<C-CR>", "<C-Enter>", "<c-return>", "<A-CR>", "<M-CR>", "<D-Enter>", "<C-S-CR>", "<S-C-Return>", "<S-A-CR>", "<C-C-CR>"]) assert.deepEqual(keys_of(text), [MODIFIED_ENTER], text);
    assert.deepEqual(keys_of("<S-CR>"), ["<S-Enter>"]);
});

test("an emoji stays whole, and the place of an image is left out", () => {
    assert.deepEqual(keys_of("a\u{1f600}\ufffcb"), ["a", "\u{1f600}", "b"]);
});
