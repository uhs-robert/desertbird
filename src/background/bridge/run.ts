// What a program outside Thunderbird may run through the bridge, and the one path it takes: parse, the bridge rules, the one validator, then the router. The answer is success or a refusal text, never mail data.

import type { CommandDef } from "../../../vendor/desertfox/command.ts";
import { check_args } from "../../../vendor/desertfox/registry/check_args.ts";
import { parse_command_line } from "../../../vendor/desertfox/registry/command_line.ts";
import { KEYS_ACT_IDS, PAGES_ACT_IDS } from "../../shared/protocol.ts";
import type { ComposewinActArgs, JsonValue, KeysActArgs, KeysInvocation, PagesActArgs } from "../../shared/protocol.ts";
import { GROUPS, registry } from "../commands/index.ts";
import { decrypts_to_plain_text } from "./attachment_file.ts";
import type { AttachmentFileApi } from "./attachment_file.ts";
import type { ComposeTarget } from "./compose_target.ts";
import type { MessageTarget } from "./message_target.ts";
import { ENCRYPTED, is_encrypted, share_refusal } from "./reads.ts";
import type { ShareSettings } from "./reads.ts";

/** One row of the `list` reply. */
export type BridgeCommand = Pick<CommandDef, "id" | "label"> & Partial<Pick<CommandDef, "name" | "aliases" | "intent" | "params" | "count">>;

export type BridgeAnswer = { ok: true } | { ok: false; message: string };

// Whole groups that never run through the bridge, whatever a command's `cli_closed` field says. A name counts both as an id prefix (`config.reload`) and as a group file (`clipboard` holds `msg.yank` and `msg.open`).
// `hint` covers every hint command: a picked hint opens a link, and a link address comes from mail the user did not write.
const NEVER_GROUPS: readonly string[] = ["config", "settings", "native", "permissions", "clipboard", "hint"];
// `repeat.last` replays the last command of the window, which can be any command a key ran. `mark.set` writes stored state and `msg.undo` moves mail back.
// Send, delete and move (archive, junk, snooze and copy move or copy mail) are on this list and not behind `cli_closed`, because a command is open unless it gives a reason and the list holds whatever its definition says.
// `msg.copy` and `msg.move` take a typed folder name, so the ok or failed answer would show which folders exist.
// `search.message` succeeds only when its text is in the shown message, so its answer would leak the body one probe at a time. `search.threads` narrows the list to subjects and senders that match, and a step after it answers whether any did.
const NEVER_IDS: readonly string[] = ["compose.send", "search.message", "search.threads", "repeat.last", "mark.set", "msg.undo", "msg.delete", "msg.move", "msg.copy", "msg.archive", "msg.junk", "msg.snooze", "msg.reply", "msg.forward", "msg.new", "msg.reply_with"];
// The chrome commands of a compose window the bridge may start, each through `composewin.act`. A changed draft still gets Thunderbird's own prompt on close.
const COMPOSE_ACTIONS: Readonly<Record<string, ComposewinActArgs["action"]>> = { "compose.focus": "focus", "compose.close": "close" };
// The reading commands of a shown message the bridge may start, each through `pages.act`. The verb answers nothing, so a find step tells no one whether text matched.
const MESSAGE_ACTIONS: ReadonlySet<string> = new Set(PAGES_ACT_IDS.filter((id) => id.startsWith("message.")));
// The chrome commands of the front tab of the main window: motions and selection in the mail tab through `keys.act`, and the page scrolls of any other tab through `pages.act`. Which tab is in front is no mail data, so a wrong tab gets a fixed refusal.
const MAIL_TAB_ACTIONS: ReadonlySet<string> = new Set(KEYS_ACT_IDS);
const PAGE_TAB_ACTIONS: ReadonlySet<string> = new Set(PAGES_ACT_IDS.filter((id) => id.startsWith("page.")));
// Commands that open an address taken from mail or typed by the caller.
const OPENS_URL_IDS: readonly string[] = ["hint.pick", "msg.open", "msg.unsubscribe", "app.open_page", "help.open", "options.open"];

const NEVER_GROUP_IDS: ReadonlySet<string> = new Set(NEVER_GROUPS.flatMap((name) => Object.keys(GROUPS[name]?.commands ?? {})));

