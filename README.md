# 🐦 DesertBird

<p align="center"><img src="./src/icons/desertbird.svg" height="128" alt="DesertBird logo"/></p>

<hr/>

<p align="center">
  <a href="https://github.com/uhs-robert/desertbird/stargazers"><img src="https://img.shields.io/github/stars/uhs-robert/desertbird?style=for-the-badge&logo=github&colorA=3b2416&colorB=e0b97a" alt="Stars"/></a>
  <a href="https://github.com/uhs-robert/desertbird/issues"><img src="https://img.shields.io/github/issues/uhs-robert/desertbird?style=for-the-badge&logo=github&colorA=3b2416&colorB=c8664a" alt="Issues"/></a>
  <a href="https://github.com/uhs-robert/desertbird/graphs/contributors"><img src="https://img.shields.io/github/contributors/uhs-robert/desertbird?style=for-the-badge&logo=github&colorA=3b2416&colorB=d9822b" alt="Contributors"/></a>
  <a href="https://github.com/uhs-robert/desertbird/forks"><img src="https://img.shields.io/github/forks/uhs-robert/desertbird?style=for-the-badge&logo=github&colorA=3b2416&colorB=8a6a9e" alt="Forks"/></a>
</p>

<p align="center"><i>Desert the mouse. Run your mail with your keyboard. The keys teach themselves.</i></p>
<p align="center">Vim keys for Thunderbird: a command line, a which-key popup and one registry that every key reads.</p>

<!-- TODO image: docs/images/demo.gif, 800 px wide. A short demo in the mail tab: j and k down the thread list, a to archive, r to reply, the which-key popup after g, the command line with completion, and a theme switch. -->

## 🐦 What it is

DesertBird puts Vim keys in Thunderbird (or Betterbird). It works in the mail tab, the message pane, message windows and the compose window. Press `j` and `k` to move through the thread list, `a` to archive, `r` to reply and `f` to put a short label on each control and pick one by typing it. Press `:` to run any command by name, with completion.

