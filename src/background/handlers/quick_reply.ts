import { RuntimeRefusal } from "../../../vendor/desertfox/command.ts";
import type { CheckedArgs } from "../../../vendor/desertfox/command.ts";
import type { QuickReplyStore } from "../quick_reply_store.ts";
import { details_with_text } from "../compose_insert.ts";
import type { ComposeDetails } from "../compose_insert.ts";
import { newest_with_identity } from "./compose.ts";
import type { HandlerScope, MessageApi } from "./message.ts";

export interface QuickReplyApi extends MessageApi {
    compose: MessageApi["compose"] & {
        getComposeDetails(tab_id: number): Promise<ComposeDetails>;
        setComposeDetails(tab_id: number, details: { body?: string; plainTextBody?: string }): Promise<void>;
    };
    quick_replies: QuickReplyStore;
}

export async function reply_with(scope: HandlerScope<QuickReplyApi>, args: CheckedArgs): Promise<void> {
    const slot = Number(args["slot"]);
    const text = (await scope.api.quick_replies.read_slot(slot)).replace(/\r\n?/g, "\n");
    if (text.trim() === "") throw new RuntimeRefusal(`Quick reply ${slot} is empty. Write it on the Settings page.`);
    const { message, identity_id } = await newest_with_identity(scope);
    const tab = await scope.api.compose.beginReply(message.id, "replyToSender", { identityId: identity_id });
    const tab_id = tab?.id;
    if (tab_id === undefined) throw new RuntimeRefusal(`The reply opened, but quick reply ${slot} could not be added to it.`);
    const details = await scope.api.compose.getComposeDetails(tab_id);
    await scope.api.compose.setComposeDetails(tab_id, details_with_text(details, text));
}
