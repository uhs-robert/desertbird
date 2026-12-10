import type { CommandInput } from "../../../vendor/desertfox/registry/define.ts";
import type { CheckedArgs, CommandContext, CommandRun } from "../../../vendor/desertfox/command.ts";
import type { KeymapConfig } from "../../../vendor/desertfox/keymap.ts";
import type { HandlerScope, MessageApi } from "../handlers/message.ts";

// A command is open to the bridge unless it gives `cli_closed`, the written reason it stays closed. The bridge never-list wins over an open command, and a reason is the only way a new command stays out of reach, so the reachable-ids snapshot in `test/registry.test.ts` fails when a new command becomes reachable.
// `repeatable: false` keeps `.` from replaying the command. A command that moves mail where `u` cannot follow (`msg.move`, which takes a typed folder, and `msg.snooze`) sets it, so a stray `.` never repeats it on the next selection. `u` undoes `msg.delete` and `msg.archive`, so `.` repeats them.
// `keeps_selection: true` marks a command that leaves its rows in the list (read state, star, junk, tag, copy). Visual mode then stays on after it, so the range can take a second command. Commands that remove or move rows end the mode, because their rows are gone.
export type CommandDefinition = CommandInput & { cli_closed?: string; repeatable?: false; keeps_selection?: true };

/** What a tab must offer for a command to run in it, written in `needs` next to the Experiment verbs and permissions. `list` is the thread list. `message` is a shown message. `body` is a message body or an own page that the keys can read, which hints need. `find` is a tab whose text the find keys can search: a message, a message window, an own page and a web page tab. `tab` means a tab of the main window, with the tab bar and the help page around it. `line` means a window that can show the command line: a main window tab, an own page and a message window. `close` means the key's tab or message window can be closed. `pane` means the panes of the main window around the message. `main` means a command that a message window can run too: it acts on the key's window (zoom) or opens in a main window, the first main window for a key in a message window. Every tab, a message window and a compose window offer it. `compose` means the body of a compose window, which only the compose commands need. `menu` means an open native menu or popup, which only the menu key commands need and no tab kind offers, so they are in no tab tree. A tab that cannot meet every one of them gets no key for the command, so the key reaches Thunderbird. */
export const TAB_NEEDS = ["list", "message", "tab", "line", "body", "page", "typing", "close", "pane", "main", "compose", "menu", "find"] as const;
export type TabNeed = (typeof TAB_NEEDS)[number];

const is_tab_need = (need: string): need is TabNeed => (TAB_NEEDS as readonly string[]).includes(need);

/** The tab needs of a command. A command that names none needs the thread list, so a new command stays in the mail tab until it says more. */
export function tab_needs_of(command: { needs?: readonly string[] | undefined }): TabNeed[] {
    const named = (command.needs ?? []).filter(is_tab_need);
    return named.length > 0 ? named : ["list"];
}

/** Gives every command of a group the same tab need, unless it names one of its own. */
export const needing = (need: TabNeed, commands: Record<string, CommandDefinition>): Record<string, CommandDefinition> =>
    Object.fromEntries(Object.entries(commands).map(([id, command]) => [id, command.needs?.some(is_tab_need) ? command : { ...command, needs: [need, ...(command.needs ?? [])] }]));

/** One group file: its commands by id, and the default normal-mode keys that run them. `message_keys` bind in a tab with a body (a message or an own page) and replace the key of the same name there. `page_keys` are the reading keys of a tab with no body, and any tab with a list or a body keeps its own key for them. */
export interface CommandGroup {
    commands: Record<string, CommandDefinition>;
    normal_keys: NonNullable<KeymapConfig["normal"]>;
    message_keys?: NonNullable<KeymapConfig["normal"]>;
    /** Keys of the tabs and windows whose body the Experiment hosts (a message tab, a message window), and of no own page, whose script cannot run them. */
    hosted_message_keys?: NonNullable<KeymapConfig["normal"]>;
    /** The keys of the body of a compose window in normal mode. They come before every other layer there. */
    compose_keys?: NonNullable<KeymapConfig["normal"]>;
    /** Keys of a message window only. They come before every other layer there, so `J` steps the window's message where the mail tab's `J` switches tab. */
    window_keys?: NonNullable<KeymapConfig["normal"]>;
    /** The find keys. They bind in the tabs that offer `find`: a message, a message window, an own page and a page tab (web pages and other add-ons' pages). */
    find_keys?: NonNullable<KeymapConfig["normal"]>;
    page_keys?: NonNullable<KeymapConfig["normal"]>;
    /** Keys that run while a text field has the focus, in the mail tab and in page tabs. Only chords belong here, since a plain key in a field is text. They are the `typing_tree` of the keymap record, apart from the other layers, so a key like `<Escape>` never reaches the normal-mode trees. */
    typing_keys?: NonNullable<KeymapConfig["normal"]>;
    /** Keys that move an open menu or popup, in every window. They are the key table of the `menukeys` Experiment, apart from the other layers, because j, k, h and l are list motions in the mail tab. */
    menu_keys?: NonNullable<KeymapConfig["normal"]>;
}

/** The router calls `run` with the usual context plus the scope. The vendored `CommandRun` type has no room for it. */
export type ScopedContext = CommandContext & HandlerScope;

/** A handler names the API subset it needs as `Api`. The router passes the whole API, which holds every subset. */
export const scoped = <Api = MessageApi>(handler: (scope: HandlerScope<Api>, args: CheckedArgs) => Promise<void>): CommandRun => (ctx, args) => handler(ctx as unknown as HandlerScope<Api>, args);