// The ok or failed answer tells whether a typed name matched, so a command that matches text against mail names takes only values that name nothing.
const ARG_RULES: Record<string, (args: Record<string, unknown>) => string | undefined> = {
    // A title would be matched against tab titles, which are message subjects.
    "tab.switch": (args) => (/^\d+$/.test(String(args["tab"]).trim()) ? undefined : "tab.switch takes only a tab number through the bridge"),
    // A tag filter followed by a step answers whether a tag of that name exists and is in use.
    "filter.set": (args) => (args["state"] !== "tag" && !args["tag"] ? undefined : "filter.set takes no tag through the bridge"),
    // A title would be matched against tab titles, which are message subjects.
    "tab.move": (args) => (!args["tab"] || /^-?\d+$/.test(String(args["tab"]).trim()) ? undefined : "tab.move takes only a tab number through the bridge"),
    // `where=ask` opens one modal save dialog per attachment, and a run has no person to answer them.
    "msg.save_attachments": (args) => (args["where"] === "ask" ? "msg.save_attachments saves only to Downloads through the bridge" : undefined),
    "folder.open": (args) => (args["folder"] === "" && !args["account"] ? undefined : "folder.open takes only a special folder through the bridge"),
};

// A command that matches a typed name or the shown sender against mail answers ok or failed, and that answer shows whether such mail exists. These run only while the sharing setting that covers what the answer reveals is on.
// `folder.create` is quiet about a folder that exists, but it still fails for a path under a folder that cannot hold subfolders and for an unknown `--account`, and either answer shows that a folder or account of that name exists.
// `compose.save` writes to Drafts and syncs to an IMAP server, as the draft frame does, so it needs the same setting.
const NEEDS_SETTING: Record<string, keyof BridgeRunSettings> = { "msg.tag": "bridge_share_tags", "filter.by": "bridge_share_folders", "folder.create": "bridge_share_folders", "compose.save": "bridge_allow_drafts" };

// It writes the files the `attachment` read sends, so over the bridge it follows the settings and the encryption rule of that read. The key and the command line never come here.
const SAVES_ATTACHMENTS = "msg.save_attachments";

export type BridgeRunSettings = Pick<ShareSettings, "bridge" | "bridge_share_folders" | "bridge_allow_drafts" | "bridge_share_attachments" | "bridge_share_attachment_files"> & { bridge_share_tags: boolean };

export const never_listed = (id: string): boolean => NEVER_GROUPS.includes(id.split(".")[0] ?? "") || NEVER_GROUP_IDS.has(id) || NEVER_IDS.includes(id) || OPENS_URL_IDS.includes(id);

// The caller's own text comes back in a parse refusal, so its length is capped before anything reads it.
export const MAX_COMMAND_CHARS = 4096;

export interface BridgeRunDeps {
    /** The stored sharing settings, read again at each `run`. */
    read_settings(): Promise<BridgeRunSettings>;
    /** The main window a command acts on: the last focused normal window, or undefined when none is open. */
    target_window(): Promise<number | undefined>;
    /** The compose window a compose command acts on, or the fixed refusal when none or several could be meant. */
    compose_window(): Promise<ComposeTarget>;
    /** The message window a message command acts on, or the fixed refusal when no window is open or none shows one message. */
    message_window(): Promise<MessageTarget>;
    /** Whether a draft frame is queued or running, so an open compose window may be the draft's own. */
    draft_in_progress(): boolean;
    /** Starts a field jump or close in the compose window through `composewin.act`. It throws when the window is gone. */
    start_in_compose(args: ComposewinActArgs): Promise<void>;
    /** Runs one reading action through `pages.act`: in the message of that window, or for a `page.*` id in the page of its front tab. It throws when the window is gone or shows nothing to act on. */
    start_in_message(args: PagesActArgs): Promise<void>;
    /** Runs one motion or selection command in the thread list of that window through `keys.act`. It throws when the window is gone, not hooked or has no thread list in front. */
    start_in_list(args: KeysActArgs): Promise<void>;
    /** Whether the front tab of that window is the mail tab. False when it cannot be read. */
    front_tab_is_mail(window_id: number): Promise<boolean>;
    /** The ids of the messages selected in that window, read once per `run`. Empty when nothing is selected or the window has no list. */
    selected_message_ids(window_id: number): Promise<number[]>;
    /** For the encryption checks of a saved attachment. */
    encryption_api: { messages: Pick<AttachmentFileApi["messages"], "getFull"> };
    /** Runs one checked invocation through the router. It throws on a refusal or a failure. */
    route(invocation: KeysInvocation): Promise<void>;
}

