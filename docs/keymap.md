# Keymap

The default keys of DesertBird, generated from the command table in `src/background/commands/`. Do not edit between the markers. Run `npm run docs:gen` after a change to a binding. `npm run check` fails when the tables are stale.

Each tab kind has its own table, because a tab gets only the keys whose commands it can serve. A single key that is missing from a table reaches Thunderbird. In a message or own-page tab, a missing mail sequence such as `m R` is consumed and does nothing, so it never runs its tail as a key of its own. Tables split by which-key group. A key has the group of its longest named prefix, so `g a` is under Go and `j` is under Single keys. A key you set in the Settings page or in the keys editor goes on top of these defaults.

A command shows in the long form the command line takes. A note "(prompts)" means the binding sets a `prompt` for a param, so the command line asks for it.

<!-- BEGIN generated -->

bound: 671 (Mail tab 200, Message 140, Message window 108, Compose window 26, Own pages 100, Other tabs 89, Text fields 4, Open menus 4)

### Mail tab

The thread list and the folder pane.

#### Single keys

| Key | Command |
| --- | --- |
| `j` | `motion.down` |
| `k` | `motion.up` |
| `G` | `motion.bottom` |
| `.` | `repeat` |
| `v` | `visual.toggle` |
| `<Space>` | `select.toggle` |
| `a` | `msg.archive` |
| `r` | `msg.reply` |
| `R` | `msg.reply --all` |
| `c` | `msg.new` |
| `<C-l>` | `msg.open` |
| `J` | `tab.next` |
| `K` | `tab.prev` |
| `<A-j>` | `tab.next` |
| `<A-k>` | `tab.prev` |
| `<<` | `tab.move --offset=-1` |
| `>>` | `tab.move --offset=1` |
| `q` | `tab.close` |
| `<C-x>` | `tab.close_mail` |
| `<C-c>` | `tab.close_mail` |
| `<A-q>` | `tab.close` |
| `:` | `cmdline.open` |
| `o` | `cmdline.open 'open '` |
| `O` | `cmdline.open 'open --tab '` |
| `T` | `cmdline.open 'tab '` |
| `<C-o>` | `jump.back` |
| `<C-i>` | `jump.forward` |
| `M` | `mark` |
| `'` | `mark.jump` |
| `` ` `` | `mark.jump` |
| `h` | `motion.left` |
| `l` | `motion.right` |
| `<C-d>` | `view.half_page next` |
| `<C-u>` | `view.half_page previous` |
| `<F1>` | `help` |
| `<A-?>` | `help.whichkey` |
| `u` | `undo` |
| `H` | `pane.left` |
| `<A-h>` | `pane.left` |
| `L` | `pane.right` |
| `<A-l>` | `pane.right` |
| `/` | `search.open forward` |
| `?` | `search.open backward` |
| `n` | `search.next` |
| `N` | `search.prev` |
| `f` | `hint` |
| `i` | `mode.insert` |

#### Go

| Key | Command |
| --- | --- |
| `gg` | `motion.top` |
| `gF` | `msg.forward` |
| `gT` | `tab.prev` |
| `gl` | `tab.alternate` |
| `g0` | `tab 1` |
| `g$` | `tab.goto -1` |
| `gi` | `open --inbox` |
| `gt` | `open --trash` |
| `gd` | `open --drafts` |
| `gs` | `open --sent` |
| `gu` | `msg.unsubscribe` |
| `ga` | `msg.save_attachments` |
| `g?` | `help` |
| `gC` | `thread.open_conversation` |
| `gm` | `fetch` |
| `gM` | `fetch --all` |
| `gf` | `pane.focus folders` |
| `ge` | `pane.focus threads` |
| `gh` | `startpage` |

#### Quick reply

| Key | Command |
| --- | --- |
| `gr1` | `msg.reply_with 1` |
| `gr2` | `msg.reply_with 2` |
| `gr3` | `msg.reply_with 3` |
| `gr4` | `msg.reply_with 4` |
| `gr5` | `msg.reply_with 5` |
| `gr6` | `msg.reply_with 6` |
| `gr7` | `msg.reply_with 7` |
| `gr8` | `msg.reply_with 8` |
| `gr9` | `msg.reply_with 9` |

#### Pages

| Key | Command |
| --- | --- |
| `gpa` | `app.open_page addons` |
| `gpt` | `app.open_page themes` |
| `gpc` | `app.open_page config` |
| `gpm` | `app.open_page mail` |
| `gpb` | `app.open_page addressbook` |
| `gpl` | `app.open_page calendar` |
| `gpk` | `app.open_page tasks` |
| `gph` | `app.open_page chat` |
| `gps` | `app.open_page settings` |
| `gpn` | `app.open_page accountsettings` |
| `gpd` | `app.open_page downloads` |
| `gpy` | `app.open_page activity` |
| `gpi` | `app.open_page support` |

#### Message

| Key | Command |
| --- | --- |
| `mr` | `msg.read --read` |
| `mu` | `msg.read --unread` |
| `mR` | `folder.read_all` |
| `ms` | `msg.flag` |
| `mj` | `msg.junk` |
| `mt` | `cmdline.open 'tag '` |
| `mm` | `cmdline.open 'move '` |
| `mn` | `cmdline.open 'folder.create '` |
| `mc` | `cmdline.open 'copy '` |

#### Snooze

| Key | Command |
| --- | --- |
| `mzl` | `msg.snooze later_today` |
| `mzt` | `msg.snooze tomorrow` |
| `mzw` | `msg.snooze weekend` |
| `mzm` | `msg.snooze monday` |

#### Remind

| Key | Command |
| --- | --- |
| `mfd` | `msg.remind one_day` |
| `mft` | `msg.remind three_days` |
| `mfw` | `msg.remind one_week` |
| `mfc` | `msg.remind_cancel` |

#### Filter by

| Key | Command |
| --- | --- |
| `bu` | `filter --unread` |
| `br` | `filter --all` |
| `bs` | `filter --toggle-starred` |
| `ba` | `filter --attachment` |
| `bf` | `cmdline.open 'filter '` |
| `bt` | `cmdline.open filter --tag --tag=` |

#### Filter by message

| Key | Command |
| --- | --- |
| `bmf` | `filter-by from` |
| `bms` | `filter-by subject` |
| `bmr` | `filter-by recipient` |
| `bmt` | `filter-by tag` |
| `bml` | `filter-by list` |
| `bmd` | `filter-by date` |

#### DesertBird

| Key | Command |
| --- | --- |
| `,,` | `cmdline.open` |
| `,t` | `cmdline.open 'toggle '` |
| `,h` | `help` |
| `,s` | `options` |
| `,?` | `help.whichkey` |
| `,e` | `pane.focus folders` |
| `,m` | `context.menu` |

#### Sort

| Key | Command |
| --- | --- |
| `sd` | `sort --date --descending` |
| `sj` | `sort --subject --ascending` |
| `sf` | `sort --author --ascending` |
| `sz` | `sort --size --ascending` |
| `st` | `sort --tags --ascending` |
| `sa` | `sort --attachments --ascending` |
| `su` | `sort --unread --ascending` |
| `sr` | `sort --received --descending` |
| `sp` | `sort --priority --ascending` |
| `so` | `sort --current --toggle` |
| `ss` | `cmdline.open 'sort '` |

#### Tabs

| Key | Command |
| --- | --- |
| `tn` | `tab.next` |
| `tp` | `tab.prev` |
| `t0` | `tab 1` |
| `t$` | `tab.goto -1` |
| `tl` | `tab.alternate` |
| `tm` | `cmdline.open 'tab.move '` |
| `tM` | `cmdline.open tab.move --offset=` |
| `tT` | `cmdline.open 'tab '` |
| `tt` | `cmdline.open 'tab '` |

#### Panes

| Key | Command |
| --- | --- |
| `er` | `pane.resize_mode` |
| `eM` | `pane.toggle message` |
| `eE` | `pane.toggle folder` |
| `ee` | `pane.focus folders` |
| `em` | `pane.focus message` |
| `eh` | `pane.left` |
| `el` | `pane.right` |
| `ej` | `pane.down` |
| `ek` | `pane.up` |
| `e<` | `pane.resize left` |
| `e>` | `pane.resize right` |
| `e-` | `pane.resize up` |
| `e+` | `pane.resize down` |
| `e=` | `pane.resize reset` |

#### Windows

| Key | Command |
| --- | --- |
| `Wn` | `window.new` |
| `Wc` | `window.close` |
| `Wo` | `window.close_others` |

#### Zoom and scroll

| Key | Command |
| --- | --- |
| `zz` | `view.reposition center` |
| `zt` | `view.reposition top` |
| `zb` | `view.reposition bottom` |
| `zM` | `thread.fold_all --open=false` |
| `zR` | `thread.fold_all --open` |
| `zi` | `zoom.by 0.1` |
| `z+` | `zoom.by 0.1` |
| `zo` | `zoom.by -0.1` |
| `z-` | `zoom.by -0.1` |
| `zm` | `zoom.by 0.5` |
| `zr` | `zoom.by -0.5` |
| `z=` | `zoom 1` |
| `zI` | `zoom 3` |
| `zO` | `zoom 0.3` |

#### Copy

| Key | Command |
| --- | --- |
| `yy` | `msg.yank` |
| `ys` | `msg.yank --subject` |
| `yf` | `msg.yank --sender` |
| `ya` | `msg.yank --address` |
| `yi` | `msg.yank --message-id` |

#### Hints

| Key | Command |
| --- | --- |
| `;;` | `cmdline.open 'hint '` |
| `;f` | `hint --focus` |
| `;C` | `hint` |
| `;c` | `hint --context-menu` |
| `;y` | `hint --yank` |

#### Next

| Key | Command |
| --- | --- |
| `]T` | `tab.goto -1` |
| `]j` | `jump.forward` |
| `]t` | `step.thread_root next` |
| `]u` | `step.unread --next` |
| `]U` | `step.unread --next --all-folders` |
| `]s` | `step.starred next` |
| `]a` | `step.attachment next` |

#### Previous

| Key | Command |
| --- | --- |
| `[T` | `tab 1` |
| `[j` | `jump.back` |
| `[t` | `step.thread_root previous` |
| `[u` | `step.unread --previous` |
| `[U` | `step.unread --previous --all-folders` |
| `[s` | `step.starred previous` |
| `[a` | `step.attachment previous` |

#### Delete

| Key | Command |
| --- | --- |
| `dd` | `msg.delete` |

### Message

A message in a tab or the message pane.

#### Single keys

| Key | Command |
| --- | --- |
| `0` | `message.edge_left` |
| `j` | `message.scroll_down` |
| `k` | `message.scroll_up` |
| `<C-d>` | `message.half_page_down` |
| `<C-u>` | `message.half_page_up` |
| `<C-f>` | `message.page_down` |
| `<C-b>` | `message.page_up` |
| `^` | `message.edge_left` |
| `$` | `message.edge_right` |
| `h` | `message.scroll_left` |
| `l` | `message.scroll_right` |
| `G` | `message.bottom` |
| `f` | `hint.pick` |
| `<A-?>` | `help` |
| `*` | `find_word` |
| `#` | `find_word --backward` |
| `/` | `cmdline.open 'find '` |
| `n` | `message.find_next` |
| `N` | `message.find_prev` |
| `<C-g>` | `message.find_next` |
| `<CS-g>` | `message.find_prev` |
| `a` | `msg.archive` |
| `r` | `msg.reply` |
| `R` | `msg.reply --all` |
| `c` | `msg.new` |
| `<C-l>` | `msg.open` |
| `J` | `tab.next` |
| `K` | `tab.prev` |
| `<A-j>` | `tab.next` |
| `<A-k>` | `tab.prev` |
| `<<` | `tab.move --offset=-1` |
| `>>` | `tab.move --offset=1` |
| `q` | `tab.close` |
| `<A-q>` | `tab.close` |
| `:` | `cmdline.open` |
| `T` | `cmdline.open 'tab '` |
| `<F1>` | `help` |
| `u` | `undo` |
| `H` | `pane.left` |
| `<A-h>` | `pane.left` |
| `L` | `pane.right` |
| `<A-l>` | `pane.right` |
| `i` | `mode.insert` |

#### Go

| Key | Command |
| --- | --- |
| `gg` | `message.top` |
| `gF` | `msg.forward` |
| `gT` | `tab.prev` |
| `gl` | `tab.alternate` |
| `g0` | `tab 1` |
| `g$` | `tab.goto -1` |
| `gu` | `msg.unsubscribe` |
| `ga` | `msg.save_attachments` |
| `g?` | `help` |
| `gC` | `thread.open_conversation` |
| `gm` | `fetch` |
| `gM` | `fetch --all` |
| `gf` | `pane.focus folders` |
| `ge` | `pane.focus threads` |

#### Quick reply

| Key | Command |
| --- | --- |
| `gr1` | `msg.reply_with 1` |
| `gr2` | `msg.reply_with 2` |
| `gr3` | `msg.reply_with 3` |
| `gr4` | `msg.reply_with 4` |
| `gr5` | `msg.reply_with 5` |
| `gr6` | `msg.reply_with 6` |
| `gr7` | `msg.reply_with 7` |
| `gr8` | `msg.reply_with 8` |
| `gr9` | `msg.reply_with 9` |

#### Pages

| Key | Command |
| --- | --- |
| `gpa` | `app.open_page addons` |
| `gpt` | `app.open_page themes` |
| `gpc` | `app.open_page config` |
| `gpm` | `app.open_page mail` |
| `gpb` | `app.open_page addressbook` |
| `gpl` | `app.open_page calendar` |
| `gpk` | `app.open_page tasks` |
| `gph` | `app.open_page chat` |
| `gps` | `app.open_page settings` |
| `gpn` | `app.open_page accountsettings` |
| `gpd` | `app.open_page downloads` |
| `gpy` | `app.open_page activity` |
| `gpi` | `app.open_page support` |

#### Message

| Key | Command |
| --- | --- |
| `mr` | `msg.read --read` |
| `mu` | `msg.read --unread` |
| `ms` | `msg.flag` |
| `mj` | `msg.junk` |
| `mt` | `cmdline.open 'tag '` |
| `mm` | `cmdline.open 'move '` |
| `mc` | `cmdline.open 'copy '` |

#### Snooze

| Key | Command |
| --- | --- |
| `mzl` | `msg.snooze later_today` |
| `mzt` | `msg.snooze tomorrow` |
| `mzw` | `msg.snooze weekend` |
| `mzm` | `msg.snooze monday` |

#### Remind

| Key | Command |
| --- | --- |
| `mfd` | `msg.remind one_day` |
| `mft` | `msg.remind three_days` |
| `mfw` | `msg.remind one_week` |
| `mfc` | `msg.remind_cancel` |

#### DesertBird

| Key | Command |
| --- | --- |
| `,h` | `help` |
| `,s` | `options` |
| `,?` | `help` |
| `,,` | `cmdline.open` |
| `,t` | `cmdline.open 'toggle '` |
| `,e` | `pane.focus folders` |
| `,m` | `context.menu` |

#### Tabs

| Key | Command |
| --- | --- |
| `tn` | `tab.next` |
| `tp` | `tab.prev` |
| `t0` | `tab 1` |
| `t$` | `tab.goto -1` |
| `tl` | `tab.alternate` |
| `tm` | `cmdline.open 'tab.move '` |
| `tM` | `cmdline.open tab.move --offset=` |
| `tT` | `cmdline.open 'tab '` |
| `tt` | `cmdline.open 'tab '` |

#### Panes

| Key | Command |
| --- | --- |
| `ee` | `pane.focus folders` |
| `em` | `pane.focus message` |
| `eh` | `pane.left` |
| `el` | `pane.right` |
| `ej` | `pane.down` |
| `ek` | `pane.up` |

#### Windows

| Key | Command |
| --- | --- |
| `Wn` | `window.new` |
| `Wc` | `window.close` |
| `Wo` | `window.close_others` |

#### Zoom and scroll

| Key | Command |
| --- | --- |
| `zi` | `zoom.by 0.1` |
| `z+` | `zoom.by 0.1` |
| `zo` | `zoom.by -0.1` |
| `z-` | `zoom.by -0.1` |
| `zm` | `zoom.by 0.5` |
| `zr` | `zoom.by -0.5` |
| `z=` | `zoom 1` |
| `zI` | `zoom 3` |
| `zO` | `zoom 0.3` |

#### Copy

| Key | Command |
| --- | --- |
| `yy` | `msg.yank` |
| `ys` | `msg.yank --subject` |
| `yf` | `msg.yank --sender` |
| `ya` | `msg.yank --address` |
| `yi` | `msg.yank --message-id` |

#### Hints

| Key | Command |
| --- | --- |
| `;f` | `hint.pick --focus` |
| `;C` | `hint.pick` |
| `;y` | `hint.pick --yank` |
| `;c` | `hint.pick --context-menu` |

#### Next

| Key | Command |
| --- | --- |
| `]T` | `tab.goto -1` |

#### Previous

| Key | Command |
| --- | --- |
| `[T` | `tab 1` |

#### Delete

| Key | Command |
| --- | --- |
| `dd` | `msg.delete` |

### Message window

A message in a window of its own (message mode), in the body and in the header. It has no tab, pane or command line keys.

#### Single keys

| Key | Command |
| --- | --- |
| `0` | `message.edge_left` |
| `J` | `step.message --next --unread=false` |
| `K` | `step.message --previous --unread=false` |
| `j` | `message.scroll_down` |
| `k` | `message.scroll_up` |
| `<C-d>` | `message.half_page_down` |
| `<C-u>` | `message.half_page_up` |
| `<C-f>` | `message.page_down` |
| `<C-b>` | `message.page_up` |
| `^` | `message.edge_left` |
| `$` | `message.edge_right` |
| `h` | `message.scroll_left` |
| `l` | `message.scroll_right` |
| `G` | `message.bottom` |
| `f` | `hint.pick` |
| `<A-?>` | `help` |
| `*` | `find_word` |
| `#` | `find_word --backward` |
| `/` | `cmdline.open 'find '` |
| `n` | `message.find_next` |
| `N` | `message.find_prev` |
| `<C-g>` | `message.find_next` |
| `<CS-g>` | `message.find_prev` |
| `a` | `msg.archive` |
| `r` | `msg.reply` |
| `R` | `msg.reply --all` |
| `c` | `msg.new` |
| `<C-l>` | `msg.open` |
| `q` | `tab.close` |
| `<A-q>` | `tab.close` |
| `:` | `cmdline.open` |
| `<F1>` | `help` |
| `u` | `undo` |
| `i` | `mode.insert` |

#### Go

| Key | Command |
| --- | --- |
| `gg` | `message.top` |
| `gF` | `msg.forward` |
| `gu` | `msg.unsubscribe` |
| `ga` | `msg.save_attachments` |
| `g?` | `help` |
| `gC` | `thread.open_conversation` |
| `gm` | `fetch` |
| `gM` | `fetch --all` |

#### Quick reply

| Key | Command |
| --- | --- |
| `gr1` | `msg.reply_with 1` |
| `gr2` | `msg.reply_with 2` |
| `gr3` | `msg.reply_with 3` |
| `gr4` | `msg.reply_with 4` |
| `gr5` | `msg.reply_with 5` |
| `gr6` | `msg.reply_with 6` |
| `gr7` | `msg.reply_with 7` |
| `gr8` | `msg.reply_with 8` |
| `gr9` | `msg.reply_with 9` |

#### Pages

| Key | Command |
| --- | --- |
| `gpa` | `app.open_page addons` |
| `gpt` | `app.open_page themes` |
| `gpc` | `app.open_page config` |
| `gpm` | `app.open_page mail` |
| `gpb` | `app.open_page addressbook` |
| `gpl` | `app.open_page calendar` |
| `gpk` | `app.open_page tasks` |
| `gph` | `app.open_page chat` |
| `gps` | `app.open_page settings` |
| `gpn` | `app.open_page accountsettings` |
| `gpd` | `app.open_page downloads` |
| `gpy` | `app.open_page activity` |
| `gpi` | `app.open_page support` |

#### Message

| Key | Command |
| --- | --- |
| `mr` | `msg.read --read` |
| `mu` | `msg.read --unread` |
| `ms` | `msg.flag` |
| `mj` | `msg.junk` |
| `mt` | `cmdline.open 'tag '` |
| `mm` | `cmdline.open 'move '` |
| `mc` | `cmdline.open 'copy '` |

#### Snooze

| Key | Command |
| --- | --- |
| `mzl` | `msg.snooze later_today` |
| `mzt` | `msg.snooze tomorrow` |
| `mzw` | `msg.snooze weekend` |
| `mzm` | `msg.snooze monday` |

#### Remind

| Key | Command |
| --- | --- |
| `mfd` | `msg.remind one_day` |
| `mft` | `msg.remind three_days` |
| `mfw` | `msg.remind one_week` |
| `mfc` | `msg.remind_cancel` |

#### DesertBird

| Key | Command |
| --- | --- |
| `,h` | `help` |
| `,s` | `options` |
| `,?` | `help` |
| `,,` | `cmdline.open` |
| `,t` | `cmdline.open 'toggle '` |
| `,m` | `context.menu` |

#### Windows

| Key | Command |
| --- | --- |
| `Wn` | `window.new` |
| `Wc` | `window.close` |

#### Zoom and scroll

| Key | Command |
| --- | --- |
| `zi` | `zoom.by 0.1` |
| `z+` | `zoom.by 0.1` |
| `zo` | `zoom.by -0.1` |
| `z-` | `zoom.by -0.1` |
| `zm` | `zoom.by 0.5` |
| `zr` | `zoom.by -0.5` |
| `z=` | `zoom 1` |
| `zI` | `zoom 3` |
| `zO` | `zoom 0.3` |

#### Copy

| Key | Command |
| --- | --- |
| `yy` | `msg.yank` |
| `ys` | `msg.yank --subject` |
| `yf` | `msg.yank --sender` |
| `ya` | `msg.yank --address` |
| `yi` | `msg.yank --message-id` |

#### Hints

| Key | Command |
| --- | --- |
| `;f` | `hint.pick --focus` |
| `;C` | `hint.pick` |
| `;y` | `hint.pick --yank` |
| `;c` | `hint.pick --context-menu` |

#### Next

| Key | Command |
| --- | --- |
| `]u` | `step.message --next --unread` |

#### Previous

| Key | Command |
| --- | --- |
| `[u` | `step.message --previous --unread` |

#### Delete

| Key | Command |
| --- | --- |
| `dd` | `msg.delete` |

### Compose window

A message being written, in normal mode: the body and the To, Cc, Bcc and Subject fields share one mode (Escape enters it, `i` returns to typing). Ctrl+E edits in either mode. A key left out is not a key there. `q` closes through Thunderbird, which asks to save a changed draft; in vim editing `q` records a macro instead. `g S` sends only while the `compose_send` setting is on. A binding on `i` or on Escape has no effect.

#### Single keys

| Key | Command |
| --- | --- |
| `e` | `edit` |
| `s` | `save` |
| `?` | `help` |
| `<A-?>` | `help.whichkey` |
| `<A-n>` | `vim.enter` |
| `q` | `compose.close` |
| `<F1>` | `help` |

#### Go

| Key | Command |
| --- | --- |
| `g?` | `help` |
| `gt` | `compose.focus to` |
| `gc` | `compose.focus cc` |
| `gb` | `compose.focus bcc` |
| `gs` | `compose.focus subject` |
| `gm` | `compose.focus body` |
| `gS` | `compose.send` |

#### DesertBird

| Key | Command |
| --- | --- |
| `,h` | `help` |
| `,?` | `help.whichkey` |
| `,m` | `context.menu` |

#### Zoom and scroll

| Key | Command |
| --- | --- |
| `zi` | `zoom.by 0.1` |
| `z+` | `zoom.by 0.1` |
| `zo` | `zoom.by -0.1` |
| `z-` | `zoom.by -0.1` |
| `zm` | `zoom.by 0.5` |
| `zr` | `zoom.by -0.5` |
| `z=` | `zoom 1` |
| `zI` | `zoom 3` |
| `zO` | `zoom 0.3` |

### Own pages

DesertBird's Settings page and the help page.

#### Single keys

| Key | Command |
| --- | --- |
| `0` | `message.edge_left` |
| `j` | `message.scroll_down` |
| `k` | `message.scroll_up` |
| `<C-d>` | `message.half_page_down` |
| `<C-u>` | `message.half_page_up` |
| `<C-f>` | `message.page_down` |
| `<C-b>` | `message.page_up` |
| `^` | `message.edge_left` |
| `$` | `message.edge_right` |
| `h` | `message.scroll_left` |
| `l` | `message.scroll_right` |
| `G` | `message.bottom` |
| `f` | `hint.pick` |
| `<A-?>` | `help` |
| `*` | `find_word` |
| `#` | `find_word --backward` |
| `/` | `cmdline.open 'find '` |
| `n` | `message.find_next` |
| `N` | `message.find_prev` |
| `<C-g>` | `message.find_next` |
| `<CS-g>` | `message.find_prev` |
| `c` | `msg.new` |
| `J` | `tab.next` |
| `K` | `tab.prev` |
| `<A-j>` | `tab.next` |
| `<A-k>` | `tab.prev` |
| `<<` | `tab.move --offset=-1` |
| `>>` | `tab.move --offset=1` |
| `q` | `tab.close` |
| `<A-q>` | `tab.close` |
| `:` | `cmdline.open` |
| `T` | `cmdline.open 'tab '` |
| `<F1>` | `help` |
| `H` | `pane.left` |
| `<A-h>` | `pane.left` |
| `L` | `pane.right` |
| `<A-l>` | `pane.right` |
| `i` | `mode.insert` |

#### Go

| Key | Command |
| --- | --- |
| `gg` | `message.top` |
| `gT` | `tab.prev` |
| `gl` | `tab.alternate` |
| `g0` | `tab 1` |
| `g$` | `tab.goto -1` |
| `g?` | `help` |
| `gm` | `fetch` |
| `gM` | `fetch --all` |
| `gf` | `pane.focus folders` |
| `ge` | `pane.focus threads` |

#### Pages

| Key | Command |
| --- | --- |
| `gpa` | `app.open_page addons` |
| `gpt` | `app.open_page themes` |
| `gpc` | `app.open_page config` |
| `gpm` | `app.open_page mail` |
| `gpb` | `app.open_page addressbook` |
| `gpl` | `app.open_page calendar` |
| `gpk` | `app.open_page tasks` |
| `gph` | `app.open_page chat` |
| `gps` | `app.open_page settings` |
| `gpn` | `app.open_page accountsettings` |
| `gpd` | `app.open_page downloads` |
| `gpy` | `app.open_page activity` |
| `gpi` | `app.open_page support` |

#### DesertBird

| Key | Command |
| --- | --- |
| `,h` | `help` |
| `,s` | `options` |
| `,?` | `help` |
| `,,` | `cmdline.open` |
| `,t` | `cmdline.open 'toggle '` |
| `,e` | `pane.focus folders` |
| `,m` | `context.menu` |

#### Tabs

| Key | Command |
| --- | --- |
| `tn` | `tab.next` |
| `tp` | `tab.prev` |
| `t0` | `tab 1` |
| `t$` | `tab.goto -1` |
| `tl` | `tab.alternate` |
| `tm` | `cmdline.open 'tab.move '` |
| `tM` | `cmdline.open tab.move --offset=` |
| `tT` | `cmdline.open 'tab '` |
| `tt` | `cmdline.open 'tab '` |

#### Panes

| Key | Command |
| --- | --- |
| `ee` | `pane.focus folders` |
| `em` | `pane.focus message` |
| `eh` | `pane.left` |
| `el` | `pane.right` |
| `ej` | `pane.down` |
| `ek` | `pane.up` |

#### Windows

| Key | Command |
| --- | --- |
| `Wn` | `window.new` |
| `Wc` | `window.close` |
| `Wo` | `window.close_others` |

#### Zoom and scroll

| Key | Command |
| --- | --- |
| `zi` | `zoom.by 0.1` |
| `z+` | `zoom.by 0.1` |
| `zo` | `zoom.by -0.1` |
| `z-` | `zoom.by -0.1` |
| `zm` | `zoom.by 0.5` |
| `zr` | `zoom.by -0.5` |
| `z=` | `zoom 1` |
| `zI` | `zoom 3` |
| `zO` | `zoom 0.3` |

#### Hints

| Key | Command |
| --- | --- |
| `;f` | `hint.pick --focus` |
| `;C` | `hint.pick` |
| `;y` | `hint.pick --yank` |

#### Next

| Key | Command |
| --- | --- |
| `]T` | `tab.goto -1` |

#### Previous

| Key | Command |
| --- | --- |
| `[T` | `tab 1` |

### Other tabs

Web pages and other add-ons' pages (which also take the find keys), and Thunderbird's calendar, tasks, chat, address book, settings and `about:` pages.

#### Single keys

| Key | Command |
| --- | --- |
| `0` | `page.edge_left` |
| `*` | `find_word` |
| `#` | `find_word --backward` |
| `/` | `cmdline.open 'find '` |
| `n` | `message.find_next` |
| `N` | `message.find_prev` |
| `<C-g>` | `message.find_next` |
| `<CS-g>` | `message.find_prev` |
| `c` | `msg.new` |
| `J` | `tab.next` |
| `K` | `tab.prev` |
| `<A-j>` | `tab.next` |
| `<A-k>` | `tab.prev` |
| `<<` | `tab.move --offset=-1` |
| `>>` | `tab.move --offset=1` |
| `q` | `tab.close` |
| `<A-q>` | `tab.close` |
| `:` | `cmdline.open` |
| `T` | `cmdline.open 'tab '` |
| `<F1>` | `help` |
| `<A-?>` | `help.whichkey` |
| `f` | `hint` |
| `i` | `mode.insert` |
| `j` | `page.scroll_down` |
| `k` | `page.scroll_up` |
| `<C-d>` | `page.half_down` |
| `<C-u>` | `page.half_up` |
| `<C-f>` | `page.page_down` |
| `<C-b>` | `page.page_up` |
| `h` | `page.scroll_left` |
| `l` | `page.scroll_right` |
| `^` | `page.edge_left` |
| `$` | `page.edge_right` |
| `G` | `page.bottom` |

#### Go

| Key | Command |
| --- | --- |
| `gT` | `tab.prev` |
| `gl` | `tab.alternate` |
| `g0` | `tab 1` |
| `g$` | `tab.goto -1` |
| `g?` | `help` |
| `gm` | `fetch` |
| `gM` | `fetch --all` |
| `gg` | `page.top` |

#### Pages

| Key | Command |
| --- | --- |
| `gpa` | `app.open_page addons` |
| `gpt` | `app.open_page themes` |
| `gpc` | `app.open_page config` |
| `gpm` | `app.open_page mail` |
| `gpb` | `app.open_page addressbook` |
| `gpl` | `app.open_page calendar` |
| `gpk` | `app.open_page tasks` |
| `gph` | `app.open_page chat` |
| `gps` | `app.open_page settings` |
| `gpn` | `app.open_page accountsettings` |
| `gpd` | `app.open_page downloads` |
| `gpy` | `app.open_page activity` |
| `gpi` | `app.open_page support` |

#### DesertBird

| Key | Command |
| --- | --- |
| `,,` | `cmdline.open` |
| `,t` | `cmdline.open 'toggle '` |
| `,h` | `help` |
| `,s` | `options` |
| `,?` | `help.whichkey` |
| `,m` | `context.menu` |

#### Tabs

| Key | Command |
| --- | --- |
| `tn` | `tab.next` |
| `tp` | `tab.prev` |
| `t0` | `tab 1` |
| `t$` | `tab.goto -1` |
| `tl` | `tab.alternate` |
| `tm` | `cmdline.open 'tab.move '` |
| `tM` | `cmdline.open tab.move --offset=` |
| `tT` | `cmdline.open 'tab '` |
| `tt` | `cmdline.open 'tab '` |

#### Windows

| Key | Command |
| --- | --- |
| `Wn` | `window.new` |
| `Wc` | `window.close` |
| `Wo` | `window.close_others` |

#### Zoom and scroll

| Key | Command |
| --- | --- |
| `zi` | `zoom.by 0.1` |
| `z+` | `zoom.by 0.1` |
| `zo` | `zoom.by -0.1` |
| `z-` | `zoom.by -0.1` |
| `zm` | `zoom.by 0.5` |
| `zr` | `zoom.by -0.5` |
| `z=` | `zoom 1` |
| `zI` | `zoom 3` |
| `zO` | `zoom 0.3` |

#### Hints

| Key | Command |
| --- | --- |
| `;;` | `cmdline.open 'hint '` |
| `;f` | `hint --focus` |
| `;C` | `hint` |
| `;c` | `hint --context-menu` |
| `;y` | `hint --yank` |

#### Next

| Key | Command |
| --- | --- |
| `]T` | `tab.goto -1` |

#### Previous

| Key | Command |
| --- | --- |
| `[T` | `tab 1` |

### Text fields

A text field in a page tab or in the mail tab (the quick filter, the search box). Plain keys are text there. Alt+j and Alt+k also work in insert mode.

#### Single keys

| Key | Command |
| --- | --- |
| `<A-j>` | `tab.next` |
| `<A-k>` | `tab.prev` |
| `<Escape>` | `mode.escape` |
| `<C-[>` | `mode.escape` |

### Open menus

A native menu or popup is open (a context menu, a menu bar menu, a dropdown, the app menu opened by the keyboard) in any window, dialogs included. These keys move the selection and are rebindable in the Menu keys section of DesertBird's Settings page, which is apart from the key bindings. A menu key must be one typed character. The access keys of the menu lose the keys that move it.

#### Single keys

| Key | Command |
| --- | --- |
| `j` | `menu.down` |
| `k` | `menu.up` |
| `h` | `menu.left` |
| `l` | `menu.right` |

<!-- END generated -->
