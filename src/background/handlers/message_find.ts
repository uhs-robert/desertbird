import { ignore_refusal } from "../../shared/swallow.ts";
import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import type { CheckedArgs } from "../../../vendor/desertfox/command.ts";
import type { BodyFindReply, BodyFindRequest, BodyFindWordRequest, PagesApi } from "../../shared/protocol.ts";
import type { HandlerScope } from "./message.ts";

export interface MessageFindApi {
    pages?: Pick<PagesApi, "find"> | undefined;
    runtime: { getURL(path: string): string };
    tabs: {
        query(query: { windowId: number; active: true }): Promise<{ id?: number; url?: string }[]>;
        sendMessage(tab_id: number, message: BodyFindRequest | BodyFindWordRequest): Promise<BodyFindReply | undefined>;
    };
}

/** The tab URLs of a web page and of another add-on's page, which the chrome finder searches and which the tab shows as a page and not a message. */
const WEB_URL = /^(https?|file|moz-extension):/;

/** Finds in the front tab of the window. The window handler (`pages.find`) finds in a message tab, a message window, the mail tab's reading pane and a web page tab. DesertBird's own pages get the request through their page script, so `pages.find` is skipped for them: its Gecko finder would not know the pattern the page script keeps for `n`. The finder highlights and scrolls. `noun` is what the refusals call the thing searched. */
async function find_in_front_tab(scope: HandlerScope<MessageFindApi>, request: { pattern: string } | { backwards: boolean }): Promise<{ reply: BodyFindReply; noun: string }> {
    const [tab] = await scope.api.tabs.query({ windowId: scope.window_id, active: true });
    const own = tab?.url?.startsWith(scope.api.runtime.getURL("")) === true;
    const noun = !own && WEB_URL.test(tab?.url ?? "") ? "page" : "message";
    const chrome_reply = own ? null : await scope.api.pages?.find({ windowId: scope.window_id, ...request });
    if (chrome_reply) return { reply: chrome_reply, noun };
    if (tab?.id === undefined) throw new RuntimeRefusal(`This window has no ${noun} to search.`);
    // A tab that is no own page runs no page script, and the send then fails because nothing receives it.
    const reply = await ignore_refusal(scope.api.tabs.sendMessage(tab.id, "pattern" in request ? { type: "body.find", ...request } : { type: "body.find", source: "word", ...request }));
    if (reply === undefined) throw new RuntimeRefusal(`No ${noun} is shown to search.`);
    return { reply, noun };
}

export async function find_in_message(scope: HandlerScope<MessageFindApi>, args: CheckedArgs): Promise<void> {
    const pattern = args["pattern"] as string;
    const { reply, noun } = await find_in_front_tab(scope, { pattern });
    if (!reply.found) throw new RuntimeRefusal(`"${pattern}" is not in the ${noun}.`);
}

/** Finds the whole word of the selection (after `/` the current match) in the direction of the key. Without one it refuses, since a message has no caret to take a word from. */
export async function find_word_in_message(scope: HandlerScope<MessageFindApi>, args: CheckedArgs): Promise<void> {
    const { reply } = await find_in_front_tab(scope, { backwards: args["direction"] === "backward" });
    if (!reply.word) throw new RuntimeRefusal("Select a word or find one first.");
    if (!reply.found || reply.other === false) throw new RuntimeRefusal(`"${reply.word}" has no other match.`);
}
