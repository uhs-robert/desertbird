# Bridge, add-on side

The add-on's end of the native bridge host. A program outside Thunderbird, such as a desktop bar or a CLI, talks to the host over its socket. The host talks to the add-on over one `connectNative` port named `desertbird_bridge`. The add-on is the trust boundary: it holds the setting, the never-list and the validator. The host only forwards.

| File | Role |
| --- | --- |
| `run.ts` | The one path a `run` takes: the first word against the bridge rules, then the parse, the rules again, `check_args`, and `router.route` in the last focused main window, for a compose command the window `compose_target.ts` picks, and for a message command the window `message_target.ts` picks. Also `list_bridge_commands`, the commands `run` accepts |
| `focus_record.ts` | The last focused windows per type (main, message, compose), recorded in session storage from `windows.onFocusChanged`. A closed window is skipped when the record is read. Every target below and the last focused main window read it |
| `compose_target.ts` | Which compose window a compose command acts on: the last focused one from the focus record, else the only open one |
| `message_target.ts` | Which window a message command acts on: the last focused main or message window whose front tab shows one message |
| `compose_read.ts` | The `compose` read frame: the target compose window's recipients, subject, format, own text and quote, with a revision token. `compose_plain_split.ts` (in `src/background/`) finds the own text in a plain body, `user_part()` of `compose_markdown.ts` in an HTML one |
| `compose_set.ts` | The `compose_set` write frame behind `bridge_allow_drafts`: replaces the own text of the target compose window in place when the revision still matches, using the read's split (`compose_read.ts`). It never saves or sends |
| `attachment_file.ts` | The `attachment` read frame: every check before and after the content read, the slot and deadline of a read, and the base64 |
| `attachment_ref.ts` | The `ref` of a listed attachment or linked document and the random value behind it |
| `message_links.ts` | The scan behind `links`, `pictures` and `linked_documents`: parses the HTML of a message and sorts its links and pictures. It loads nothing |
| `reads.ts` | The eight read frames, each behind its own settings: `folders`, `messages`, `message`, `linked_document`, `attachments`, `attachment` (answered by `attachment_file.ts`), `contacts` and `compose` (answered by `compose_read.ts`). It cleans every string a sender controls and refuses an encrypted body |
| `confirm.ts` | The y or n prompt a write waits on: `request_confirm` resolves `yes`, `no`, `timeout` or `busy`. One request at a time, in memory only. It mounts the command line surface in the last focused main window, and only that page's `confirm.answer` with the prompt's token counts |
| `draft_read.ts` | The `draft_show` read frame behind `bridge_allow_send`, the revision of a saved draft and the blockers that rule one out, and the lookup of the version a `draft` frame saved. It never sends |
| `send.ts` | The `send` frame behind `bridge_allow_send`: every check before and after the prompt, the prompt's lines, the one send at a time, and the answer. Thunderbird sends through the hidden window of the `sendwin` Experiment |
| `send_ledger.ts` | The record of sent and maybe sent drafts in `storage.local` (`desertbird_bridge_sends`), so that no draft goes out twice |
| `drafts.ts` | The `draft` frame behind `bridge_allow_drafts`: checks every field, picks the identity, saves it to Drafts through the hidden compose window of the `draftwin` Experiment, or through a visible one where that does not work, and checks the recipients it was saved with. It never sends. `in_progress` tells `run.ts` that an open compose window may be a draft's own, and `takes_focus` tells `focus_record.ts` that a visible one may hold the focus |
| `acts.ts` | The `act` frame behind `bridge_allow_actions`: archive, trash or move, after a yes on the confirm prompt unless `bridge_confirm_actions` lets the request run without one, through the same handlers as the keys, so `u` reverses it. It never deletes |
| `port.ts` | The port: connect while `bridge` is on, the `ready` handshake, the backoff, the answers to `list`, `run` and `state`, and the `mode` frames |

## Setup

The bridge needs the DesertFox host and its `desertbird_bridge.json` manifest. A new host install writes it. An existing DesertFox user gets it only by running `host/install.sh` again or by running `:native.update` in Firefox. The automatic host update does not add it. Then turn `bridge` on in the Settings page, or pick a preset there or with `:bridge off|read|all`. The `desertfox` CLI talks to Thunderbird only with `--app thunderbird`, for example `desertfox --app thunderbird run step.unread`.

## Rules