// The codes `keys.act` rejects with, each as the end of the message `guard` gives the error.
const KEYS_ACT_REFUSALS: Readonly<Record<string, string>> = { focus: "the thread list does not have the focus", mode: "another mode is active" };

const refuse = (message: string): BridgeAnswer => ({ ok: false, message });

export const DRAFT_BUSY = "a draft is being saved, try again in a moment";

// The rules that hold before any arg is read. The never-list comes first so a command's own `cli_closed` text never reaches a caller for a command that is never allowed.
function refusal_for(command: CommandDef & { cli_closed?: string }): string | undefined {
    if (never_listed(command.id)) return `${command.id} never runs through the bridge`;
    if (command.cli_closed !== undefined) return `${command.id} is closed to the bridge: ${command.cli_closed}`;
    // A chrome command runs on a key in the window, and the background has no verb to start it, except the compose, message and front tab actions.
    if (command.runs_in !== "background" && !Object.hasOwn(COMPOSE_ACTIONS, command.id) && !MESSAGE_ACTIONS.has(command.id) && !MAIL_TAB_ACTIONS.has(command.id) && !PAGE_TAB_ACTIONS.has(command.id)) return `${command.id} runs on a key in the mail window and cannot run through the bridge`;
    return undefined;
}

const bridge_command = (id: string) => registry.get(id) as (CommandDef & { cli_closed?: string }) | undefined;

