# Measured Thunderbird and Betterbird behavior

This file records measurements of Thunderbird and Betterbird behavior that the design rests on. The code that produced them is in [`tools/measure/`](../tools/measure/README.md).

## Phase 0

Phase 0 answered these questions before design work:

- Where do plain keys work in the mail window, and which Thunderbird shortcuts can they cancel?
- Where does the overlay page mount?
- What does a round trip from chrome to the background cost?
- How fast does `messages.query` run on a large account?
- What do `tabs.remove` on the main tab and `mailTabs.setSelectedMessages` on a message in a collapsed thread do?
- Which API rows of the split table exist?

### Targets

| App | Version | Build | Source |
| --- | --- | --- | --- |
| Thunderbird ESR | 153.7.0esr | 20261110162734 | `https://archive.mozilla.org/pub/thunderbird/releases/153.7.0esr/linux-x86_64/en-US/thunderbird-153.7.0esr.tar.xz`, SHA-256 `dbdda16e00f09c5a61ddad607517014b9e3364bef3499a1a2f64f0a3e575bcb6` (the line in the release's `SHA256SUMS`, checked) |
| Betterbird | 153.7.0 (ESR base) | 20261110200555 | A system install, run from its own directory |

The floor is ESR 153. Both apps report `rv:153.0` and Thunderbird 153.7.0.

**Every result below came out the same on both apps.** The default thread list layout differs (a table in Betterbird, cards in Thunderbird). Timings differ by noise. Each scenario ran once per app in a fresh profile, so "the same" means the same in one run each. The key tests press each key 5 times.

### Setup

- Linux, Wayland. A headless `labwc` display that nothing shows on a real screen. `wtype` sent real key presses through the compositor's virtual keyboard, so each key is a trusted event with a real `code`. `grim` took the screenshots. The window is 1280x720.
- A new profile, a new `HOME` and no session bus for each scenario, started with `-profile <dir> -no-remote`. The profile holds Local Folders and generated mbox files. No mail server account exists and nothing goes over the network. The profile has one identity with no server, because compose fails without one (see Notes).
- The fixture: an Inbox of 60 messages (10 threads of 4 and 20 single messages, 33 unread) and 50 folders of 100 messages each, 5,000 in all, with 30 unread in each. One extra folder of one HTML message (`Html`) serves the message pane test. The query test on a large folder adds a folder of 10,000 messages to its own profile only. Every message has no attachment.
- A throwaway probe add-on: a MailExtension plus one Experiment, installed unsigned (`xpinstall.signatures.required` false, `extensions.experiments.enabled` true). The Experiment has typed verbs only: no eval, no free-string command and no free URL. It reports every `keydown` from its listeners, cancels keys on request, moves focus, reads the thread view and the process of the message pane, mounts overlays and runs the round trip loop.
- Each scenario runs as its own job in a fresh profile, so no state leaks from one scenario into the next. The probe asks a local server for each key press and screenshot. After each focus change it presses a bare Shift until a listener sees it (the settle step), so no measured key is the first press after the change.
- The probe profile sets `privacy.reduceTimerPrecision` to false and measures time with `ChromeUtils.now()` in the Experiment and `performance.now()` in the background page.

### Answers to the design's open questions

| Question | Answer |
| --- | --- |
| Where does the overlay mount? | In a remote `browser` element that the Experiment creates in a chrome document, in the main window or inside `about:3pane`. An extension-page iframe in `about:3pane` did not load. See Overlay mount. |
| Is `messages.query` for unread fast enough across 50 folders and 5,000 messages? | Not for a key press. See Unread queries for the numbers on 5,000 messages in 50 folders and on one folder of 10,000. |
| Does `tabs.remove` close the primary mail tab? | No. The call returns without an error and the tab stays, also when it is the only tab. |
| What does `mailTabs.setSelectedMessages` do with a message inside a collapsed thread? | It selects the message and opens the thread. The thread list grows by the thread's hidden rows. |

### Keys

The Experiment listened in three places: the top window in the capture phase (`top_capture`), the top window in the bubble phase (`top_bubble`) and the capture phase of the `about:3pane` and `about:message` windows. A scenario focuses a context, runs the settle step, resets the message, presses a key for real, then reads the message back through the API. "Acted" means the API showed a change in read state, flag, junk, tags, folder, selection, tab count or window count.

#### Where each listener sees a key

| Focus | `top_capture` | `about3pane_capture` | `top_bubble` | Content script |
| --- | --- | --- | --- | --- |
| Thread list (`about:3pane`, target `tbody`) | seen | seen | seen | none there |
| Folder tree (`ul#folderTree`) | seen | seen | seen | none there |
| Message pane document (`about:message` body) | seen | seen | seen | none there |
| Message body (`messagepane`, in the parent process, see Message pane process) | seen | seen | seen | seen (`messageDisplayScripts`) |
| Message in a tab | seen | not seen, the tab's own `about:message` listener sees it | seen | seen |
| Message in its own window | seen | not hooked | seen | seen |
| Compose body (editor document `about:blank?compose`) | seen | not hooked | seen | seen (`composeScripts`) |
| Compose To field (`input#toAddrInput`) | seen, target `input` | not hooked | seen | not hooked |
| Overlay browser with focus (see Overlay mount) | seen, target `browser` | not seen | seen | not applicable |

- The order of the listeners in a press that no listener cancelled was `top_capture`, `about3pane_capture` (when hooked), `aboutmessage_capture` (when the focus was in the message pane), `top_bubble`. The order comes from the Experiment's own clock stamp on each event. In the compose window it was `top_capture`, then `top_bubble`.
- The top window capture listener runs first for every window type and every focus. It is the one place that sees all keys.
- The chrome runtime has to skip a key when the target is an input (the To field, the quick filter) or the overlay's `browser`. The listener sees those keys too.
- Whether Thunderbird has acted on a key by the time `top_bubble` runs was not measured.

#### Cancelling Thunderbird's single-key shortcuts

Each key was pressed 5 times with no cancel and 5 times with a top window capture listener that calls `preventDefault` and `stopPropagation` for that key. Cells are "acted out of 5". All 5 cancelled presses were seen by `top_capture` and flagged as cancelled. On the thread list, a cancelled press never reached the `about:3pane` listener or `top_bubble`.

| Key | Thread list, no cancel | Message pane | Message tab | Message window | Cancelled, in every context |
| --- | --- | --- | --- | --- | --- |
| `m` | 5 of 5: toggles read | 5 of 5 | 5 of 5 | 5 of 5 | 0 of 5 |
| `s` | 5 of 5: stars | 5 of 5 | 5 of 5 | 5 of 5 | 0 of 5 |
| `j` | 5 of 5: marks junk | 5 of 5 | 5 of 5 | 5 of 5 | 0 of 5 |
| `a` | 5 of 5: archives to `Archives/2025` | 5 of 5 | 5 of 5 | 5 of 5 | 0 of 5 |
| `r`, `R` | 0 of 5 | 0 of 5 | 0 of 5 | 0 of 5 | 0 of 5 |

The thread list has these keys as well. Each ran 5 presses, with no cancel and with a cancel:

| Key | No cancel | Cancelled |
| --- | --- | --- |
| `f`, `b`, `n`, `p` | 5 of 5: select the next, previous, next unread and previous unread message | 0 of 5 |
| `1` | 5 of 5: sets the tag `$label1` | 0 of 5 |
| `Enter` | 5 of 5: opens the message in a new tab | 0 of 5 |
| `0`, `x`, `/`, `*`, `#`, `Space` | 0 of 5 | 0 of 5 |

- `a` archived without a dialog, and the first archive created `Archives` and `Archives/2025` in Local Folders.
- `r` and `R` did nothing in any context. Reply is not a plain-key shortcut in the default setup, so a plain `r` is free for DesertBird.
- A chrome cancel stopped every key that did anything, in all four contexts, and a cancelled key reached no content script.

#### Cancelling Thunderbird's chords

Each chord was pressed 5 times with no cancel and 5 times with a cancel. The cancel is a top window capture listener that calls `preventDefault` and `stopPropagation` for that chord (`ctrlKey` set and the same `key`). `wtype` sent a real Control press around the letter. Each context ran as its own job in a fresh profile, on both apps. Before each press the probe closed extra tabs and windows and reset and selected the message. It then refocused the context, set the clipboard to a marker and ran the settle step. "Acted" means a change in message state (read, flag, junk, tags, folder) or selection. A change in the tab list, window list, active window, focus, quick filter text or clipboard also counts. In the message pane, the probe selected the whole body text before each press, so `<C-c>` and `<C-x>` had a selection to act on. In the quick filter box, it set the text to `hello world` and selected all of it. Cells are "acted out of 5". The command name is the XUL `<key>` that fired its `command` event.

| Chord | Thread list, no cancel | Message pane | Quick filter text box | Cancelled, in every context |
| --- | --- | --- | --- | --- |
| `<C-o>` | 5 of 5: opens the message in a new tab (`key_openMessage`) | 5 of 5, the same | 5 of 5, the same | 0 of 5 |
| `<C-i>` | 0 of 5 | 0 of 5 | 0 of 5 | 0 of 5 |
| `<C-l>` | 5 of 5: forwards, a compose window opens and takes focus (`key_forward`) | 5 of 5, the same | 5 of 5, the same | 0 of 5 |
| `<C-j>` | 5 of 5: opens the Saved Files tab (`key_savedFiles`) | 5 of 5, the same | 5 of 5, the same | 0 of 5 |
| `<C-k>` | 5 of 5: moves focus to the global search bar (`key_quickSearchFocus`) | 5 of 5, the same | 5 of 5, the same | 0 of 5 |
| `<C-x>` | 0 of 5 | 0 of 5 | 5 of 5: cuts the text to the clipboard | 0 of 5 |
| `<C-c>` | 0 of 5 | 5 of 5: copies the selected body text | 5 of 5: copies the text | 0 of 5 |
| `<C-h>` | 0 of 5 | 0 of 5 | 0 of 5 | 0 of 5 |

- `top_capture` saw all 240 presses per app (8 chords, 3 contexts, 2 modes, 5 presses). No press arrived with `defaultPrevented` already set, so Thunderbird handles none of these chords before the top window capture phase.
- With no cancel, `about3pane_capture` and `top_bubble` saw every press. With the cancel, neither saw any press, in every context.
- No chord is reserved. The four menu key bindings (`<C-o>`, `<C-l>`, `<C-j>`, `<C-k>`) fire from the main window's key set and a capture cancel stops all of them.
- The menu chords also fire when the quick filter text box has focus. The text box itself handles only `<C-x>` and `<C-c>`. `<C-h>` does not delete a character there.
- A cancel in the text box also stops cut and copy. The chrome runtime has to skip chords when the target is a text input, as it does for plain keys.
- `<C-o>` opens a tab, not a window, under the default "open messages in" setting.
- `<C-i>` maps to `calendar-new-event-key` in the main window's key set, but nothing opened in the mail tab.
- Every result came out the same on Thunderbird 153.7.0esr and Betterbird 153.7.0. The screenshots of the first press of each chord with no cancel, in the thread list and the message pane, show the same effects.

### Message pane process

The message body browser (`messagepane`) and the `about:message` browser were `isRemoteBrowser` false, with a `contentDocument` that the parent process could read. This held for a plain text message and for an HTML message, on both apps. The overlay browser, which the probe made `remote` with `remoteType` `extension`, was remote and the parent could not read its document.

This contradicts the design's statement that the message body "runs in a content process the chrome listener cannot see". For local mail, a chrome listener in the parent process sees keys in the message body (`top_capture` with target `body` in the table above). Open point for the design: does the message pane need a content script for keys at all, or only for hints, find and anything that reads the body? Content that is not local mail (a feed article, a web page) was not measured and can differ. Remote content and sandboxed HTML in local mail were measured later, see Message scripts.

### Keys in compose

- `composeScripts.register` ran in the compose editor. A real `q` press with no cancel reached the content script and added one character to the body (`getComposeDetails`). With the top window cancel on `z`, the content script got nothing and the body did not change. A chrome cancel stops text entry in compose.
- Ctrl+E in the body of a plain-text reply reached the `composeScripts` script on Thunderbird 153 and on Betterbird (e2e kind `compose_editor`). With the script's cancel, the body afterwards held only the editor's text, so no Thunderbird action on the chord showed. The `desertbird_host` manifest in `~/.mozilla/native-messaging-hosts/` was found by `sendNativeMessage`, and `setComposeDetails({plainTextBody})` replaced the whole body, quote and signature included.
- Escape in the compose body reached the script on Thunderbird 153 and on Betterbird, was not cancelled, and did nothing: the window stayed open and the focus stayed in the body. Shift+Tab out of the body fired `blur` on the script's window, and no key typed after that reached the script. The script's `window.top` is its own window, so a listener there sees no chrome keys. Keys outside the body are therefore not caught, and a normal mode there would need the chrome runtime.
- A label drawn as an element on the document element (in a closed shadow root, after the body) came out as an empty `<div></div>` after `</body>` in a saved HTML draft. The plain-text draft held nothing of it. An adopted style sheet on `html::after` left both drafts clean (e2e kinds `compose_editor` and `quick_reply_html`).
- HTML compose on Thunderbird 153.7.0 ESR (e2e kinds `compose_editor_html` and `compose_editor_html_top`): `getComposeDetails` gives the body as a whole document, `<!DOCTYPE html>`, a line break, then `<html>`. A reply below the quote is the cite line (`div.moz-cite-prefix`), the quote (`blockquote type="cite"`), an empty `<p><br></p>` for the cursor and the signature (`pre.moz-signature`, starting `-- `). With `reply_on_top` 1 and `sig_bottom` false it is `<p><br></p>`, the signature (with no `-- `), the cite line and the quote. Two reads with no change in between gave the same string, so the stale-body check compares strings. `setComposeDetails({body})` with the Markdown's HTML in place of the cursor line kept the quote and the signature byte for byte. A forward was not driven: `g F` opened its window only after many seconds there. An HTML draft with a `data:image/png;filename=pixel.png;base64,...` image, saved with `compose.saveMessage` and opened again with `compose.beginNew(id, {identityId})`, gave the image back on Thunderbird 153.7.0 as the same `data:` URL with its `filename` part. Betterbird gave it back as a `mailbox:` URL of the saved part (`mailbox:///<profile>/Mail/Local%20Folders/Drafts?number=1&part=1.2&type=image/png&filename=pixel.png`), which the external editor keeps only because the body it sent held that same `src`. Without `identityId` that `beginNew` never returned in a profile with no default account. An image inserted with Insert > Image was not measured, because the keys did not reach the dialog.
- The compose window must be the active window before a key press counts. The probe waits for that and runs the settle step.
- `tabs.create` called while the compose window was focused opened the tab in the main window (`windowId` of the `normal` window), not in the compose window. The compose window kept the focus.
- Keys and calls of a plain-text reply window, measured with the end-to-end run on Betterbird (Thunderbird was not installed on the measuring machine, so its column is open). A `keydown` cancel in the `composeScripts` script (`preventDefault` and `stopPropagation` on a plain `z`) kept the letter out of the body, and a plain `q` with no cancel typed one. Ctrl+S saved a draft (the Drafts folder went from none to one message) and left the window open. F6 moved the focus out of the body: an `x` typed after it did not change the body. Ctrl+W on a window with no change since the last save closed it. Ctrl+W on a window with a typed letter left it open (the window's own prompt, not read from a shot). `compose.saveMessage` with `mode: draft` and `windows.remove` both work on a compose window (the helper add-on's `save_draft_raw` and `close_compose`, in every compose piece). `windows.remove` on a window with an unsaved typed letter closed it at once, with no prompt and no draft saved: the text is lost. A close key built on `windows.remove` therefore discards unsaved text, and Thunderbird's own save prompt comes only from its own close command. Tab in the body of a plain-text reply inserted a tab character and kept the focus in the body (a typed letter after it typed). So normal mode holds Tab back. With the feature built, on Betterbird: `s` through `compose.saveMessage` saved a draft and the window then returned to insert mode, which means a focus event reached the script (a letter typed after the save typed). The script keeps its mode across focus events for that reason. `z m` zoomed the body once `msgcompose` was among the window types the `zoom` API reads and `GetCurrentEditorElement()` was its fallback after `getBrowser()` (the run did not tell which of the two gave the browser), and the label zoomed with it because it is part of the document. `?` (`help.open`) opened the help page in a tab of the main window, but only once the compose window was treated as a window with no tab bar, as a message window is. A first try that passed the compose window's own id to `tabs.create` opened no tab in the main window.
- Keys typed while `compose.beginNew` opens a window can land in its To field, and `compose.saveMessage` turns them into a recipient (Betterbird 153.7.0, e2e kind `bridge_draft_typed`; Thunderbird not measured). With `ali` typed 70 to 160 ms after the window showed, a draft to `ann@example.org` was saved with `ali` as a second recipient, or with the whole contact `Alice Fixture <alice@fixture.invalid>` when autocomplete had a match by then. The save command makes the recipient (`pillifyRecipients` in `MsgComposeCommands.js`), so `getComposeDetails` before the save does not show the typed text and after the save does. `setComposeDetails` with a non-empty `to` replaces the recipients and overwrites text still in the field, while an empty value removes the recipients and leaves that text (`setAddressRowFromCompField`, read in the source). It can still put the contact that autocomplete matched in place of the address it was given (`recipientAddPills`): one draft in 54 ended with that contact as its only recipient. Keys typed after the call become a recipient at the next save: all 6 drafts that were still wrong after a correction were ones where the typing went on. A second `saveMessage` in the same window replaced the draft in a local Drafts folder. An IMAP folder was not measured.
- `tabs.create` with an extension page opened a content tab, but the focus stayed in the chrome document. A real key did not reach the page.

### Compose window keys

Measured on Betterbird 153.7.0 only, headless under labwc with real `wtype` keys and a fresh profile per run (Local Folders, no mail server). Thunderbird was not measured, and the compose window keys are tested on Betterbird alone. The probe is a patch on `tools/measure/` that hooks the compose window from its Experiment.

- A capture `keydown` listener on `window.windowRoot` of a compose window (window type `msgcompose`, found with `Services.wm.getEnumerator("msgcompose")`) saw the key in every place of the window, 7 of 7. The places were To (`input#toAddrInput`), Cc, Bcc, Subject (`input#msgSubject`), From (`menulist#msgIdentity`), the edit input of an address pill (an `input` inside `mail-address-pill`) and the body. In the body the target was `html` and `document.activeElement` was the `editor#messageEditor`. The order was the window root, then the window's capture, then its bubble.
- `preventDefault` and `stopPropagation` at the window root stopped everything below it, 8 of 8 against an uncancelled control. The keys were a Subject letter (the value stayed empty), Enter in Subject (`subjectKeyPress` did not move the focus to the body), Ctrl+Shift+C (the Cc row stayed hidden), F6 and Ctrl+W (the `<key>` elements did not run), and a body letter in plain and HTML compose (the body did not change and the compose script saw no key). Ctrl+Shift+C arrives as the key `c` with Shift held, so a chord with Shift matches the lower-case letter. Ctrl+Enter was cancelled with no visible effect. Its control did nothing either, since Send is locked with no recipient, so the cancel of `key_send` is not proven.
- The autocomplete popup of an address input is not `#PopupAutoComplete`: that element read `closed` while the list was open. The focused input reads `popupOpen === true` and `popup.state === "open"` at the window root, 4 of 4. An Escape passed through while the popup is open closed it, and the typed text came back in place of the autofilled name. The next Escape reached the root listener. An Escape taken at the root left the popup open (1 case). Escape in a pill's edit input (`activeElement.closest("mail-address-pill")`) passed through reset the pill and put the focus back in To (1 case). Escape with no popup in To, Subject and the body reached the root listener (3 cases). Escape with the find bar or a notification showing was not measured.
- `goDoCommand("cmd_close")` closed a draft with no change at once (1 case), and one saved with `compose.saveMessage` right before (1 case). On a changed draft it showed a prompt with Save, Cancel and Discard changes, "Save this message to your drafts folder (Drafts) and close the Write window?" (3 cases). The prompt is a window of its own, `chrome://global/content/commonDialog.xhtml`, which `windows.getAll` does not list. From chrome, `dialog.getButton("accept" | "cancel" | "extra1").click()` answers it. Cancel kept the window and the text, Discard closed it with no draft, and Save stored one draft and closed it within 6 seconds. The prompt waits in a nested event loop and holds its caller until an answer comes. A key handler therefore runs the command from a timer. `window.close()` on a changed draft showed no prompt and lost the text (2 cases). The autosave state (`gAutoSaveKickedIn`) was not measured.
- `goDoCommand("cmd_sendWithCheck")`, the command of Ctrl+Enter: with no recipient the command is disabled (`gSendLocked`), nothing shows and the window and text stay (1 case). With a recipient and no mail server (1 case) a confirm "Are you sure you are ready to send this message?" (Send, Cancel) showed first. The `mail.warn_on_send_accel_key` preference is on by default. Then came `sendProgress.xhtml` and the error "Send Message Error: Sending of the message failed." (OK). The window stayed with the subject and body intact, and no draft was stored.
- `focusMsgBody()`, `showAndFocusAddressRow(row_id)` and `msgSubject.focus()` are functions on the compose window that the Experiment can call. The focus landed on all 7 jumps (To, Cc, Bcc, Subject, body, To again, From). `showAndFocusAddressRow("addressRowCc")` and `"addressRowBcc"` showed the hidden row. The first key after each jump reached the root listener and the target, 7 of 7, with no settle key between.
- Normal mode run at the root alone matched the compose script. In plain and HTML compose (2 x 8 cases), letters, digits, punctuation, Space, Shift with a letter, Enter, Backspace and Delete changed no body text. The compose script saw none of them. `i` and then `x` typed the `x` (2 cases). The probe rule did not take Tab and Ctrl+A, and both reached the compose script. So the root listener must take Tab in the body itself. An HTML body held no node of the label after the label was added (1 case).
- A `span` appended to `#status-bar` drew at the bottom right, after the language ("English (United States)"), 99 by 18 pixels, legible on the bar. `checkVisibility()` stayed true in 4 states: after the draw, after `compose.saveMessage` and after the focus moved to Subject, To and the body. During the save the left side showed "Copying messages..." and the label was untouched. A resize, the send progress and a second save were not measured.
- Normal mode was on and the root listener passed these keys (6 cases). Tab in To with text made a pill and cleared the input, Tab in an empty To went to Subject, Tab in Subject went to `hr#headersSplitter`, Shift+Tab in Subject went to To, and Ctrl+Tab and F6 in Subject went to the body.
- Two compose windows (4 cases): each event carried its own window (outer window ids 66 and 75). With one window in normal mode and one in insert, `x` was cancelled in the first and typed in the second. Escape in the second turned only the second to normal. Closing the first left the second's mode as it was.
- Not measured: Thunderbird, a compose in a tab, a window resize, Ctrl+Enter with a recipient under a cancel.

### Overlay mount

The Experiment mounted the same extension page four ways, in a red box. The page holds a text input and reports its keys to the background. Each mount ran with the settle step before the typed `abc`.

| Mount | Result |
| --- | --- |
| iframe in the `about:3pane` document, set through the `src` attribute, then through `location.href` | The page did not load. The frame stayed `about:blank`, no `load` event fired in 3 s after each try and the console showed no error. A second manifest with `web_accessible_resources` for the page gave the same result. Same on both apps. |
| `browser` element in the `about:3pane` document (`type=content`, `remote`, `remoteType=extension`) | The page loaded and reported its load 20 ms (Betterbird) and 16 ms (Thunderbird) after the mount call. `abc` and `Escape` reached it. |
| The same `browser` in the main window document | The page loaded with the extension APIs (`messenger` defined, `runtime.sendMessage` reached the background), 16 ms (Betterbird) and 14 ms (Thunderbird) after the call. `abc` and `Escape` reached it. |
| The same `browser` inside a XUL `panel` opened with `openPopupAtScreen` | The page loaded and got the keys, 16 ms (Betterbird) and 28 ms (Thunderbird) after the call. It was `0x0` and the screenshot shows an empty panel, because the sizing code of `ExtensionPopups` was not copied. |

- The hud box (the same `browser`, pinned to the bottom, no keyboard) also mounts in a compose window of Betterbird: the which-key panel draws over the lower part of the body after `g` in normal mode and goes on Escape, and the compose keys keep their focus. Thunderbird is not measured.
- The iframe failure is most likely a process mismatch. The `browser` mounts are remote (`isRemoteBrowser` true, `remoteType` `extension`) and loaded the same URL with no `web_accessible_resources`. An extension page runs in the extension process, and an iframe in a chrome document of the parent process cannot change process. The `web_accessible_resources` run rules out a missing web-accessible entry. Both iframe attempts used a system principal. A different frame type, such as `type=content` on the iframe, was not tried.
- The listener of the top window also saw each overlay key, with target `browser`. The chrome runtime has to ignore keys that the overlay has focus for.
- Without focus on the overlay, typed text goes to the thread list and triggers shortcuts. The probe sets the focus first.
- The frame loader of a remote `browser` can fire its creation event before a listener that code adds after `appendChild`. Add the listener first.
- The look, the position and the return of focus were judged only from the screenshots.
- Chosen for the product: the `browser` element in the main window document, pinned to the bottom edge (not an iframe, not a panel). Built and run in both apps with the end-to-end run. Two details the probe did not show: the message manager of the `browser` does not exist while `XULFrameLoaderCreated` is dispatched, so the load must run a microtask later; and the frame script and the load follow the order of the probe. The remote page is capped at 800 px wide. After the overlay is removed, a focus call on the thread list body returns the focus, and Thunderbird's own Down key then moves the selection in both apps.
- The hud (which-key panel, toasts) is a second remote `browser` of the same kind, left unfocused and transparent. Measured on both apps with the end-to-end run: a browser told a maximum size (`maxWidth`, `maxHeight` in `Extension:InitBrowser`) resizes to the size of its content, so a page of absolutely placed pieces ended `0x0` and drew nothing; with no maximum the browser keeps its box. The attribute `transparent="true"` on the `browser` lets the window show through the page, and `pointer-events: none` on the box lets clicks reach the list under it. The page follows `prefers-color-scheme` under the built-in light and dark themes of both apps.
- A key typed right after `:` with no pause (one `wtype` call) reached the list on Thunderbird 153.7 before the overlay had the focus, and an `a` in it archived a message. The same keys on Betterbird went to the overlay. The mount is a round trip from the key runtime to the background and back.
- The mount focuses the overlay browser about 3 ms after the colon and blurs the window at the same time, before the page exists. A key sent to a page whose input has no focus yet reaches Thunderbird's shortcuts (`j` moved the selection, `a` archived, Betterbird, 5 of 5). The page title event fires on the parse of a title in the markup, a few ms after the mount and before the input has the focus, so it is no ready signal then. The page sets its title after `input.focus()` and the browser takes its typing id on that event.

### Time from a key to the background page

Two measurements, both with the clock stamped in the Experiment and in the background page.

- **Event path only (lower bound).** The Experiment fires an event, the background answers with a function call and the Experiment times the loop. No key is involved, and the app was idle. 300 samples, the first 10 dropped. It is the cost of the event path alone, a lower bound for key to handler.
- **Real key presses.** The background stamps `performance.now()` when `onKey` arrives. The Experiment stamps `ChromeUtils.now()` in its listener. The ping loop maps one clock onto the other (the offset spread was 0.02 ms). The time from `wtype`'s send to the listener is not included.

| Measure | Betterbird | Thunderbird |
| --- | --- | --- |
| Event path, chrome event to background and back (median, p95, max) | 0.09 ms, 0.15 ms, 1.43 ms | 0.09 ms, 0.18 ms, 1.28 ms |
| Background call to a verb and back (median, p95, max) | 0.10 ms, 0.16 ms, 1.64 ms | 0.10 ms, 0.16 ms, 0.24 ms |
| Key to the background, idle, 40 presses (median, p95, max) | 0.32 ms, 0.46 ms, 0.99 ms | 0.33 ms, 0.50 ms, 0.56 ms |
| Key to the background, 8 bursts of 5 keys while an all-folder unread query runs (median, p95, max) | 0.12 ms, 0.30 ms, 0.40 ms | 0.13 ms, 0.54 ms, 0.74 ms |

An idle key costs more than the ping because the event wakes an idle page (not tested). The burst rows are lower because the page is already awake (not tested). The timer starts inside the keydown listener, so neither the idle row nor the burst row includes the time a key waits in the parent queue, because both use the same listener timestamp (`tools/measure/probe/experiment/parent.js:69`). The added cost is under 1 ms in every sample. These numbers cover the path from the Experiment to the background. They do not cover the time Thunderbird spends on the key itself.

### Unread queries

All numbers are medians (p95 and max beside them) of 30 timed runs after a first run, on a warm cache, in a fresh profile per scenario. With 30 samples, p95 is the 29th value. The first run of each is listed because it is what a user sees first.

**50 folders of 100 messages (5,000) and the Inbox of 60.** Cells are median, p95, max, with the first run in brackets.

| Call | Betterbird | Thunderbird |
| --- | --- | --- |
| `messages.query({unread: true})` over all folders, default paging, all pages collected | 1111, 1211, 1237 ms (1192) | 1108, 1223, 1303 ms (1127) |
| The same with `messagesPerPage: 6000` and `autoPaginationTimeout: 60000` | 722, 791, 794 ms (803) | 718, 781, 791 ms (711) |
| The same with `messagesPerPage: 1`, first page only | 9.0, 18, 22 ms (3.7) | 9.7, 44, 104 ms (4.0) |
| 50 calls of `messages.query({folderId, unread: true})` | 966, 1340, 1520 ms (884) | 969, 1273, 1297 ms (777) |
| One such call for one folder of 100 | 16, 20, 26 ms (16) | 15, 18, 18 ms (15) |
| 50 calls of `folders.getFolderInfo(folderId)`, reading `unreadMessageCount` | 21, 85, 255 ms (31) | 21, 158, 180 ms (9.5) |
| `messages.query({flagged: true})` over all folders | 191, 210, 217 ms (200) | 190, 223, 230 ms (190) |
| `mailTabs.getListedMessages` for a displayed folder of 100 (n=10) | 65, 75 ms (max of 10) | 63, 68 ms (max of 10) |

**One folder of 10,000 messages (3,000 unread).** The folder was open in the thread list. Same cell format.

| Call | Betterbird | Thunderbird |
| --- | --- | --- |
| `messages.query({folderId, unread: true})`, default paging, 3,000 results | 2153, 2236, 2460 ms (2310) | 2156, 2438, 2576 ms (2135) |
| The same with `messagesPerPage: 12000` and `autoPaginationTimeout: 60000` | 1407, 1624, 1635 ms (1570) | 1396, 1432, 1433 ms (1385) |
| The same with `messagesPerPage: 1`, first page only | 11, 196, 223 ms (21) | 11, 22, 23 ms (12) |
| `folders.getFolderInfo(folderId)`, reading `unreadMessageCount` | 0.7, 5.2, 6.6 ms (4.6) | 0.6, 9.2, 11 ms (2.4) |
| `mailTabs.getListedMessages`, 10,000 results collected | 6902, 7194, 7286 ms (7291) | 6900, 7129, 7134 ms (6895) |
| `messages.list(folderId)`, 10,000 results collected | 6844, 7021, 7313 ms (7182) | 6822, 7193, 7241 ms (6703) |

- First open of the 10,000-message folder, with parsing and until `messages.list` returned all of it: 7.7 s (Betterbird), 7.3 s (Thunderbird).

- The unread total matched the live count: 1,500 unread bulk messages plus the Inbox's live unread count (33 in the fresh profile), 1,533 in all.
- The costs grow with the folder size. For one folder, 100 to 10,000 messages (100 times more) took the unread query from about 16 ms to about 2,150 ms (135 times) and `getListedMessages` from about 65 ms to about 6,900 ms (106 times). `step.unread {scope: folder}` through either call misses a per-key budget on a large folder. Only `getFolderInfo` stays cheap (about 0.7 ms at 10,000 messages), and it returns counts, not message ids.
- The all-folder query takes about 1.1 s warm and 1.2 s on the first run, so cold and warm agree. It is not fast enough per key press.
- The `messagesPerPage: 1` call returns the first match in folder order. It does not return "the next unread after the current message", so it cannot serve `] u` alone.
- To find the next unread across folders, a command can read the counts with `getFolderInfo` (21 ms median for all 50) and then query one folder. The sum was not run as one call.
- A folder with no summary file (`.msf`) lists no messages and `getFolderInfo` throws `NS_MSG_ERROR_FOLDER_SUMMARY_OUT_OF_DATE`. The background receives only "An unexpected error occurred", and the name shows in the browser console (measured in Betterbird 153). Opening the folder in the thread list builds the summary. A normal profile has the summaries already.

### Thread view and `setSelectedMessages`

The Inbox in grouped-by-thread view (`mailTabs.update` with `viewType: "groupedByThread"` worked), all threads collapsed: 30 rows (10 thread roots and 20 singles), 60 rows expanded.

| Call | Result |
| --- | --- |
| `mailTabs.setSelectedMessages(tabId, [child of a collapsed thread])` | The call returned `undefined`. The thread opened (30 rows became 33) and the child was selected at its row (index 5, level 2 of the thread). `getSelectedMessages` returned the child. |
| The same with the root of a collapsed thread | The root was selected and the list grew to 33 rows. |
| The same with one child in each of two collapsed threads | Both threads opened (36 rows) and both children were selected. |

The probe read the rows from the `about:3pane` view (`gDBView`), which the API does not expose. `view.rows` needs that, as the design says.

### `tabs.remove` on the primary mail tab

`tabs.remove(mailTabId)` ran twice: with a second (content) tab open, and with the mail tab as the only tab. Both times the promise resolved with no value and gave no error. `tabs.query` still listed the mail tab and the window stayed open.

### Quick filter rows

`mailTabs.setQuickFilter` was applied to the Inbox in the ungrouped view and the visible row count was read from the view. Each filter was then cleared with `{}`, which restored 60 rows.

| Row | Filter | Rows shown | Expected |
| --- | --- | --- | --- |
| `filter.set` unread | `{unread: true}` | 33 | 33 (from `messages.query`) |
| `filter.set` starred | `{flagged: true}` | 3 | 3 |
| `filter.set` tag | `{tags: {mode: "any", tags: {$label1: true}}}` | 3 | 3 (three messages tagged) |
| `filter.set` attachment | `{attachment: true}` | 0 | 0 (the Inbox fixture has no attachments, so this row cannot fail) |
| `search.threads` text | `{text: {text: "Single 1", subject: true}}` | 11 | 11 (from a subject query) |

The end-to-end run repeated the filters on Thunderbird 153.7.0 and Betterbird 153.7.0 in a `Views` folder of 6 messages, one of them with a real attachment. `{attachment: true}` showed 1 of 6 rows on both apps. Unread showed 3, starred 2, the `$label1` tag 2 and the text `Views 3` 1, and `{}` restored 6. No build older than 153.7.0 ran, so the Betterbird 153.2.0 floor for `filter.set` and `search.threads` is still an assumption.

### Native host manifests

A manifest for a stdio host and a script that records its start went into six folders under the job's `HOME`. Only `~/.mozilla/native-messaging-hosts/` was read, by both apps. `~/.thunderbird/`, `~/.betterbird/` and `~/.config/{mozilla,thunderbird,betterbird}/` under `native-messaging-hosts` gave "No such native application". The script ran for the `~/.mozilla` manifest. Both `libxul` files also contain the system path `/usr/lib/mozilla`. The system folders cannot be written, so they were not tested.

### Standard API rows

The probe walked the `messenger` object for each row of the split table and checked its type. A function or event object means the row exists on the target. Both apps gave the same result. Two manifests ran: the full one, and a minimal one without `messagesTagsList`, `menus`, `addressBooks` and the `commands` key.

- Present in both manifests: `messages` (`update`, `query`, `get`, `getFull`, `getRaw`, `list`, `continueList`, `move`, `archive`, `delete`, `onUpdated`, `onNewMailReceived`, `listTags`), `folders` (`query`, `getFolderInfo`, `markAsRead`), `accounts.list`, `compose` (`beginNew`, `beginReply`, `beginForward`, `getComposeDetails`, `setComposeDetails`), `messageDisplay` (`open`, `getDisplayedMessages`), `mailTabs` (`update`, `query`, `setQuickFilter`, `getListedMessages`, `getSelectedMessages`, `setSelectedMessages`, `onDisplayedFolderChanged`, `onSelectedMessagesChanged`), `tabs` and `windows`, both script registrations, and `spaces`. The folder object has `specialUse`, for example `["inbox"]`.
- Present only with the full manifest: `messages.tags.list` (permission `messagesTagsList`), `commands.onCommand` and `commands.update` (the `commands` key), `menus.create` (permission `menus`) and `addressBooks.openUI` (permission `addressBooks`). All four were absent in the minimal manifest.
- There is no `messenger.clipboard` in either. `navigator.clipboard.writeText` and `readText` exist in the background page.

These calls ran for real:

- `messages.update`, `messages.query`, `messages.list` and `continueList`.
- `folders.query` and `getFolderInfo`.
- `mailTabs.update`, `setQuickFilter`, `setSelectedMessages`, `getSelectedMessages` and `getListedMessages`.
- `messageDisplay.open` (tab and window) and `getDisplayedMessages`.
- `compose.beginNew`, `beginReply` and `getComposeDetails`.
- `messages.archive` through the `a` key, not as an API call.
- `tabs.create`, `tabs.update` and `tabs.remove`, and both script registrations.

The other rows were checked for presence only.

### Notes for the build

- `mailTabs.update({displayedFolder})` threw "An unexpected error occurred" on the first display of each folder (51 times in a 50-folder run), though each folder displayed. The console held `can't access property 0, this._sort[0] is undefined` from `DBViewWrapper.sys.mjs` (`primarySortType`), raised while `ext-mailTabs.js` converted the updated tab. `folder.open` needs to treat that error as "the view is still loading".
- `compose.beginReply` crashed both apps (a segmentation fault: signal SIGSEGV on Betterbird, exit code 11 on Thunderbird) when the Local Folders account had no identity. The job `reply_no_identity` keeps the run, in `app_exit.json`. With an identity it worked.
- An Experiment function that throws gives the background only "An unexpected error occurred". Wrapping each verb to rethrow `ExtensionError` with the message made the cause readable.
- `performance` is not defined in an Experiment parent script. `ChromeUtils.now()` is.
- The first key press after a focus change was lost once in each key scenario (the settle step counted one missed press per scenario). A real runtime cannot rely on the first press after a focus change.
- The probe never removes its key listeners, its overlay or its console listener, because it never shuts down during a run. The real chrome runtime must remove its key listeners from every window and remove its overlay and its window and console listeners in `onShutdown`. Otherwise a disabled or updated add-on leaves old handlers on every open window, and a cancelled key stays cancelled until the window closes.
- A fresh profile needs `mailnews.default_view_flags` 1 for threaded folder views. `mailTabs.update({viewType: "groupedByThread"})` did the same through the API.

### Not measured

- The size limit of `messages.getFull` for a large body, and so of a yank of one.
- Key repeat, and a held key under a busy thread list. The burst test above ran 5 keys per burst.
- Keys with focus in an extension page that is a content tab, the address book tab and the settings tab. `tabs.create` refused `about:addons` ("Loading URL not allowed").
- A second window of the main type, and tabs other than the mail tab, the message tab and the content tab.
- Message content that is not local mail, and whether it makes `messagepane` remote.
- X11, other keyboard layouts and other platforms. Only Linux on Wayland with a US layout ran.
- A signed add-on, and the review of Experiments on addons.thunderbird.net.
- The look of the overlay panel beyond the empty box in the screenshot.
- The quick filter on a Betterbird build older than 153.7.0.
- The system folders for native host manifests, and one run of each scenario per app only.

### Reproduce

```bash
tools/measure/fetch_thunderbird.sh
node tools/measure/run.mjs betterbird /path/to/betterbird
node tools/measure/run.mjs thunderbird
```

See [`tools/measure/README.md`](../tools/measure/README.md). A full run takes about 35 minutes per app. Results are JSON files and screenshots in `$MEASURE_DIR/run/<app>/<job>/out/`.

Run before the `experiment/composewin.js` guard and ceiling were set (guard 10240, ceiling 15360, bundle 9884 bytes): the full job list on Betterbird 153.7.0 (`node tools/measure/run.mjs betterbird /usr/bin/betterbird`) ran all 25 jobs to the end in about 55 minutes. The one job that ends the app, `reply_no_identity`, crashed with SIGSEGV as before. Thunderbird was not run (the compose window hook is measured on Betterbird alone).

## Phase 1

Facts measured while the end-to-end tests ran on Thunderbird 153.7 ESR and Betterbird, with the same result on both unless noted.

### Focus chains

The event target seen from the top window is not enough to tell where focus is. For the thread list and the folder pane, `composedPath()[0]` is the browser that holds `about:3pane`, a browser the parent process can read. A check for "the focus is in a browser" matches there, so a browser is not a text field.

| Focus | `target` | `originalTarget` |
| --- | --- | --- |
| Thread list | `tbody` | `tbody` |
| Folder pane | `ul#folderTree` | `ul#folderTree` |
| Quick filter | `search-bar#qfb-qs-textbox` | `input` in its shadow tree |
| Global search (`Ctrl+K`) | `global-search-bar` | `input` in its shadow tree, in the top document |
| Message body | chain: `about:3pane` browser, `messageBrowser`, `messagepane` (type `content`, not remote), `body` | |

- No unreadable browser showed up in any of these cases.
- Five Tabs from the thread list end on the message header buttons and then a notification button. They never reach the body.
- Betterbird: three Tabs from the folder pane end on `button#threadColButton`, not on the thread list.
- A key press with a context menu open (opened with `Shift+F10`) still reaches the top window listener. The menu is `menupopup#mailContext` in `about:3pane`. Its `state` is `open` and its `open` attribute stays unset. With no check, `j` moved the thread selection under the open menu on Thunderbird.
- A popup opened by a mouse click, such as the app menu (hamburger button) on Betterbird, leaves the focus in the thread list. A plain key still reaches the top window listener and then Thunderbird's own shortcuts: `j` marked the selected message as junk. The app menu is a `panel` that holds 15 hidden `panelview`s, and their items carry access keys (`a`, `n`, `m` and more) that Thunderbird also binds as shortcuts. After a click, `n` did not open Add Account, with or without the key runtime, so the panel ignores access keys then. Opened by the keyboard (Space on the button), the panel puts the focus on its first item, and an arrow key leaves it inside the panel. With the focus inside the panel `j` still marked the selected message as junk, and `a` archived it: the panel's key handling covers arrows, Tab, Home, End, Enter, Space and Escape only and has no access keys. The runtime therefore swallows every plain key under an open `panel`, with the focus inside it or not. It treats a `panel-list` the same, which costs nothing because the mail window has none. An open `menupopup` consumes its own keys, so the runtime lets the access keys of its direct items through.
- Not measured, and still true after the change: the key token is `event.key`, so on a non-Latin layout the access key of a context menu item (which Gecko also matches through the layout's alternative characters) is swallowed. A letter without an access key no longer reaches a keyboard-focused `menupopup`'s type-ahead.

### F6 order

`F6` cycles the panes in this order: folder pane, thread list, message body (when a message shows), spaces toolbar, global search. `Shift+F6` reverses it. Both apps agree. `F6` from the thread list puts focus in the message body.

### Collapsed threads and the displayed messages

`messageDisplay.getDisplayedMessages` returns an array. With a collapsed thread root selected, the pane shows the thread summary and the array holds every message of the thread (4 of 4 in the fixture). A handler that needs one message must choose one.

### Selection after archive and delete

Thunderbird keeps a row selected after `messages.archive` and `messages.delete` on the selected message. In the 60-message Inbox it selected the next row (archive of `Single 2` selected `Single 3`, delete of `Single 3` selected `Single 4`). With the last row removed it selected the new last row (`Single 18` after `Single 19`, `Single 17` after `Single 18`).

### Clipboard write from the background (PR 5)

`navigator.clipboard.writeText` called from the persistent background page, on a key press that arrived through the Experiment, writes the clipboard with the `clipboardWrite` permission and no user activation of the page. Measured on Thunderbird 153.7 and Betterbird, with the text read back through the e2e helper. `messengerUtilities.convertToPlainText` exists on both and turns HTML into text: it decodes entities, drops the title and puts a tab between table cells.

## Phase 2: message state and compose

Measured on Thunderbird 153.7.0 and Betterbird, each in a fresh profile with the Local Folders fixture. The probes were raw API calls from a temporary version of the e2e helper add-on, with no DesertBird guard in front. The permission probe ran on Thunderbird only.

### Compose calls

- With no default account (Local Folders only), `compose.beginForward` without `details.identityId` never returned its promise and opened no window, with an identity on the account and without one. Thunderbird's own Ctrl+L forward worked. `beginForward(id, "forwardAsAttachment")` returned, and so did `beginForward(id, undefined, {identityId})`, which also keeps the user's forward mode.
- With a default POP3 account that has two identities and Local Folders with none, `beginReply` and `beginForward` both returned and opened a window on both apps, for a Local Folders message with the default account's identity and for a message addressed to the alias identity with the alias. Without an `identityId`, forward worked too, but composed from the default identity even for the alias-addressed message. So the identity is passed explicitly.
- `compose.beginNew` with no identity opened a compose window and did not crash.
- `compose.beginReply` crashes the app with no identity anywhere (Phase 0). DesertBird refuses reply, forward and new before the call when no identity exists in any account.

### `accounts.getDefault`

It returned `null` in a profile whose only account is Local Folders with an identity, because Local Folders cannot be the default account. `compose.beginNew` still composes there. The guard for `msg.new` reads the default account when there is one and any identity otherwise.

### Permissions

- `messages.update` needs `messagesUpdate`. Without it `browser.messages.update` is not a function.
- `messages.tags.list` needs `messagesTagsList`. `messages.listTags` works with no permission and is the deprecated form. `messagesTags` alone does not define `messages.tags.list`.
- `folders.markAsRead` needs `accountsFolders`.
- `folders.query({accountId, path})` works with `accountsRead`.

### Selection after `messages.move`

Thunderbird keeps a row selected after `messages.move` of the selected message, as it does after archive and delete. It selected the next row (a move of `Single 2` at row 12 selected `Single 3` at row 13 of the old list), and the new last row when the last row moved. Both apps agree.

### Cost of the per-id loop

The handlers make one `messages.update` call per selected id, in order, because the API takes one id. Select-all in a large folder sends every id. The cost on a large selection was not measured.

## Phase 2: tabs

Facts measured while the end-to-end tab checks ran on Thunderbird 153.7 ESR and Betterbird. Both apps gave the same result.

### Tabs

- `tabs.update(id, {active: true})` selects a content tab, a message tab and the mail tab. `tabs.remove` closes a content tab and a message tab. Only the first tab ignores it (see above).
- `tabmail.tabContainer` reads `undefined` from the Experiment. `TabSelect` fires for every change of the front tab, also one made through `tabs.update`. At startup the window is hooked before `#tabmail-tabs` exists, so a listener on the strip never attached in about one run in three. A capture listener on the window always attaches.
- A popup window opened with `windows.create` takes focus at once and the main window reports `focused: false`. The main window then gets a `blur` event. A listener that reset only on a blur aimed at the window or its document did not fire in the end-to-end run, so the listener resets on any `blur` seen while `document.hasFocus()` is false.
- A bound chord pressed in the mail tab runs its command and Thunderbird's own action does not happen. `<C-j>` switched tabs and opened no Saved Files tab.
- A chord pressed in a content tab or a message tab reaches no DesertBird command. `<C-j>` in a content tab ran Thunderbird's own action and opened the Saved Files tab (type `special`). `<C-k>` in a message tab changed nothing. So the tab keys work from the mail tab only, and a switch to another tab by key has no way back by key.
- The tabs API gives the first mail tab and a second mail tab the same fields (`type: "mail"`, `mailTab: true`, the same `spaceId`). Only the index differs. `tabs.move` of the first tab fails with "The primary mail tab in a normal Thunderbird window cannot be moved", so it always stays at index 0.
- `mailTabs.create({})` opens a second mail tab (folder tab) and brings it to the front. `tabs.remove` closes it, and `q` closes it by key.

### Closing a main window

Measured on Betterbird 153.8 in the headless end-to-end session, with `calendar.item.editInTab` on, a local calendar and an event open in a tab of a second main window, its title changed and not saved. Thunderbird 153.7.0esr was measured apart: it has no `requestWindowClose`, so the Experiment sends the `close` event itself (see below).

- `windows.remove` on that window closed it at once, with no prompt, and the change was lost.
- The window's close button, Alt+F4 and Ctrl+W showed the Save Event prompt (Don't Save, Cancel, Save) and kept the window until it was answered. Betterbird's close button runs `requestWindowClose()` (`mailCore.js`), which sends the window a cancelable `close` event and closes it only if no listener cancelled it. The calendar's listener in the main window cancels it while an event tab is open, asks each event tab in turn through a message, and closes the window itself after the last answer. With nothing changed it closes the window with no prompt, after those message hops.
- Only Betterbird has `requestWindowClose`. Thunderbird 153.7.0esr has no such function (measured), so `appCloseWindow` does the same steps inline in both apps: `window.dispatchEvent(new window.CustomEvent("close", {bubbles: true, cancelable: true}))`, then `window.close()` unless a listener cancelled the event. That close behaves the same: the prompt showed over the window, Cancel kept the window with its edit, Save saved the event and closed the window, and a window with nothing to save closed at once. In the last main window with nothing to save it closed the window and the app quit with code 0.
- The prompt is a window of its own (`chrome://global/content/commonDialog.xhtml`), opened with no parent tab, and the helper's `windows.getAll` does not list it. While it shows, no main window reports `focused: true`.
- Betterbird adds a `close` listener for `mail.closeToTray` (`closeToTray.mjs`): with the pref on, closing the last main window hides it to the tray and it stays open.

## Sort keys

Facts measured while the end-to-end sort key checks ran on Thunderbird 153.7 ESR and Betterbird. Both apps gave the same result.

- `mailTabs.update(tabId, {sortType: "received", sortOrder: "ascending"})` and the same with `"priority"` returned without an error. A following `mailTabs.query` reported the new `sortType`. `sort.set` takes both as `by` values.
- `s d`, `s j`, `s f` and `s o` set the sort and the row order of the Views folder (6 messages) as the keys name it. `getListedMessages` returned the rows in the order of the view. `s o` flipped the order of the column the list had.
## Snooze

`msg.snooze` is built on standard MailExtension APIs. What was checked and what is left for a hand check:

- The message waits in a `Snoozed` folder in its own account, found at `/Snoozed` or `/INBOX/Snoozed` (a server with an `INBOX.` namespace) and created at the account root when missing. Only an account whose root cannot hold subfolders (the root does not match `folders.query` with `canAddSubfolders: true`) falls back to the Local Folders `Snoozed` folder, and the message then moves across accounts. Any other create failure, including a create that gets no answer from the server within 10 seconds, refuses the snooze and leaves the message where it is. Two snoozes at once in one account share one create. The item stores the id of the folder the message went into. The wake queries only that folder by Message-ID, reads every page, and sends the message back to the Inbox of the account it came from, never to the folder it came from, which can be a Gmail label view. When the stored folder is gone, the wake looks up `Snoozed` again by path in that account and in Local Folders and queries only there, so a Gmail Starred, label or All Mail copy stays put. A wake that cannot return the message (not found, or no Inbox, including an Inbox query that finds nothing yet) keeps its item and retries each tick. Once 30 minutes past the due time have gone, it drops the item with a notification and leaves the message where it is. Recovery skips any folder with a special use.
- `messages.move` gives the message a new id, so a snooze stores the Message-ID header and the origin account and never the numeric id. After the move back, the wake looks the message up again to mark it unread.
- A snooze that comes due while Thunderbird is closed wakes at the next start. The add-on cannot wake a closed application. After a start, the run at start and a tick every minute catch every item that is due.
- Firefox alarms do not survive a restart, so the add-on creates its one repeating alarm again on every start.
- The end-to-end run covers the key, the folder creation and the move in Local Folders. The due time is hours away, so the wake is not run end to end. The unit tests drive it against a model mailbox that gives moved messages new ids.
- A wake whose Inbox lookup fails keeps its item and tries again at the next tick. 
- Not measured, for a hand check: folder creation on a server with an `INBOX.` namespace, the move and the wake on a real IMAP account (the message returns with the same Message-ID), the same flow on Betterbird, a wake after a wait of minutes and after a restart, the wake notification text, and the unread count in the folder pane after a wake.

## Message scripts: keys in a message document

Facts measured while the end-to-end message checks ran on Thunderbird 153.7 ESR and Betterbird 153.7.0. Both apps gave the same result. They were measured while DesertBird injected a body script into each message document. It injects none now: the window handler (`pages.js`) takes the keys of a message from the chrome. The facts about Thunderbird stand.

### Where the script runs

- The manifest key `message_display_scripts` injects a script into each message document: the reading pane, a message tab and a message window. Thunderbird injects it when about:message reports `MsgLoading`. The script ran in the top frame of all three, on every message it showed.
- `about:message` dispatches `MsgLoaded` (detail `gMessage`, `bubbles: true`) on its window once the message shows (`msgHdrView.js`, the same in both apps). It reaches the top window of a message tab and a message window, so `pages.js` listens there and matches `event.target` with the front tab's `about:message` window. `displayMessage` sets `gMessage` early, before the load ends, so `gMessage` is no sign that a message shows. A step aborts the load it replaces, which then sends no `MsgLoaded`. The e2e check `J m s` in `message/window_step` rests on this.
- The script runs only with the permission `messagesModify`. Without it, Thunderbird drops the injection with no error and the script never loads. This was the first result of the e2e run: the script never marked its document until the permission was in the manifest.
- The script reads `browser.storage.local` and `browser.storage.onChanged`. Both work in a message document.
- The script ran in a plain text mail, an HTML mail, an HTML mail with a remote image, and an HTML mail with a sandboxed `iframe` and a `script` element. It ran with remote content blocked (the default, where a banner shows above the body) and with remote content allowed (`mailnews.message_display.disable_remote_image` false). The reading pane scrolled one line on `j` in every case.
- The scrolled element is the document: `window.scrollBy` and `window.scrollTo` moved the message in all three places. `scrollHeight` of the root element is the page height.

### Keys

- Keys in the message body reach the script's capture listener on the window of the message document, as long as no listener above it cancels them. The chrome runtime's capture listener on the main window sees them first. It cancelled the plain printable keys of the reading pane until the script marked the document live. With the mark set, `j`, `k`, `<C-d>`, `<C-u>`, `gg`, `G` and counts all scrolled in the pane.
- A message tab and a message window need no handoff: the chrome runtime does not hook them, so their keys reach the script directly.
- With the script live, `s` typed in the reading pane starred no message and `m` did not toggle the read state. (`f` is the hint key now.) The script cancels every plain printable key, as the chrome runtime did.
- `Escape` is not cancelled, so Thunderbird still acts on it. In the reading pane and a message tab it ended a pending count. In a message window Thunderbird closes the window on an Escape that nobody cancelled (the cause is inferred: `messageWindow.xhtml` binds it as a XUL key, which would skip a cancelled keydown. The e2e run measured only the outcome: Escape closes the window, and a cancelled Escape does not). Escape in normal mode stays uncancelled, so the window closes. Escape that leaves insert mode is cancelled in the bubble phase, after the shared rule has judged it, so the window stays open. The e2e run checks both.
- The handoff is an attribute on the root element of the message document. The chrome runtime reads it through the `contentDocument` of the `messagepane` browser, which is readable (see Message pane process). Only the document that holds the end of the focus chain counts. Focus in the message header or in a frame inside the mail leaves the marked document out, so the runtime keeps swallowing there. The script runs in the top frame only, so a key typed in a frame never reaches it.


## Phase 2: folders and jumps

Facts measured on Thunderbird 153.7 ESR and Betterbird 153.7 with the e2e helper add-on (`folder_events_start`, `folder_events_read`, `show_folder`, `query_folder`). Both apps gave the same result in one run each. The fixture is Local Folders with an Inbox, a Trash that is an empty mbox, and mbox folders that hold messages.

### Display event

- `mailTabs.onDisplayedFolderChanged(tab, folder)` fires for a folder that `mailTabs.update({displayedFolder})` shows, and for a folder the user picks in the folder tree (Up and Down in the tree). `folder` carries `accountId` and `path`.
- The event fires in the same millisecond that the `update` call returns. It does not wait for the call's promise to be read.
- It does not fire when the call names the folder that is already shown.

### First display of a folder

- `mailTabs.update` throws "An unexpected error occurred" on the first display of a folder that holds messages and was never shown in the session (`/Views`, `/Html`). The folder shows and the display event still fires.
- A folder shown for the first time that is an empty mbox (`/Trash`) did not throw. A folder shown before did not throw.
- A `mailTabs.query` right after the failed call threw the same text for `/Views`, which was the first folder shown through the API in the session, and returned the new folder for `/Html`. So the query right after the error is not reliable evidence either way, and a handler that treats the error as success must accept both outcomes.
- The call to the folder already shown returns with no error.
- `mailTabs.create({displayedFolder})` returns the converted tab and hits the same throw. Measured on Thunderbird 153.7.0 with `O` on `/Html`, which the session had not shown. The tab opened on `/Html` and a toast read "folder.open failed: An unexpected error occurred". `folder.open` now accepts the error as it does for `update`. `create` takes only the folder and pane properties and rejects `windowId` and `active`.

### Folder lookup

- `folders.query({accountId, path})` and `folders.query({path})` return the folder. A path that does not exist returns an empty list, not an error.
- `folders.query({specialUse: ["inbox"]})` finds the Inbox. Local Folders has no Drafts, Sent or Archives folder until one exists on disk, so `specialUse` for those returns an empty list.
- Not measured: a folder renamed or deleted on a server, and a first display on a real IMAP folder.
### Find, hints and the command line from a message

- The command line opens in a main window and in a standalone message window. `overlay.mount` looks the window up among the `mail:3pane` and `mail:messageWindow` windows. A message tab and the reading pane sit in a main window, so the line opens there. Measurements for a message window are under "The command line in a message window".
- The body script reaches the background with `runtime.sendMessage`, and the background reaches the script with `tabs.sendMessage` on the front tab of the window. Both worked in the pane and in a message tab. The sender of a message from the script carries `tab.id` and `tab.windowId`. The background takes the window and the messages (`messageDisplay.getDisplayedMessages`) from the sender.
- The find is `window.find` in the message document. It selects the match and scrolls to it. The `wrapAround` flag measured as no help in a message tab (the search stopped at the last match), so the script wraps itself: at the end of the matches it moves the selection to the far end and searches again.
- Where the focus lands after the line closes: in a message tab `window.focus()` from the script puts it back in the message, so `n` and `N` work at once. In the reading pane the overlay returns the focus to the thread list, and `window.focus()` did not move it into the message. `F6` does.
- A hint pick focuses the link and the Experiment then sends the Enter. A real Enter on the focused link reached Thunderbird's own click handling: for a link whose text names `bank.example` and whose address is `127.0.0.1`, Thunderbird showed its Link Mismatch dialog (read from the e2e screenshot), as a mouse click does. A script `click()` is an untrusted event and skips that handling, measured with the e2e probe `hints: click() on the external link` (a content script clicks the same link): on Thunderbird 153.7.0 ESR and on Betterbird the pane went straight to the link address (an error page for the closed port) and no Link Mismatch dialog showed. So the pick focuses the link and the `hints` Experiment presses a trusted Enter (a `nsITextInputProcessor` key press in the window), which Thunderbird handles as a click. The e2e shot `hint_external_pick` shows the Link Mismatch dialog after the one-step pick on both apps. A link to a place in the same message scrolled to its target on Enter. Opening an external link in the system browser was not measured and is a hand check.


### The command line in a message window

Measured with the e2e piece `message/window_cmdline` on Betterbird 153.7.0 and Thunderbird 153.7.0 ESR, the same on both, with a window opened from the list of the Reading folder.

- The overlay draws in a message window. The box is `position: fixed` at the bottom of the window document, over the message, with the completion list above the input line. A main window with its own line open draws its line at the same time, and closing one leaves the other.
- Escape from the line: the first Escape hides the completion list and the second closes the line. A further Escape reaches Thunderbird, which closes a message window on an Escape that no line takes. A test that presses Escape until nothing changes closes the window. Escape that leaves insert mode in a message window is cancelled, so it does not close the window. The next Escape, in normal mode, does.
- Focus after the line closes needs no fallback. The focus capture takes the `messagepane` browser when the body had the focus, and the header element when the header had it, and both take the focus back. This holds after a command ran, after Escape, with the focus in the header, and when the message under the line changed (a message archived through the API while the line was open: the window shows the next message and `j` still scrolls it after two Escapes). No case left the keyboard stranded.
- What the window shows after the shown message leaves its folder (archive, delete, move to a folder, each from a window opened from the list): the window stays open and shows the next message of the list, and the line is gone with the command. For the last message of the list the window closes, with an open line too. No case left a blank window.
- A message window has the same status bar ids as the main window (`#statusTextBox`, `#status-bar`), and the mode label draws at the start of it: `-- NORMAL --` shows there, and `i` in the body draws `-- INSERT --` (e2e, both apps). A hidden status bar hides the label.

### Message header controls

Measured with the probe job `header_ids` (`ONLY=header_ids node tools/measure/run.mjs <app>`) on Thunderbird 153.7.0 ESR and Betterbird 153.7.0. The fixture message has a Cc line with two addresses, the tag Important, two attachments and a body link. A first run with one attachment gave the same list, apart from the attachment bar rows noted below. The job lists the elements under `#messageHeader` and `#attachmentView` of `about:message`, first in the reading pane and then in a message tab, with the default header layout and the light theme. Both places gave the same list. In a message tab the tab's `browser` is `#messagepane`, and `chromeBrowser` holds `about:message`. `#messagepane` was not remote and its document was readable in both places, on both apps.

| Element | Kind | Shown | Notes |
| --- | --- | --- | --- |
| `#hdrReplyToSenderButton` | `toolbarbutton` | yes | Reply |
| `#hdrDummyReplyButton`, `#hdrReplyButton` | `toolbarbutton` | hidden | |
| `#hdrReplyAllButton` | `toolbarbutton is=toolbarbutton-menu-button type=menu` | yes | Holds an inner `toolbarbutton.toolbarbutton-menubutton-button` (the main action, also shown) and a `dropmarker` |
| `#hdrReplyListButton`, `#hdrFollowupButton` | split buttons as above | hidden | Shown for list mail and news |
| `#hdrForwardButton`, `#hdrArchiveButton`, `#hdrJunkButton`, `#hdrTrashButton` | `toolbarbutton` | yes | |
| `#showCustomHeaders` | `toolbarbutton` | yes | Betterbird only (Headers) |
| `#otherActionsButton` | `toolbarbutton type=menu` | yes | More |
| `#starMessageButton` | `button role=checkbox` | yes | |
| `li.header-recipient` (`#fromRecipient0`, `#toRecipient0`, `#ccRecipient0`, ...) | `li is=header-recipient` | yes | One per address. Each holds a `button.recipient-address-book-button` |
| `li.tag` | `li` | yes | No id |
| `#disableDarkReader` | `input type=checkbox` | no | `#darkReaderToggle` shows only with a dark color scheme and the pref `mail.dark-reader.show-toggle` (stylesheet `messageHeader.css`). Its `click` listener flips `mail.dark-reader.enabled` |
| `#encryptionTechBtn` | `button` | hidden | Signed or encrypted mail only |
| `#attachmentToggle` | `button type=checkbox` | yes | |
| `#attachmentName` | `label role=button` | with one attachment | Hidden with two or more |
| `#attachmentSaveAllSingle`, `#attachmentSaveAllMultiple` | split buttons | one of them | Single with one attachment, Multiple with two or more |
| `#attachmentList richlistitem.attachmentItem` | `richlistitem role=option` | no | The list is collapsed until `#attachmentToggle` opens it |
| list header rows (`List-Help`, `Archived-At`, ...) | `div is=multi-url-header-row` | no | Empty for this message. The `Website` row holds an `a` on Betterbird and a `span.text-link` on Thunderbird |

The two apps differ only in `#showCustomHeaders` and the element in the `Website` row. The screenshots `header_pane.png` and `header_tab.png` of the job show the same header on both apps.

The e2e piece `message/header_hints` then ran `f` from the body on both apps, with the dark scheme:

- The `hints` Experiment's capture listener on the main window's `windowRoot` sees a key of the body before the body script's capture listener on the body window, in the reading pane and in a message tab. `j` typed while the labels showed ended them and scrolled nothing.
- `#messagepane.ownerGlobal` read from the Experiment was `undefined`, and the pick failed. `ownerDocument.defaultView` gives `about:message`.
- A script `click()` on `#hdrReplyToSenderButton` opens a compose window. On `#otherActionsButton` it opens the More menu, and on a `li.header-recipient` the address menu (shots `header_hints_more`, `header_hints_address`). On `#disableDarkReader` it switched the body to its own light colors, and a second click switched it back. A click on the inner main button of a split button (Reply All) was not run.
- `#attachmentToggle` opens the list, selects the first attachment and moves the focus into the list.
- `#otherActionsButton` has text (More), so a yank labels it. The other toolbar buttons have none.


## Unsubscribe

Not measured yet. The design rests on these calls, and each is a hand check:

- `messages.getFull(id)` returns the headers as lower-case names with a list of values. The `List-Unsubscribe` header is read from there.
- `windows.openDefaultBrowser(url)` is in the 153.7.0 schema and needs no permission. Whether it opens the system default browser on both apps is not run.
- `compose.beginNew(undefined, {to, subject, body, identityId})` opens a draft with those fields and the identity that received the mail.
- Hostile header samples (`http:`, `javascript:`, `data:`, `file:`, malformed brackets) open nothing. The parser tests cover this. A run with real mail is a hand check.

## Thread verbs

Measured with the end-to-end run on the fixture Inbox (ten threads of four, opened collapsed) on Thunderbird 153.7.0 ESR and on Betterbird. The chrome functions are `threadTree.expandRowAtIndex` and `collapseRowAtIndex`, `commandController.doCommand("cmd_expandAllThreads")` and `("cmd_collapseAllThreads")`, and `getRowAtIndex(row).scrollIntoView` after `scrollToIndex`.

- Expand and collapse of one row work on both apps. After `l` on a collapsed root, `j` enters the thread. After `h` on a root, `j` skips its replies.
- `cmd_expandAllThreads` and `cmd_collapseAllThreads` work on both apps through the `commandController` global of `about:3pane`. After `z R` the row below the first root is its first reply. After `z M` it is the next root.
- `mailTabs.setSelectedMessages` with a thread root id selects the root and leaves the thread closed.
- The tree has no call that places a row: `scrollToIndex` only brings it into view. The verb calls it first (only rows near the view have an element), then `scrollIntoView` on the row, then `scrollBy` back by the sticky column header height read at run time (all of it for top, half for center, none for bottom). Without the move, `z t` hid the row under the header in the Betterbird table view.
- With the move, `z t`, `z z` and `z b` put the row at the top, middle and bottom of the list on both apps, in the Betterbird table view and the Thunderbird card view, in a list tall enough for several rows. The list clamps at its ends: a row near the start cannot reach the middle or bottom, a row near the end cannot reach the top.
- In a view grouped by its sort column, a group header row reports the message key of its first member, so the header and that member have the same id.

## Save attachments

Taken from the API schemas. Not yet measured on a running Thunderbird or Betterbird, so each point is a hand check.

- `downloads.download` resolves when the download starts, not when it ends. The command ends then too. The blob URL stays until `downloads.onChanged` reports `complete` or `interrupted`, with a ten-minute fallback for a download that never reports one, so a large file is not cut short.
- `filename` is relative to the Downloads directory, so the add-on cannot write elsewhere.
- `messages.listAttachments` returns `contentDisposition` and `type` on 153. The handler skips inline parts and every part whose type is not `normal` (a deleted attachment leaves a placeholder, a detached or linked part has no bytes in the message) and reports how many it skipped. A removed attachment still reports `normal` on real mail (see the next section), so the handler saves its placeholder.
- An explicit `saveAs` wins over the "always ask where to save" setting, so `where: downloads` sets `saveAs: false` and never shows the dialog. A canceled dialog rejects the call and counts as not saved.
- Hand checks: the bytes of a file saved with `g a`, a tens-of-MB attachment, Betterbird, a mail with a hostile file name, and a mail with a deleted attachment and an inline logo.

## Read one attachment for the bridge

Measured by the e2e piece `bridge/attachments` on Thunderbird 153.7.0 ESR and Betterbird 153.9.0, through the real host and command line, in a Local Folders mbox. An IMAP message that is not stored offline was not measured.

- `messages.getAttachmentFile` returns the exact bytes: a PDF of 1.5 MiB, one of exactly 25 MiB, an inline PDF, a UTF-8 text file and a message that is a single PDF with no multipart (its part is `1`). The 25 MiB file took about 5 s from the command to the saved file.
- `size` in `messages.listAttachments` counts characters for a text part. A UTF-8 file of 1,350 bytes was listed with 1,150.
- A removed attachment reports the type `normal`, not `deleted` or `detached`. Thunderbird writes `X-Mozilla-Altered: AttachmentDeleted; date="..."` and the API compares the whole header with `AttachmentDeleted`. The `headers` of the listed attachment hold the real answer, and a deleted one also has the content type `text/x-moz-deleted`. `getAttachmentFile` returns the placeholder text for it.
- `listAttachments` lists an inline PDF, a deleted attachment and an attached message (`message/rfc822`), and never the text of the message.
- `messages.getFull` with `decrypt: false` can report `decryptionStatus: "none"` for a message that Thunderbird then decrypts. It keeps about 300 characters of an attachment for that check, so it misses a PGP message further down in a text attachment. Measured by hand on Betterbird 153.9.0 with a throwaway key: `getAttachmentFile` gave the decrypted text, and `getFull` with `decrypt: true` did not report `none`. Without the key `listAttachments` throws.
- `storage.session` is empty after a restart of the application on the same profile.
- A message had another id after a restart than before it, so an id kept across a restart names another message or none.

## Links and embedded pictures for the bridge

Measured by the e2e piece `bridge/links` on Thunderbird 153.7.0 ESR and Betterbird 153.9.0, through the real host and command line, in a Local Folders mbox. Both apps gave the same results.

- `listAttachments` lists each embedded PNG of a `multipart/related` part: one with `Content-Disposition: inline`, one with a name and no disposition, and one with neither a name nor a disposition. Its `getAttachmentFile` bytes are exact.
- `contentDisposition` is `attachment` for a part with no such header (read in `convertAttachment` of Betterbird's `ext-messages.js`), so it does not tell an embedded picture from an attached file. The `content-id` in `headers`, matched with the `cid:` pictures of the HTML, does.
- `messages.getFull` with `decrypt: false` gives the HTML part beside the plain part, with its `cid:` addresses as sent.
- `getFull` gives no `body` for an attached `text/html` part, with a file name or without, and marks each with a `name`, empty in the second case (read in `convertMessagePart` of Betterbird's `ext-messages.js`). The HTML of an attached message sits below a `message/rfc822` part. No link of the three reached the `message` read.
- `DOMParser` takes quadratic time on some HTML. Measured by hand in headless Firefox: 37 KB of open `<b>` tags with distinct attributes and then paragraphs took 12 s, since each paragraph gets a copy of every open one, 500 KB of open `<div>` tags took 12 s, and 1 MB of attributes on one tag took 4.6 s.
- `DOMParser` in the background page made no connection for HTML with remote pictures (`src` and `srcset`), style sheets, `preload` and `preconnect` links, scripts, frames, media, event handlers and a refresh, in a profile that lets mail load remote content. Showing the same message connected at least 18 times.

## New-mail notifications

Taken from the API schemas and the 153.7.0 notification code. Not yet measured on a running Thunderbird or Betterbird, so each point is a hand check.

- Action buttons do not work. The `notifications` schema lists `buttons`, but `ext-notifications.js` carries `TODO Bug 1190681, implement button support`, and `onButtonClicked` never fires. Only `onClicked` and `onClosed` work. The add-on shows no buttons, and the click opens the message.
- `messages.onNewMailReceived` fires after filters and junk classification, for the Inbox and normal folders unless `monitorAllFolders` is set. The handler keeps the Inbox only, by `folder.specialUse` (the live field, where `type` is the deprecated MV2 one), and skips read and junk messages.
- The notification id to message ids map is in memory. The background page is persistent and Thunderbird clears every notification of the add-on when it shuts down, so no entry outlives the page. `onClosed` drops an entry. Turning the setting off clears every open notification and the map. The setting is checked again before each notification is created.
- A click clears its notification. On a message that is gone (`messages.get` rejects) it shows a notification and opens nothing. A moved message keeps its id and opens. The batch click opens the first message of the batch.
- The first page of the delivered message list is the only page read. A delivery larger than one page is not counted past it.
- Hand checks: the notification renders on Wayland, Plasma and GNOME with no buttons; real mail triggers it and the click opens the message; Thunderbird's own alert also shows (a double alert); Betterbird behaves the same.

## Quick reply draft

Measured with the end-to-end run on Thunderbird 153.7.0 ESR and on Betterbird (the same result on both), with an identity that has a text signature, once in plain compose and once in HTML compose. `compose.beginReply` resolves to the compose tab, and `getComposeDetails` right after it returns the finished draft with the quote and the signature, so no wait is needed.

- The recipient follows the message header. Single 2 of the fixture Inbox has a `Reply-To` of `reply-to-s2@fixture.invalid` and a different sender (`single2@fixture.invalid`). `g r 1` (the same `compose.beginReply` call with `replyToSender` that `r` and `msg.reply` use) opens a compose tab whose To field holds only the Reply-To address, in plain and in HTML compose, on Betterbird. Thunderbird 153.7.0 ESR was not run here (it is not installed and was not fetched). The e2e pieces `quick_reply_plain` and `quick_reply_html` assert it. The README, the Settings page, the quick start and the command intent say so. There is no toast and no separate reply mode.
- Inserting the slot text above the quote with `getComposeDetails` and `setComposeDetails` keeps the quote and the signature in both compose modes. The default draft is a reply below the quote with the signature at the bottom (neither `reply_on_top` nor `sig_bottom` set): the cite line, the quoted text, then the signature (`moz-signature`). The insert in a reply above the quote is measured on Betterbird alone (e2e kinds `quick_reply_html_top` and `bridge_draft_html_top`).
- A reply above the quote (`reply_on_top` 1) opens with the cursor line `<p><br></p>` first, ahead of the signature when `sig_bottom` is false, the cite line and the quote; with `mail.compose.default_to_paragraph` false the cursor line is a bare `<br>` (measured on Betterbird 153.7.0 alone). The HTML insert therefore puts the text and its blank line in place of that line, so the signature follows the text wherever the identity puts it. An insert before the cite line left the empty line above the text and the signature above it too. A body that starts with anything else, text typed before a `<br>` included, gets the insert before the cite line. Plain compose puts the text at the very top in every layout.
- An empty `div` does not survive `setComposeDetails`, so the blank line after the text is an empty `<p><br></p>`.
- The HTML path sets the text with `textContent`. A slot text of `Second & <b>line</b>.` reads back as `Second &amp; &lt;b&gt;line&lt;/b&gt;.` in the draft body, so it is not live markup.
- A preset `body` on `beginReply` was not measured, because the insert after the draft opens keeps both parts.
## Follow-up reminders

`msg.remind` is built on standard MailExtension APIs and is not measured in a running Thunderbird yet. Left for a hand check:

- A reply is a message newer than the anchor in the Inbox or an Archives folder of the anchor's account, subfolders included (Thunderbird archives by year, into Archives/2026 and so on), whose `References` or `In-Reply-To` header names the anchor. The check runs only when the reminder is due, and not in the first 5 minutes after a start, because the folders have not synced then. A reply that arrived while Thunderbird was closed cancels the reminder once the sync has brought it in. A reply that syncs later than the grace is missed, which is a hand check. An anchor in Trash or Junk counts as deleted.
- The reply check reads the headers of each newer message in those folders, so a busy Inbox makes the check slower. A reply filed in any other folder is not seen, and a header that cannot be read is skipped.
- Hand check: a reply archived into a year subfolder of Archives cancels the reminder.
- The `Follow up` tag is created on first use, which needs the `messagesTags` permission.
- The notification id holds the account and the Message-ID header of the anchor. A click looks the anchor up and opens it in a tab.


## Step keys and visual mode

Measured with the end-to-end run on Thunderbird 153.7.0 ESR and on Betterbird, which gave the same times within 6 ms (`E2E_SCALE=1`: the 10,000-message Big folder, 3 of every 10 unread and 1 in 25 starred, plus 50 folders of 100). Each time is the wall time from the last key to the selection change, polled through the helper's light `selection` command. Polling has a granularity of about 100 ms, and the `j` baseline is 218 ms, so the cost of a step is the number minus that.

| Key | Time |
| --- | --- |
| `j` (baseline) | 218 ms |
| `] u`, next unread one row away | 319 ms |
| `] s`, next starred up to 25 rows away | 318 ms |
| `2000 ] u`, a pass over about 6,000 rows (13 blocks of 500) | 3327 ms |
| `] U` with unread rows ahead | 317 ms |
| `] U` from the last row of Big, no unread ahead: 52 folder counts, one query, a folder change | 219 ms |

- `app.viewRows` costs about 0.25 s per block of 500 rows in a folder of 10,000, so a step that finds its match nearby takes one block. A count reads each block once.
- `folders.getFolderInfo` throws "An unexpected error occurred" for a folder Thunderbird has not opened yet, and a different error for a root folder. The step reads a failing count as none.
- `messages.query` with `messagesPerPage: 1` and `autoPaginationTimeout: 0` can return an empty first page with a list id. The step follows it with `continueList`.
- Selecting a message in the thread list marks it read when the message pane shows it, so an unread step that walks the list leaves the rows it visited read.
- `threadTree.selectedIndices = [...]` followed by `threadTree.currentIndex = end` selects a range with the current row at its end. `_selectRange(anchor, end)` of the tree sets the current row to the anchor.

### Picking rows with Space

Measured with `tools/measure` (headless, a fresh profile, an Inbox of 10 collapsed threads of 4 and 20 single messages) on Thunderbird 153.7.0 ESR and Betterbird 153.7.0esr-bb13. Both gave the same state in all 46 cases, and the timings differed by a few milliseconds.

- `threadTree.currentIndex = n` moves the current row and nothing else, with one row selected or several: the selection, `getSelectedMsgHdrs`, the message pane and the `select` event stay as they were. So a motion moves only the cursor through it.
- `toggleSelectionAtIndex(n)` adds the row or takes it out, makes it the current row (also when it takes the row out) and fires one `select` event inside the call, so the message pane has changed when it returns. With `suppressEvent` no event fires and the pane goes stale until the next one, so the runtime never suppresses it. On a collapsed thread root it toggles the whole thread: one selected row, every message of the thread in `getSelectedMsgHdrs`.
- Two or more selected rows make the message pane show Thunderbird's multi-message summary.
- With no binding, Space on an unselected current row selects that row alone about 270 ms after the key (the kept rows drop), and does nothing on a selected row. Ctrl+Space toggles the row. Escape does nothing in the thread list and fires no event, with any number of rows selected. So the Space command swallows its key, or a kept selection is lost whenever the cursor sits off it.
- A folder change drops the selection, and a return to the folder restores it: Thunderbird keeps a selection per folder.
- A new message never changes a kept selection. The view follows the selected messages, so their rows and the current row shift when a message sorts above them.
- Collapsing a thread keeps a multi-selection only when the lowest selected row is outside that thread. A selected reply inside it drops out with no event and a stale pane. When the lowest selected row is in the thread, the thread root alone replaces the selection.
- Deleting a selected row from outside the list (`messages.delete`) collapses the selection to one row at the lowest selected index, after the call returns. Deleting an unselected row leaves it.
- The current row has its own mark, read from the `tree-listbox.css` of Betterbird 153.7.0esr-bb13 and seen in the end-to-end run's screenshots in table view, light and dark. The `currentIndex` setter moves the `current` class to the row. While the list body has the focus (`:focus` or `:focus-within`), a current row that is not selected gets a 1px dashed outline in the selection color. With two or more rows selected (`multi-selected` on the table), a current row that is selected gets a 1px dashed outline in the selected text color. A current row that is the only selected row gets none. Without the focus in the list body, neither outline draws. Card view marks the current row only with a background 10 percent toward the selection color, against 15 percent for a selected row. So a list body without the focus shows the mark on a selected cursor row among several and none on an unselected one: the outline of an unselected row needs the focus, the other does not. A cursor-only move therefore focuses the list body. The cursor sheet's outline, measured in the end-to-end screenshots on Betterbird in table and card view, light and dark: `currentColor` failed on a selected row, because the row's text is white and a white edge on a blue row beside a white list reads as a narrower row. `CanvasText` with a 3px inset shows on both.

## Panes, undo and pages

Measured with the end-to-end run on Thunderbird 153.7.0 ESR and on Betterbird, with the same result on both. Native Down tells which pane has the focus: it moves the selection of the pane that holds it.

- `about:3pane` has the globals `folderTree` (the folder pane, `ul#folderTree`) and `messageBrowser`. The tree has `selectedRow`, `expandRow(row)` and `collapseRow(row)`, which do nothing on a row without children or in the state asked for. `folderTree.focus()` and `threadTree.table.body.focus()` give the focus to the folder pane and the thread list. `messageBrowser.contentWindow.getMessagePaneBrowser().focus()` gives it to the message body of a single shown message.
- A collapsed thread root shows the thread summary and no message body, so focusing the message pane on it leaves the focus where it was. The check selects a single message first.
- `paneLayout.folderPaneVisible` and `paneLayout.messagePaneVisible` in `about:3pane` give the same answer as the `mailTabs` fields after `w f` and `w m`. With either pane hidden, `H` and `<A-l>` left the focus in the thread list and showed the refusal toast.
- `folderTree.rowCount` counts the visible rows. Setting `folderTree.selectedIndex` selects the row, scrolls it into view and opens the folder, and the focus stays in the folder pane. `j`, `k`, `g g` and `G` there moved the folder selection.
- `g i` from the folder pane (after `j` opened another folder) shows the Inbox and a following Down moves the thread list selection, so `paneFocus` after `mailTabs.update` takes the focus from the folder pane. The end-to-end run shows the same on both apps.
- `H` and `<A-l>` typed into the quick filter reach the field: `H` filtered the list and no pane took the focus.
- `h` on the account row of Local Folders closes it, and Down then stays on the account row. `l` opens it, and Down reaches the Inbox.
- The folder tree rows are `li` elements. A folder with subfolders has the class `children`, and a closed one also `collapsed`. One invisible wrapper row with the classes `unselectable children` holds every account and is no visible row (`rowCount` does not count it). Closing it empties the folder pane, so `z M` and the parent lookup of `H` skip it. `z M`, `z R` and `H` on a folder, on a child, and from the thread list gave the same result on both apps.
- The folder pane verbs live in a second Experiment API, `folderpane`, with its own script. The design rests on Firefox loading an Experiment script on the first call to its API, which is how it treats an API with no startup event. That timing was not measured on its own. The end-to-end run shows only that the verbs work.
- The focus is in the folder pane when the focus chain of the main window holds an element with the id `folderTree`.
- The window handler takes every key while the message pane has the focus, so `g e` and `g f` there run through the message tree and the background. Both moved the focus out (measured when a body script held these keys).
- `cmd_undo` is a command of the main window's `DefaultController`. `cmd_openConversation` is a command of the `commandController` of `about:3pane`. Both have `isCommandEnabled`.
- What `cmd_undo` undoes, on the fixture Inbox: a delete by the native Delete key is undone and the thread returns to the Inbox. `d d` (the `messages.delete` API) is not undone, and `:undo` after it changes nothing. A second `:undo` with nothing left to undo changes no mail. `u` and `:undo` now run DesertBird's own undo log instead (see `docs/design.md`, `msg.undo`), and the native step is left to Thunderbird's Edit menu.
- `cmd_openConversation` is enabled for one selected message that the search index covers. It opened a conversation tab in the full run and was disabled in a fresh profile, where `g C` opened nothing and the command refused with a message. Keys do not run in the conversation tab.
- `openAddonsMgr("addons://list/extension")` and `openAddonsMgr("addons://list/theme")` open or reuse the Add-ons Manager tab. `openContentTab("about:config")` opens the configuration editor in a tab. Keys do not run in those tabs, so the next key press needs the mail tab in front.

## Pane sizes

Read from the Betterbird 153 source (`pane-layout.mjs`, `pane-splitter.js`, `about3Pane.xhtml`), and the live move measured with the end-to-end run on Betterbird in the classic layout. Thunderbird ESR was not run.

- `paneLayout.folderPaneSplitter` and `messagePaneSplitter` are `pane-splitter` elements. `resizeElement` is the pane a splitter sizes, `resizeDirection` says whether it sets the width (`horizontal`) or the height, and `width` and `height` hold the wanted size. Setting one writes a CSS variable that the grid takes as a maximum (`minmax(auto, var(...))`), so the pane can come out smaller than asked. The verb sets the size again to what the pane took, as `_updateSize` does for a drag.
- Only `PaneLayout` listens for `splitter-resized` on these two splitters, and it stores `splitter[width or height]` in XULStore under `folderPaneBox` or `messagepaneboxwrapper` at `chrome://messenger/content/messenger.xhtml`. Other `splitter-resized` listeners (the column headers, the address book, compose) sit on other splitters. A drag fires the event when it ends, and a plain `width` set fires nothing, so the verb dispatches it.
- Measured: with the folder pane focused in the classic layout, `l` in resize mode moved the splitter 24 pixels right, `3 l` three steps, `h` one step back, and `=` returned it to its first place. `j` in the thread list moved the border above the message pane 24 pixels down. The splitter x and y were read from screenshots (309 and 166 at the start).
- Not measured: how soon XULStore writes `xulstore.json` after `removeValue` or the event, a restart with a stored size, the five other layouts, and Thunderbird ESR. The layout facts come from the source.

## Mode label

- The label is a XUL `label` with class `statusbarpanel`, inserted before the first child of `#statusTextBox` (else `#status-bar`) of `messenger.xhtml`. Measured on Thunderbird 153.7.0 and Betterbird with the end-to-end run: it draws at the start of the bar, left of the status text.
- A `focusin` and `focusout` capture listener on the window sees focus move into and out of the quick filter, which sits in `about:3pane`. The label reads the innermost focused element (`focus.ts`) on each event, so insert mode follows the field.
- The label colors come from the theme setting. The classic style colors the text with the mode role and the badge style fills a pill with it. Thunderbird's own `--color-yellow-50` and the other palette variables were used before and gave about 1.9 to 1 on a light status bar.

## Color scheme

Measured on Thunderbird 153.7.0 headless, with the Thunderbird theme (Compact Dark or Compact Light, or none) set against `ui.systemUsesDarkTheme`:

| Where the query runs | Follows |
| --- | --- |
| `matchMedia("(prefers-color-scheme: dark)")` in the main window (chrome) | Thunderbird's theme |
| the same in an extension page mounted in the window (hud, command line) | Thunderbird's theme |
| the same in an extension page in a tab (options) | Thunderbird's theme |
| the same in the background page | the OS |

So a surface in the window needs no setting to pick dark or light: it asks its own `prefers-color-scheme`. The background page cannot choose, so it sends both sets and the window side picks. `#status-bar` reads `rgb(39, 39, 42)` under a dark theme and `rgb(250, 250, 250)` under a light one, with the OS set either way.

## Zoom per tab kind

Measured on Thunderbird 153.7.0esr and Betterbird 153.7.0esr-bb13 with the `zoom` job of `tools/measure/` (`ONLY=zoom`). Both answer the same.

- `messenger.tabs.getZoom` and `tabs.setZoom` do not exist. `window.ZoomManager` exists in the main window and the message window, with MIN 0.2, MAX 5 and full zoom.
- `window.getBrowser()` names the browser Thunderbird zooms: `#messagepane` in the mail tab (when a message shows), a message tab and a message window, and the tab's own browser in the address book, settings and content tabs (own pages and web pages). It is null in calendar, tasks and a mail tab with no message, where `ZoomManager.setZoomForBrowser` throws.
- The zoom stays on the browser. The message pane of the mail tab keeps it on another message, another folder and after other tabs; a new message tab or window starts at 100%. The address book and settings keep it across a tab switch. A content tab keeps it on reload and on another path of the same host; a new tab of the same page starts at 100%.

## Page actor

Measured on Thunderbird 153.7.0esr and Betterbird 153.7.0esr-bb13 by the `web` kind of `tools/e2e/` (`web_checks.mjs`), 2026-11-20. Rerun that kind on every ESR bump: the actor API is chrome-only and changes without notice.

- `ChromeUtils.registerWindowActor` takes `esModuleURI` for both halves. The modules load from a `resource://` root set with `nsIResProtocolHandler.setSubstitution` onto the add-on's `rootURI` (`jar:file:...xpi!/`), in the web content process and in the extension process. The older `moduleURI` was not tried: it named a JSM, which these versions no longer load.
- `tabs.create` with an `http` address opens a content tab whose browser (`contentTabBrowser<n>`) is remote and sits in `#tabpanelcontainer` of `messenger.xhtml`. Its `currentTabInfo.browser` is that browser.
- From the actor parent module, `ownerGlobal` reads `undefined` on that embedder browser. `ownerDocument.defaultView` gives the main window.
- The child's `keydown` listener with `capture: true` runs before the page's own capture listener on its window: a key it cancels never reaches the page.
- With `allFrames: false`, a key typed in a same-origin frame reaches no child: the top-level page's listener does not see it.
- Going back to a page restores it from the back-forward cache (`pageshow` with `persisted` true), with its old child. The child's `pageshow` listener runs then.
- Neither app restores a web page tab after a restart, so the e2e cannot open a page before the actor registers. Not measured: whether a registration reaches the listeners of a page loaded before it, and whether `unregisterWindowActor` stops the listener of a child that exists. The actor does not rely on either: its start makes an actor for each open tab, and its stop turns every child off first.

## Next and previous message in a message window

Measured on Betterbird 153.7.0 and Thunderbird ESR 153.7.0 with a probe Experiment in a headless session (the `tools/measure/` harness plus a temporary job that is not kept). The commands live on `commandController` of the `about:message` document inside the message window (`win.messageBrowser.contentWindow.commandController`), the same holder that `cmd_openConversation` uses. Every result came out the same on both apps.

### The commands and `isCommandEnabled`

All four commands exist (`supportsCommand` true) in every window. `isCommandEnabled` is true when the controller has a view (`gViewWrapper.dbView`) and false when it has none. The window's own `<command>` elements (`cmd_nextMsg` and the rest) follow: no `disabled` attribute with a view, `disabled=""` without one.

| Message window opened from | View | `cmd_nextMsg` | `cmd_previousMsg` | `cmd_nextUnreadMsg` | `cmd_previousUnreadMsg` |
| --- | --- | --- | --- | --- | --- |
| The thread list (`MailUtils.openMessageInNewWindow(hdr, gViewWrapper)`, what a double click does) | Clone of the list view | enabled | enabled | enabled | enabled |
| `messageDisplay.open({ location: "window", messageId })` (the add-on API) | View of the message's own folder | enabled | enabled | enabled | enabled |
| An .eml file (`messageWindow.xhtml` with a `file:` URL, as `thunderbird file.eml` does) | None | disabled | disabled | disabled | disabled |
| A search (Search Messages dialog) | Not measured, see below | | | | |

`doCommand` after a false `isCommandEnabled` is not run by `app.appCommand`, so a window from an .eml refuses with `enabled: false` and nothing changes.

Search: the probe could not open the Search Messages dialog headless (`SearchDialog.js` read `gCurrentFolder` before its folder picker had loaded), so that row is open. The code in `mailCommon.js` gives the answer for a window opened with a search view: `isCommandEnabled` returns false only for a missing `dbView` or a dummy message, and the search view is a view, so the expected answer is enabled. A message opened from a Gloda results tab was not tried. Measure both before relying on them.

### What the window does at the first and last message

The view was the Inbox as a threaded list (30 rows, collapsed threads). The unread cases ran with `mailnews.nav_crosses_folders` 2 (never cross) unless noted.

| Command | At the first message | At the last message | Window |
| --- | --- | --- | --- |
| `cmd_nextMsg` | moves to the next message | stays on the same message, no wrap | stays open, no prompt |
| `cmd_previousMsg` | stays on the same message, no wrap | moves to the previous message | stays open, no prompt |
| `cmd_nextUnreadMsg` | moves to the next unread message | wraps: jumps to an unread message earlier in the list (the view navigates with wrap on) | stays open, no prompt |
| `cmd_previousUnreadMsg` | stays on the same message, no wrap, although unread messages exist below it | moves to the previous unread message | stays open, no prompt |

- `isCommandEnabled` stays true at both ends. The command returns without a change, so the enabled answer cannot tell that a step has nowhere to go. The step command asks the view first, see below.
- With no unread message left in the list, `cmd_nextUnreadMsg` at the last message stays on it. This held for `nav_crosses_folders` 2, 0 and 1: no folder change and no prompt in the message window. In the main window the same setting changes folders and prompts (`CrossFolderNavigation` in `msgViewNavigation.js`), so a message window does not match it here.
- A message window shows one message and keeps its view. Reading a step moves the window's message id, so the hint labels and find state of the old message end.
- The unread steps do not wrap in the same way: next unread wraps at the end, previous unread does not wrap at the start.

### The view check the step command uses

`viewNavigate(motion, key, index, thread, false)` on `gViewWrapper.dbView` (the call `_navigate` makes with wrap on) gives the row a step would go to, with no wrap and no change to the window. Measured in the e2e run on both apps (the Reading folder, a window opened with `messageDisplay.open`):

- The answer is in `key`, and the all-ones key (`nsMsgKey_None`) means no row. The index cannot tell: previous unread with none left gave key none and index 0.
- At the first message `previousMessage` and at the last `nextMessage` give the shown message's own key. `_navigate` returns on that, so it is no row to step to.
- Next unread past the last unread message gave key none with wrap off, where the command itself wraps to an earlier unread message.

`app.appCommand` runs the check before `doCommand` for the four step names and answers false when it finds no row, so the background refuses with a toast and never wraps.

## Toolbar popup focus

Measured on Betterbird, headless e2e, popup opened by a click on the DesertBird toolbar button.

- Thunderbird's `ExtensionPopups.sys.mjs` sends `Extension:GrabFocus` to the popup browser on `popuppositioned`, and `ext-browser-content.js` answers with `Services.focus.focusedWindow = content.window`. The page needs no `focus()` call of its own to get keys.
- At `popupshown` nothing has the focus yet (`document.activeElement` is the body, `commandDispatcher.focusedElement` is null). About 400 ms later `document.activeElement`, `commandDispatcher.focusedElement` and `Services.focus.focusedElement` are all the `browser.webextension-popup-browser` of the panel `#webextension-remote-preload-panel`.
- A keydown in the popup reaches the main window's capture listeners first, with the popup browser as `target` and `originalTarget`. A listener that cancels it there keeps it from the page. Before the fix, the key runtime did exactly that under the open `panel`, so `j` did nothing (and with the swallow off it moved the thread list).
- A key in the ~400 ms before the focus arrives still goes to the old focus, so the key runtime swallows it under the open panel.
- A plain key the popup page does not cancel (`a`) archived nothing under it.
- The popup opens the Settings or help tab while its own browser still holds the focus, so `TabSelect` finds the popup browser focused and not the window body. Unless the page focus hook moves the focus into the new tab, the page takes no key until a click (`q` left the help tab open).

To log from the Experiment in an e2e run: call `window.dump()` and set the pref `browser.dom.window.dump.enabled` to true. The lines land in the piece's `app.log`. Run with `E2E_KEEP=1` (and `E2E_CONSOLE=1` for `console` output), because a run removes its work dir after a success.

## List and date filters

Measured on Betterbird 153.7.0 alone (Thunderbird was not installed), headless, on local mbox folders: the 60 message Inbox and folders of 5,000 and 10,000 messages, with `mailnews.customDBHeaders` left at its default (empty). The `filter` Experiment (`b m l`, `b m d`) rests on these results.

- `QuickFilterManager.defineFilter` from an Experiment works with no `domId` and so no button. The state goes in with `filterer.setFilterValue`, then `quickFilterBar.updateSearch()` runs the search. `isAnyFilterActive()` is true and the status bar counts the rows. `filterer.clear()` and `setQuickFilter(tab, {})` both remove it.
- Set alone, the filter leaves the Quick Filter toggle unpressed and shows no "N messages" label. `filterer.visible = true` and `reflectFiltererState()`, as `setQuickFilter` does, draw both.
- Every `mailTabs.setQuickFilter` call drops the filter, because it calls `filterer.clear()` first. That holds for `b u`, `b s` and each step of `/` with its Escape, since the add-on's search also goes through `setQuickFilter`. A `filter.set` call right after restores it. Between the two calls the list holds the rows of the quick filter alone for about 7 to 23 ms. Whether a frame paints in that gap is not known. Typing in the bar's own text box does not drop it.
- The custom terms AND with the unread, starred and text filters, in any order.
- A List-Id `OtherHeader` term (`arbitraryHeader` `List-Id`, `Contains`, the id with its angle brackets) took a median of 40, 126 and 218 ms on the three folders. A same-day date term took 36, 54 and 57 ms. `messages.getFull` of one message took 1 to 2 ms (29 ms at most). The fixture messages are small and were in the page cache, so a real folder can be slower. IMAP was not measured.
- A date term value is in microseconds (`nsIMsgSearchValue.date`), and the terms compare local calendar days, not instants. One `Is` term with the message's own date matched its day in 13 of 13 cases: 00:00:00, 00:00:30, 23:59:30, 23:59:59, the 25 hour day and the 23 hour day of daylight saving time. `IsAfter` the day's start returned no rows, because it excludes the whole day.
- `gDBView.rowCount`, the tree view and `mailTabs.getListedMessages` agree on the row count under the filter, so `folderpane.viewRowCount`, `app.viewRows` and the `/` count read the filtered list.

## Arrow keys into native menus

Measured on Thunderbird 153.7.0esr and Betterbird 153.8.0, 2026-11-23, with a probe Experiment in a headless session (the `tools/measure/` session and fixtures plus a temporary add-on that is not kept). Every result came out the same on both apps. The question: once a capture listener on the window root has taken `j` under an open menu, which way of making an ArrowDown moves the menu? A move counts when the active item of the open `menupopup` (`_moz-menuactive`) or the focused button in the open `panel` changed.

The methods:

- Real Down: `wtype` Down, the control.
- Timer TIP: `nsITextInputProcessor.beginInputTransactionForTests(window)` plus `keydown` and `keyup` of ArrowDown, from a 0 ms `setTimeout` started in the `j` listener. `window` is the top chrome window whose root holds the listener.
- Nested TIP: the same, called inside the `j` listener.
- Chrome event: `new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true })` and its `keyup`, built from the target's window and dispatched synchronously inside the `j` listener. An event that chrome code builds and dispatches has `isTrusted` true, so this is not the untrusted event the design guessed at. Dispatched at the open popup (for a `panel`, at the focused element inside it), and in a second run at the `j` event's `originalTarget`.

| Menu | How it opened | Real Down | Timer TIP | Nested TIP | Chrome event at the popup | Chrome event at the key's target |
| --- | --- | --- | --- | --- | --- | --- |
| Thread list `mailContext` (`about:3pane`) | Shift+F10 in the thread list | moves | moves | fails | moves | moves |
| App menu `appMenu-popup` | click, Escape, Space on the button | does not move | moves | fails | moves | moves |
| Settings menulist (`defaultWebSearch`, `about:preferences` in a tab) | Alt+Down on the focused menulist | moves | moves | fails | moves | moves |
| Compose body `msgComposeContext` | Shift+F10 in the body | moves | moves | fails | moves | moves |
| Message window `mailContext` (`about:message`) | Shift+F10 in the message body | moves | moves | fails | moves | moves |
| Page tab `browserContext` (remote extension page) | Shift+F10 in the page | moves | moves | fails | moves | moves |
| Message pane `mailContext` (`about:message` in the mail tab) | `openPopupAtScreen` while the focus stays in the thread list | does not move | does not move | fails | moves | does not move |

- Nested TIP: `beginInputTransactionForTests` returns false inside the keydown of a real key, so nothing is pressed. From the 0 ms timer it returns true every time.
- A chrome event dispatched at the popup moves every kind, inside the keydown, with no timer. It also reached the window root's capture listener as a trusted ArrowDown, so a listener that replays keys must mark its own event.
- App menu opened by a mouse click, the focus still in the thread list: the chrome event dispatched at the panel itself moves the menu selection, with the list unmoved (Betterbird 153.8, the e2e popup piece, 2026-11-24). So `j` and `k` move the app menu however it was opened.
- The event needs `code` for the app menu. Built with `key` and `keyCode` only, it reached the focused button and was not cancelled, and the focus stayed. With `code: "ArrowDown"` the panel cancelled it and the focus moved (Betterbird 153.8, the e2e popup piece, 2026-11-24). A `menupopup` moved either way. `ownerGlobal` of a popup reads `undefined` from an Experiment script, so the event is built from `ownerDocument.defaultView`.
- The popup manager listens on the popup's own document. A key in another document does not reach it: with the focus in `about:3pane` and a popup open in the pane's `about:message`, a real Down, a TIP and an event at the focused element all leave the popup alone. Only the event at the popup moves it.
- App menu: a real Down from `wtype` did not move the focus from the first button, on the first and on a later open, while the TIP and the chrome event moved it to the second. The cause is not known. Issue #161 is about the e2e check that presses that Down.
- `j` reached a capture listener on the window root in every row: the main window for the thread list, the app menu, settings and the page tab, the message window and the compose window for theirs. The `j` target was the focused element (`tbody`, the button in the panel, the menulist, the remote `browser`, the message or compose `body`), never the popup.

### ArrowLeft and ArrowRight

The same chrome event, with `ArrowLeft` or `ArrowRight` (keyCode 37 and 39) dispatched at the innermost open popup, measured on Betterbird 153.8.0 and Thunderbird 153.7.0 ESR in the e2e popup piece (2026-11-24), read as pixels against a closed baseline.

- Thread context menu, Mark highlighted: `l` opens the Mark submenu, `h` closes it and leaves the context menu open. A real Right and a real Left reach the same pixels.
- Menu bar menu (File opened by Alt+F, Close highlighted, which has no submenu): `l` moves to the Edit menu, and `h` from there moves back to File with its first item highlighted. A real Right also opens Edit, but with its first enabled item (Delete Selected Messages) highlighted. After `l` no item is highlighted, so the next `j` selects the first one. This is the one difference from a real arrow.

### `popupshown` at the window root

A capture listener for `popupshown` and `popuphidden` on `windowRoot` saw every popup above, with the popup as `originalTarget`: `mailContext` in `about:3pane`, `mailContext` in the mail tab's `about:message` (two documents down) and in the message window's `about:message`, the menulist popup in `about:preferences`, `browserContext` for the remote page, `msgComposeContext` and the app menu `panel`. A set filled from these events and checked for `state` "open" found the open popup every time.

### `ExtensionSupport` with no `chromeURLs`

`registerWindowListener` with only `onLoadWindow` called it for the open main window at once and later for the message window, the compose window and the About dialog (`aboutDialog.xhtml`). Other dialogs were not opened.

### A native Enter after `j`

A popup of five items over the thread list, the first active, and the timer TIP in the `j` listener. `wtype` typed `j` and Return in one call (a gap of about 1 ms), three times, and `j`, space, `j`, Return three times (`wtype` puts a space between text arguments, and the popup ignored it). Return activated the item the arrows had reached every time (B, then C): the timer ran before the next native key each time, about 0.4 ms after the `j`. Six runs under no load do not prove the order holds under load, so the queue the design describes stays.

## Opening context menus by key

Measured on Betterbird 153.8.0 and Thunderbird 153.7.0 ESR, headless, in a throwaway Experiment and MailExtension (93 trials per app, one fresh profile each). A trial sets up one target, fires one `contextmenu` event of a given kind, waits 900 ms and records every `popupshown` (which popup, where it sits on the screen after 500 ms, what it anchors to) next to a real `Shift+F10` on the same target. The window is 1280x720 at a device pixel ratio of 1. Both apps opened and did not open the same menu in all 93 trials. Only positions differ, because the thread list is a table in Betterbird and cards in Thunderbird.

### Result per target

The dispatch is `new win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 0, ... })` on one element. "Coords" means `screenX` and `screenY` set to a point inside the target element (`mozInnerScreenX` plus the client position).

| Target | Dispatch target that works | Runtime | Position | Acts on |
| --- | --- | --- | --- | --- |
| Thread row (cursor row) | The row, a cell in it, or the table body. Not the tree element: Thunderbird ignores it | Experiment (chrome), event is trusted | Below the cursor row, at its right edge (`after_end`). Same place as `Shift+F10` | The selected messages, not the cursor row (see below) |
| Folder row | The row, its inner container or the tree: all give the same menu | Experiment | Below the selected row, same as `Shift+F10` | The selected folder. The target is ignored |
| Message header field | The recipient pill (`li[is="header-recipient"]`) opens the address menu. A plain header row (`simple-header-row`) opens the copy menu. An attachment item opens the attachment menu | Experiment | Pill: anchored below the pill with no coords. The other two need coords, else they sit at the screen corner (-2, -2) | The field |
| Message body | Not the `document` (nothing opens). An element does: `body`, a paragraph, a link | Page actor child. A body script (content script) does not open it | Needs coords. With none the menu sits at the screen corner | The body, with the link menu on a link |
| Compose body | An element (`body` or the caret's element). Not `document` | Page actor child. The compose script does not open it | Same as the message body | The editor |
| Compose header fields | The address pill, the To input and the Subject input, each as the element | Experiment | Pill, To and Subject sit at the corner with no coords. With coords they open at the point | The field |
| Page tab (web page, extension page) | An element (`body`, link, input). Not `document` | Page actor child | Same as the message body | The element under the point |

### Does `isTrusted` matter

Yes, for content documents, and not at all for chrome documents.

- A `contextmenu` event built by chrome code (the Experiment) reports `isTrusted: true`, and the chrome targets (thread list, folder pane, header, compose header) open from it.
- An event built by a content script (the body script and the compose script) reports `isTrusted: false`, is not cancelled and opens nothing, in the message pane, a message window and the compose body. Neither a button 0 nor a button 2 event helped, nor did the link or the document as target.
- The same event built in a page actor child (privileged code in the page's process) reports `isTrusted: true` and opens the right menu in the message pane, a message window, the compose body and both kinds of page tab. So the body and compose runtimes cannot own this key from the content script. The actor child must dispatch.
- A trusted event from `windowUtils.sendMouseEvent("contextmenu", ...)` on the page window did nothing: the function does not exist on either app.

### Findings that shape the build

- **Thread list acts on the selection.** A button 0 event anchors the menu to the cursor row (the row `currentIndex` names, or the row of the event target) but the menu works on the selected messages. With the selection on row 2 and the cursor on row 5, the menu opened under row 5 and the context selection stayed `[2]`. A button 2 event with the row's screen coordinates opens the menu at those coordinates and Thunderbird overrides the selection to the cursor row (`selectionIsOverridden` true, selection `[5]`, restored when the menu hides). A key that means "the cursor row" in a pick must use button 2 with coords.
- **Folder pane acts on the selected row.** A button 0 event opened the menu under the selected row whatever the target was: another row, the tree or the row's inner node. A button 2 event with coords opened at the point. Whether it overrides the folder was read from the source and not measured.
- **Content menus need coordinates.** With no `screenX` and `screenY` the menu opens at the top-left of the screen (-2, -2 or 0, 0) in every content target and in the compose and header fields that do not anchor to an element. With coords computed from the target element the menu opens at the point, about 30 px right of where `Shift+F10` puts it.
- **The target must be an element.** Dispatch on `document` opened nothing in the message body, the compose body, the web page and the extension page.
- **The message pane is not remote.** The message pane browser reports `remote: false` on both apps, so an actor reaches it in the main process. The existing page actor does not match message documents (`mailbox:` and `imap:` URLs) or the compose editor (`about:blank?compose`). The probe reached them with a second registration that has no `matches`.
- **Two attempts at the body runtimes.** Attempt 1, an untrusted event from the body script, failed. Attempt 2, the same event from an actor child, worked. No further attempt was needed.

### Through the key

The command `, m` (`context.menu`) was run on both apps in the e2e pieces `default/context_menu`, `default/context_compose`, `message/context_menu` and `web/context_menu`, and each screenshot was read. The thread list, the folder pane, the message body, a message window opened after startup (body, sender, recipient pill and subject), a compose window opened after startup (body, Subject and To, in normal mode, since a field jump enters insert mode) and a web page and an extension page in a tab each opened the menu Thunderbird shows for them. An empty list opened nothing. With a menu already open the comma did nothing and the m was the access key of Move To, so the menu stayed one menu.

### Not measured

- A message tab. It shows the same `about:message` document as the pane and the window, so it is expected to behave like them.
- `about:` pages (settings, add-ons, address book). The page actor does not match them and they bring their own menus.
- The folder pane override of a button 2 event on another row, and what a chosen item then acts on. Only the opening was measured.
- Which header element holds the focus after a key. The probe focused the element itself.

## Fetching mail (read from the source, not run)

Read from the 153.8.0 `mail3PaneWindowCommands.js`, `messageWindow.js` and `mailWindowOverlay.js`. No window ran it.

- `cmd_getNewMessages` and `cmd_getMsgsForAuthAccounts` sit on the controller of the top window (`DefaultController` in the main window, `MessageWindowController` in a message window), not on the controller of `about:3pane` or `about:message`. `app.appCommand` reaches them through `topChromeWindow.controllers`.
- Both are enabled when any account is not Local Folders. Offline, `MsgGetMessage` asks first through `MailOfflineMgr.getNewMail()`, so the command can open a dialog.
- Which account: `GetSelectedMsgFolders` answers the folder of the mail tab, the `gFolder` of the displayed message in a message window, and nothing in a message tab. With nothing selected (or a message from an .eml file) the default account fetches.

## Pane up and down (`e j`, `e k`)

Measured with the end-to-end pieces `default/panes_chrome` (the default profile, which is the classic layout in Betterbird) and `panes_vertical/main` (`mail.pane_config.dynamic` 2) on Betterbird 153 in a headless session. Thunderbird ESR was not run, and neither were Betterbird's four other layouts (wide, widethread, stacked, horizontal).

- Classic: `e j` from the thread list focuses the message pane below it, and stays there. `e k` from the message pane focuses the thread list, and stays there. The folder pane is beside both panes, so neither key reaches it.
- Vertical: `e j` and `e k` stay put from the thread list and from the message pane, since the three panes sit side by side.
- The rule reads the boxes of `#folderPane`, `#threadPane` and `#messagePane` and keeps the panes that give a focus target. The unit tests (`test/pane_focus.test.ts`) feed it box fixtures for all six layouts. The fixtures are drawn from the layout grids in `about3Pane.css`, not measured, so the other four layouts rest on the source.

## Hidden compose window

Measured for `mail draft` on Betterbird 153.9.0 and Thunderbird 153.7.0 ESR in a headless labwc session, with Local Folders only. A compose window opened with `Services.ww.openWindow`, whose `nsIBaseWindow.visibility` is set to false in the same turn, never reached the compositor.

- It loads, takes `getComposeDetails` and `setComposeDetails`, and saves the same draft as a visible window, for new messages and replies, text and HTML. The one difference is a `Content-Language` header, which Thunderbird adds once its spell checker is ready, so it depends on how long the window lives.
- `compose.saveMessage` shows a progress window for about a second, which takes the focus. `GenericSendMessage` with `nsIMsgCompDeliverMode.AutoSaveAsDraft` shows none. A second such save in the same window replaced the first draft.
- The call can return before the save ends. `mail:composeSendProgressStop` marks the end, and `gSaveOperationInProgress` is true until then.
- `#statusText` carries the copy status: `Copy complete.` or `Copy failed.`. After a failed copy Thunderbird asks "Save / Don't Save / Retry", and the last status tells how it ended. The text is cleared in the turn of the end event. `compFields.draftId` is set only after it. The end event itself looks the same for a save and a refused one.
- `window.close()` does nothing while that prompt is up: `closed` stays false, and the window is still there after the prompt is answered (Betterbird). Closing the prompt, which has the compose window as its `opener`, counts as "Don't Save", and a `close()` about 60 ms later worked.
- Nothing tells a hidden window from a shown one: visibility state, occlusion, window state and size read the same. A property set on the window object survives a reload of the add-on.
- With a hidden window left open, closing the main window does not end the application.
- `matchMedia` works in it, and the compose key runtime hooks it like any other compose window.
- `quit-application-requested` asks the newest observer first (both apps). A compose window adds its own while it loads, so an observer added once the editor is ready runs before it. Closing the window there is not enough: the window is still asked in the same quit and shows "Save this message" when it holds changes. With `gContentChanged` and `gMsgCompose.bodyModified` set to false first, the application quits with no question.
- Thunderbird 153.7.0 ESR handles one failed copy twice (`_mimeDoFcc` in `MessageSend.sys.mjs`), so two prompts stack up. The second can show after the first was closed and the save counts as ended. After Retry it reports `Copy complete.`, but no message reaches the folder, and an alert says "Unable to save your message as a draft." A visible compose window does the same. So `mail draft` does not trust that status after a failed copy, and answers that a draft may exist when no message arrived. Betterbird 153.9.0 has a guard against the second report, and its Retry saves the draft.

## Hidden send window

Measured for `mail send` on Betterbird 153.9.0 and Thunderbird 153.7.0 ESR in a headless labwc session, with Local Folders and a mail server on the same machine. Both gave the same results. IMAP drafts, other compositors, macOS and Windows are not measured. The e2e pieces `bridge_send` repeat these rows.

| What | Result |
| --- | --- |
| A Draft window opened with `MailServices.compose.OpenComposeWindow` and hidden at `DOMContentLoaded` | Never reaches the compositor. `window.arguments[0]` names the draft by then |
| `GenericSendMessage(Now)` in it | Sends. The window closes itself, the draft goes, a copy is in Sent, the original is marked replied. The Message-ID is new. `Background` only queues |
| "Sending Message" window | Shows, unless it is hidden too. Its `opener` is the compose window |
| `mail.SpellCheckBeforeSend` on | A replaced `DoSpellCheckBeforeSend` in that window keeps the spell check window away. Closing that window sends |
| Identity | The draft goes out from the identity in `X-Identity-Key`, also one of another account. Without the header, from the identity given to the open |
| Identity with `sign_mail`, or with `encryptionpolicy` 2 | The Draft window turns signing on, or encryption and signing |
| `X-Mozilla-Draft-Info` | The window takes the receipt, DSN and vCard flags from it, and they go out |
| The server refuses a recipient or the message | `onStopSending` with `NS_ERROR_ABORT`, then with `NS_ERROR_FAILURE`, then the dialog "Send Message Error". The draft stays |
| No server | The same with `NS_ERROR_CONNECTION_REFUSED` |
| A TCP reset after the whole message | The same with a network error, though the server has the message |
| The server closes after the whole message with no answer | Nothing is ever reported |
| An untrusted certificate | The error dialog, then "Add Security Exception". Nothing was sent |
| A login the server refuses | "Password Required". Its opener is not the compose window |
| The Sent copy fails | "Save Message" (Save, Don't Save, Retry), after the draft is gone |
| Another copy of Thunderbird or Betterbird with the same temp dir | The message on its way is `nsemail.eml` in the temp dir, and its Sent copy `nscopy.tmp`. A copy that first uses its compose service deletes both names, whoever made them (`nsMsgComposeService::Init`). A send in that moment stalls. After the server has the mail: no Sent copy, no report, and the window stays locked. Before `MAIL FROM`: nothing leaves, and Thunderbird reports a timeout after 100 s |
| Window order | A window shown after a dialog of it covers that dialog. Hiding and showing the dialog puts it in front |

## Vim editing in the message body

Measured on Betterbird (build 20261208) and Thunderbird 153.7.0 ESR, in plain-text and HTML compose, on a reply to a fixture message (a real reply quote), with the vendored `vim_rich` text model run from chrome with the body editor's window passed in. Real key presses came from wtype. Betterbird and Thunderbird gave the same result for every row, in both formats, so there is one table. The probe code was throwaway (`tools/measure/probe/field_vim_*.js` on the spike branch). The e2e pieces `field_vim_body_txt` and `field_vim_body_html` repeat the user-visible rows on both apps.

| What | Result (both apps, both formats) |
| --- | --- |
| Editing commands from chrome | `contentDocument.execCommand("insertText" \| "delete" \| "insertParagraph" \| "undo" \| "redo")` applies when the editor browser and the body are focused first (`browser.focus(); body.focus()`). `setBaseAndExtent` places and reads back the selection exactly, and the caret shows. |
| Undo steps per command | `dw`, `dd`, a delete across a newline, one `insertText` over a span and a `J` join: 1 step. `ciw` with typed text: 2 (the delete, the typing run). `o` with typed text: 1 (the paragraph merges into the typing run). A multi-line put (one `insertText` per line and an `insertParagraph` between): 4 steps for 3 lines. A real typed run, spaces and Enter included: 1. Characters sent one `insertText` each are one step each. |
| Merged steps | One typed insert that ends where the next begins is one step: typed "foo", caret reset to the same spot, typed "bar", gives 1 step, and `o` with "abc" then `o` with "def" gives 1. An empty `beginTransaction` pair, an empty `insertText` and moving the caret away and back do not separate them. A caret elsewhere between, a typed run then a delete, and a delete then typing elsewhere keep their boundaries. One `u` undoes the merged steps together, and this is kept (no change list of vim's own). |
| `editor.beginTransaction()` | Makes `ciw` plus typing one undo step, but redo after it fails in several cases (a delete then an `insertText`, an `insertParagraph` then an `insertText`, a by-row edit, a `J` replace): `redo` answers true or false and the text never returns (15 redos, no change). Bare commands redo correctly in every case, so the body never uses a transaction. |
| Synthetic key before undo | The Ctrl+Z key event that the vendored box sends before `undo` does nothing in this editor. The body calls `execCommand("undo")` and `("redo")` directly. |
| Edit landing | A one-character delete and insert at every index of the reply body: plain compose 0 failures of 315 x 2, HTML compose 5 failures, all at the end of the quote (the phantom line below). Each restored with 1 undo step. |
| Index map | Boundary to DOM point to boundary and boundary to selection to boundary: 0 mismatches over a reply, `<br>`, `<p>`, `<div>`, `<ul>`, an `<img>` (one U+FFFC), runs of `&nbsp;`, `pre.moz-signature`, a 200-character unwrapped line, tabs and trailing blanks. One index has no DOM point in HTML compose: 84 of 85 in the fixture reply. |
| Phantom line (HTML) | `pre.moz-quote-pre` ends in a "\n" that the editor draws as no line. The text model of the shared code no longer counts a line feed that ends a `pre` before another block, so no row lacks a cursor position, and the body box needs no map of its own. |
| `insertParagraph` in a reply quote | Plain compose: the quote is `span[_moz_quote]` with a literal `> ` per line. Splitting it makes a second span with no `> ` prefix and a standalone `<br>` between: mid-line the flat text gets 3 newlines where vim expects 1, and at the end of the last quoted line it gets the 1 expected. HTML compose: the quote is `blockquote[type=cite] > pre.moz-quote-pre`; a split makes two blockquotes with a bare `<br>` between, 3 newlines instead of 1 mid-line, and 3 more than before at the end of the last quoted line. A multi-line `insertText` in a quote puts the later lines outside it (3 undo steps). One undo step always restores it exactly (HTML restored byte for byte). |
| Multi-block deletes (HTML) | A range delete across blocks often ends with one "\n" more or fewer than the flat text predicts: of every pair of line boundaries 109 of 378 differed (plain compose 7 of 66, all touching the quote). Line start to next line start (`dd`-shaped) differed 12 times, mostly crossing `p` into `li`, `pre` or a list, and around empty `<p><br></p>` lines. The text is never lost, only the line count differs. |
| Draft flag | A body `execCommand` edit sets `editor.documentModified` and `gMsgCompose.bodyModified` to true, like a typed key (measured side by side). `gContentChanged` stays false for both. The autosave timer exists (300000 ms). |
| Subject and address inputs | `document.execCommand` `insertText`, `delete`, `undo` and `redo` work on the XUL document for `#msgSubject` and `#toAddrInput`. A subject edit sets `gContentChanged`. |
| `getCaretVisible()` | Does not exist on the selection controller. `caretVisible` is true. |

### The bottom of the undo history in a new plain text message

Measured on Betterbird and Thunderbird 153.7.0 ESR, with the same result. A plain text message that opens with an empty body starts with one undo step of Thunderbird's own setup: `canUndo` is true before anything is typed, while `getModificationCount()` is 0. That covers a new message, a `mailto:` link without a body, a forward as attachment, and an empty draft or template.

- An undo of that step changes no text and answers true. The step is there again at once, and `canRedo` turns false, so every redo step is lost. "Order" typed, then Ctrl+Z twice, leaves an empty body that Ctrl+Y does not fill.
- Before the undo, that bottom looks like an empty text in the middle of a history: `canUndo` and `canRedo` are true in both.
- The step appears right after the `compose-editor-ready` event, in the same turn: `canUndo` is false in the event and true at the next `setTimeout(0)`. The count of changes goes back to 0 after the event too, also when text was put in during it.
- `window.composeEditorReady` turns true just before the event, in the same turn: a timer set as it turns true finds the step there.
- `editor.clearUndoRedo()` at that timer, or later in an untouched message, removes the step and leaves the text, the count and the changed flags as they were. An undo at the bottom then answers false and keeps the redo steps, as in HTML compose.
- An HTML message, a reply, an inline forward, a message opened with a body or a signature, and a draft or template with text start with no step.
- Saving a draft sets the count of changes to 0 and keeps the undo history, so a count of 0 alone does not tell an untouched window. `gMsgCompose.savedFolderURI` does: it is empty in a new message and in a draft just opened, and a save by hand sets it before the count goes back to 0.
- An autosave does it the other way round: the count goes back to 0 as it starts, and the folder is set 5 to 7 ms later (local folder). In that moment of its first autosave, a message typed in and emptied looks untouched. If DesertBird starts just then, it clears the undo steps of that message. This is a known limit.
- Undoing all typed text leaves the count above 0 in an unsaved message, so the redo steps there are safe: a typed character raises the count by at least 2, and an undo lowers it by 1. "Order" typed and one Ctrl+Z gives 10.

### What the e2e pieces measured on the real window

- A reply in plain text reads `On <date>, <name> wrote:`, then `> ` lines, two blank lines, `-- `, and the signature. With vim started in the body (Alt+N from the compose normal mode, or Escape with `vim_on_escape` on), `gg dw` deletes the first word and `u` restores the text exactly (in HTML compose the markup too), Ctrl+R redoes it, and `x` on the first quoted line takes the `>` in plain text and the first letter in HTML.
- `o` on a quoted line gives an empty line and the caret in it in both formats (the editor's result is not the text vim expected). The session accepts it and starts typing there, so the text that follows types. One `u` after the typed text undoes the whole of it in these runs.
- Ctrl+Z in vim normal mode is Thunderbird's own undo (a chord that vim leaves alone) and restores the text. The next `x` deletes the character at the caret the editor left, and `u` restores the text, so no state is stale after an undo from outside.
- Replacing the body document under vim is not measured. `setComposeDetails` cannot switch the compose format (Betterbird's `ext-compose.js` says `details.isPlainText` is ignored, and Thunderbird was not read), so an earlier step that tried it changed nothing and showed nothing. No route that replaces the body document is known. The host looks at the body's box and event targets again at each key, so it copes if a document is replaced, but whether the window object and its listeners survive that is open.
- `dd` on the line right above the reply quote (the attribution) and, in HTML compose, on the blank line right above the signature: the quoted text stays in its `blockquote` (or its quote `span` in plain text) and the signature in its `pre.moz-signature` or `div.moz-signature`, and one `u` restores the markup. The markup after each is a NOTE line of the pieces.
- A real mouse click in the body (the harness's `instance.click`, through wlrctl, works in the headless session): in VIM [N] the caret lands in the clicked word and `x` removes the character there, and in VIM [I] the typed letter lands at the click. Both apps, both formats.
- The body view follows the caret only if the box scrolls it: `Selection.setBaseAndExtent` never does. In the 5,000-line reply, which opens with the caret at its end, `gg` and then `G` with no edit left the window on the last lines (4973 to 5000) while the caret stood at the top, in both formats on Betterbird, before the box scrolled. Now the window follows the caret, and the subject and address area stay where they are. The box's scroll is the `reveal` of the vendored rich box, which the session calls after a key and on the Escape that ends typing. System modules have no `queueMicrotask`: calling it threw, and the session answered "The field has no cursor to place".
- In plain-text compose the blank line directly above the `-- ` of the signature (behind the quote's `<br><br>`) now has a caret position: `k` onto it moves and `dd` there deletes the blank line and keeps the `-- ` line.
- `cc` on a quoted line in plain text drops the `> ` of the line (the engine replaces the whole line).
- After the bridge's `compose_set`, one `u` in plain text can undo the whole replacement, and Ctrl+R redoes it. In HTML compose the replacement is not on the editor's undo stack, so `u` does nothing more.

### Edits at the borders of a list, a table and a quote

Measured on Betterbird and Thunderbird in HTML compose (the verify scripts, a paragraph with a link and an image after each structure): `dd`, `2dd`, `dj`, `jdj`, `Vd` and `cc` at the last row of, and directly above, a list, a table cell and a quote leave the rest of the text, the link and the image as vim would, and each saved draft equals the editor. `dd` on the last list item no longer takes the paragraph after it. `o`, `O` and `p` in an empty list item add an item and type there. `J` over a paragraph and a list item joins them with the link kept, through a guard row and `insertLineBreak` (the editor answers true and the split is in the draft too, in plain and HTML compose). `J` over two table cells is refused with "Cannot join these rows" and changes nothing. In a 5,000-line reply (load about 5, one run each) `J` over 1,000 plain rows takes 557 ms on Betterbird and 429 ms on Thunderbird, and the `u` after it 457 and 454 ms; over 1,000 HTML rows `J` takes 127 and 137 ms and `u` 131 and 116 ms, and the whole reply joins in 595 and 581 ms (plain) or 251 and 259 ms (HTML). `J` over 20 rows takes 0.1 to 0.5 s and over 200 rows 0.1 to 0.6 s (HTML 0.1 s, plain text 0.4 to 0.6 s). A redo and a second `u` restore the same text. Under a load of 8 to 45 the plain joins took 0.5 to 1.3 s and the HTML ones 0.1 to 0.9 s. Rows that each hold a link are joined one cut at a time: 1,000 of them are refused after 1.4 to 1.6 s with "The selection is too large", with the markup, every link and the text typed just before intact. The refusal goes by elapsed time, so a very high load can refuse a join that a quiet machine accepts.

### Rich copy and paste in the body

Measured on Betterbird and Thunderbird 153.7.0 ESR in HTML compose, with the same result on both, through a throwaway probe and, for the clipboard, `wl-copy` and `wl-paste` in the same headless session. The e2e piece `field_vim_rich_html` repeats what a user sees.

| Question | Result |
|---|---|
| Can the clipboard be saved, used for a copy and restored? | Not safely. Text and HTML come back. `image/png` cannot be set again from what was read, or comes back re-encoded with other types. `text/uri-list` comes back changed. A format not named in `hasDataMatchingFlavors` is not seen and is gone after the restore. The app's write reaches other programs only after a real key press, so a test without one reads the app's own copy and looks exact. |
| `Cu.createHTMLCopyEncoder()` | `init(document, "text/html", flags)`, `setRange` and `encodeToStringWithContext` give the three flavors that `editor.copy()` writes (`text/html`, `text/_moz_htmlcontext`, `text/_moz_htmlinfo`). They are equal character by character with the flag `SkipInvisibleContent` (524288). With flags 0, `<script>` elements and `display:none` text are in the copy. |
| `pasteTransferable` of such a transferable | Gives the same DOM as an ordinary copy and paste of the range. It answers nothing. |
| A quoted mail with a script, event handlers, a `javascript:` link and a remote image | Both pastes drop the handlers, the script and the link's `href`, and nothing runs. Both keep the remote image, and both fetch it, although the quote has it blocked: the window's paste handler sets `gMsgCompose.allowRemoteContent`, which stays set. |
| `range.cloneContents()` over a blocked remote image | Loads it once `allowRemoteContent` is set, so after any paste in the window. A tree walker over the same range loads nothing. |
| `gMsgCompose.allowRemoteContent` off during a paste, in a reply to a mail whose remote content the user allowed, for the message or for its sender | The paste still fetches its remote images and background pictures. The content policy takes its answer from the original mail, and the window's value only adds to what that mail allows. |
| `allowImages` of the body's `docShell` off from before the paste until after its microtasks | Nothing is fetched, then or later (typing, undo, a draft save), in those replies and in others. Images loaded before stay loaded, and an ordinary paste afterwards fetches its images as before. |
| `image.getRequest(0)` | Null for an image that was blocked or never loaded, an object for a loaded one, a `data:` image included. |
| `insertLineBreak` or Enter with the caret in the text at the edge of a link | In a quote the break and what is typed after it land in the link. With the caret set beside the link they do not. |
| Live ranges and a delete | The editor updates each live range for each removed node. `dG` over 2,000 rows with a link each takes 0.6 to 0.8 s the first time and 1.3 to 5.4 s when it is repeated with `u` between, if a range is kept for each row, since the old ranges stay until the next garbage collection. With one range it takes 0.2 s each time (one run on each app, load 15 to 18). |
| `insertLineBreak` in a reply quote | Stays in the quote, also after its last line, where `insertParagraph` leaves it. |
| A delete over two whole paragraphs | Leaves no block behind, so what follows lands as bare text. Deleting down to the first row and then its text keeps the paragraph. |
| Time of a put of rows with a link each | 20 rows 0.05 s, 50 rows 0.2 s, 100 rows 0.7 to 0.9 s, 200 rows 3.3 to 3.5 s, and `u` about the same (one run each, load 6 to 12). `yG` over 5,000 plain rows 44 ms. |

### Drawing a block

Measured on Betterbird and Thunderbird 153.7.0 ESR in HTML compose, over a body of 2,300 rows with a link each. The highlight is `CSS.highlights` of the body's own window, with the rule in a user sheet.

| Question | Result |
| --- | --- |
| What the drawing leaves in the document | Nothing. A `MutationObserver` sees no record, and neither a saved draft nor a mail sent with Send Later while a block shows holds a trace of it. |
| A delete of 2,200 rows after 2,000 highlighted rows, with the highlight cleared just before (Betterbird, the editing command alone, three runs) | 11 to 12 ms with no range, 11 to 15 ms with a `StaticRange` for each row or for the 90 rows near the view, 17 to 18 ms with 90 live ranges, 109 to 113 ms with a live range for each row. An earlier run with live ranges took 3 to 8 s. |
| `dG` over 2,200 rows with real keys, right after a block over as many rows (median of eight pairs, with and without a block in turn) | 117 ms after a block and 134 ms without on Betterbird, 117 ms and 126 ms on Thunderbird. |
| A motion key in a block over 2,200 rows | 2 ms at the median, 14 ms at most. |
| A block `d` over 500 rows, and its `u` | 0.2 s, and 5.6 s in a body of 500 rows or 26 to 27 s in one of 2,300. `>` over the same rows in line visual mode: 0.1 to 0.2 s, and 5.2 s or 26 to 27 s. |
| `insertText` over the whole last line of a plain-text body with no line break after it | The text joins the line above. With a line below it, it does not. The shared vim code empties the row with `delete` first and then types, for a last row that has a line break above it. |

The times with real keys are the synchronous time of the key handler. They were taken only while the whole machine, the app included, used at most 3 of its 10 cores, and samples with more were dropped.

### Keypress time in a long reply

A reply to a message of 5,000 lines (a quote of 5,000 lines), measured in the app by timing `press` of the module around one key (a temporary `console.warn`, not shipped).

| Key (in a 5,000-line reply) | Plain-text compose | HTML compose |
| --- | --- | --- |
| A motion (`G`, `k`, the first `g`) | 0.5 to 6 ms | 0.5 to 2 ms |
| The first key that reads the text (`gg`, the model is built) | 128 ms (Betterbird), 107 ms (Thunderbird) | 9 ms (Betterbird), 27 ms (Thunderbird) |
| `x`, `dw`, `dd` and `u` (an edit, and the text read again after it) | 62 to 69 ms (Betterbird), 56 to 84 ms (Thunderbird) | 14 to 17 ms (Betterbird), 18 to 31 ms (Thunderbird) |

The time is the synchronous time of the module's key handler, `ChromeUtils.now()` before and after, measured with the shared-code session of the accept-edit change (the same figures as before it, within the noise), with no other run of this work going but with other sessions keeping the machine at a load average of 12 to 19 (the e2e pieces `field_vim_long_txt` and `field_vim_long_html`, run with `E2E_CONSOLE=1`). The cost is the rebuild of the text model after an edit: plain-text compose has about 5,000 text nodes and `<br>` elements to walk, HTML compose one text node in a `pre`. Keys that change no text cost almost nothing, since the model is kept until the document mutates. An edit takes several frames at 60 Hz, which a person notices in a very long reply and hardly in a normal one. Typing in the body in VIM [I] reaches the module: each key runs `press` and each `input` event the session's counter, and neither reads the text, so they cost almost nothing.

## Replaying keys in compose

Measured on Betterbird 153.9.0 (build 20261208) and Thunderbird 153.7.0 ESR in a headless labwc session, on temporary profiles with Local Folders only, with real key presses from wtype and the other calls run from chrome through Marionette. The question was what a replay of recorded keys can do with edits and focus moves of its own, since it sends no key events. Both apps gave the same results, apart from the case of one autofilled name. The probe code was throwaway.

### Enter in the body

A typed Enter and Shift+Enter against four scripted calls, on a real reply: in a typed line (start, middle, end) and in the quote (start, middle, end), in HTML compose with the Paragraph format, in HTML compose with Body Text (`mail.compose.default_to_paragraph` off) and in plain-text compose. A call matches when the markup and the place of the next typed character are the same.

| Format | Typed Enter | Typed Shift+Enter |
| --- | --- | --- |
| HTML, Paragraph | `execCommand("insertParagraph")`, `editor.insertLineBreak()` | `execCommand("insertLineBreak")`, `execCommand("insertText", false, "\n")` |
| HTML, Body Text, in a typed line | all four | all four |
| HTML, Body Text, in the quote | `insertParagraph`, `editor.insertLineBreak()` (the quote splits in two) | `insertLineBreak`, `insertText` of `"\n"` (the line breaks inside the quote) |
| Plain text, typed line and quote | all four | all four |

So `insertParagraph` stands for Enter and `insertLineBreak` for Shift+Enter everywhere. Each typed key and each call gave one `beforeinput` and one `input`, was one undo step that restored the markup exactly, and redid. In plain text a new line inside a quoted line gets no `> ` of its own, typed or scripted. Lists, the signature and an empty quoted line were not measured.

### When text in To becomes a recipient

One contact, "Alice Example", was in the address book. Scripted typing is `execCommand("insertText")` on the focused input, one call per character. Three texts were tried: a valid address that is no contact, `ali` (the start of the contact) and `xyz`. Text typed by script and by real keys behaved the same.

| Then | A valid address | `ali` | `xyz` |
| --- | --- | --- | --- |
| Nothing | stays text | autofilled, the suffix selected | stays text |
| Scripted `,` | stays text | stays text (see below) | stays text |
| Real `,` | recipient | recipient (the contact) | stays text |
| `focus()` on Subject, `focusMsgBody()`, `showAndFocusAddressRow()` for Cc, after the search answered | recipient | recipient | stays text |
| Another window takes the focus | stays text | stays text | stays text |
| Real Tab, Enter or Ctrl+S | recipient | recipient | recipient (an invalid one) |
| Autosave (interval 1 minute, the focus still in To) | stays text | stays text | not tried |

- Scripted typing alone never made a recipient. It does leave an autocomplete choice behind: `al` or `ali` typed 30 to 600 ms apart reads as `alice Example <alice@fixture.invalid>` with the suffix selected, with no popup open (`popupOpen` false). The next typed character replaces the selection, and `delete` removes only the suffix. Thunderbird kept the typed case of the name in the recipient, Betterbird the contact's.
- A scripted `,` over that selection replaces it, the search runs again and the field reads `ali, >> Alice Example <alice@fixture.invalid>`, still with no recipient.
- A focus move in the same turn as the typing, before the search answered, made a recipient of each text, `xyz` included.
- The autosaved draft has no `To` header: it drops the unfinished text, and the field keeps it. A manual save makes the recipient first and the draft has it. Sending was not run. Betterbird's source calls `pillifyRecipients` on the send and save commands.

### Switching address suggestions off for a while

Measured on Betterbird 153.9.0 and Thunderbird 153.7.0 ESR, on `#toAddrInput`, `#ccAddrInput` and `#bccAddrInput`, with real keys and with scripted `insertText`, and two matching contacts. Set on each input `completeDefaultIndex = false` and `minResultsForPopup = 1000000`, then `closePopup()`. Switch back with `completeDefaultIndex = true` and `minResultsForPopup = 2`, the values the window ships. No preference is involved, so other windows are untouched and nothing outlives the window.

While off, neither a suffix nor a popup appeared (also on an Arrow Down in To), including in a Cc or Bcc row first shown while off and after a recipient was made while off. The search still runs, so comma, Enter, Tab and blur make the same recipient from a full address, a contact's included, as with suggestions on. It also still completes a prefix on Enter, Tab and blur: `ali` becomes the contact. Two results differ. A comma after a bare prefix stays text, since no suffix is selected for it to accept. On Thunderbird only, a save with unfinished text makes a recipient of the text as typed (`ali`, or a contact's address without the name), where Betterbird completes it.

A search still pending at the switch ends with no suffix. A suffix already showing stays in the value: `execCommand("delete")` removes it, and the matches stay, so a later blur still completes. After switching back on, text already in the field gets suggestions at its next typed character. Switching changed neither the focus, the recipients, the value nor the undo history.

Three other switches do not serve. `disableAutoComplete = true` stops popup and suffix, but also the lookup, so a contact's full address becomes a bare address with no name. `detachController()` is undone by the input's own focus listener. `forceComplete` and `completeDefaultIndex` off leaves the popup. The controller is one service shared by every input, so `stopSearch()` or `resetInternalState()` needs a check that `controller.input` is that field. The edit box of an existing pill is the same kind of input and showed a suffix too. Other header rows were not measured.

A suffix is told from a selection of the user by the controller: its `input` is that field, `matchCount` is above 0, and the selection runs from the length of `searchString`, which is the text as typed, to the end of the value. After `ali` that was 3 to 37. A selection made by hand over the end of a typed address started elsewhere.

### Undo in Subject and To

After scripted `insertText` and `delete` calls, `execCommand("undo")` once per `input` event gave back the old text exactly, and redo the new one: for edits at several places, for adjacent inserts with and without a 60 ms pause, after the focus went to the body and back (with or without a body edit between) and over an autofilled name. Each scripted insert was its own step, also right after real typing. The exceptions are around text that Thunderbird rewrites on blur, and in both the old text was still reachable by undo:

- `xyz ` with a trailing blank is trimmed as the focus leaves. The trim is one more undo step.
- After the text became a recipient, one undo in the emptied input brings the text back, and the recipient stays.

### Focus moves

- `msgSubject.focus()`, `focusMsgBody()` and `showAndFocusAddressRow()` move the focus before they return. No further event followed within 400 ms.
- `showAndFocusAddressRow` on a hidden Cc or Bcc row shows it and focuses its input at once. The row stays shown after the focus leaves.
- Entering the body fires `focus` events and no `focusin`. Leaving it fires `blur` and no `focusout`. A listener that waits for `focusout` misses every move out of the body. The header inputs fire all four.
- `focusMsgBody()` with the focus already in the body fires nothing.

### Keys that move the focus

Real keys in the same two apps, with To alone and with Cc and Bcc shown, with and without a recipient in To. An address field was empty, since text in it makes Enter and Tab finish a recipient first.

| Key | To, Cc, Bcc | Subject | Body |
| --- | --- | --- | --- |
| Tab | the next shown row, after the last one the Subject | the body | types a tab, or indents a list item |
| Shift+Tab | the row before, from To the buttons above it | the last shown row | the Subject, or outdents a list item |
| Enter | as Tab | the body | a new line |
| Shift+Enter | stays | the body | a line break |
| Ctrl+Tab, F6 | as Enter | the body | From, in two or three presses To |

- Tab and Shift+Tab stop on the way at the button that removes a shown Cc or Bcc row, and in Betterbird at the splitter between the Subject and the body, so they take two presses there.
- A field of one line that Tab comes to has its whole text selected.
- An address field emptied right before the focus leaves it, or left with a blank, made no recipient, also with matches of an earlier search or a search still running.
- Timers of the window that are due go off inside a scripted focus call: Thunderbird updates its commands in it. So a `setTimeout` from the `blur` of the old field can run before the call returns.

### The Edit menu update inside an edit

Measured on Betterbird 153.9 and Thunderbird 153.7 (Wayland) with vim mode in Subject and To and keys from `wtype`.

- Each call that starts or ends a selection in Subject or To (`setSelectionRange`, `execCommand`) sends the `commandupdate` event `select` before it returns, and a focus call sends `focus`. `utilityOverlay.js` then checks every command of the Edit menu. It replaces Firefox's version, which skips the check while the menu is hidden.
- The check of `cmd_paste` asks the clipboard for its formats and runs GTK's event loop until it has an answer. A key event that arrives meanwhile is delivered inside the call.
- With an empty clipboard the check takes 54 to 57 ms at every edit. With text on it the app keeps the answer, and the check takes under 1 ms, about 1 ms after a change. Under X11 with a clipboard owner that does not answer it took 2 s.
- With an empty clipboard and no queue, `Rabcdef` lost keys in 5 of 5 runs with gaps up to about 44 ms and in none from 54 ms on.
- The body sends the same events, but its check of `cmd_paste` never asks the clipboard, so no key arrives inside its edits.
- A focus call on Subject, To, Cc or Bcc makes the same check once the new field has the focus, so a key that arrives in it is already sent to that field. While a jump leaves one field for another, the focus is nowhere for a moment, and the check made then never asks the clipboard (clipboard log, Betterbird).
- In a focus call the check took 0.3 ms at most right after `wl-copy --clear`, so an empty clipboard does not make a jump wait. On a busy core the whole call took up to 47 ms, and letters typed behind the jump arrived in it.
- A listener for `commandupdate` on the window in the capture phase sees these events first and can stop them.

### Key text put into the body and yanked back

With the add-on's vim in the body, a register was put with `"ap` and the line yanked again with `"+y$`.

| Text | Plain-text compose | HTML compose |
| --- | --- | --- |
| Key names (`<Esc>`, `<lt>CR>`), angle-bracket addresses, markup-like text, links, smileys, `(c)`, `--`, quotes, emoji | unchanged | unchanged |
| Leading, trailing and double blanks | unchanged | unchanged (the editor holds `&nbsp;`, and the yank reads a blank) |
| 600 characters on one line, 400 with no blank | unchanged | unchanged |
| A tab character | unchanged | each tab comes back as 4 blanks |
| A no-break space | comes back as a blank | comes back as a blank |

A put of several rows from the clipboard into an empty body and `gg"+yG` gave the rows back unchanged, below the empty line that was there.

### Escape during a run

A loop in the compose window edited the Subject or the body for 50 ms at a time and then yielded, for up to 4 s, and a real Escape was pressed 0.7 s in. A capture listener on the window root read it.

| Yield | Escape |
| --- | --- |
| `window.setTimeout(resolve, 0)` | read during the run, 52 to 55 ms after the key tool started |
| `Services.tm.dispatchToMainThread` | read during the run, 18 to 37 ms |
| A resolved promise (microtask) | never read during the run |
