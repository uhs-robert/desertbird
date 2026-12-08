// The label and one-line summary of each setting, shown on the options page. A missing entry is a compile error.

import type { SettingName } from "./settings.ts";

export type SettingHelp = { label: string; summary: string };

export const SETTING_HELP: Record<SettingName, SettingHelp> = {
    message_scroll_step_px: { label: "Scroll step in a message", summary: "How far one press of the scroll down or scroll up key moves a message. Raise it to read faster, or lower it for finer steps." },
    which_key_delay_ms: { label: "Wait before the which-key panel opens", summary: "How long DesertBird waits before the which-key panel lists the keys you can press next. Lower it to get help sooner, or raise it if the panel gets in your way." },
    toast_ms: { label: "How long messages stay", summary: "How long a message, such as a confirmation, stays at the bottom right of the window. Raise it if messages go away before you finish reading." },
    toast_error_ms: { label: "How long errors stay", summary: "How long an error message stays at the bottom right of the window. Raise it if you need more time to read why something failed." },
    which_key_border: { label: "Which-key panel corners", summary: "The shape of the corners of the which-key panel. By default the look of the panels decides. Name a shape to match your other programs." },
    which_key_skip: { label: "Keys that skip the which-key panel", summary: "The which-key panel stays closed after these keys. Add a key here once you know its commands by heart." },
    layout_fallback: { label: "Keys on a non-Latin keyboard layout", summary: "DesertBird does not read this setting yet, so it changes nothing. A letter key with Ctrl, Alt or Meta already follows the physical key on any layout." },
    mode_indicator: { label: "When the mode label shows", summary: "The mode label at the start of the status bar names the current mode, such as NORMAL. Hide it in normal mode, or turn it off, if you find it distracting." },
    mode_indicator_style: { label: "Look of the mode label", summary: "How the mode label in the status bar shows the mode: as colored text or in a colored box. Pick the one you see faster." },
    notify_new_mail: { label: "Desktop notifications for new mail", summary: "DesertBird shows a desktop notification when new mail reaches an Inbox, and a click opens the message. Thunderbird's own new mail alert stays as it is." },
    notice_show_subject: { label: "Show subjects in reminders", summary: "The notice for a returned snoozed message and the follow-up reminder name the subject of the message. Turn it off if others can see your screen." },
    theme: { label: "Color theme", summary: "The colors of everything DesertBird draws, such as the command line, hints and the mode label. Light or dark follows the theme of Thunderbird." },
    ui_style: { label: "Look of the panels", summary: "The shapes, lines and fonts of the command line, the which-key panel, messages and the options and help pages. The color theme sets their colors." },
    external_editor: { label: "Edit messages in an external editor", summary: "The external editor key in a compose window opens the message in your own text editor. DesertBird writes the text back when the editor closes." },
    compose_send: { label: "Send from compose normal mode", summary: "The send key sends the message from the normal mode of a compose window. While this setting is off, that key does nothing." },
    cmdline_prompt: { label: "Mark before the command line", summary: "The mark shown before the text you type on the command line. Change it to the style you know from your editor or shell." },
    statusbar_widgets: { label: "Status items on the command line", summary: "The items on the right of the command line, such as the current folder. Remove the ones you do not need." },
    hint_letters: { label: "Letters for hint labels", summary: "The letters that label links, buttons and other targets when you press the hint key. Change them to letters that are easy to reach on your keyboard." },
    bridge: { label: "Bridge to outside programs", summary: "Programs outside Thunderbird, such as a desktop bar or the desertfox command line tool, can run some commands and see the current mode. Turn it on if you use such a program." },
    bridge_share_headers: { label: "Share message headers over the bridge", summary: "Programs on the bridge can read the sender, subject and date of your messages. Turn it on to list mail from outside Thunderbird." },
    bridge_share_bodies: { label: "Share message text over the bridge", summary: "Programs on the bridge can read the text of a message. Turn it on to read mail from outside Thunderbird." },
    bridge_share_attachments: { label: "Share attachment names over the bridge", summary: "Programs on the bridge can list the names, sizes and types of the attachments of a message, but never their contents." },
    bridge_share_folders: { label: "Share folders over the bridge", summary: "Programs on the bridge can list your folders with their unread and total counts. Lists of messages and moves need it too." },
    bridge_share_contacts: { label: "Share address books over the bridge", summary: "Programs on the bridge can search your address books for names and email addresses. Turn it on to complete addresses from outside Thunderbird." },
    bridge_allow_drafts: { label: "Let the bridge save drafts", summary: "Programs on the bridge can write a new message or a reply and save it to Drafts. DesertBird never sends it." },
    bridge_allow_actions: { label: "Let the bridge archive, trash and move mail", summary: "Programs on the bridge can archive, trash or move messages after you answer yes to a prompt in Thunderbird." },
};