export function create_bridge_run(deps: BridgeRunDeps) {
    // A draft's own compose window, hidden or visible, can be the only open one, and the lookup cannot tell it from the user's. So a compose command refuses while a draft is queued or running, and does not wait for it. The check runs again after the lookup, because a draft that started during it may own the window found.
    async function run_in_compose(id: string, args: Record<string, unknown>): Promise<BridgeAnswer> {
        if (deps.draft_in_progress()) return refuse(DRAFT_BUSY);
        const target = await deps.compose_window();
        if (deps.draft_in_progress()) return refuse(DRAFT_BUSY);
        if (!target.ok) return refuse(target.message);
        const window_id = target.window_id;
        const action = COMPOSE_ACTIONS[id];
        try {
            if (action === undefined) await deps.route({ command: id, args: args as Record<string, JsonValue>, count: 1, windowId: window_id, messageIds: [] });
            else await deps.start_in_compose({ windowId: window_id, action, ...(args["field"] !== undefined && { field: args["field"] as NonNullable<ComposewinActArgs["field"]> }) });
        } catch {
            return refuse(`${id} failed`);
        }
        return { ok: true };
    }

    async function run_in_message(id: string): Promise<BridgeAnswer> {
        const target = await deps.message_window();
        if (!target.ok) return refuse(target.message);
        try {
            await deps.start_in_message({ windowId: target.window_id, id: id as PagesActArgs["id"] });
        } catch {
            return refuse(`${id} failed`);
        }
        return { ok: true };
    }

    // A motion needs the mail tab in front and a page scroll needs another tab. Both go to the main window the focus record names, so a compose or message window in front does not hide it.
    async function run_in_front_tab(id: string): Promise<BridgeAnswer> {
        const window_id = await deps.target_window();
        if (window_id === undefined) return refuse("no mail window is open");
        const wants_mail = MAIL_TAB_ACTIONS.has(id);
        if ((await deps.front_tab_is_mail(window_id)) !== wants_mail) return refuse(wants_mail ? "the front tab is not the mail tab" : "the front tab is the mail tab");
        try {
            if (wants_mail) await deps.start_in_list({ windowId: window_id, id: id as KeysActArgs["id"] });
            else await deps.start_in_message({ windowId: window_id, id: id as PagesActArgs["id"] });
        } catch (error) {
            const code = /^keys\.act: (\w+)$/.exec(error instanceof Error ? error.message : "")?.[1];
            return refuse((wants_mail && code !== undefined && Object.hasOwn(KEYS_ACT_REFUSALS, code) && KEYS_ACT_REFUSALS[code]) || `${id} failed`);
        }
        return { ok: true };
    }

    // Every message passes the first check before any reaches the second, which decrypts. Both run over the whole selection before the handler, which decrypts and saves message by message.
    async function any_encrypted(ids: number[]): Promise<boolean> {
        for (const id of ids) if (is_encrypted(await deps.encryption_api.messages.getFull(id, { decrypt: false }))) return true;
        for (const id of ids) if (await decrypts_to_plain_text(deps.encryption_api, id)) return true;
        return false;
    }

    async function run(command_text: string): Promise<BridgeAnswer> {
        if (command_text.length > MAX_COMMAND_CHARS) return refuse("the command text is too long");
        // A refused command is refused on its first word, before its args are parsed. A quoted first word skips this and is caught after the parse.
        const first_word = /^\s*([^\s"'\\]+)(?:\s|$)/.exec(command_text)?.[1];
        const named = first_word === undefined ? undefined : registry.find(first_word);
        const early_refusal = named && refusal_for(named);
        if (early_refusal) return refuse(early_refusal);
        // Parsing reads only the text and the registry. No dynamic value list is read, so a folder or tag name never reaches the reply.
        const parsed = parse_command_line(registry, command_text);
        if (parsed.kind === "error") return refuse(parsed.error);
        if (parsed.kind === "help") return refuse("help is not available through the bridge");
        const command = bridge_command(parsed.invocation.id);
        if (command === undefined) return refuse(`unknown command "${parsed.invocation.id}"`);
        const refusal = refusal_for(command);
        if (refusal !== undefined) return refuse(refusal);
        const setting = NEEDS_SETTING[command.id];
        if (setting !== undefined && (await deps.read_settings())[setting] !== true) return refuse(`${command.id} needs ${setting} through the bridge`);
        if (command.id === SAVES_ATTACHMENTS) {
            const off = share_refusal("attachment", await deps.read_settings());
            if (off) return off;
        }
        // An `@source` parses to an object. DesertBird has no context sources.
        if (Object.values(parsed.invocation.args ?? {}).some((value) => typeof value === "object" && value !== null)) return refuse(`${command.id} does not take @sources through the bridge`);
        const checked = check_args(command, parsed.invocation.args);
        if (!checked.ok) return refuse(checked.error);
        const arg_refusal = ARG_RULES[command.id]?.(checked.args);
        if (arg_refusal !== undefined) return refuse(arg_refusal);
        if (command.needs?.includes("compose")) return run_in_compose(command.id, checked.args);
        if (command.runs_in === "message") return run_in_message(command.id);
        if (MAIL_TAB_ACTIONS.has(command.id) || PAGE_TAB_ACTIONS.has(command.id)) return run_in_front_tab(command.id);
        const window_id = await deps.target_window();
        if (window_id === undefined) return refuse("no mail window is open");
        try {
            // The selection of the window, as at a key press. The handlers refuse an empty one.
            const message_ids = await deps.selected_message_ids(window_id);
            if (command.id === SAVES_ATTACHMENTS) {
                if (await any_encrypted(message_ids)) return ENCRYPTED;
                // The checks fetch whole messages, long enough for the owner to turn a setting off, and then nothing is saved.
                const off = share_refusal("attachment", await deps.read_settings());
                if (off) return off;
            }
            await deps.route({ command: command.id, args: (parsed.invocation.args ?? {}) as Record<string, JsonValue>, count: 1, windowId: window_id, messageIds: message_ids });
        } catch {
            // A handler refusal can name a folder or a subject, so the caller gets fixed text. Only the parse, rule and validator refusals above echo the caller's own text.
            return refuse(`${command.id} failed`);
        }
        return { ok: true };
    }

    return { run };
}

// The commands `run` accepts, with their params, for completion in the CLI. A param of folders or tags carries only its `{ from }` source, never the names.
export function list_bridge_commands(): BridgeCommand[] {
    return registry
        .list()
        .filter((command) => refusal_for(command) === undefined)
        .map(({ id, name, aliases, label, intent, params, count }) => ({ id, label, ...(name !== undefined && { name }), ...(aliases !== undefined && { aliases }), ...(intent !== undefined && { intent }), ...(params !== undefined && { params }), ...(count !== undefined && { count }) }));
}
