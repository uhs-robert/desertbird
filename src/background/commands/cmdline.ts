import { open_cmdline } from "../handlers/cmdline.ts";
import type { CmdlineApi } from "../handlers/cmdline.ts";
import { needing, scoped } from "./define.ts";
import type { CommandGroup } from "./define.ts";

// `:` opens an empty line. The other keys open it with the start of a command typed in, for the commands that take a value the key cannot give. The text goes through the same parser as typed text.
export const cmdline: CommandGroup = {
    commands: needing("line", {
        "cmdline.open": {
            cli_closed: "it opens the command line with the caller text in place, and a person who presses Enter would run it without a confirm",
            // A `.` that reopened the line would only startle. The line has its own history.
            repeatable: false,
            runs_in: "background",
            label: "Command line",
            intent: "Open the command line, with text already typed in if given.",
            // Typing the command to open the line is circular, so the list leaves it out.
            completion: "hidden",
            needs: ["overlay.mount"],
            params: [{ name: "text", type: "string", main: true, rest: true, optional: true, description: "Start the line with this text." }],
            run: scoped<CmdlineApi>(open_cmdline),
        },
    }),
    normal_keys: {
        ":": { id: "cmdline.open", label: "Command line" },
        mt: { id: "cmdline.open", args: { text: "tag " }, label: "Tag" },
        o: { id: "cmdline.open", args: { text: "open " }, label: "Open folder" },
        O: { id: "cmdline.open", args: { text: "open --tab " }, label: "Open folder in tab" },
        tm: { id: "cmdline.open", args: { text: "tab.move " }, label: "Move tab" },
        tM: { id: "cmdline.open", args: { text: "tab.move --offset=" }, label: "Move tab by offset" },
        mm: { id: "cmdline.open", args: { text: "move " }, label: "Move to" },
        mn: { id: "cmdline.open", args: { text: "folder.create " }, label: "New folder" },
        mc: { id: "cmdline.open", args: { text: "copy " }, label: "Copy to" },
        bf: { id: "cmdline.open", args: { text: "filter " }, label: "Text" },
        ss: { id: "cmdline.open", args: { text: "sort " }, label: "Sort by" },
        bt: { id: "cmdline.open", args: { text: "filter --tag --tag=" }, label: "Tag" },
        T: { id: "cmdline.open", args: { text: "tab " }, label: "Switch tab" },
        tT: { id: "cmdline.open", args: { text: "tab " }, label: "Switch tab" },
        tt: { id: "cmdline.open", args: { text: "tab " }, label: "Switch tab" },
        ",,": { id: "cmdline.open", label: "Command palette" },
        ",t": { id: "cmdline.open", args: { text: "toggle " }, label: "Toggle a setting" },
        ";;": { id: "cmdline.open", args: { text: "hint " }, label: "Hint command line" },
    },
};
