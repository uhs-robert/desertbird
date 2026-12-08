// The parent script of the `startpage` API: DesertBird's own page as Thunderbird's message pane start page, and that page shown on demand. The build wraps it in an IIFE and a footer defines the ExtensionAPI class `startpage`. Thunderbird loads it on the first call. The background makes one at every start, `holdStartPage` or the overlay's `releaseStartPage`, after the `start_page` setting.
// The restore at a disable, an uninstall or an update lives in `experiment/overlay.js`, which always loads, so this bundle needs no shutdown work.

import { guard } from "./platform.ts";
import { go_start_page, hold_start_page } from "./start_page.ts";
import { START_PAGE_PATH } from "../shared/protocol.ts";

interface StartPageContext {
    extension: { baseURI: { resolve(path: string): string } };
}

export function get_startpage_api(context: StartPageContext) {
    return {
        startpage: {
            holdStartPage: guard("startpage.holdStartPage", (): void => hold_start_page(context.extension.baseURI.resolve(START_PAGE_PATH))),
            goStartPage: guard("startpage.goStartPage", go_start_page),
        },
    };
}

export function shutdown(): void {}
