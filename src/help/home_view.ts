// The Home page: what the add-on is and where each page of the site starts.

import { el, page_link } from "../../vendor/desertfox/dom.ts";

export function home_page(): HTMLElement[] {
    const steps = el(
        "ul",
        undefined,
        el("li", undefined, page_link("Commands", "commands"), ": every command with its keys and usage."),
        el("li", undefined, page_link("Settings", "settings"), ": change the look, the keys and the behavior."),
        el("li", undefined, page_link("Quick Start", "quick-start"), ": learn the first keys."),
    );
    return [
        el("p", undefined, "DesertBird lets you use Thunderbird from the keyboard. You can move through folders and messages, reply, file and search without the mouse."),
        el("h2", undefined, "Start here"),
        steps,
    ];
}
