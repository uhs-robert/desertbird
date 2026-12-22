# Privacy policy

DesertBird collects no data. It has no account, no telemetry, no analytics and no ads. The developer receives nothing from your mail program.

This file is the privacy policy of the DesertBird add-on. The same text is the privacy policy on its addons.thunderbird.net page. It uses plain paragraphs and lists so it reads the same in both places.

## Nothing leaves your computer by itself

DesertBird makes no request to a remote server. It has no update server of its own, no fetch of its own and no hosts it contacts. All its scripts and pages are in the package. The two optional parts below talk only to programs on your own computer. One of those programs, the `desertfox` command line, contacts the server of a sender when another program asks it to download a linked document, and only after you turn on `bridge_allow_link_downloads` (see The optional bridge).

## What stays on your device

DesertBird keeps its settings, keymap, marks, quick replies, undo log, snoozes and reminders in Thunderbird storage on your device. It reads your folders, messages, tags and clipboard only to run a key you pressed or a command you typed. It sends none of that to a server.

## Requests you cause

- Opening a link from a message, or pressing `gu` to unsubscribe, opens the link in your default browser. That browser then loads the page, as for any link. DesertBird shows you the target first and never fetches or posts it itself.
- `gu` with a mailto link opens a prefilled compose window. You send it yourself.
- Saving attachments writes files to `Downloads/DesertBird/` on your disk. DesertBird never opens a saved file.
- Yank commands write to your clipboard. In vim editing of a compose window only a yank or delete into `"+` or `"*` does. From the body of an HTML message it writes the formatting and link addresses too. Text with a blocked image or with a background picture goes out as plain text, so the address of the picture stays in the message.
- `"+p` and `"*p` in vim editing read your clipboard when you press them. DesertBird never loads a remote image or background picture that the clipboard refers to, also when you allowed remote content for the mail you reply to. It puts the text in instead.
- DesertBird keeps the last text you copied with `"+` or `"*`, like the other vim registers, in memory until Thunderbird closes or the add-on stops.
- Notifications for reminders, snoozes and new mail show on your desktop. A subject and a sender can show on the lock screen and in the notification history of your desktop.

## The optional native host (Linux)

The native host is a helper program that you download and install yourself. It is the DesertFox host, a separate project, and is not part of this add-on. DesertBird holds the `nativeMessaging` permission as an optional permission. Thunderbird asks for it when you set `external_editor` or `bridge` to true on DesertBird's Settings page. Without it, nothing connects to the host.

The external editor sends the text of the message you are composing to the program you named in `editor.toml`, when you press `Ctrl+E`. The host writes that text to a scratch file (a temporary file the editor opens) in a folder that only you can write. It prefers `$XDG_RUNTIME_DIR/desertfox/editor`, which is usually memory-backed. When that folder is missing or not trusted, it uses `~/.cache/desertfox/editor`, which is on disk. The host deletes the scratch file when the editor closes and DesertBird has read the result. It deletes older files at the next editor start. Your editor keeps its own swap, backup and undo files where it puts them. The text stays on your computer.

## The optional bridge

The setting `bridge` is off by default. Nothing connects to the host while it is off. When it is on, programs on your own computer that connect to the bridge socket of the host (readable by your user only) can read the state of Thunderbird and run any command that is not closed to them. With nobody at the keys, that includes marking a message read, starring it, setting a reminder, tagging, marking a whole folder read, filtering the list, moving between tabs, closing a tab or a window, and moving the focus to a field of the last focused compose window or closing that window (Thunderbird still asks first about a changed draft). While the sharing settings below are off, no text a program sends is matched against your mail: `msg.tag` needs `bridge_share_tags` and `filter.by` needs `bridge_share_folders`. Commands that send mail, delete it, move or copy it, or open a link never run through the bridge. Archive, trash and move run only when `bridge_allow_actions` is on and you press `y` on a prompt in Thunderbird.

With `bridge` on and nothing else, a program sees the mode of the focused window, the ids of that window and its active tab and the list of allowed commands. Seven more settings, each off by default, let a program read mail or contacts. One of them, `bridge_share_tags`, also lets a program add or remove a tag. One more, `bridge_allow_link_downloads`, lets a program download a document that a message links to. Two more let a program write. The table lists what each one passes.

