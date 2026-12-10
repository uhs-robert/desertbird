import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import type { CheckedArgs } from "../../../vendor/desertfox/command.ts";
import { notify_result } from "../notify.ts";
import type { NotificationsApi } from "../notify.ts";
import { account_id_named } from "./account_choice.ts";
import type { AccountsApi } from "./account_choice.ts";
import { displayed_folder } from "./displayed_folder.ts";
import type { DisplayedFolderApi, MailFolder } from "./displayed_folder.ts";
import type { HandlerScope } from "./message.ts";

/** The folder calls a create needs. */
export interface FolderMakeApi {
    folders: {
        query(query: { accountId?: string; path?: string; isRoot?: boolean; canAddSubfolders?: boolean }): Promise<MailFolder[]>;
        create(parent_folder_id: string, name: string): Promise<MailFolder>;
    };
}

/** Rejects with `message` when `work` has not settled after `ms`. The work itself is not cancelled. */
export function with_timeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => void (timer = setTimeout(() => reject(new Error(message)), ms)));
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** The account root, or undefined when the account cannot hold subfolders. `canAddSubfolders` is a query filter, not a field of the folder the query returns, so a news account matches nothing. */
export async function account_root(api: FolderMakeApi, account_id: string): Promise<MailFolder | undefined> {
    return (await api.folders.query({ accountId: account_id, isRoot: true, canAddSubfolders: true }))[0];
}

// One lookup-and-create per key at a time: two quick calls for a folder that does not exist yet would otherwise both create it, and the second create fails with "already exists".
const in_flight = new Map<string, Promise<unknown>>();

export function once_per_key<T>(key: string, work: () => Promise<T>): Promise<T> {
    const pending = in_flight.get(key);
    if (pending !== undefined) return pending as Promise<T>;
    const started = work().finally(() => in_flight.delete(key));
    in_flight.set(key, started);
    return started;
}

/** Creates the folder. A create that lost a race fails because the folder now exists, so `find_existing` runs once more and its answer wins over the error. `made` is false for the folder the other create made. */
export async function create_or_find(api: FolderMakeApi, parent: MailFolder, name: string, timeout: { ms: number; message: string }, find_existing: () => Promise<MailFolder | undefined>): Promise<{ folder: MailFolder; made: boolean }> {
    try {
        return { folder: await with_timeout(api.folders.create(parent.id, name), timeout.ms, timeout.message), made: true };
    } catch (error) {
        const raced = await find_existing();
        if (raced !== undefined) return { folder: raced, made: false };
        throw error;
    }
}

export interface FolderCreateApi extends FolderMakeApi, DisplayedFolderApi, AccountsApi, NotificationsApi {
    /** Only the timeout is read: a create that hangs must not hold the command forever. */
    snooze: { create_timeout_ms: number };
}

const segments_of = (path: string): string[] => path.split("/").filter((segment) => segment !== "");

/** Where a child named `name` of `parent` sits. The walk follows the path the API returned for the parent and never builds one from the typed text. */
const child_path = (parent: MailFolder, name: string): string => `${parent.isRoot === true ? "" : parent.path}/${name}`;

/** The folder at `path`, made level by level like `mkdir -p`. An existing level is used as it is, so a repeat is a quiet success. */
async function ensure_path(api: FolderCreateApi, account_id: string, segments: string[]): Promise<{ folder: MailFolder; created: boolean }> {
    const top = await account_root(api, account_id);
    if (top === undefined) throw new RuntimeRefusal("This account cannot hold folders.");
    let parent: MailFolder = top;
    let created = false;
    for (const name of segments) {
        const under: MailFolder = parent;
        const level_path = child_path(under, name);
        const find_at = async (path: string) => (await api.folders.query({ accountId: account_id, path }))[0];
        const find_existing = () => find_at(level_path);
        // Only after a failed create: a root child of a server with the `INBOX.` namespace sits at `/INBOX/<name>`. Looking there first would take `/INBOX/Archive` for a top-level `Archive` on an account where INBOX is a normal folder.
        const find_after_failed_create = async () => (await find_at(level_path)) ?? (under.isRoot === true ? await find_at(`/INBOX/${name}`) : undefined);
        const existing = await find_existing();
        if (existing !== undefined) {
            parent = existing;
            continue;
        }
        const level: { folder: MailFolder; made: boolean } = await once_per_key(`${account_id}:${under.id}:${name}`, async () => {
            // Another call can have made the level while this one waited for its turn.
            const made_meanwhile = await find_existing();
            if (made_meanwhile !== undefined) return { folder: made_meanwhile, made: false };
            return create_or_find(api, under, name, { ms: api.snooze.create_timeout_ms, message: `Creating the folder ${level_path} timed out.` }, find_after_failed_create);
        });
        parent = level.folder;
        created ||= level.made;
    }
    return { folder: parent, created };
}

export async function create_folder(scope: HandlerScope<FolderCreateApi>, args: CheckedArgs): Promise<void> {
    const { api } = scope;
    const segments = segments_of(String(args.path));
    if (segments.length === 0) throw new RuntimeRefusal("Name a folder.");
    if (segments.some((segment) => segment === "." || segment === "..")) throw new RuntimeRefusal("A folder name cannot be . or ..");
    // An omitted optional string reaches the handler as the empty text.
    const account_name = String(args.account ?? "");
    const account_id = account_name === "" ? (await displayed_folder(api, scope.window_id)).accountId : await account_id_named(api, account_name);
    const { folder, created } = await ensure_path(api, account_id, segments);
    if (created) await notify_result(api, `Created the folder ${folder.path}.`, scope.window_id);
}
