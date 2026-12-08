// The entry of the `messageDisplayScripts` bundle: it runs in each message document, in the message pane, a message tab and a message window.

import { start_body_script } from "./body_keys.ts";
import type { BodyRuntime, BodyStorage, BodyWindow } from "./body_keys.ts";
import { ignore_refusal } from "../shared/swallow.ts";

declare const browser: { storage: { local: Pick<BodyStorage, "get">; onChanged: BodyStorage["onChanged"] }; runtime: BodyRuntime };

// Only the background can tell a message window, which runs the message mode keys, from a tab, and only it holds the `]` or `[` hold a step handed over. The keys go live with its first answer. A background that is still starting cannot answer, so the document starts on the message keys and the question repeats each second for 30 s.
const ask_tree = () => ignore_refusal(browser.runtime.sendMessage({ type: "body.tree" }));
// A background that takes the question and never answers must not leave the document with no keys, so the wait ends after FIRST_TREE_WAIT_MS as if it could not answer.
const FIRST_TREE_WAIT_MS = 500;
const first_ask = ask_tree();
const first_tree = Promise.race([first_ask, new Promise<undefined>((resolve) => setTimeout(resolve, FIRST_TREE_WAIT_MS))]);
start_body_script(window as unknown as BodyWindow, { get: (key) => browser.storage.local.get(key), onChanged: browser.storage.onChanged }, browser.runtime, undefined, undefined, (action) => browser.runtime.sendMessage({ type: "body.hints", action }) as Promise<number>, first_tree)
    .then(async (use_tree) => {
        let answer = await first_tree;
        // The background took the share of a handed-over hold with the first question, so an answer after the wait still counts.
        if (!answer) void first_ask.then((late) => late && !answer && use_tree((answer = late)));
        for (let tries = 29; !answer && tries--; ) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            const retried = answer ? undefined : await ask_tree();
            if (retried && !answer) use_tree((answer = retried));
        }
    })
    .catch((error: unknown) => console.error("desertbird message keys:", error));
