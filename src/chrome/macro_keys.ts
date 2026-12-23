// The text of a vim macro in a compose window: Vim's key notation, so a register that was recorded can be pasted, edited, yanked back and run, and any yanked text runs as keys.
// A character is that key. A named key is written in angle brackets (`<Esc>`, `<C-Left>`), and `<lt>` is a typed `<`. Any other text in angle brackets, such as an address, is its characters.

/** Stands for Enter with any modifier but Shift. Thunderbird sends the mail on Ctrl+Enter, so a run stops here. */
export const MODIFIED_ENTER = "<C-Enter>";

// A name with several spellings is written as the first one here.
const NAMES: readonly (readonly [spelling: string, key: string])[] = [
    ["Esc", "Escape"], ["Escape", "Escape"],
    ["CR", "Enter"], ["Enter", "Enter"], ["Return", "Enter"],
    ["BS", "Backspace"], ["Backspace", "Backspace"],
    ["Del", "Delete"], ["Delete", "Delete"],
    ["Left", "ArrowLeft"], ["Right", "ArrowRight"], ["Up", "ArrowUp"], ["Down", "ArrowDown"],
    ...["Tab", "Space", "Home", "End", "PageUp", "PageDown"].map((name) => [name, name] as const),
];
const KEY_OF_NAME = new Map(NAMES.map(([spelling, key]) => [spelling.toLowerCase(), key]));
const NAME_OF_KEY = new Map([...NAMES].reverse().map(([spelling, key]) => [key, spelling]));
// The letters that are keys of vim with Ctrl held: redo, block mode, Backspace in Replace mode and select all in an insert.
const CTRL_LETTERS = /^[rvha]$/;

const NAMED_KEY = /<((?:[a-z]-)*)([a-z]+|\[)>/iy;
// The space, the break and the tab as the engine names them.
const NAMED_CHARACTERS = new Map([[" ", "<Space>"], ["\n", "<Enter>"], ["\t", "<Tab>"]]);
// What the text of a mail body has in place of an image.
const IMAGE_PLACEHOLDER = "\ufffc";

function named_key(typed_mods: string, typed_name: string): string | undefined {
    const name = typed_name.toLowerCase();
    const mods = [...typed_mods.toUpperCase().replaceAll("-", "")].sort().join("");
    if (name === "lt" && !mods) return "<";
    const key = KEY_OF_NAME.get(name);
    if (key === "Enter" && mods && mods !== "S") return MODIFIED_ENTER;
    if (mods === "C" && name === "[") return "<Escape>";
    if (mods === "C" && CTRL_LETTERS.test(name)) return `<C-${name}>`;
    return key && /^C?S?$/.test(mods) ? `<${mods && `${mods}-`}${key}>` : undefined;
}

/** The keys of a text, each as the engine's token. */
export function keys_of(text: string): string[] {
    const keys: string[] = [];
    const typed = text.replace(/\r\n?/g, "\n");
    for (let at = 0; at < typed.length; ) {
        NAMED_KEY.lastIndex = at;
        const found = NAMED_KEY.exec(typed);
        const named = found && named_key(found[1]!, found[2]!);
        const character = String.fromCodePoint(typed.codePointAt(at)!);
        at += named ? found[0].length : character.length;
        if (named || character !== IMAGE_PLACEHOLDER) keys.push(named || (NAMED_CHARACTERS.get(character) ?? character));
    }
    return keys;
}

/** The text of one key, which `keys_of` reads back as the same key. Empty for a key the notation has no name for. */
export function text_of_key(typed: string): string {
    if (typed === "<") return "<lt>";
    const token = NAMED_CHARACTERS.get(typed) ?? typed;
    if (token === "<Space>") return " ";
    const [, mods = "", key] = /^<([ACMS]*-)?(\w+)>$/.exec(token) ?? [];
    const text = key ? `<${mods.replace("CS-", "C-S-")}${NAME_OF_KEY.get(key) ?? key}>` : token;
    const read_back = keys_of(text);
    return read_back.length === 1 && read_back[0] === token ? text : "";
}
