import { find_in_message, find_word_in_message } from "../handlers/message_find.ts";
import type { MessageFindApi } from "../handlers/message_find.ts";
import { needing, scoped } from "./define.ts";
import type { CommandGroup } from "./define.ts";

// Most of these commands run in the window handler of a message, or the page script of an own page (`runs_in: "message"`), so they carry no handler here. `search.message` runs here and sends its pattern to the window handler, or to the page script of an own page. The reading keys live in their own keymap, `message_keys`, and the find keys in `find_keys`, which a web page tab takes too, because `j` and `k` mean the thread list in the mail tab and scrolling in a message.
export const reading: CommandGroup = {
    commands: needing("body", {
        "message.scroll_down": { runs_in: "message", bridge: true, label: "Scroll down", intent: "Scroll the message down by a line.", count: "repeat" },
        "message.scroll_up": { runs_in: "message", bridge: true, label: "Scroll up", intent: "Scroll the message up by a line.", count: "repeat" },
        "message.half_page_down": { runs_in: "message", bridge: true, label: "Scroll half a page down", intent: "Scroll the message down by half a page.", count: "repeat" },
        "message.half_page_up": { runs_in: "message", bridge: true, label: "Scroll half a page up", intent: "Scroll the message up by half a page.", count: "repeat" },
        "message.page_down": { runs_in: "message", bridge: true, label: "Scroll a page down", intent: "Scroll the message down by a page.", count: "repeat" },
        "message.page_up": { runs_in: "message", bridge: true, label: "Scroll a page up", intent: "Scroll the message up by a page.", count: "repeat" },
        "message.scroll_left": { runs_in: "message", bridge: true, label: "Scroll left", intent: "Scroll the message to the left.", count: "repeat" },
        "message.scroll_right": { runs_in: "message", bridge: true, label: "Scroll right", intent: "Scroll the message to the right.", count: "repeat" },
        "message.edge_left": { runs_in: "message", bridge: true, label: "Scroll to the left edge", intent: "Scroll the message to its left edge." },
        "message.edge_right": { runs_in: "message", bridge: true, label: "Scroll to the right edge", intent: "Scroll the message to its right edge." },
        "message.top": { runs_in: "message", bridge: true, label: "Go to top", intent: "Scroll to the top of the message." },
        "message.bottom": { runs_in: "message", bridge: true, label: "Go to bottom", intent: "Scroll to the bottom of the message." },
        // `n` and `N` follow the find line, so they need `line` as `find` does.
        "message.find_next": { runs_in: "message", bridge: true, needs: ["find", "line"], label: "Next match", intent: "Go to the next match of the last find, wrapping.", count: "ignore" },
        "message.find_prev": { runs_in: "message", bridge: true, needs: ["find", "line"], label: "Previous match", intent: "Go to the previous match of the last find, wrapping.", count: "ignore" },
        "hint.pick": {
            runs_in: "message",
            bridge: true,
            label: "Pick a link",
            intent: "Label the header and links, then open, focus or copy one.",
            count: "ignore",
            params: [{ name: "action", type: "enum", values: ["activate", "focus", "yank", "context_menu"], default: "activate", short: { focus: "f", yank: "y", context_menu: "R" }, description: { focus: "Focus the link.", yank: "Copy the address of the link, else its text.", context_menu: "Open the context menu of the target." } }],
        },
        "search.message": {
            bridge: true,
            runs_in: "background",
            name: "find",
            // `line` and not `tab`: a message window finds in the body of its one message too.
            needs: ["find", "line"],
            label: "Find in the message",
            intent: "Highlight text in the message and go to the first match.",
            params: [{ name: "pattern", type: "string", description: "Find this text, case sensitive if it has a capital.", main: true, rest: true, pattern: "\\S" }],
            run: scoped<MessageFindApi>(find_in_message),
        },
        "search.word": {
            bridge: false,
            runs_in: "background",
            name: "find_word",
            needs: ["find", "line"],
            label: "Find the word",
            intent: "Find the next or previous match of the selected word.",
            params: [{ name: "direction", type: "enum", values: ["forward", "backward"], default: "forward", short: { backward: "b" }, description: { backward: "Search backward." } }],
            run: scoped<MessageFindApi>(find_word_in_message),
        },
    }),
    normal_keys: {},
    message_keys: {
        j: { id: "message.scroll_down" },
        k: { id: "message.scroll_up" },
        "<C-d>": { id: "message.half_page_down", label: "Half page down" },
        "<C-u>": { id: "message.half_page_up", label: "Half page up" },
        "<C-f>": { id: "message.page_down", label: "Page down" },
        "<C-b>": { id: "message.page_up", label: "Page up" },
        "0": { id: "message.edge_left" },
        "^": { id: "message.edge_left" },
        $: { id: "message.edge_right" },
        h: { id: "message.scroll_left" },
        l: { id: "message.scroll_right" },
        gg: { id: "message.top" },
        G: { id: "message.bottom" },
        f: { id: "hint.pick", label: "Click link" },
        ";f": { id: "hint.pick", args: { action: "focus" }, label: "Focus link" },
        ";C": { id: "hint.pick", args: { action: "activate" }, label: "Click link" },
        ";y": { id: "hint.pick", args: { action: "yank" }, label: "Copy link" },
    },
    find_keys: {
        "*": { id: "search.word", label: "Find word" },
        "#": { id: "search.word", args: { direction: "backward" }, label: "Find word backward" },
        "/": { id: "cmdline.open", args: { text: "find " }, label: "Find" },
        n: { id: "message.find_next" },
        N: { id: "message.find_prev" },
        "<C-g>": { id: "message.find_next" },
        "<CS-g>": { id: "message.find_prev" },
    },
    // An own page has no context menu pick: its script draws its own labels and has no way to open a native menu.
    hosted_message_keys: {
        ";c": { id: "hint.pick", args: { action: "context_menu" }, label: "Context menu" },
    },
};
