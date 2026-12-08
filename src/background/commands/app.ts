import { focus_pane, focus_pane_beside, get_mail, go_start_page, open_conversation, open_page, resize_pane } from "../handlers/app.ts";
import { undo } from "../handlers/undo.ts";
import type { UndoApi } from "../handlers/undo.ts";
import type { AppHandlerApi } from "../handlers/app.ts";
import type { StartPageApi } from "../../shared/protocol.ts";
import type { MainWindowApi } from "../handlers/tabs.ts";
import { needing, scoped } from "./define.ts";
import type { CommandGroup } from "./define.ts";

// `msg.undo` reverses DesertBird's own changes from its undo log, never Thunderbird's: Thunderbird records no step for an API change, and mixing the two stacks would undo in the wrong order. It and the two commands that open a tab or a window change mail or open pages, so `bridge` is false. The pane commands only move the focus.
// The relative pair `pane.left` and `pane.right` step by pane order. `pane.down` and `pane.up` go by position on screen, on `e j` and `e k`. The pair sit on `H` and `L`, `<A-h>` and `<A-l>`, and on `e h` and `e l` under the `e` prefix of the pane keys. Each stops at the edge and never wraps. The fixed jumps are `g f`, `g e`, `e e` and `e m`.
const PANE_CHORDS = {
    H: { id: "pane.left", label: "Pane left" },
    "<A-h>": { id: "pane.left", label: "Pane left" },
    L: { id: "pane.right", label: "Pane right" },
    "<A-l>": { id: "pane.right", label: "Pane right" },
};

// Undo and the conversation view act on the displayed message as well as on the list, so the message tree binds them too.
const MESSAGE_ACTIONS = {
    u: { id: "msg.undo" },
    gC: { id: "thread.open_conversation", label: "Open conversation" },
};

