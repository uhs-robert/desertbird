import { ignore_refusal } from "../../shared/swallow.ts";
import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import type { CheckedArgs } from "../../../vendor/desertfox/command.ts";
import type { BodyFindReply, BodyFindRequest, BodyFindWordRequest, PagesApi } from "../../shared/protocol.ts";
import type { HandlerScope } from "./message.ts";

export interface MessageFindApi {
    pages?: Pick<PagesApi, "find"> | undefined;
    tabs: {
        query(query: { windowId: number; active: true }): Promise<{ id?: number }[]>;
        sendMessage(tab_id: number, message: BodyFindRequest | BodyFindWordRequest): Promise<BodyFindReply | undefined>;
    };
}

/** Finds in the front tab of the window. The window handler (`pages.find`) finds in a message tab or a message window. Any other tab, the mail tab's reading pane and DesertBird's own pages among them, gets the request through its body script. The finder highlights and scrolls. */
async function find_in_front_tab(scope: HandlerScope<MessageFindApi>, request: { pattern: string } | { backwards: boolean }): Promise<BodyFindReply> {
    const chrome_reply = await scope.api.pages?.find({ windowId: scope.window_id, ...request });
    if (chrome_reply) return chrome_reply;
    const [tab] = await scope.api.tabs.query({ windowId: scope.window_id, active: true });
    if (tab?.id === undefined) throw new RuntimeRefusal("This window has no message to search.");
    // A tab with no message has no body script, and the send then fails because nothing receives it.
    const reply = await ignore_refusal(scope.api.tabs.sendMessage(tab.id, "pattern" in request ? { type: "body.find", ...request } : { type: "body.find", source: "word", ...request }));
    if (reply === undefined) throw new RuntimeRefusal("No message is shown to search.");
    return reply;
}

export async function find_in_message(scope: HandlerScope<MessageFindApi>, args: CheckedArgs): Promise<void> {
    const pattern = args["pattern"] as string;
    if (!(await find_in_front_tab(scope, { pattern })).found) throw new RuntimeRefusal(`"${pattern}" is not in the message.`);
}

/** Finds the whole word of the selection (after `/` the current match) in the direction of the key. Without one it refuses, since a message has no caret to take a word from. */
export async function find_word_in_message(scope: HandlerScope<MessageFindApi>, args: CheckedArgs): Promise<void> {
    const reply = await find_in_front_tab(scope, { backwards: args["direction"] === "backward" });
    if (!reply.word) throw new RuntimeRefusal("Select a word or find one first.");
    if (!reply.found || reply.other === false) throw new RuntimeRefusal(`"${reply.word}" has no other match.`);
}