Every command is defined once in a registry. Keys, the command line, completion and help all read that definition. DesertBird follows the design of [DesertFox](https://github.com/uhs-robert/desertfox), its Firefox sibling. Use DesertFox for the browser and DesertBird for mail.

**The keys teach themselves.** Press a key that starts a longer sequence, such as `g`, and wait. A which-key popup (a popup that lists the keys that can follow and what each does) opens after a short pause. Press `Alt+?` or `,?` to open it with the top-level keys. Press `g?` or `,h` to open the help page, which lists every key.

<p align="center"><img src="./docs/images/which-key.png" width="800" alt="The Inbox in Thunderbird with the which-key popup open after g, listing the go keys"/></p>

You can edit a message in your own editor, such as Neovim: press `Ctrl+E` in the body of a compose window. This needs the native host (see [Install](#-install)) and an `editor.toml` that names your editor.

## 🏆 Why DesertBird

- **You learn it as you go.** A popup shows the keys that can follow a key that starts a sequence, and a help page lists every key. [Details](src/background/hud/README.md).
- **It checks what you give it.** A typo is an error with a message, never a silent no-op. Keys, the command line, the native host and snippets all pass through one validator. [Details](docs/design.md#principles).
- **It is safe by design.** DesertBird never runs the keys, commands or config lines you type as code. Its privileged part and its optional helper program take a fixed set of requests. [Details](docs/design.md#decisions).
- **It grows with you.** The first day needs a few keys. Marks, filters, snooze, reminders and your own bindings wait until you want them. See [Features](#-features).
- **It keeps its size in check.** Each script has a size guard, and raising one needs a reason. [Details](docs/design.md#bundle-size-guards).
- **It is tested with real key presses.** A test suite presses real keys in a real Thunderbird and Betterbird. See [`tools/e2e/README.md`](tools/e2e/README.md).

**DesertBird stays alive.** Its background page is persistent, so Thunderbird does not unload it on a timer and it is there for every key. Settings, marks and the keymap live in `storage.local`, so a restart of the page keeps them. Only a few seconds of interface state, such as the open command line, live in memory alone.

## 📦 Install

DesertBird installs on Thunderbird 153 ESR or later and on Betterbird 153. It is tested on Linux only, with Thunderbird 153.7.0 ESR and Betterbird 153.7 to 153.9. Some checks, such as those of the compose window keys, ran on Betterbird only. Newer Thunderbird releases are untested. The native host is optional and Linux only.

DesertBird is not on addons.thunderbird.net: the store does not currently accept new add-ons with their own Experiment APIs, and DesertBird needs them.

### From the GitHub release

1. Download the `.xpi` file from the [latest release](https://github.com/uhs-robert/desertbird/releases/latest).
2. In Thunderbird or Betterbird, open the menu (☰), choose Add-ons and Themes, then Extensions.
3. Press the gear button, choose Install Add-on From File and pick the file.
4. Read the permission warning (below) and press Add.

The file is unsigned. From 1.1.0 on, DesertBird is updated for you (see Updates below). Version 1.0.0 is not: install the newer file over it once, with the same steps, and restart the app.

### Updates

Thunderbird or Betterbird checks GitHub for a newer DesertBird about once a day, downloads it and installs it at the next restart. The version you have keeps running until then, and DesertBird shows no message. To check at once, open Add-ons and Themes, press the gear button and choose Check for Updates. A newer file that you install by hand over 1.1.0 or later also takes effect at the next restart.

An update that adds a permission gets it without asking you, because the app shows no new prompt for an add-on with an Experiment.

To stop updates from installing, open Add-ons and Themes, choose DesertBird and set Allow automatic updates to Off. The app still asks GitHub. To stop that too, open Settings, General, Config Editor and set `extensions.update.enabled` to `false`, which stops update checks for all your add-ons. [docs/privacy.md](docs/privacy.md#updates) says what GitHub sees.

### What Thunderbird asks on install

Thunderbird shows a warning that says "This add-on will have full, unrestricted access to Thunderbird, and your computer" (Betterbird names itself). Thunderbird words every add-on with an Experiment this way. An Experiment is the privileged part of a Thunderbird add-on. DesertBird needs one because the standard add-on API gives no keys in the mail window, no thread list cursor, no folder pane control and no keys in the compose window. [docs/thunderbird-behavior.md](docs/thunderbird-behavior.md) holds the measurements.

The Experiment takes a fixed table of requests, each with typed arguments. It has no way to run a script, a shell command or an address you type. [`docs/design.md`](docs/design.md#chrome-verbs) lists every request, and its source is open and not minified. Experiments are outside Thunderbird's API stability promise, so a new ESR can break one. See Known limits below.

The other permissions are the ones the commands need:

| Permission | What for |
| --- | --- |
| `accountsFolders`, `accountsRead` | Folder keys, completion over folders, move and copy, the Snoozed folder |
| `messagesRead`, `messagesUpdate`, `messagesTags`, `messagesTagsList` | Read a message, mark read, star, mark junk, tag |
| `messagesMove`, `messagesDelete` | Archive, move, copy and delete. `dd` moves a message to Trash, and in Trash it deletes for good |
| `compose`, `compose.save` | Reply, forward, new message, drafts, and the compose window keys. No `compose.send`: `gS` sends through Thunderbird's own command, and only with the `compose_send` setting on. The bridge sends a saved draft the same way, only with `bridge_allow_send` on and after your `y` |
| `alarms` | Snooze and reminders |
| `notifications` | Result toasts, reminders, the notice of an outdated native host and the optional new-mail notice |
| `storage` | Settings, keymap, marks, undo log, snoozes and reminders |
| `tabs` | Tab keys |
| `clipboardWrite` | The yank keys. The vim registers `"+` and `"*` of a compose window read and write the clipboard through the Experiment, with no permission of their own |
| `downloads` | `ga` saves attachments to `Downloads/DesertBird/` |
| `addressBooks` (optional) | The bridge contact lookup. Thunderbird asks for it when you set `bridge_share_contacts` to true on DesertBird's Settings page. The add-on only searches contacts |
| `nativeMessaging` (optional) | The native host. Thunderbird asks for it when you set `external_editor` or `bridge` to true on DesertBird's Settings page |

DesertBird's own code makes no network request. Your mail app asks GitHub for newer versions of it (see Updates above). With `bridge_allow_link_downloads` on (it is off by default), the separate `desertfox` command line can download a document that a mail links to. See [docs/privacy.md](docs/privacy.md).

### From source

Run `npm ci`, then `npm run build` (`just build` does both). It writes an unsigned `dist/desertbird.xpi`. Install that file as in the steps above. See [AGENTS.md](AGENTS.md) for the build and check commands and [BUILD.md](BUILD.md) for what the build needs.

To update the build in your everyday Linux profile, close the app on that profile and run `just install-profile` (`--app thunderbird` for Thunderbird, `--profile <dir>` for another profile). It builds, keeps a backup of the old xpi, copies the new one and starts the app again with its caches rebuilt. A release with a higher version replaces this build at a restart, as it would an installed release.

### Native host (optional)

The native host is the [DesertFox](https://github.com/uhs-robert/desertfox) host. It is a separate download and is not part of the add-on. You do not need it. Every key, the command line, DesertBird's Settings page and the key editor work without it.

The host adds two things: editing a message in your own editor, and the bridge that lets a desktop bar or a script talk to Thunderbird. To set up the editor:

1. Install the host. It needs `python3` 3.9 or newer, `curl`, `flock` and `sha256sum`.

   ```bash
   curl -fsSL https://raw.githubusercontent.com/uhs-robert/desertbird/main/tools/install_host.sh | sh
   ```

   This runs [`tools/install_host.sh`](tools/install_host.sh), which installs one pinned release of the [DesertFox](https://github.com/uhs-robert/desertfox/releases) host. It carries the SHA-256 of that release's `install.sh` and of the three host scripts, and it refuses any file that differs, so a release changed after the pin was taken is not installed. The small script itself is not checked: it is whatever is on DesertBird's `main` branch.

   The host files go to `~/.local/share/desertfox/` and the host manifests to `~/.mozilla/native-messaging-hosts/`, for DesertBird and for DesertFox Firefox. It also links `~/.local/bin/desertfox`, unless a regular file already sits there. Put `~/.local/bin` on your `PATH` to use the `desertfox` command line. A DesertFox host newer than the pinned one is left as it is. Run the command again to get a newer pinned release. DesertBird's Settings page shows the same command under Native host, with a Copy button. Each DesertBird release knows the host version it wants. When your host replies with an older one, or with none, and the editor or the bridge is on, that page says so, and a desktop notification says it once for each newer version. DesertBird never updates the host itself and never asks it only for its version: it reads it from the reply to `Ctrl+E` and from the bridge's connect.

   The installer's "press the permission button on the extension's page" means step 3 below.

2. Check the editor. The command writes `~/.config/desertfox/editor.toml` when it finds Neovim or Vim (from `VISUAL` or `EDITOR` first) and foot, kitty or ghostty (from `TERMINAL` first), and prints what it chose. It never changes an existing file. For another editor or terminal, write the file yourself, because the host has no default. This example opens Neovim in a floating `foot` terminal and quits after one save:

   ```toml
   argv = ["foot", "--app-id", "desertfox-editor", "nvim", "-n", "+set noundofile nobackup", "+autocmd BufWritePost <buffer> quit", "{file}"]
   insert_argv = ["+normal! G", "+startinsert!"]
   ```

   The terminal must stay in the foreground until the editor quits. With `ghostty`, pass the editor's commands as `-c` arguments, because it drops the `+` ones. The [host README](https://github.com/uhs-robert/desertfox/blob/main/host/README.md) explains each field.

3. On DesertBird's Settings page, set `external_editor` to true. Thunderbird asks once for the `nativeMessaging` permission. Allow it.

4. Open a compose window, click in the body and press `Ctrl+E`. Save and quit the editor, and the text goes back into the draft. Without the host or the file, `Ctrl+E` shows a message that names what is missing.

The bridge needs the same host and the `bridge` setting, see [`src/background/bridge/README.md`](src/background/bridge/README.md#setup). It is off by default.

## 🚀 Try it

The first day needs a few keys. Press `g` and wait: a short pause after a key that starts a sequence shows the keys that can follow.

| Key | What it does |
| --- | --- |
| `j` and `k` | Move down and up the thread list |
| `a` | Archive |
| `r` | Reply |
| `dd` | Delete (to Trash, and for good when the message is already in Trash) |
| `u` | Undo |
| `f` | Label every control, then type a label to use it |
| `/` | Search the folder in view |
| `:` | The command line, with completion |
| `,h` | The help page |
| `Alt+?` | The which-key popup with the top-level keys |

<p align="center"><img src="./docs/images/hints.png" width="800" alt="The Inbox with a two-letter hint label next to every row and control"/></p>
<p align="center"><img src="./docs/images/body-hints.png" width="800" alt="A newsletter open in a message tab with hint labels on every link in the body and on the Reply and Forward buttons"/></p>
<p align="center"><img src="./docs/images/command-line.png" width="800" alt="The command line open at the bottom of the window with fil typed and the matching commands listed above it"/></p>
<p align="center"><img src="./docs/images/filter.png" width="800" alt="The Inbox after b m l, showing only the four messages of one mailing list"/></p>
<p align="center"><img src="./docs/images/followup.png" width="800" alt="The which-key popup after m f, listing the follow-up reminder presets"/></p>

The toolbar button opens a small popup with two entries, Options and Help. Options holds the settings, the key editor and the 16 Oasis themes. [docs/keymap.md](docs/keymap.md) lists every default key of each tab kind.

<p align="center"><img src="./docs/images/options-page.png" width="800" alt="DesertBird's Settings page with the settings form"/></p>

## 🔍 How it compares

DesertBird and tbkeys both put custom keys into Thunderbird. They differ in what comes with the keys.

| Feature | DesertBird | tbkeys |
| --- | --- | --- |
| Key sequences | ✅ | ✅ |
| Plain keys in the main window | ✅ | ✅ |
| Plain keys in the compose window | ✅ | ❌ |
| Keys in standalone message windows | ✅ | ❌ |
| Key popup (which-key) | ✅ | ➖ |
| Command line with completion | ✅ | ➖ |
| Hints | ✅ | ➖ |
| Generated help | ✅ | ➖ |
| Keys set in a form on DesertBird's Settings page | ✅ | ❌ JSON text |
| Runs code from a string | never | ✅ eval (not in tbkeys-lite) |
| Uses an Experiment | ✅ | ✅ |
| Published on addons.thunderbird.net | ❌ no, see [Install](#-install) | tbkeys-lite only |

✅ yes · ❌ no · ➖ not documented in its README

Sources, read in November 2026: the tbkeys [README](https://github.com/wshanks/tbkeys#readme) and the DesertBird docs in this repository.

- Key sequences and plain keys: the README says tbkeys "uses Mousetrap to bind key sequences to custom commands", and its default main window keys are modeled on GMail.
- Windows: the README has separate fields for the main window and the compose window, and says "Key bindings do not fire in other windows."
- Compose: the README says "Key bindings do not fire in text input fields unless the first key combo includes a modifier other than `shift`", and a compose body is a text field. DesertBird has a normal mode there (see [docs/keymap.md](docs/keymap.md)).
- Format: bindings are a JSON object in the preferences pane, and a value that matches no command prefix is run as eval code.
- Eval: the README says tbkeys-lite is "a version of tbkeys with the ability to execute arbitrary javascript removed" and is the version published on Thunderbird's Add-ons page. The main tbkeys installs from a `tbkeys.xpi` file.
- Experiment: the README says tbkeys asks for permission to "Have full, unrestricted access to Thunderbird, and your computer" because it injects a key listener, and that its logic is a MailExtension experiment. DesertBird uses an Experiment for the same reason (see [docs/design.md](docs/design.md#principles)).
- DesertBird rows: [docs/keymap.md](docs/keymap.md) for the windows and keys, and [docs/design.md](docs/design.md#principles) for the registry and the ban on string eval.

> [!NOTE]
> A ➖ means the tbkeys README does not mention it. It does not mean tbkeys cannot do it.

<details>
<summary><b>🧭 Where another tool fits better</b></summary>

- You want your own key map in a few lines of JSON, with nothing else. tbkeys binds a key to a command and leaves the rest alone.
- You run eval commands of your own. tbkeys supports them and DesertBird leaves them out on purpose.
- You use Firefox for the web. Use [DesertFox](https://github.com/uhs-robert/desertfox), which has the same design.

</details>

## ✨ Features

- Move with `j` and `k`, and put a label on any control with `f`.
- Archive, reply, forward, delete, move, tag, star and mark as junk from the keyboard.
- Filter and sort the thread list, and search with `/`.
- Snooze a message, set a reminder, or reply from a stored text.
- Open tabs and message windows, switch panes and zoom.
- Repeat yourself with `.`, marks and visual select.
- Write in insert and normal mode, or in your own editor.
- Pick a theme, rebind keys and change settings on DesertBird's Settings page.

Open a group for the details. [docs/keymap.md](docs/keymap.md) lists every default key.

<details>
<summary><b>🖱️ Move and read</b></summary>

- Move with `j` and `k`, jump with `gg` and `G`, and step ten rows with `Ctrl+d` and `Ctrl+u`.
- Put a label on the controls of the front tab with `f`, then type the label. The `;` keys do other things with a label, such as `;y` to copy.
- Switch panes with `H` and `L`, focus one with `gf`, `ge` and `em`, and show or hide one with `eM` and `eE`. `er` resizes a pane with the keys, and `e<`, `e>`, `e-`, `e+` and `e=` resize it one step at a time. `gm` fetches new mail for the selected account and `gM` for every account.
- Open the Inbox, Drafts, Sent and Trash with `gi`, `gd`, `gs` and `gt`.
- Step to the next or previous unread, starred or attachment message, or thread root, with `]u`, `[u`, `]s`, `[s`, `]a`, `[a`, `]t` and `[t`. `]U` and `[U` cross folders.
- Copy the subject, the sender, an address or the message id with `ys`, `yf`, `ya` and `yi`.

</details>

<details>
<summary><b>📬 Handle mail</b></summary>

- Archive with `a`, delete with `dd`, reply with `r`, reply to all with `R`, forward with `gF` and write a new message with `c`. `u` undoes.
- Folder tasks such as a new folder, rename or Empty Trash: focus the folder pane with `gf` and press `,m` for the context menu of the folder.
- Mark read or unread with `mr` and `mu`, star with `ms`, mark junk with `mj`, and tag, move or copy with `mt`, `mm` and `mc`.
- Reply with a stored text: `gr` and a digit from 1 to 9 pick one of nine quick replies. Like `r`, a quick reply goes to the Reply-To address when the message sets one, and to the sender otherwise. You write them on DesertBird's Settings page.
- Snooze with `mz`, and ask for a reminder with `mf`. `mzl`, `mzt`, `mzw` and `mzm` snooze to later today, tomorrow, the weekend and Monday. `mfd`, `mft` and `mfw` remind in one day, three days and one week, and `mfc` cancels.
- Unsubscribe: `gu` reads the `List-Unsubscribe` header of the selected message. The first press shows a notification with the target: the host of an https link, or the address a mailto draft goes to. A second press of `gu` on the same message within 15 seconds acts. An https link opens in the default browser. A mailto opens a prefilled compose window, and you send it yourself. When the header has both, the mailto wins. Unsubscribe never sends mail, fetches or posts a URL, or archives the message. It accepts https and mailto only.
- Save attachments: `ga` saves the attachments of the selected messages to `Downloads/DesertBird/<date>-<subject>/`. The command needs the `downloads` permission. File names and the subject are cleaned first, and a saved file is never opened. `msg.save_attachments {where: ask}` shows the save dialog for each file. A message with no attachments is refused.
- New-mail notifications are off by default, because Thunderbird shows its own new-mail alert. Turn them on with the `notify_new_mail` setting on DesertBird's Settings page, or run `:notify.toggle`. Each new unread, non-junk Inbox message then shows a desktop notification with the sender and the subject, or with the sender alone while the `notice_show_subject` setting (Show subjects in notifications) is off. That setting does not change Thunderbird's own alert. More than three at once give one notification with a count. Clicking a notification opens the message in a tab. What a notification names also shows on the lock screen and in the desktop's notification history. The add-on needs no new permission.
- Every setting of DesertBird's Settings page can be edited from the command line: `:set name value` (`:set name` shows it), `:toggle name` for a true or false setting, `:unset name` and `:unset all`. A list takes items split by spaces or commas, and `[]` is the empty list. `:bridge off|read|all` sets a bridge preset (see the bridge section below). Key bindings, Menu keys and quick replies stay on DesertBird's Settings page. `:set` saves at once and does not ask for a permission, so `bridge` and the settings that need one still need it granted.

</details>

<details>
<summary><b>🔍 Find and filter</b></summary>

- Search with `/` (forward) or `?` (backward), and move between matches with `n` and `N`. The search runs as a live Quick Filter search on the folder in view, and it matches the subject and the sender. Thunderbird's own `Ctrl+K` search, which covers all folders and message bodies, stays Thunderbird's.
- In a web page tab (and another add-on's page), `/` finds text on the page, `n` and `N` move between matches, `*` and `#` find the word that is selected, and Ctrl+G and Ctrl+Shift+G step as `n` and `N` do. These keys go to DesertBird outside text fields and insert mode, so a site that binds `/` loses it until `i`.
- Filter the thread list: `bu` shows unread, `br` shows all, `bs` toggles starred, `ba` shows messages with attachments, `bt` filters by tag and `bf` opens a filter by text.
- Filter by the message at the cursor, also on a selected thread: `bmf` by sender, `bms` by subject, `bmr` by recipient, `bml` by mailing list and `bmd` by day. `bmt` filters by the tags of every selected message.
- Sort with `s` and a letter: `sd` by date, `sj` by subject, `sf` by author, `sz` by size, `su` by unread and more. `so` flips the current sort.
- Run any command by name with `:`. Open a folder with `o` and a tab list with `T`, both with completion.

</details>

<details>
<summary><b>🗂️ Tabs and windows</b></summary>

- Move between tabs with `J` and `K` (or `Alt+j` and `Alt+k`), close one with `q`, and jump to the first tab with `t0`, to the last with `t$` and to the alternate tab with `tl`. `T` opens a tab list.
- Open the selected message in a tab with `Ctrl+l`. `gC` opens its conversation.
- A message window has its own keys. Go to the next or previous message with the keys under Next and Previous in [docs/keymap.md](docs/keymap.md).
- Zoom with `zi` and `zo`, reset with `z=`, and fold threads with `zM` and `zR`.
- The keys also work in the Settings, help and permission pages and in other tabs. The calendar and the address book get navigation, tab keys and hints, not commands of their own: `c` there still opens a new mail message, and there is no key for a new event or contact.

</details>

<details>
<summary><b>✍️ Compose</b></summary>

- Every compose window opens in insert mode, where all keys type. `Escape` in the body enters normal mode and `i` returns to typing. In normal mode no letter reaches the draft.
- In normal mode, `e` edits in the external editor, `s` saves a draft and keeps the window open, `?` and `,h` open the help page, and `zi`, `zo`, `z=` and the other zoom keys zoom the body.
- Chords such as `Ctrl+Enter` and `Ctrl+S` stay Thunderbird's. `q` closes the window through Thunderbird's own close command, so unsaved text gets its save prompt.
- The mode stays when the focus leaves the body and returns, and across a draft save.
- `Tab` and `Shift+Tab` are held back in normal mode. Chords such as `Ctrl+V` and `Ctrl+Z`, `Shift+Insert`, the Paste and Cut keys and a middle-click paste still work. A mouse paste, a drag, the context menu and an input method can still change the draft in normal mode.
- A user binding on `i`, on `Escape` or on a chord has no effect there. The other keys are rebindable.
- A small `-- INSERT --` or `-- NORMAL --` label shows the mode at the bottom right. The body and the To, Cc, Bcc and Subject fields share one mode: `Escape` in any of them enters normal mode and `i` returns to typing.
- In normal mode, `gt`, `gc`, `gb`, `gs` and `gm` jump to To, Cc, Bcc, Subject and the body. `gS` sends the message through Thunderbird's own send command, with its checks, but only while the `compose_send` setting is on. The setting is off by default. With it off, `gS` does nothing and the which-key popup leaves it out.
- Vim editing in the message body and in the Subject and the To, Cc and Bcc fields: press `Alt+N` in one of them, whatever the mode. The label reads `VIM [N]`, `VIM [I]` (typing, and Replace mode too), `VIM [V]`, `VIM [VL]` or `VIM [VB]`. You get motions, counts, registers, `d`, `c` and `y` with text objects, `x`, `p`, `.`, visual, line-visual and visual block mode, `<` and `>` in those modes, `u` and `Ctrl+R`. `Ctrl+V` starts visual block mode, and still pastes while you type. A block holds its text only, and its columns count characters, so it looks ragged in a font whose letters differ in width. In an HTML message, a block that needs more lines than there are below the cursor is not put, and the status bar says so. The registers are shared by all compose windows, and a window keeps its `.`, last find and registers when you leave vim editing and start it again. In the body, `j`, `k` and the arrows move by the row you see, also inside a long line that wraps, as do `gj` and `gk`; `g0`, `g^` and `g$` go to the ends of that row. A count such as `5j`, an operator such as `dj`, and the `V` and `Ctrl+V` selections still go by lines. Set `vim_wrapped_rows` to false to make `j`, `k` and the arrows go by lines too. Selecting text with the mouse starts visual mode. `Escape` with nothing half typed leaves vim editing for the normal mode above. While vim editing is on, `e`, `s`, `,` (reverse find), `gg`, `ge`, `gE`, `gj`, `gk`, `g0`, `g^` and `g$` are vim's, and `Ctrl+E` and `Ctrl+S` still edit in the external editor and save. `q` and `@` are vim's too, for macros (next item), so `q` does not close the window there. The other keys of normal mode (`?`, `gt` and the rest) keep working, and the `,` keys (`,h`, `,?`, `,m`) work in the normal mode without vim. In the body, `Tab` is held back in vim normal mode as in the normal mode above. In the body the editor keeps its own undo steps: two inserts that run into each other are one `u`, and in a reply quote the editor splits and joins lines in its own way, so `o` and `dd` there give its result and not vim's, and `u` then takes one of its own steps. The signature, links, images and lists stay under edits elsewhere. In an HTML message, copying or moving text with `y`, `d` and `p` keeps its links, images, formatting and list items, in another compose window too, and leaves your clipboard alone. To exchange text with other programs, use the register `"+` or `"*` (both are the system clipboard): `"+yy` copies a line, `"+dd` cuts it and `"+p` pastes. In an HTML message, links and formatting survive both ways. Several lines copied elsewhere go on lines of their own below the cursor, and in the Subject and address fields at the cursor. While a put waits for a slow program, arrows and shortcuts such as `Ctrl+Z` do nothing in that field. A copied picture or a list with bullet marks in its text goes in as plain text, and remote images are never loaded. Some puts keep the text only, and the status bar then says so: an uppercase register name such as `"A`, text from a signature, more than 1 MB, and more than 100 lines in one put. A remote image that Thunderbird blocks stays blocked: its line goes as text without the image, and the status bar says that an item was left out. A line with a background picture goes as text too. `J` keeps the images and links of the joined lines.
- Macros work in vim editing as in Vim. In normal or visual mode, `q` and a letter start recording and `q` ends it, `@` and the letter run it, `@@` runs the last one again and `3@a` runs it three times. An uppercase letter appends. The label reads `VIM [N] recording @a`. While you record, `Escape` in normal mode does nothing, so you cannot leave vim editing by accident.
  - A macro goes across the fields. `Tab`, `Shift+Tab` and `Enter` move as they do when you type them, and one recorded `Tab` goes from the Subject to the body, also in Betterbird, where a typed one stops on the divider first. `gt`, `gc`, `gb`, `gs` and `gm` inside a macro land ready to type. A mouse click is not recorded.
  - A macro is text in the same registers as yanked text. `"ap` puts it in the draft, where you can edit it, and `0"ay$` on that line takes it back (a yank of the whole line, `"ayy`, would add an `Enter`). Named keys read `<Esc>`, `<CR>`, `<BS>`, `<Tab>` and so on, and a typed `<` reads `<lt>`.
  - A run stops before it would add a recipient: before `Tab`, `Enter` or a jump leaves unfinished text in To, Cc or Bcc, and before a comma after such text. The text stays in the field, and Thunderbird makes a recipient of it if you then leave the field, save or send, so delete it if you do not want that. While you record, finishing a recipient works as usual, and a message says that a replay stops there.
  - Address suggestions are off in To, Cc and Bcc while a macro records or runs, and return with your next key or click.
  - Keys you type while a macro runs wait and then go to the field it ends in. If the macro stops early, on an error, `Escape` or a click, they are dropped. If it ends on an unfinished address, a key that would leave that field, save or send is dropped with all you typed after it.
  - A run also stops at a motion or edit that fails, at `q`, at `Ctrl+Enter`, on `Escape` and on a mouse click.
  - One `u` takes back a whole run in the field you are in, and `Ctrl+R` brings it back. Each field a run changed needs its own `u`. If you take a run back, leave the field and come back, `Ctrl+R` brings back one small edit for each press.
  - Macros and registers are kept in memory only, so they are gone after a restart.
  - Any register runs as keys, also text you yanked from a received mail, so run only text you have read. Such text can change the fields of your draft, and through `"+` it can read your clipboard into the draft or replace what the clipboard holds. It cannot send, save or close the message, add a recipient, or run a DesertBird or Thunderbird command.
- Set `vim_on_escape` to true on DesertBird's Settings page, and `Escape` from typing in those fields and in the body starts vim editing, in place of the normal mode above. It is off by default. With it off and `Alt+N` unused, nothing changes. An open address suggestion list takes the first `Escape`.
- External editor: it is off by default. Set `external_editor` to true on DesertBird's Settings page. Thunderbird asks once for the `nativeMessaging` permission, which the editor needs to reach the native host. Then press `Ctrl+E` in the body. With the setting on, `e` in normal mode does the same.
- The DesertFox native host opens your editor on the message text, and DesertBird writes the result back when you save and quit. The host runs the command in its `editor.toml` and has no default, so the host and that file must be set up first. The add-on reaches the host through its `desertbird_host` manifest.
- DesertBird writes back only when the text changed and the body in the window did not change meanwhile, and says why otherwise. Closing or sending the compose window while the editor is open discards the edited text. DesertBird keeps waiting for the editor, so the host can delete its scratch file when the editor closes.
- In an HTML message only your own text goes to the editor, as Markdown in a `.md` file. The quote, a forwarded message and the signature stay as Thunderbird wrote them. A reply with your text on both sides of the quote is refused.
- Markdown that would add a script, an event handler or a script link is stripped. Tables, underline and strike show as HTML in the Markdown. Any table or quote in your text, one you made by hand included, comes back with a thin grey border or a grey bar after the edit; the editor never shows that styling.
- An image keeps its place when it is a web address, embedded image data, or a link to a stored mail part (`mailbox:`, `imap:`) that the message already held, which covers the image of a saved draft. An image with another source (a file, a `cid:` part, a mail part the message did not hold) is left out, and a message names the loss.

</details>

<details>
<summary><b>🔁 Repeat and remember</b></summary>

- Repeat the last command with `.`.
- Mark a place with `M` and return with `'`.
- Select a range of messages with `v` and move with `j`, `k`, `gg` and `G`. `Space` adds the current row to the selection or takes it out.
- Go back and forward through your jumps with `Ctrl+o` and `Ctrl+i`.

</details>

<details>
<summary><b>🎨 Make it yours</b></summary>

- Change settings and rebind keys on DesertBird's Settings page. Each change saves at once, with no Save button. A bad value or a binding the compiler skips is not saved and shows why under its field or in its row, so a typo never reaches storage.
- Pick one of the 16 Oasis themes with the `theme` setting. DesertBird's Settings page, the which-key popup, the command line and the mode label follow it.
- Choose when the mode label shows with `mode_indicator`.
- Bridge: it is off by default and nothing connects until you turn it on. See [docs/privacy.md](docs/privacy.md) for what it can pass to programs on your own computer. The `bridge` setting lets the DesertFox bridge host connect, so a desktop bar can show the mode and a script can run any command the add-on does not close to it, such as `pane.toggle folder`, `step.unread` or `window.close`. With nobody at the keys, that includes marking mail read, starring it, tagging, setting a reminder and closing tabs and windows. The add-on needs the `nativeMessaging` permission for this. It is an optional permission: Thunderbird shows "Exchange messages with programs other than Thunderbird" as a prompt when you set `bridge` to true on DesertBird's Settings page. If you deny it, the setting is not saved. Nothing connects while `bridge` is off, which is the default. While it is on, the add-on sends the mode of the focused window and the ids of that window and its active tab, plus the list of commands the bridge allows. Commands that send mail, delete it, move or copy it, or open a link never run through the bridge. Archive, trash and move run only when `bridge_allow_actions` is on and you press `y` on a prompt in Thunderbird.

The Preset control at the top of the Bridge section of DesertBird's Settings page sets several of these settings at once, and so does `:bridge off|read|all`:

| Preset | Command | What it sets |
| --- | --- | --- |
| Off | `:bridge off` | Turns `bridge` off and keeps every other choice |
| Read mail | `:bridge read` | Turns `bridge` and all reading on: folders, headers, bodies, attachment names and files, contacts. Tags, drafts, actions and link downloads go off |
| Everything | `:bridge all` | Turns `bridge` and every sharing and allow setting below on except `bridge_allow_send`, link downloads included, so a download a program asks for can tell the sender that you opened the message |

Under Read mail, programs can still mark mail read (a whole folder too), star it, set and cancel reminders, create folders, save attachments to Downloads, sort and filter the list, and open or close tabs and windows.

No preset changes `bridge_confirm_actions` or `bridge_allow_send`. The control shows Custom when your settings match no preset. Read mail and Everything need both the `nativeMessaging` and `addressBooks` permissions. The Settings page asks for them in one prompt, and if you deny it, nothing is saved. The command cannot ask, so it saves and names the `:permissions.grant` command for each missing permission. Programs on the bridge cannot run `:bridge`.

Seven more settings, each off by default and each inert while `bridge` is off, let a script read mail or look up a contact:

| Setting | What leaves Thunderbird |
| --- | --- |
| `bridge_share_folders` | Folder names, paths, account names and unread and total counts |
| `bridge_share_headers` | Sender, subject, date and read and flagged state of the messages in one folder, at most 200 at a time. Needs `bridge_share_folders` on too |
| `bridge_share_bodies` | The text of one message, with `bridge_share_headers` on too, the full addresses of the documents it links to, the text and site of its other links and a count of its pictures. No link is opened and no picture is loaded. HTML turns into plain text, the text is cut at 64 KiB, and an encrypted message is never sent |
| `bridge_share_attachments` | Attachment names, sizes and types, and how many documents the message links to. The files need the next setting too |
| `bridge_share_attachment_files` | The content of one attachment at a time, at most 25 MiB, with `bridge_share_attachments` on too. A program names an attachment from the list and can save a copy where it likes. Nobody is asked first. The attachments of an encrypted message are never sent, and neither is an attached message. It also lets a program run `msg.save_attachments`, which saves the attachments of the selected messages to Downloads unless one of those messages is encrypted |
| `bridge_share_tags` | A program can add or remove a tag by name on the selected messages. The ok or failed answer shows whether a tag of that name exists |
| `bridge_share_contacts` | Name and email address of at most 20 contacts that match a search of at least 2 characters per word, in the address books on your device (LDAP books are not searched, and a synced CardDAV book is). Needs the optional `addressBooks` permission, which Thunderbird asks for when you set this setting to true on DesertBird's Settings page. No phone, address, note, photo or mailing list |

With all seven off, the bridge sends no mail, no attachments, no folder names, no tags and no contacts, and no program can tag a message. `bridge_share_tags` also allows a write: it lets a program add or remove a tag.

With `bridge_share_bodies` and `bridge_allow_drafts` both on, a program can also read the open compose window: its recipients, subject, format, the text you typed, and the quoted mail, which stays marked untrusted.

One setting lets a script download a document that a message links to. It is off by default and inert while `bridge`, `bridge_share_headers` or `bridge_share_bodies` is off:

| Setting | What it allows |
| --- | --- |
| `bridge_allow_link_downloads` | The `desertfox` command line downloads one linked document at a time from the server the sender chose, and saves it. DesertBird only hands over the address and contacts nobody. The request can tell the sender that you opened the message, when, and from which IP address. Nobody is asked first. Only an https link to a document that the message still holds can be named, never an address of the script's own. It needs a DesertFox host and command line that have `mail download`, as version 1.2.0 does |

Two settings let a script write, each off by default and inert while `bridge` is off:

| Setting | What it allows |
| --- | --- |
| `bridge_allow_drafts` | Save a draft in the Drafts folder, in the identity's own format (plain text or HTML) with its signature and, on a reply, the quote: up to 10 To and 10 Cc addresses, a subject and a body of at most 64 KiB (text, or Markdown rendered to HTML for an HTML identity when the frame says `format: "markdown"`), from one of your identities. No Bcc and no attachments. The answer is ok, with the id and a fingerprint of the saved draft when it can be found, or a refusal, never the draft's text. It also lets a program replace the text you typed in the open compose window (and set To, Cc and the subject) while the window still matches what the program read, with the quote and signature kept. The answer gives back the text it replaced, and an HTML window loses its Ctrl+Z history |
| `bridge_allow_send` | With `bridge_share_headers` and `bridge_share_bodies` on too, review a saved draft: sender, every recipient with Bcc and Reply-To, subject, attachment names and sizes, text, and whether it can be sent. A program can then ask to send that draft. Thunderbird shows a prompt with the sender, every To, Cc, Bcc and Reply-To address, the subject and the attachments (not the text), and sends after you press `y`. No setting turns the prompt off, and no preset turns this setting on. Untested with IMAP accounts. See [Sending a draft](#sending-a-draft) |
| `bridge_allow_actions` | Archive, move to Trash or move to a folder (with `bridge_share_folders` on) up to 50 messages, after you press `y` on a prompt in Thunderbird. The prompt lists the subjects and senders and says the request came from outside. `n`, Escape or 30 s refuses. With `bridge_confirm_actions` off (on by default) there is no prompt, only a notice with the count, except when a message has no Message-ID or a move goes to another account (an archive follows your identity's archive folder, wherever it is, and does not ask). Nothing is deleted for good, and `u` moves the messages back. The answer is only a count or a refusal |

Saving a draft needs the `compose.save` permission, which Thunderbird shows on install. The add-on does not hold the `compose.send` permission. Thunderbird saves a draft only from a compose window, so the add-on opens one that is never shown and closes it once the draft is saved. Your focus stays where it is. If a Thunderbird update breaks the hidden window, a visible one opens for a moment instead. Setup of the host and the CLI is in [`src/background/bridge/README.md`](src/background/bridge/README.md#setup).

#### Sending a draft

`desertfox --app thunderbird mail draft-show <id>` prints a saved draft with its revision, and `mail send <id> --revision R` asks to send that version. The draft goes out from Thunderbird itself, so it keeps its thread, its attachments and its copy in Sent.

> [!WARNING]
> Sending a draft from an IMAP account is untested. It was tested only with drafts in Local Folders and a mail server on the same machine. If you try it on an IMAP account, check Sent and Drafts afterwards.

- Not sent: a draft that changed since the review, is open in a compose window, has no subject, more than 20 recipients or 10 attachments, a mailing list or a newsgroup, or a reminder about a missing attachment. `y` does nothing while the window is too small to show the whole prompt.
- Not sent: a draft whose identity signs or encrypts its mail, and an encrypted or signed draft. Send those by hand.
- Thunderbird's spell check before sending does not run for these drafts, also when it is on in Thunderbird's settings.
- A return receipt, a delivery notification or your business card (vCard) that the draft asks for shows as a line of the prompt.
- When Thunderbird cannot tell whether the mail left, the answer is `may have been sent` and the message shows in its window. The same draft is then never sent again. Look in Sent, and if it did not go out, save the draft again.
- When the mail left but no copy in Sent is confirmed, its window shows too. Thunderbird asks what to do with the copy only when saving it failed.

</details>

## 🏜️ Known limits

- Thunderbird 153 does not support action buttons on notifications, so DesertBird notifications have none.
- Some keys stay Thunderbird's, such as `Ctrl+Enter` and `Ctrl+S` in the compose window. A single key that is missing from a table reaches Thunderbird. See [docs/thunderbird-behavior.md](docs/thunderbird-behavior.md).
- The privileged part is an Experiment, and it can break when Thunderbird internals change between ESR releases. A fixed table of calls keeps the breakage in one small file. See [Risks](docs/design.md#risks).
- The `nativeMessaging` permission is optional. DesertBird's Settings page asks for it when you set `external_editor` or `bridge` to true. The `addressBooks` permission is optional too and is asked for when you set `bridge_share_contacts` to true. The Read mail and Everything bridge presets ask for both. `:permissions.grant nativeMessaging` (or `addressBooks`) opens a page with a Grant button for the same prompt, and the bridge connects after it with no restart. A key or a bridge start with no grant refuses with a message that says how to grant it. The native host itself is optional too.
- A first install opens the help page once. An update does not.

## 🔒 Privacy

DesertBird has no account and no telemetry, and its code makes no network request. Your mail app checks GitHub for new versions. Settings stay in Thunderbird storage on your device. The optional bridge talks only to programs on your own computer. One of them, the `desertfox` command line, contacts a sender's server only for a download that `bridge_allow_link_downloads` allows. See [docs/privacy.md](docs/privacy.md).

## 💛 Support

Report a problem or ask a question on the [issue tracker](https://github.com/uhs-robert/desertbird/issues). Releases are on the [releases page](https://github.com/uhs-robert/desertbird/releases).

DesertBird is free. If it saves you time, you can sponsor its development on [GitHub Sponsors](https://github.com/sponsors/uhs-robert). Nothing in the add-on asks for it.

## 🧭 Docs

- [docs/design.md](docs/design.md): architecture, scope and risks.
- [docs/keymap.md](docs/keymap.md): every default key.
- [docs/privacy.md](docs/privacy.md): what the add-on stores and what the optional parts can pass to programs on your computer.
- [BUILD.md](BUILD.md): how to rebuild the package from the source.
- [docs/thunderbird-behavior.md](docs/thunderbird-behavior.md): what Thunderbird allows, measured.
- [AGENTS.md](AGENTS.md): a code map and docs index for contributors.

## License

[MPL 2.0](LICENSE).

The add-on ships two third-party libraries as their unchanged release files, each under the MIT license: [`marked`](vendor/marked/VENDOR.md) and [`turndown`](vendor/turndown/VENDOR.md). Their license texts are in `vendor/marked/LICENSE` and `vendor/turndown/LICENSE`.
