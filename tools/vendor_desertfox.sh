#!/usr/bin/env bash
# Copies the pinned DesertFox files into vendor/desertfox/ and checks that the copy matches the pin.
#
#   tools/vendor_desertfox.sh <desertfox-checkout>             copy, apply local_edits.patch, rewrite the hash table
#   tools/vendor_desertfox.sh --verify <desertfox-checkout>    diff the copy against the pin plus the patch
#
# Files come from `git show <sha>:<path>`, never from the checkout's working tree.
# Stand-ins (files with a STUB header) are written by hand and never touched here.
set -euo pipefail

PIN_SHA=1b950377e20517098c32e95635df5df5498c39d1
UPSTREAM_DIR=src/shared
# The three style files keep their upstream basenames out of the flat folder: `whichkey_style.ts` and `whichkey_layout.ts` come from `src/shared/whichkey/`, `cmdline_style.ts` from `src/cmdline/style.ts`.
# `ui_styles/<name>/{cmdline,panels,pages}.css` are the look sheets of the command line, the which-key panel and the pages, from `src/ui_styles/`. `pages.css` and `page_base.css` (from `src/shared/`) are vendored for the Settings and help pages. The Reticle and Modern looks also carry a `fonts/` folder (the font files and their licenses), copied as bytes.
# `dom.ts` and `blocks.ts` come from `src/help/`, `key_caps.ts` from `src/shared/`.
# `newtab/` holds the pure widgets of the New Tab page (the two clocks and the card), from `src/newtab/`, with the DSEG7 font and its license as bytes. The start page draws with them. `page/lock_on.ts` comes from `src/shared/page/` and marks the intro boxes.
# `history_cursor.ts` comes from `src/cmdline/`. `find_match.ts` comes from `src/content/caret/`. Every other file mirrors `src/shared/`.
COPIED_FILES=(
  keys/token.ts keys/notation.ts keys/matcher.ts keys/compiler.ts
  register_names.ts prefix_tree.ts command.ts invocation.ts keymap.ts bundles.ts score.ts
  registry/define.ts registry/check_args.ts registry/check_shape.ts registry/params.ts registry/summary.ts
  registry/command_line.ts registry/usage.ts registry/print_command.ts registry/single_quote.ts
  completion/tokenize.ts completion/keys.ts history_cursor.ts find_match.ts
  whichkey_style.ts whichkey_layout.ts cmdline_style.ts ui_style_borders.ts page_base.css
  dom.ts blocks.ts key_caps.ts
  themes.ts theme_names.ts theme/roles.ts theme/tokens.ts theme/contrast.ts theme/derive.ts theme/theme_file.ts theme/load.ts theme/older_tables.ts
  ui_styles/neovim/cmdline.css ui_styles/neovim/panels.css ui_styles/neovim/pages.css
  ui_styles/reticle/cmdline.css ui_styles/reticle/panels.css ui_styles/reticle/pages.css
  ui_styles/terminal/cmdline.css ui_styles/terminal/panels.css ui_styles/terminal/pages.css
  ui_styles/modern/cmdline.css ui_styles/modern/panels.css ui_styles/modern/pages.css ui_styles/modern/fonts/Geist-Variable.woff2 ui_styles/modern/fonts/OFL-Geist.txt
  ui_styles/reticle/fonts/ShareTechMono-Regular.ttf ui_styles/reticle/fonts/Jura-Variable.woff2 ui_styles/reticle/fonts/OFL-ShareTechMono.txt ui_styles/reticle/fonts/OFL-Jura.txt
  page/lock_on.ts
  text_motion.ts text_object.ts
  vim_edit/block.ts vim_edit/block_draw.ts vim_edit/edits.ts vim_edit/grammar.ts vim_edit/index.ts vim_edit/lines.ts vim_edit/motion.ts vim_edit/operator.ts vim_edit/pair_object.ts vim_edit/put.ts vim_edit/registers.ts vim_edit/replace.ts vim_edit/screen_rows.ts vim_edit/separator_object.ts vim_edit/types.ts vim_edit/visual.ts vim_edit/word_object.ts
  vim_session/session.ts vim_session/direct_adapter.ts vim_session/own_edit.ts vim_session/payload.ts vim_session/vim_macro.ts vim_session/vim_insert_record.ts vim_session/vim_insert_replay.ts vim_session/vim_replay_undo.ts vim_session/vim_history.ts
  vim_rich/box.ts vim_rich/edit_order.ts vim_rich/text.ts
  newtab/clock.ts newtab/digital_clock.ts newtab/tile.ts newtab/fonts/DSEG7Classic-Regular.ttf newtab/fonts/OFL-DSEG.txt
)