| Setting | What leaves Thunderbird for a program on your computer |
| --- | --- |
| `bridge_share_folders` | Folder names, paths, account names and unread and total counts |
| `bridge_share_headers` | Sender, subject, date and read and flagged state of up to 200 messages of one folder at a time. Needs `bridge_share_folders` on too |
| `bridge_share_bodies` | The text of one message, cut at 64 KiB. HTML turns into plain text. With it go up to 50 links to documents, each with its text and full address, up to 50 other links with their text and site only, and the number of pictures. An address can hold a token that opens the document for whoever has it. DesertBird opens no link and loads no picture to do this. An encrypted message is never sent. Needs `bridge_share_headers` on too |
| `bridge_share_attachments` | Attachment names, sizes and types, whether each shows inside the message, and the number of documents the message links to. The count is sent with `bridge_share_bodies` off too, and never the text or address of a link. The files need the next setting too |
| `bridge_share_attachment_files` | The content of one attachment at a time, at most 25 MiB. A program names an attachment from the list, and nobody is asked first. The program can save the content as a file anywhere your user can write. DesertBird does not track or delete that copy, and turning the setting off does not remove it. The attachments of an encrypted message are never sent, and neither is an attached message. It also lets a program run `msg.save_attachments`, which saves the attachments of the selected messages to Downloads, and saves nothing when one of those messages is encrypted. Needs `bridge_share_attachments` on too |
| `bridge_share_tags` | A program can add or remove a tag by name on the selected messages. The ok or failed answer shows whether a tag of that name exists |
| `bridge_share_contacts` | Name and email address of up to 20 contacts that match a search a program sends, from the address books on your device. LDAP books are not searched. A CardDAV book is a synced copy on your device and is searched, because Thunderbird gives an add-on no way to tell it from a local book. No phone, address, note, photo or mailing list. Needs the optional `addressBooks` permission |
| `bridge_allow_link_downloads` | The full address of one linked document at a time, and a file name from its text or address, for any program on the bridge that asks. It is meant for the `desertfox` command line, which downloads the document. With this setting on, the command line contacts the sender's server when a program asks for a download. DesertBird itself still contacts nobody. The request can tell the sender that the message was opened, when, and from which IP address. Nobody is asked first. A program names a link from the list of a message, and only an https link to a document that the message still holds is given, never an address the program supplies. The command line saves the file where the program says. DesertBird does not track or delete it. No address is given for an encrypted message. Needs `bridge_share_headers` and `bridge_share_bodies` on too. It is off by default |
| `bridge_allow_drafts` | With `bridge_share_bodies` on too, a program can read the open compose window: To, Cc, subject, format, the text you typed and the quote and signature, cut at 64 KiB each. A program that read it can replace the text you typed there, and set To, Cc and the subject, only while the window still holds what it read; it saves and sends nothing. A program can also save a draft in your Drafts folder, in the format of the identity you pick, or save the message of the last focused compose window there. You review it and press Send yourself. The answer holds no mail data |
| `bridge_allow_actions` | A program can ask to archive, trash or move up to 50 messages. Nothing happens until you press `y` on a prompt in Thunderbird that lists the messages. With `bridge_confirm_actions` turned off (it is on by default), the messages move at once and a notice gives their count. The prompt still shows when a message has no Message-ID or a move goes to another account. An archive goes to the archive folder of your identity without asking, also when that folder is in another account. `u` undoes it |

The host passes each answer to the program that asked and keeps none of it. Neither DesertBird nor the host sends any of it over the network. With `bridge_allow_link_downloads` on, the `desertfox` command line contacts a sender's server for each download a program asks for. Turn a setting off and DesertBird stops giving out the data at once. A download that is already running does not stop with the setting and can go on for up to 60 seconds, or a little longer if the name lookup is slow.

## Permissions

DesertBird asks Thunderbird for these permissions on install: read and change folders, messages, tags and drafts, run reminders (alarms), show notifications, store its own data, read the tab list, write the clipboard and save attachments to Downloads. It does not hold the permission to send mail. The key `gS` in a compose window sends the message only when you turn on the `compose_send` setting, and it uses Thunderbird's own send command with its checks. The bridge never sends mail. The `nativeMessaging` permission is optional and is asked for only as the section above says. The `addressBooks` permission is optional too. Thunderbird asks for it when you set `bridge_share_contacts` to true on DesertBird's Settings page. Thunderbird words it as read and change your address books, because it has no read-only form. DesertBird only searches contacts and never writes to an address book. A test limits which source files may name an address-book API at all. Thunderbird also shows "Have full, unrestricted access to Thunderbird and your computer" for the Experiment, the privileged part of the add-on. The Experiment takes a fixed list of requests and sends nothing to a server.

## Changes and contact

This file lives in the project repository and its history is public. Report a problem or ask a question at https://github.com/uhs-robert/desertbird/issues.