- `bridge` (default `false`) gates everything. While it is off, `connectNative` is never called. While it is on, `permissions.contains` for `nativeMessaging` runs before each connect. A missing grant means no connect, one console warning and one notice that names `:permissions.grant nativeMessaging`, and the next change of the setting or a grant (`permissions.onAdded`) tries again, so the page of that command needs no restart. Turning it off closes the port and stops the retry timer. A `run` reads the stored setting again before it runs, so a frame that lands between the write and `storage.onChanged` is refused.
- A command runs when it is not on the never-list, has no `cli_closed` reason and runs in the background. The checks run in that order, so a never-listed command never shows a `cli_closed` text. A new command is open by default. It either gets a `cli_closed` reason, goes on the never-list, or is reviewed as safe to run with no person at the keys, because a `run` asks nobody. Chrome and message commands run on a key in the window. The background has no verb to start them, so the bridge refuses them. Four kinds of chrome command are the exception, from fixed tables in `run.ts`: `compose.focus` and `compose.close` start through the `composewin.act` verb, the 14 reading commands of a message (`message.scroll_down` to `message.find_prev`) start through the `pages.act` verb, and two kinds act in the front tab of the main window. The motions and selection (`motion.down`, `motion.up`, `motion.top`, `motion.bottom`, `visual.toggle`, `select.toggle`, the `KEYS_ACT_IDS` of `protocol.ts`) start through the `keys.act` verb and need the mail tab in front. The 12 page scrolls (`page.scroll_down` to `page.bottom`) start through `pages.act` and need another tab in front. The other chrome commands carry a `cli_closed` reason (`pane.resize_mode`, `mode.insert`, `mode.escape`, `menu.*`): each starts a mode or acts on a menu or field that a person must end.
- A command that needs a compose window (`compose.focus`, `compose.close`, `compose.save`) runs in a compose window, never the main window. The target is the compose window that had the focus last, while it is open. `windows.getLastFocused` ignores its `windowTypes` filter (measured on Thunderbird and Betterbird), so `compose_target.ts` records that window in session storage on each `windows.onFocusChanged`. A focus on any other window keeps the record, a closed window drops it, and a restart of the background page keeps it. While a draft saves through a visible window, the focus of that window is ignored, so a draft never replaces or erases the record. A hidden window never has the focus, so the focus of a compose window is then the user's own and counts. Nothing is recorded at start-up. With no record, a lone open compose window is the target. Otherwise the answer is `no compose window is open` or `several compose windows are open, focus one`. While a `draft` frame is queued or running, the answer is `a draft is being saved, try again in a moment`, because an open compose window may be the draft's own. The check runs before and after the lookup. A field jump enters insert mode as the key does. Close runs Thunderbird's `cmd_close`, so a changed draft still gets Thunderbird's Save, Cancel or Discard prompt, and the answer `ok` means the close was asked, not that the window closed. `compose.save` needs `bridge_allow_drafts`. `compose.send` is on the never-list, and `compose.edit_external` is closed, since it starts a program on the desktop. A window that closed between the lookup and the call answers `<id> failed`.
- A front tab command (a motion, `visual.toggle`, `select.toggle` or a `page.*` scroll) runs in the last focused main window from the same record, so a compose or message window in front does not hide it. It runs once, with no count, and never writes the `.` repeat. The check of the front tab reads only its type, which is no mail data: with the wrong kind in front the answer is `the front tab is not the mail tab` (a motion) or `the front tab is the mail tab` (a page scroll), and `no mail window is open` with no main window. `keys.act` and `pages.act` answer nothing, so a motion tells no one what the list holds. A motion marks the shown message read, as a key does. Visual mode and the pick live in the one runtime closure of `keys.js`, so a run and a key press share them. A motion answers `the thread list does not have the focus` when the folder pane or the reading pane has the focus and `another mode is active` while insert or resize mode runs in the window, and it ends a half-typed key sequence. A window that is gone or not hooked yet, or any other failure, answers `<id> failed`.
- A message command runs in the last focused main or message window whose front tab shows one message (a message tab, a message window, or the mail tab's pane). `windows.onFocusChanged` feeds the same record as for compose, and the check reads the front tab through `messageDisplay.getDisplayedMessages`, so a thread summary or several selected messages count as no message. The answers are `no message window is open`, `no message is shown` and `<id> failed` (a window that closed meanwhile, or a pane the chrome cannot read). A scroll in a window other than the one meant is harmless, so several windows never refuse. `pages.act` answers nothing, so `message.find_next` and `message.find_prev` tell no one whether the last find matched, and no sharing setting is needed. `hint.pick` stays on the never-list. The same record gives `last_focused_main_window` its answer, so a compose or message window in front does not hide the main window from the other commands. With nothing recorded (just after the application starts) the lookup falls back to `windows.getLastFocused` for a main window and to any open main or message window for a message command.
- The never-list wins over an open command. Groups `config`, `settings`, `native`, `permissions`, `clipboard` and `hint` (as an id prefix or a group file). `repeat.last` is on it because it replays any command a key ran. So are `mark.set`, `msg.undo`, every command that sends, deletes, moves or copies mail (`compose.send` among them), and every command that opens an address (`hint.pick`, `msg.open`, `msg.unsubscribe`, `app.open_page`, `help.open`).
- A refused command is refused on its first word, before its args are parsed. The parse and the validator read no dynamic value list. `list` gives a folder, tag or tab param only its `{ from }` source, so no folder name or tag leaves.
- A handler failure answers `<id> failed` and nothing more: its text can name a folder or a subject.
- The ok or failed answer itself tells whether a typed text matched mail, alone or through a step that reads the filtered list. So no caller text reaches a match against mail while the sharing settings are off: `search.message` and `search.threads` are on the never-list, `filter.set` takes no tag, `tab.switch` and `tab.move` take only a tab number, and `folder.open` takes only a special folder with no account. Some open commands need a setting, checked in `run.ts` before any lookup, with the fixed answer `<id> needs <setting> through the bridge`: `msg.tag` needs `bridge_share_tags` (the answer shows whether a tag exists), `filter.by` and `folder.create` need `bridge_share_folders` (the answer shows whether mail from a sender, or a folder, exists), and `compose.save` needs `bridge_allow_drafts` (it writes to Drafts, as the draft frame does). The key path never checks them.
- `msg.save_attachments` writes the files the `attachment` read sends, so a `run` of it needs `bridge_share_attachments` and `bridge_share_attachment_files`, with the refusal of that read. It saves nothing when any selected message is encrypted by either check of that read. The key and the command line check neither.
- `test/registry.test.ts` holds the snapshot of the reachable ids. A command that becomes reachable (new, or its `cli_closed` removed) fails it until it is reviewed and added.

## Confirm prompt

- One pending request. A second resolves `busy` at once and leaves the first alone. The entry holds the token, the window and the display list, never a message body.
- A send prompt shows other lines than an act, see Send.
- The list shows the action, the count, up to 10 subjects and senders through the reads' cleaner, cut to 80 characters, `and N more`, the target folder name and the line "Requested by a program outside Thunderbird".
- 30 s without an answer is `timeout`. No main window, no Experiment or a failed mount is `no`.
- An answer counts only from the command line page of the prompt's window (its address, compared as text), with the token made for the prompt, and at least 300 ms after the mount. No frame, registry command or other script has a way to answer.
- Every exit (an answer, the timeout, Escape in the chrome, a tab change, a closed window, a command line opening or closing in that window) settles the promise once, clears the timer and frees the slot. The surface is unmounted unless it is gone or being replaced. A background restart drops the prompt: the host call times out, and the old page closes on its next key.

## Backoff

A failed connect or a dropped port retries after 1 s. Each further failure doubles the wait, up to 60 s. A port that stayed up 10 s after `ready` starts the backoff over. At most one retry timer exists. A drop of a port that is no longer the current one does nothing. Each port's two listeners are removed when it closes, so a reconnect leaks none.

## Frames

Each frame is one JSON object. The host frames it with a 4-byte length on its stdin and stdout.

Host to add-on:

```json
{ "ready": true, "host_version": 1, "release_version": "..." }
{ "verb": "list", "request_id": 1 }
{ "verb": "run", "request_id": 2, "command": "pane.toggle folder" }
{ "verb": "state", "request_id": 3 }
```

The add-on ignores every frame before `ready`, every frame without an integer `request_id`, and every other verb. `command` is a command line of at most 4096 characters. The `release_version` of the `ready` frame goes to `../host_version_store.ts`.

Add-on to host:

```json
{ "verb": "reply", "request_id": 1, "ok": true, "commands": [{ "id": "pane.toggle", "label": "Toggle a pane", "intent": "...", "params": [...] }] }
{ "verb": "reply", "request_id": 2, "ok": true }
{ "verb": "reply", "request_id": 2, "ok": false, "message": "msg.delete never runs through the bridge" }
{ "verb": "reply", "request_id": 3, "ok": true, "mode": { "id": "normal", "label": "NORMAL", "private": false, "tab_id": 7, "window_id": 3 } }
{ "verb": "reply", "request_id": 3, "ok": false, "message": "no mail window is open" }
{ "verb": "mode", "id": "visual", "label": "VISUAL", "private": false, "tab_id": 7, "window_id": 3 }
```

A `commands` row has `id` and `label`, and `name`, `aliases`, `intent`, `params` and `count` when the command has them. `mode` goes out after `ready` (its `id` is `normal`, `visual`, `insert` or `resize`), on each mode change the key runtime reports, and when a main window takes the focus. It names the last focused main window and its active tab. Thunderbird has no private windows, so `private` is always `false`.

## Reads

A saved draft has a read of its own, under Draft review. Each read needs `bridge` and the settings in the table, all off by default. The add-on reads the settings from storage at each request, never the host.

| Frame | Request fields | Setting | Reply |
| --- | --- | --- | --- |
| `folders` | none | `bridge_share_folders` | `folders: [{ id, name, path, account, unread, total }]`, `truncated` |
| `messages` | `folder` (an id from `folders`, at most 1024 characters), `limit` (1 to 200, default 50), `unread_only` | `bridge_share_headers` and `bridge_share_folders` | `messages: [{ id, from, subject, date, folder, read, flagged }]` newest first, `truncated`. `folder` is the opaque id, never the name |
| `message` | `id` (a positive integer) | `bridge_share_headers` and `bridge_share_bodies` | `message: { id, from, to, subject, date, content_type, body, untrusted: true, html_stripped, truncated, links, links_truncated, pictures }`. See Links and pictures |
| `linked_document` | `id`, and `ref` as `message` gave it | `bridge_share_headers`, `bridge_share_bodies` and `bridge_allow_link_downloads` | `url` (the whole address), `name` (a safe file name that ends in one of the document extensions). See Linked document |
| `attachments` | `id` | `bridge_share_attachments` | `attachments: [{ part, name, size, content_type, inline, ref }]`, `truncated`, `linked_documents`. `ref` is 32 lowercase hex characters. `inline` is true when the disposition says so or the HTML shows the part as a `cid:` picture, and missing when that is unknown |
| `attachment` | `id`, `part` and `ref`, as `attachments` gave them | `bridge_share_attachments` and `bridge_share_attachment_files` | `name`, `size` (the bytes of the file), `content_type`, `data` (the file as standard base64). At most 25 MiB |
| `contacts` | `query` (words of at least 2 characters each, at most 5 words and 100 characters), `limit` (1 to 20, default 20) | `bridge_share_contacts`, and the optional `addressBooks` permission | `contacts: [{ name, emails }]`, `untrusted: true`, `truncated`. Name and bare addresses only |
| `compose` | none | `bridge_share_bodies` and `bridge_allow_drafts` | `compose: { identity, to, cc, subject, format, own_text, quoted_text, untrusted_fields: ["to", "cc", "subject", "quoted_text"], truncated, revision }` |

- `compose` reads the window `compose_target.ts` picks. `identity` is the identity's address (empty when unknown), `to` and `cc` are strings (a mailing list or contact id entry is left out, at most 100), `format` is `plain` or `html`, `own_text` is what the owner wrote and `quoted_text` is the rest (cite line, quote, signature), both as text, cleaned, each cut at 64 KiB (`truncated`). `quoted_text` is mail a third party wrote, so the frame lists it in `untrusted_fields`, with `to`, `cc` and `subject`, which carry what a sender chose in a reply. The CLI draws the envelope around those fields and prints `own_text` and `identity` outside it. A plain forward starts at its `-------- Forwarded Message --------` line, and that line to the end is `quoted_text`. A reply or forward to an encrypted message is refused whole. `revision` is 32 hex characters, a SHA-256 prefix of To, Cc, subject, format and the body as Thunderbird holds it, so it changes when the owner edits any of them. Refusals: the target's `no compose window is open` and `several compose windows are open, focus one`, `a draft is being saved, try again in a moment`, `text on both sides of the quote`, `the compose window could not be read`, `the message being answered is encrypted, so its text never leaves Thunderbird`, and the gate text `compose sharing is off, set bridge_share_bodies and bridge_allow_drafts to true`.
- Bad fields, an unknown folder and an unknown message get fixed refusal texts that never echo the request.
- Every string a sender controls (from, to, subject, folder and account names, attachment names) loses its control and format characters, zero-width and bidirectional marks among them, and is cut to 512 characters. Attachment names go through `safe_filename`.
- `messages` needs folder sharing too: a folder id is the folder's path, so its answer to a guessed id would confirm a folder name.
- `contacts` uses `messenger.contacts.quickSearch` (the Manifest V2 call) on the address books on the device: `includeRemote` is `false`, so a name never goes to an LDAP server. A CardDAV book reports `remote: false` because it is a synced copy in a local database (`CardDAVDirectory` inherits `isRemote` as `false` from `AddrBookDirectory`), and the contacts API gives no way to tell it from a local book, so it is searched. The search runs on the local copy and sends nothing to the CardDAV server. It copies the display name and the first two addresses and nothing else, so no phone, address, note, photo or vCard can leave. An address that is not a bare `local@domain` is dropped, and so is a card with no address. Mailing lists are not returned. Every word of the query needs 2 characters, and a reply holds 20 rows at most, so the verb cannot dump the book in one call. A caller can still list names by many two-letter queries, which is why the setting is off by default. The `addressBooks` permission is optional and Thunderbird gives one grant for reading and changing contacts, so `test/no_address_book_write.test.ts` fails when a file of `src/` other than `reads.ts` and `native_permission.ts` names an address-book API (`contacts`, `addressBooks`, `mailingLists`, `provider`, `MailServices.ab`), and when `reads.ts` uses its `contacts` handle for anything but `quickSearch`. It guards against accidents, not against a hostile edit of those two files. A missing grant, an off setting and a short query each get a fixed refusal. The grant is checked at each request.
- `attachments` checks for encryption first, because `listAttachments` decrypts an encrypted message.
- `attachment` checks in this order: the fields, the settings, the message exists and is downloaded whole, it is not encrypted (before any call that decrypts), the part is in `listAttachments`, the message holds its file, it is not an attached message, the `ref`, the listed size, and once more that nothing in the message is encrypted, this time with decryption on. Then it reads the file, makes all the message checks and the `ref` again, checks the real size, and reads the settings once more, so a setting turned off during the read wins. The list check matters because `getAttachmentFile` returns any part it is asked for, the text of the message too, which `bridge_share_bodies` guards.
- The second encryption check is there because `getFull` with `decrypt: false` sees only the start of an attachment. A text attachment with a PGP message after some ordinary text passes the first check, and `getAttachmentFile` returns it decrypted. The second check reads only the decryption status and refuses unless it is `none`. The first check stays, so an openly encrypted message never reaches a call that decrypts.
- `ref` is a SHA-256 prefix over a random value and the id, Message-ID, author, date and subject of the message, and the part, name, size and type of the attachment. The random value lives in session storage and ends with the application. Message ids start from 1 again at each start, so an id kept from an earlier run can name another message, and its `ref` then fails. After a restart, a move or any change the caller lists again.
- The add-on works on one `attachment` read at a time. A second caller gets `another attachment is being read, try again in a moment` at once and does not wait. A read that takes 35 s answers `the attachment could not be read in time`, under the 40 s the host waits, and frees the slot, so a stalled server cannot block later reads. Thunderbird has no call to stop a fetch it has begun, so a new read can run beside that fetch. The old read stops when the fetch returns, before it encodes anything.
- The other `attachment` refusals: `no such message`, the text for an encrypted message, `only the headers of the message are downloaded, so its attachments cannot be read`, `no such attachment`, `the attachment was deleted from the message`, `the attachment was detached, so its file is not in the message`, `the attachment is a link, so its file is not in the message`, `the attachment has no file in the message`, `the attachment is a whole message, which cannot be saved`, `the message or attachment changed since it was listed, list the attachments again`, `the attachment is larger than 25 MiB` and `the attachment could not be read`.
- The `size` of a text attachment in the list counts characters, so it can be smaller than the `size` of the file.
- A body is the plain text part, else the HTML part turned into text by Thunderbird's own converter, which loads and resolves nothing. It keeps line breaks and tabs, loses other controls and format characters, and is cut at 64 KiB of UTF-8 at a code point.
- `getFull` runs with `decrypt: false`. A message with any part of type `multipart/encrypted`, `application/pkcs7-mime` or `application/pgp-encrypted`, a decryption status, or an inline `-----BEGIN PGP MESSAGE-----` is refused. Its body never leaves.
- A list reply over 900 KiB drops rows from its end and says `truncated`, so it stays under the host's 1 MiB cap. Only an `attachment` reply passes it, and the host allows that. `messages` reads every page of the folder and keeps only the newest `limit` rows so far, so it finds the newest mail of any folder with memory for one page plus `limit` rows.
- The CLI wraps a body in delimiters with a nonce it makes itself. The add-on makes no nonce.
- `list` never carries folder names or tags, whatever `bridge_share_folders` says: a dynamic param gives only its `{ from }` source.

### Links and pictures

A plain text body hides where a link leads and that a picture is there, so a message whose document is a link looks as if it had none. The `message` reply lists the links and counts the pictures of every HTML part, also when a plain part supplies `body`. A message with no HTML gives the web addresses in its plain text, with an empty `text`.

- `links` holds, in the order of the message, `{ kind: "document", text, host, url, matched_by, ref }` or `{ kind: "other", text, host }`. A link is a document when its visible text, a picture's `alt` in it, its `title` or its `download` ends in pdf, doc, docx, xls, xlsx, ppt, pptx, odt, ods or rtf (`matched_by: "text"`, and `text` is that label), or when the last part of its path or a value in its query does (`"address"`). Every other web link is `other`, and its address stays out. Links with another scheme, relative links and hosts longer than 253 characters are left out.
- `url` is the whole address after URL parsing, which leaves only plain ASCII. A redirect is not unwrapped, so `url` and `host` are the redirect's. A `url` over 4,096 characters is left out, never cut.
- `ref` names the link in this message, as an attachment's `ref` names a part, and dies with the session. Only a link that a download could save has one: https, with its `url`, and no user name or password in it. The `linked_document` frame takes it. It never matches an attachment.
- Links with the same address are one row. At most 50 documents and 50 others are listed, and `links_truncated` says that some are missing. A reply over 900 KiB drops links from the end, never the body.
- `pictures` counts `img` elements: `remote` (every one on a web server), `remote_tiny` (those of them declared at most 2 pixels wide or high, mostly trackers), `data` (written into the HTML) and `embedded` (parts of the message, which `attachments` lists). Pictures that only a style sheet names are not counted.
- A picture that the HTML names by a `Content-Location` address, and not by `cid:`, is not marked `inline` unless its disposition says so. It is still listed and can be saved.
- A link with no end tag runs to the next link, the end of its table cell or the end of the HTML, and its text with it.
- `linked_documents` in `attachments` is the number of linked documents, those past the limit included. It needs only `bridge_share_attachments`. The text and address of a link are part of the body and leave only with it.
- When the scan fails, only the headers of the message are downloaded, or its HTML has over 40,000 tags or 100,000 words and attributes, `links`, `links_truncated`, `pictures` and `linked_documents` are missing, and so is `inline` for a part whose disposition does not say inline. Missing means unknown, never zero or false. The limits are there because the HTML parser takes quadratic time on some hostile input, and the scan holds the background page. The slowest of about 40 hostile inputs within them took 3.2 s in headless Firefox.
- The HTML goes through `DOMParser` into a document with no window, which loads and runs nothing. The e2e piece `bridge/links` reads a message full of remote content and checks that its server gets no connection.

### Linked document

A `linked_document` read gives the address of one listed link to any program on the bridge socket that asks. It is there for the `desertfox` command line, which downloads the document. The add-on and the host make no request. The caller names the link by its `ref` and never by an address, so text in a mail cannot get an address fetched that the message does not hold as a link.

- The settings are read before the message and once more just before the address leaves, so a setting turned off during the scan wins.
- The message is scanned again for each request, by the scan behind `links`. A `ref` matches only a link that the scan would list with a `ref` now. A made-up `ref`, one of another message or of an attachment, one from an earlier session, and one whose link left the message or changed all get `no such document link in the message, read the message again`.
- `name` always ends in one of the document extensions, because the command line tells Word, Excel and similar files apart by it. It comes from what made the link a document: its label, else the last part of its path, else the value in its query (the last part of the path when that value is an address). It follows the rules for attachment names: one path segment, no control or format characters, at most 100 bytes, the extension kept. A name with nothing before the extension becomes `document`, as in `document.pdf`.
- The other refusals: `the request has a missing or bad field`, `no such message`, the text for an encrypted message, `only the headers of the message are downloaded, so its links cannot be read`, `the links of the message could not be read` (the scan failed or refused the HTML, so the link may still be there) and `link downloads are off, set bridge_share_headers, bridge_share_bodies and bridge_allow_link_downloads to true`. No refusal shows an address.
- No command on the bridge can change `bridge_allow_link_downloads`.

## Drafts

A `draft` frame needs `bridge` and `bridge_allow_drafts`, both off by default and read from storage at each request. Either off answers `off`. A draft writes to the mailbox and syncs to an IMAP server, so it has its own setting apart from the reads.

```json
{ "verb": "draft", "request_id": 5, "to": ["ann@example.org"], "cc": [], "subject": "...", "body": "...", "from": "me@example.org", "reply_to_id": 42, "format": "markdown" }
{ "verb": "reply", "request_id": 5, "ok": true, "id": 1840, "revision": "0123456789abcdef0123456789abcdef" }
{ "verb": "reply", "request_id": 5, "ok": false, "message": "bad address" }
```

| Field | Rule |
| --- | --- |
| `to` | 1 to 10 addresses, or 0 to 10 with `reply_to_id`. An empty list on a reply keeps the recipients Thunderbird picks |
| `cc` | Optional, 0 to 10 addresses |
| `subject` | At most 998 characters, no control characters. Format characters (zero-width and bidirectional marks) are removed |
| `body` | At most 64 KiB of UTF-8. It goes in as plain text, never as HTML. Line breaks and tabs stay, other controls and format characters go |
| `format` | Optional, only `"markdown"`; any other value is `bad_request`. Absent, the body is text as above. With it, an HTML identity gets the body rendered as Markdown (tables, emphasis, lists, headings, quotes, code, links) through the same allowlist as the external editor: DOM nodes only, no script, no `on*` or style attributes from the body (DesertBird sets its own fixed inline style on tables, cells and quotes afterwards: thin grey borders, padding, a bold header row, a grey bar on a quote), links only `http`, `https` and `mailto`, images only `http`, `https` or raster `data:`. Bare `https://` addresses still become links outside links and code. A plain-text identity keeps the Markdown source as text. A remote `http` or `https` image is kept, as in the external editor, so it loads when the draft is opened. A single line break inside a paragraph joins the lines (standard Markdown); a blank line starts a paragraph |
| `from` | Optional. It must equal an identity's address exactly, else `no such identity`. Without it a new draft takes the default identity and a reply the identity the original was addressed to, as the keys do |
| `reply_to_id` | Optional message id. It must resolve, else `no such message`. The draft is a reply to the sender, or to the Reply-To address when the message sets one |

- Each address is a bare `local@domain` with a dotted domain. A display name, a comma or a group is `bad address`, so one entry never carries more recipients past the cap.
- Any other field is refused, Bcc and attachments among them.
- Every check runs before the first compose call. Each refusal is a fixed text and never echoes the request.
- The reply is `ok` or a refusal. An `ok` carries the `id` and `revision` of the saved draft (see Draft review) and never the draft itself. Both are left out when the saved message cannot be found yet, as a late IMAP folder can cause, or cannot be read within 5 s. The draft is saved all the same.
- This frame never sends. It has no send call, and the add-on holds no `compose.send` permission. `test/bridge_drafts.test.ts` checks both. Sending a saved draft is the `send` frame.
- Saving needs the `compose.save` permission. Thunderbird has no other way to save a draft that it builds itself (threading, identity, Drafts folder). It is a required permission, so it is always granted.
- Thunderbird saves only from a compose window. The `draftwin` Experiment (`src/chrome/parent_draftwin.ts`) opens one that is never shown, `drafts.ts` fills it through the compose API, and `draftwin` saves it with no progress window. So the focus never moves and no key the user types reaches the draft. The window closes on every path.
- When `draftwin` is missing, this Thunderbird lacks a function it needs or the editor of the hidden window is not ready within 10 s, the draft goes through a visible window, as it did before. That is decided before anything is filled in and after the hidden window closed, so one request never leaves two drafts. The visible window takes the focus for a moment, and afterwards the add-on gives it back to the Thunderbird window that had it. When another program had the focus, it raises no Thunderbird window.
- Keys typed while a visible window is open can become a recipient at the save (`docs/thunderbird-behavior.md`). So after every save the add-on reads To, Cc and Bcc back and compares the addresses, not the names, with the request. A field the request leaves out must still hold what Thunderbird put there when the window opened: the recipients of a reply, or the Cc and Bcc an identity adds. On a difference it sets the right recipients, saves again in the same window, which replaces the draft, and checks once more. The check does not cover the subject and the body, and an address typed into a visible reply before the window is first read counts as Thunderbird's own.
- A save counts as failed when Thunderbird's last word on it was a failed copy and no message reached the folder, as after "Don't Save". When a copy failed, a Retry then reported success and still no message arrived, the answer is that a draft may exist. With no failure and no message either way the answer is `ok`: an IMAP folder can report the message late, and a failure would invite a second draft. A visible window gives no such sign, so there a draft refused with "Don't Save" still answers `ok`.
- When a save fails, Thunderbird shows its own prompt (Save, Don't Save, Retry), which takes the focus. The draft waits for the answer, and at the end of its time the prompt closes with the hidden window, as "Don't Save" does.
- Drafts run one at a time, so there is never more than one hidden window.
- A draft has 30 s, the hidden and the visible window together, and then frees the next one. The hidden window closes, and no save starts after that. A visible window stays open, because closing it could drop the draft, so check Drafts before a retry there.

| Answer | What is in Drafts |
| --- | --- |
| `the draft could not be saved` | Nothing |
| `timed out` | Nothing. After a visible window: perhaps a draft, and the window is still open |
| `the save did not finish in time, so a draft may exist: check Drafts before trying again` | Perhaps a draft |
| `a draft was saved but its recipients could not be confirmed, so check it in Drafts and delete it if they are wrong` | A draft, perhaps with wrong recipients |

## Draft review

A `draft_show` frame reads one saved draft as it has to be seen before it is sent. It needs `bridge`, `bridge_allow_send`, `bridge_share_headers` and `bridge_share_bodies`, read from storage before the read and again before the reply. It sends nothing.

```json
{ "verb": "draft_show", "request_id": 7, "id": 1840 }
{ "verb": "reply", "request_id": 7, "ok": true, "draft": { "id": 1840, "revision": "0123456789abcdef0123456789abcdef", "from": "Robin <me@example.org>", "to": ["dana@example.org"], "cc": [], "bcc": [], "reply_to": [], "subject": "...", "attachments": [{ "name": "agenda.pdf", "size": 49152 }], "body": "...", "truncated": false, "untrusted": true } }
```

- `revision` is the first 32 hex characters of a SHA-256 over the raw message without its `X-Mozilla-Status`, `X-Mozilla-Status2` and `X-Mozilla-Keys` lines, which Thunderbird rewrites when a message in a local folder is read, flagged or tagged.
- `blocker` is there when the draft cannot be sent: it is not in a Drafts folder, is encrypted or signed, has no recipient or more than 20, has a recipient (Reply-To included) that is not a bare address with a dotted domain, such as a mailing list, has a newsgroup, more than 10 attachments, no subject or one over 512 characters, more than 100 Reply-To addresses, a body over 256 KiB, or a sender that matches no identity. The sender matches when there is one, and either an identity has that address or the draft names one of the identities in `X-Identity-Key`, so a From customized on a known identity passes.
- `body` of an HTML draft is its HTML part as text, with `<address>` after each link whose text is not its address and `[picture: address]` for each picture. A picture shows its web addresses, `srcset` included. Without one it reads `embedded` or names the kind of address, never a local path. A plain draft gives its text. Not shown: a picture that only CSS or a `background` attribute names, the `<base>` that a relative address resolves against, the `action` of a form and the links of an SVG.
- The message is hashed before and after its content is read. When the two differ it is read once more.
- A message outside a Drafts folder and an encrypted draft give their blocker with every other field empty.
- Each string loses its control and format characters. A sender name that holds address punctuation is quoted. The body is cut at 256 KiB of UTF-8 and the address lists at 100 entries, and `truncated` says so.
- The refusals: `draft review is off, set bridge_allow_send, bridge_share_headers and bridge_share_bodies to true`, `no such message`, `the draft could not be read`, `the draft changed while it was read` and `the request has a missing or bad field`.

## Send

A `send` frame sends one saved draft at the revision a `draft_show` or `draft` answer gave. It needs `bridge` and `bridge_allow_send`, and a `y` in Thunderbird each time. No setting skips the prompt, and `bridge_confirm_actions` does not apply.

```json
{ "verb": "send", "request_id": 8, "id": 1840, "revision": "0123456789abcdef0123456789abcdef" }
{ "verb": "reply", "request_id": 8, "ok": true, "outcome": "sent" }
{ "verb": "reply", "request_id": 8, "ok": false, "outcome": "not_sent", "message": "denied" }
```

| `outcome` | Meaning |
| --- | --- |
| `sent` | The mail server took it. The Sent copy, the replied mark and the removal of the draft are Thunderbird's |
| `sent_no_copy` | The mail server took it and no Sent copy was confirmed. When the copy failed, Thunderbird has already removed the draft and asks what to do, so the window and its question stay for the user. When the copy did not end in 60 s, the window shows with no question, and the draft can still be in Drafts. It is refused as already sent either way |
| `not_sent` | Nothing left. The caller may try again |
| `unknown` | It may have left. The window shows, and the draft is refused from then on |

- Every refusal carries `not_sent`, also the ones before the draft is read. An error that says nothing about the mail is `unknown`.
- Refused before the prompt: a bad field, a setting off, another send under way, a draft that is in the record, a draft that cannot be read, has a `blocker` or another revision, a reminder about an attachment, Thunderbird offline, no outgoing server, the draft open in a compose window, an identity that signs or encrypts, another window in front, another prompt.
- The prompt has one line for each address (`From`, `To`, `Cc`, `Bcc`, `Reply-To`), the address first because a name can imitate one, then the subject cut at 200 characters, the attachments with their sizes, and a line each for a business card, a return receipt and a delivery notification (from the draft's `X-Mozilla-Draft-Info`). No other line is cut, none is left out, and a wrapped one is indented. While the window has no room for all of them the page says so and ignores `y`. Toasts wait while such a tall prompt shows.
- The revision is checked before the prompt, after the `y`, and once the window has loaded. The settings are read again at the last two. The sender, addresses, subject, attachments and options in the window must be the ones of the prompt, else the answer is that Thunderbird would send the draft differently. A later change of any of them stops the send too, up to the moment Thunderbird builds the message.
- The text of the message is not compared again. Another add-on that edits messages at send time can still change it, as with any send.
- One send at a time, from its first check to its end, held here and not by the host, which frees its slot when the caller leaves. A `y` after the caller left still sends.
- The record is written before Thunderbird is asked to send. A send that surely failed removes it. One left as `sending` by a restart counts as maybe sent. It matches by revision or Message-ID. Saving the draft again gives both anew, which is the way to send it after all.
- All reads together have to end 48 s after the request, so that the 60 s of the send fit into the 110 s the host waits. After that nothing is sent.
- While the hidden window is open, the compose commands and the `compose` and `compose_set` frames answer as they do during a draft save, so no program changes the message on its way.
- What counts as sent, and when the window shows: see "Send window bundle" in [`docs/design.md`](../../../docs/design.md).

## Compose set

A `compose_set` frame replaces the owner's own text in the open compose window. It needs `bridge` and `bridge_allow_drafts`, read from storage at each request (either off answers `off`), and no prompt: the revision check is the guard.

```json
{ "verb": "compose_set", "request_id": 9, "revision": "0123456789abcdef0123456789abcdef", "body": "...", "to": ["ann@example.org"], "cc": [], "subject": "...", "format": "markdown" }
{ "verb": "reply", "request_id": 9, "ok": true, "revision": "fedcba9876543210fedcba9876543210", "previous_own_text": "..." }
```

| Field | Rule |
| --- | --- |
| `revision` | Required, 32 lowercase hex characters, the one a `compose` read returned |
| `body` | Required, the draft frame's limits (64 KiB, controls and format characters removed). It may be empty |
| `to`, `cc` | Optional, 0 to 10 bare addresses, as in a draft. Given, they replace the field. Absent, the field is left alone |
| `subject` | Optional, as in a draft |
| `format` | Optional, only `"markdown"`, as in a draft. An HTML window gets the allowlisted nodes, a plain window keeps the source as text |

- The target window, the busy check and the split of own text from quote come from the `compose` read (`compose_read.ts` `snapshot`), so the same refusals apply: `no compose window is open`, `several compose windows are open, focus one`, `a draft is being saved, try again in a moment`, `text on both sides of the quote`, `the compose window could not be read` and the encrypted-source refusal.
- Own text is replaced where it is, above or below the quote. The quote, signature and forwarded message are not rewritten. An HTML body is set as DOM nodes (a `div` per line from `textContent`, bare `https://` addresses as links, or the Markdown nodes), never as a string of HTML. An empty reply gets the text at the cursor line: on top when the body opens with blank lines above the quote, below the quote otherwise.
- The window is read, compared with `revision`, and read again just before `setComposeDetails`. A revision that differs, a window that is no longer the target, or a draft that started in between answers `the draft changed since it was read` or the busy text, and nothing is set. A read whose own text was cut at 64 KiB answers `the own text is over 64 KiB, so it was read cut off and is not replaced`.
- The reply carries a `revision` read back from the window after the set (setting a body and reading it back is not the identity), and `previous_own_text`, the text that was replaced, as the `compose` read would have returned it. An HTML window loses its Ctrl+Z history on a set, so a caller restores the old text with another replace. Other refusals: `the text could not be set`, `the text was set, but the window could not be read again`, and the draft frame's `bad address`, `the subject is over 998 characters or holds a control character`, `the body is over 64 KiB` and `the request has a missing or bad field` (any other field, a bad revision).
- A plain-text reply written on top, with the signature above the quote, has no `-- ` line. The split takes the identity's own plain-text signature (`identities.get`, fetched before the re-read) and treats it as the signature only when its lines stand whole and exactly directly above the quote or forward, so it goes to `quoted_text` and a replace leaves it untouched. An HTML signature, a signature loaded from a file (the API gives no text) and a signature the owner edited in the window are not recognised: such a signature reads as own text and a replace removes it. This is a known limit.
- Keystrokes typed between the second read and the set are lost. The add-on cannot close that gap.
- Replaces run one at a time. The frame never saves and never sends.

## Acts

An `act` frame needs `bridge` and `bridge_allow_actions`, both off by default and read from storage at each request. A move also needs `bridge_share_folders`, because a `no such folder` answer would confirm a guessed folder id. Any of them off answers `off`.

```json
{ "verb": "act", "request_id": 6, "action": "move", "ids": [101, 102], "folder": "imap://user@example.org/Archive" }
{ "verb": "reply", "request_id": 6, "ok": true, "count": 2 }
{ "verb": "reply", "request_id": 6, "ok": false, "message": "denied" }
```

| Field | Rule |
| --- | --- |
| `action` | `archive`, `trash` or `move` |
| `ids` | 1 to 50 message ids, no id twice |
| `folder` | An id from the `folders` read, at most 1024 characters. Required for `move` and refused with the others. An account root, a saved search or a unified folder is `no such folder` |

- The fields are checked first, then the settings. Every id and the folder are found before the prompt. One missing id refuses the whole act with `no such message`, and nothing moves.
- The prompt mounts in the last focused main window, so an act that asks, with a compose or message window in front, answers `the mail window is not in front` and shows no prompt. Commands that need no prompt keep reaching the main window behind.
- While `bridge_confirm_actions` is on (the default), nothing moves without a yes on the confirm prompt (see above). `n` or Escape answers `denied`, the 30 s limit `timed out`, and a prompt already showing `busy`.
- While it is off, a request runs with no prompt and no check of the window in front. It still asks, the whole request, when any message has no Message-ID (undo could not find it again; the `md5:` id Thunderbird makes up counts as none) or any message of a move sits in another account than the target folder, or an account cannot be read. An archive is not checked for its account: Thunderbird picks the folder from the identity, which can be in another account or in Local Folders. Only a stored `false` skips the prompt. No bridge verb or command changes the setting.
- After an act with no prompt, a notice in the last focused main window gives the count of messages moved and says that `u` undoes it, or that it cannot when the undo entry does not hold every moved message (a move that failed part way keeps no entry).
- One act runs at a time, with or without a prompt. A second answers `busy`.
- Before the move, after the yes when there was a prompt, the settings are read and the messages found again. A setting turned off meanwhile answers `off` and moves nothing. A message moved by hand meanwhile is left out, and the reply is `moved <n> of <m>`.
- A message counts as moved only when it left its folder. A move that fails part way, an archive that skips a message (its identity has archiving off) and a message already in Trash all answer `moved <n> of <m>`.
- The prompt names the target folder with its account, as `Archive (Work)`.
- `archive` runs the handler of the archive key. `move` runs the move handler of the move command. `trash` moves each message to the Trash of its own account and never calls `messages.delete`, which deletes a message already in Trash for good. A message already in Trash stays there.
- Each act writes the same undo entry as the key, so `u` (`msg.undo`) moves the messages back. `msg.delete`, `msg.archive`, `msg.move` and `msg.undo` stay on the never-list: the frame does not run a registry command.
- The reply is `ok` with the count, or a fixed refusal. It carries no subject, sender or folder name.