upstream_path_of() {
  local file=$1
  if [[ $file == dom.ts || $file == blocks.ts ]]; then echo "src/help/$file"; elif [[ $file == history_cursor.ts ]]; then echo "src/cmdline/$file"; elif [[ $file == find_match.ts ]]; then echo "src/content/caret/$file"; elif [[ $file == whichkey_style.ts ]]; then echo src/shared/whichkey/style.ts; elif [[ $file == whichkey_layout.ts ]]; then echo src/shared/whichkey/layout.ts; elif [[ $file == ui_styles/* || $file == newtab/* ]]; then echo "src/$file"; elif [[ $file == cmdline_style.ts ]]; then echo src/cmdline/style.ts; else echo "$UPSTREAM_DIR/$file"; fi
}

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
vendor_dir=$repo_root/vendor/desertfox
patch_file=$vendor_dir/local_edits.patch
table_begin='<!-- hash table begin -->'
table_end='<!-- hash table end -->'

verify=false
if [[ ${1:-} == --verify ]]; then
  verify=true
  shift
fi
checkout=${1:?usage: vendor_desertfox.sh [--verify] <desertfox-checkout>}
git -C "$checkout" cat-file -e "$PIN_SHA^{commit}"

# Writes the pinned files, then the local edits, into <target>/vendor/desertfox.
write_pinned_tree() {
  local target=$1 file
  for file in "${COPIED_FILES[@]}"; do
    mkdir -p "$target/vendor/desertfox/$(dirname "$file")"
    git -C "$checkout" show "$PIN_SHA:$(upstream_path_of "$file")" >"$target/vendor/desertfox/$file"
  done
  (cd "$target" && git apply "$patch_file")
}

if $verify; then
  scratch=$(mktemp -d)
  trap 'rm -rf "$scratch"' EXIT
  write_pinned_tree "$scratch"
  status=0
  for file in "${COPIED_FILES[@]}"; do
    diff -u "$scratch/vendor/desertfox/$file" "$vendor_dir/$file" || status=1
  done
  [[ $status == 0 ]] && echo "vendor/desertfox matches $PIN_SHA plus local_edits.patch"
  exit $status
fi

# The patch is applied to pinned files, so write them first without it.
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
for file in "${COPIED_FILES[@]}"; do
  mkdir -p "$scratch/$(dirname "$file")"
  git -C "$checkout" show "$PIN_SHA:$(upstream_path_of "$file")" >"$scratch/$file"
done
write_pinned_tree "$repo_root"

# One row per file: the sha256 of the pinned file ("-" for a stand-in) and of the file as it sits here.
rows=$(cd "$vendor_dir" && find . -type f \( -name '*.ts' -o -name '*.css' -o -name '*.ttf' -o -name '*.woff2' -o -name '*.txt' \) | sed 's|^\./||' | sort | while read -r file; do
  local_hash=$(sha256sum "$file" | cut -d' ' -f1)
  if [[ -f $scratch/$file ]]; then
    upstream_hash=$(sha256sum "$scratch/$file" | cut -d' ' -f1)
    role=$([[ $upstream_hash == "$local_hash" ]] && echo copy || echo edited)
  else
    upstream_hash=-
    role=stub
  fi
  echo "| \`$file\` | $role | \`$upstream_hash\` | \`$local_hash\` |"
done)
table=$(printf '%s\n| File | Role | Pinned sha256 | Local sha256 |\n| --- | --- | --- | --- |\n%s\n%s' "$table_begin" "$rows" "$table_end")
TABLE=$table perl -0pi -e 'BEGIN { $t = $ENV{TABLE}; $b = quotemeta("<!-- hash table begin -->"); $e = quotemeta("<!-- hash table end -->") } s/$b.*?$e/$t/s' "$vendor_dir/VENDOR.md"
echo "copied ${#COPIED_FILES[@]} files from $PIN_SHA into vendor/desertfox"
