// The label and one-line summary of each setting, shown on the options page. A missing entry is a compile error.

import type { SettingName } from "./settings.ts";

export type SettingHelp = { label: string; summary: string };

export const SETTING_HELP: Record<SettingName, SettingHelp> = {
    message_scroll_step_px: { label: "stub label", summary: "stub summary" },
    which_key_delay_ms: { label: "stub label", summary: "stub summary" },
    toast_ms: { label: "stub label", summary: "stub summary" },
    toast_error_ms: { label: "stub label", summary: "stub summary" },
    which_key_border: { label: "stub label", summary: "stub summary" },
    which_key_skip: { label: "stub label", summary: "stub summary" },
    layout_fallback: { label: "stub label", summary: "stub summary" },
    mode_indicator: { label: "stub label", summary: "stub summary" },
    mode_indicator_style: { label: "stub label", summary: "stub summary" },
    notify_new_mail: { label: "stub label", summary: "stub summary" },
    notice_show_subject: { label: "stub label", summary: "stub summary" },
    theme: { label: "stub label", summary: "stub summary" },
    ui_style: { label: "stub label", summary: "stub summary" },
    external_editor: { label: "stub label", summary: "stub summary" },
    compose_send: { label: "stub label", summary: "stub summary" },
    cmdline_prompt: { label: "stub label", summary: "stub summary" },
    statusbar_widgets: { label: "stub label", summary: "stub summary" },
    hint_letters: { label: "stub label", summary: "stub summary" },
    bridge: { label: "stub label", summary: "stub summary" },
    bridge_share_headers: { label: "stub label", summary: "stub summary" },
    bridge_share_bodies: { label: "stub label", summary: "stub summary" },
    bridge_share_attachments: { label: "stub label", summary: "stub summary" },
    bridge_share_folders: { label: "stub label", summary: "stub summary" },
    bridge_share_contacts: { label: "stub label", summary: "stub summary" },
    bridge_allow_drafts: { label: "stub label", summary: "stub summary" },
    bridge_allow_actions: { label: "stub label", summary: "stub summary" },
};
