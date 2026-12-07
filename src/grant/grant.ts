// The grant page. The command `permissions.grant` opens it with the permission in the query. The button asks Thunderbird, which accepts the request only from a click.

import { COPY, OUTCOME_TEXT, ask_for_permission, permission_of_search } from "./model.ts";
import type { GrantApi } from "./model.ts";

declare const messenger: GrantApi;

const permission = permission_of_search(location.search);
const button = document.getElementById("grant") as HTMLButtonElement;
const outcome = document.getElementById("outcome") as HTMLElement;

if (permission === undefined) {
    (document.getElementById("title") as HTMLElement).textContent = "Nothing to grant";
    (document.getElementById("explanation") as HTMLElement).textContent = "Run :permissions.grant with the name of a permission, and the command line completes the names.";
    button.hidden = true;
} else {
    const copy = COPY[permission];
    (document.getElementById("title") as HTMLElement).textContent = copy.title;
    (document.getElementById("explanation") as HTMLElement).textContent = copy.explanation;
    // No await before the request: the click must still count as the user action.
    button.addEventListener("click", () => {
        ask_for_permission(messenger, permission).then((result) => void (outcome.textContent = OUTCOME_TEXT[result]), console.error);
    });
    button.focus();
}