export const app: CommandGroup = {
    commands: needing("message", {
        "msg.undo": {
            bridge: false,
            repeatable: false,
            runs_in: "background",
            name: "undo",
            label: "Undo",
            intent: "Undo DesertBird's last delete, archive, move or mark. The marks are read, star and junk, and a tag toggle. Snooze, mark folder read and changes made in Thunderbird itself are not undone.",
            needs: ["folderpane.indexFolder"],
            run: scoped<UndoApi>(undo),
        },
        "thread.open_conversation": {
            bridge: false,
            runs_in: "background",
            label: "Open the conversation",
            intent: "Open the conversation view of the selected message.",
            needs: ["app.appCommand"],
            run: scoped<AppHandlerApi>(open_conversation),
        },
        "app.get_mail": {
            bridge: false,
            runs_in: "background",
            name: "fetch",
            label: "Fetch new mail",
            intent: "Fetch new mail for the selected account, or all with --all. The selected account is the one of the selected folder, of the displayed message in a message window, or the default account, as Thunderbird's own fetch command picks it.",
            needs: ["main", "app.appCommand"],
            params: [{ name: "all", type: "bool", short: "a", description: "Fetch every account." }],
            run: scoped<AppHandlerApi>(get_mail),
        },
        "app.open_page": {
            bridge: false,
            runs_in: "background",
            label: "Open a Thunderbird page",
            intent: "Open a Thunderbird page, or switch to its open tab.",
            needs: ["main", "app.appOpenPage"],
                        params: [{ name: "page", type: "enum", values: ["addons", "themes", "config", "mail", "addressbook", "calendar", "tasks", "chat", "settings", "accountsettings", "activity", "downloads", "support"], short: { addons: "a", themes: "t", config: "c", mail: "m", addressbook: "b", calendar: "l", tasks: "k", settings: "s", accountsettings: "n", activity: "y", downloads: "d", support: "i" }, description: { addons: "Open the add-ons manager.", themes: "Open the themes page.", config: "Open the configuration editor.", mail: "Switch to the first mail tab.", addressbook: "Open the address book.", calendar: "Open the calendar.", tasks: "Open the tasks.", chat: "Open the chat, unless chat is turned off.", settings: "Open the Thunderbird settings.", accountsettings: "Open the account settings.", activity: "Open the activity manager.", downloads: "Open the saved files.", support: "Open the troubleshooting information." } }],
            run: scoped<AppHandlerApi & MainWindowApi>(open_page),
        },
        // The Experiment verb is `startpage.goStartPage`, not `app.appCommand`: `experiment/app.js` has no room for the name.
        "app.go_start_page": {
            bridge: false,
            runs_in: "background",
            name: "startpage",
            label: "Show the start page",
            intent: "Show the start page in the message pane of the mail tab. A message you select replaces it.",
            needs: ["list", "startpage.goStartPage"],
            run: scoped<{ startpage: StartPageApi }>(go_start_page),
        },
        "pane.focus": {
            bridge: true,
            runs_in: "background",
            label: "Focus a pane",
            intent: "Move the focus to a pane. A hidden pane, or a message pane that shows neither a single message nor the start page, is refused.",
            needs: ["pane", "app.paneFocus"],
            params: [{ name: "pane", type: "enum", values: ["folders", "threads", "message"], short: { folders: "f", threads: "e", message: "m" }, description: { folders: "Focus the folder pane.", threads: "Focus the thread list.", message: "Focus the message pane." } }],
            run: scoped<AppHandlerApi>(focus_pane),
        },
        "pane.left": {
            bridge: true,
            runs_in: "background",
            label: "Focus the pane to the left",
            intent: "Move the focus to the pane left of the focused one. From the message pane it goes to the thread list, from the thread list to the folder pane. It stops at the folder pane, and a hidden folder pane counts as the end.",
            needs: ["pane", "app.paneFocus"],
            run: scoped<AppHandlerApi>(focus_pane_beside("left")),
        },
        "pane.right": {
            bridge: true,
            runs_in: "background",
            label: "Focus the pane to the right",
            intent: "Move the focus to the pane right of the focused one. From the folder pane it goes to the thread list, from the thread list to the message pane. It stops at the message pane, and a hidden message pane or one with neither a message nor the start page counts as the end.",
            needs: ["pane", "app.paneFocus"],
            run: scoped<AppHandlerApi>(focus_pane_beside("right")),
        },
        "pane.down": {
            bridge: true,
            runs_in: "background",
            label: "Focus the pane below",
            intent: "Move the focus to the pane below the focused one on screen.",
            needs: ["pane", "app.paneFocus"],
            run: scoped<AppHandlerApi>(focus_pane_beside("down")),
        },
        "pane.up": {
            bridge: true,
            runs_in: "background",
            label: "Focus the pane above",
            intent: "Move the focus to the pane above the focused one on screen.",
            needs: ["pane", "app.paneFocus"],
            run: scoped<AppHandlerApi>(focus_pane_beside("up")),
        },
        "pane.resize": {
            bridge: false,
            runs_in: "background",
            label: "Resize the focused pane",
            intent: "Move the border of the focused pane by 24 CSS pixels. A count multiplies the step. A pane that sits between two borders moves the one after it. The size is stored as a drag stores it, so it stays after a restart. `reset` puts both splitters back to their default sizes. It refuses a pane that is hidden, or a layout with no border on that axis, and it never collapses a pane. The resize mode of `e r` types these as `h`, `l`, `j`, `k` and `=`.",
            count: "repeat",
            needs: ["list", "app.paneResize"],
            params: [{ name: "direction", type: "enum", values: ["left", "right", "up", "down", "reset"], description: { left: "Move the border to the left.", right: "Move the border to the right.", up: "Move the border up.", down: "Move the border down.", reset: "Put both splitters back to their default sizes." } }],
            run: scoped<AppHandlerApi>(resize_pane),
        },
    }),
    normal_keys: {
        ...MESSAGE_ACTIONS,
        gm: { id: "app.get_mail", label: "Fetch mail" },
        gM: { id: "app.get_mail", args: { all: true }, label: "Fetch all mail" },
        gpa: { id: "app.open_page", args: { page: "addons" }, label: "Add-ons" },
        gpt: { id: "app.open_page", args: { page: "themes" }, label: "Themes" },
        gpc: { id: "app.open_page", args: { page: "config" }, label: "Config" },
        gpm: { id: "app.open_page", args: { page: "mail" }, label: "Mail" },
        gpb: { id: "app.open_page", args: { page: "addressbook" }, label: "Address book" },
        gpl: { id: "app.open_page", args: { page: "calendar" }, label: "Calendar" },
        gpk: { id: "app.open_page", args: { page: "tasks" }, label: "Tasks" },
        gph: { id: "app.open_page", args: { page: "chat" }, label: "Chat" },
        gps: { id: "app.open_page", args: { page: "settings" }, label: "Settings" },
        gpn: { id: "app.open_page", args: { page: "accountsettings" }, label: "Account settings" },
        gpd: { id: "app.open_page", args: { page: "downloads" }, label: "Saved files" },
        gpy: { id: "app.open_page", args: { page: "activity" }, label: "Activity manager" },
        gpi: { id: "app.open_page", args: { page: "support" }, label: "Troubleshooting" },
        gf: { id: "pane.focus", args: { pane: "folders" }, label: "Folder pane" },
        ",e": { id: "pane.focus", args: { pane: "folders" }, label: "Folder pane" },
        ge: { id: "pane.focus", args: { pane: "threads" }, label: "Thread list" },
        ee: { id: "pane.focus", args: { pane: "folders" }, label: "Folder pane" },
        em: { id: "pane.focus", args: { pane: "message" }, label: "Message pane" },
        gh: { id: "app.go_start_page", label: "Start page" },
        eh: { id: "pane.left", label: "Pane left" },
        el: { id: "pane.right", label: "Pane right" },
        ej: { id: "pane.down", label: "Pane down" },
        ek: { id: "pane.up", label: "Pane up" },
        "e<": { id: "pane.resize", args: { direction: "left" }, label: "Border left" },
        "e>": { id: "pane.resize", args: { direction: "right" }, label: "Border right" },
        "e-": { id: "pane.resize", args: { direction: "up" }, label: "Border up" },
        "e+": { id: "pane.resize", args: { direction: "down" }, label: "Border down" },
        "e=": { id: "pane.resize", args: { direction: "reset" }, label: "Reset sizes" },
        ...PANE_CHORDS,
    },
};
