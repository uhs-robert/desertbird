// The start page. Thunderbird shows it in the message pane of the mail tab while the `start_page` setting is on.

import { follow_theme } from "../shared/follow_theme.ts";
import { follow_ui_style_pages } from "../shared/follow_ui_style_pages.ts";

follow_ui_style_pages(follow_theme());
