// The Quick Start page text. `{name}` in a sentence is a key from `BINDINGS`, read from the keymaps the user runs, so a rebind or an unbind changes the page. `[text]` is a literal command or setting name.

import type { Block, Inline } from "../../vendor/desertfox/blocks.ts";
import { NOT_BOUND, bound_key } from "./bound_keys.ts";
import type { BindingName, ScopedKeymaps } from "./bound_keys.ts";

const TEMPLATE_PART = /(\{[a-z_]+\}|\[[^\]]+\])/;

/** Text, with `{name}` where a key goes and `[text]` where a literal goes. A name with no key reads as "(not bound)". */
export function sentence(keymaps: ScopedKeymaps, template: string): Inline[] {
    return template
        .split(TEMPLATE_PART)
        .filter((part) => part !== "")
        .map((part): Inline => {
            if (part.startsWith("[")) return { kind: "code", text: part.slice(1, -1) };
            if (!part.startsWith("{")) return { kind: "text", text: part };
            const key = bound_key(keymaps, part.slice(1, -1) as BindingName);
            return key === undefined ? { kind: "text", text: NOT_BOUND } : { kind: "keys", text: key };
        });
}

type Entry = { heading: string } | { paragraph: string };

const GUIDE: Entry[] = [
    { paragraph: "The keys on this page are the keys you have now, so a key you changed shows as you set it. A key with no binding reads (not bound)." },
    { heading: "Move in the thread list" },
    { paragraph: "Press {down} to select the next message and {up} to select the one before. {top} jumps to the first message and {bottom} to the last." },
    { paragraph: "Press {archive} to archive the selected message. {undo} undoes the last delete, archive, move or mark." },
    { heading: "Open and read a message" },
    { paragraph: "Press {open} to open the selected message in a tab. In a message, {read_down} scrolls down a line and {read_up} scrolls up a line. {read_half_page} scrolls down half a page." },
    { paragraph: "Press {reply} to reply to the sender (or to the Reply-To address when the message sets one) and {new_message} to write a new message." },
    { heading: "Click with hints" },
    { paragraph: "Press {hint} to label what is on screen. Type the letters of a label to act on it. Press Escape to cancel." },
    { heading: "The command line" },
    { paragraph: "Press {cmdline} to open the command line, a box where you type a command and press Enter. Press {open_folder} to start it with the open command, then type a folder name." },
    { paragraph: "The Commands page lists every command and its keys." },
    { heading: "Write a message" },
    { paragraph: "A compose window starts in typing mode. Press Escape to switch to keys, and press [i] to type again. In keys mode, {compose_to}, {compose_subject} and {compose_body} move to the To field, the Subject field and the body. {compose_edit} edits the body in your own editor and {compose_save} saves a draft." },
    { paragraph: "{compose_vim} starts vim editing in the body, the Subject or an address field, where Escape ends it. The [vim_on_escape] setting makes Escape from typing start it. In it, [e], [s], [,], [gg], [ge] and [gE] are vim's, and in the body [j] and [k] move by the row on screen." },
    { paragraph: "{compose_send} sends the message. It works only while the [compose_send] setting is on." },
    { heading: "Help and Settings" },
    { paragraph: "Press {help} to open this help. Press {whichkey} to show the first key of each sequence. Press {settings} to open Settings, where you change keys and options." },
];

/** The sidebar titles of the page, in order. */
export const quick_start_titles = (): string[] => GUIDE.flatMap((entry) => ("heading" in entry ? [entry.heading] : []));


/** Every `{name}` the text uses. Exported for the test that each one names a binding of a real command. */
export const quick_start_names = (): string[] =>
    GUIDE.flatMap((entry) => ("paragraph" in entry ? [...entry.paragraph.matchAll(/\{([a-z_]+)\}/g)].map((match) => match[1]!) : []));

export function quick_start_blocks(keymaps: ScopedKeymaps): Block[] {
    return GUIDE.map((entry): Block => ("heading" in entry ? { kind: "heading", level: 2, text: entry.heading } : { kind: "paragraph", inlines: sentence(keymaps, entry.paragraph) }));
}
