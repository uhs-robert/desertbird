#!/bin/sh
# Installs the optional native host for DesertBird: DesertFox's host, then a starter editor.toml.
#
#   curl -fsSL https://raw.githubusercontent.com/uhs-robert/desertbird/main/tools/install_host.sh | sh
#
# It runs from main, so a change here reaches users when it merges, with no DesertBird release.
set -eu

# The pin. To move it, change the version and all four hashes together, each the `sha256sum` of that asset of the
# DesertFox release.
desertfox_version="1.2.0"
install_sha256="4d05791737809469514a155b636a515ee564a062612de59d1628452ad34bf5e9"
host_sha256="25c5d66ba6c3c930b421c9aa4d12a5195ded9210982fd1101ffb1a7b4d7e4fc8"
bridge_sha256="90ecb6b8df732ebe3b6b06aea94267c04ee34851e91adbabf963d9f0ad3d3e23"
cli_sha256="abf85d5833339efb6ead9be5d8f3419005bc83b30764e1a4c898a74475ee0401"

release_url="https://github.com/uhs-robert/desertfox/releases/download/v$desertfox_version"

fail() {
    echo "desertbird host install: $*" >&2
    exit 1
}

main() {
    [ -n "${HOME:-}" ] || fail "HOME is not set."
    require_tools
    if keeps_installed_host; then
        warn_missing_manifests
    else
        install_host
    fi
    set_up_editor
    echo "Next, on DesertBird's Settings page, set external_editor or bridge to true and allow the permission prompt."
}

require_tools() {
    command -v python3 >/dev/null 2>&1 || fail "python3 3.9 or newer is required, and none was found."
    python3 -I -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || fail "python3 3.9 or newer is required."
    for tool in curl flock sha256sum; do
        command -v "$tool" >/dev/null 2>&1 || fail "$tool is required, and it was not found."
    done
}

# DesertFox Firefox uses the same host files and updates them by itself, and install.sh replaces whatever is there, an
# older version over a newer one too. So a host newer than the pin, or of a version that cannot be compared, stays.
keeps_installed_host() {
    # install.sh ignores a relative XDG_DATA_HOME, so this does too.
    case "${XDG_DATA_HOME:-}" in
        /*) data_home="$XDG_DATA_HOME" ;;
        *) data_home="$HOME/.local/share" ;;
    esac
    for host_file in "$data_home/desertfox/desertfox-host" "$data_home/desertfox/desertfox-bridge"; do
        [ -f "$host_file" ] || continue
        # The line DesertFox's release stamps into both hosts, and reads for its own downgrade check.
        installed=$(sed -n 's/^RELEASE_VERSION = "\([^"]*\)"$/\1/p' "$host_file" | head -n 1)
        case "$installed" in
            # No stamp: a host from before releases carried one.
            "" | "$desertfox_version") ;;
            dev)
                echo "A development build of the DesertFox host is installed. It is left alone."
                return 0
                ;;
            *[!0-9.]*)
                echo "The installed DesertFox host has the unknown version $installed. It is left alone."
                return 0
                ;;
            *)
                newest=$(printf '%s\n%s\n' "$installed" "$desertfox_version" | sort -V | tail -n 1)
                if [ "$newest" = "$installed" ]; then
                    echo "DesertFox host $installed is installed, newer than $desertfox_version. It is left alone."
                    return 0
                fi
                ;;
        esac
    done
    return 1
}

# DesertFox's own installer can leave these out, and this script writes no manifest itself.
warn_missing_manifests() {
    missing=0
    for manifest in desertbird_host desertbird_bridge; do
        manifest_path="$HOME/.mozilla/native-messaging-hosts/$manifest.json"
        [ -f "$manifest_path" ] && continue
        echo "DesertBird's manifest $manifest_path is missing."
        missing=1
    done
    [ "$missing" -eq 1 ] || return 0
    echo "In Firefox with DesertFox, run :native.install, then run the command it shows."
    echo "Without DesertFox there, remove the installed host files and run this command again. That installs the pinned, older version $desertfox_version:"
    echo "  rm -f '$data_home/desertfox/desertfox-host' '$data_home/desertfox/desertfox-bridge'"
}

install_host() {
    work_dir=$(mktemp -d)
    trap 'rm -rf "$work_dir"' EXIT
    trap 'exit 1' HUP INT TERM
    curl -fsSL "$release_url/install.sh" -o "$work_dir/install.sh" || fail "could not download $release_url/install.sh"
    echo "$install_sha256  $work_dir/install.sh" | sha256sum -c >/dev/null 2>&1 ||
        fail "install.sh of DesertFox $desertfox_version does not match its pinned hash. Nothing was installed."
    sh "$work_dir/install.sh" "$desertfox_version" \
        --sha256 "desertfox-host=$host_sha256" \
        --sha256 "desertfox-bridge=$bridge_sha256" \
        --sha256 "desertfox=$cli_sha256" || fail "DesertFox's install.sh failed."
}

# Writes a starter editor.toml, the file that names the editor for Ctrl+E. An existing one is never touched, a
# dangling link included, because dotfile managers link it into place.
set_up_editor() {
    # The folder the host reads: a relative XDG_CONFIG_HOME is ignored.
    case "${XDG_CONFIG_HOME:-}" in
        /*) config_home="$XDG_CONFIG_HOME" ;;
        *) config_home="$HOME/.config" ;;
    esac
    editor_toml="$config_home/desertfox/editor.toml"
    if [ -e "$editor_toml" ] || [ -L "$editor_toml" ]; then
        echo "Kept your $editor_toml."
        return 0
    fi
    if ! find_editor || ! find_terminal; then
        print_manual_step "No known terminal and editor were found (foot, kitty or ghostty, with nvim or vim)."
        return 0
    fi
    write_editor_toml || print_manual_step "Could not write $editor_toml."
}

print_manual_step() {
    echo "$1"
    echo "To use Ctrl+E, create $editor_toml yourself:"
    echo "  https://github.com/uhs-robert/desertbird#native-host-optional"
}

# VISUAL and EDITOR count when they name Neovim or Vim. Their arguments are dropped.
find_editor() {
    for candidate in "${VISUAL:-}" "${EDITOR:-}" nvim vim; do
        candidate="${candidate%% *}"
        case "${candidate##*/}" in
            nvim | vim) ;;
            *) continue ;;
        esac
        if resolve_program "$candidate"; then
            editor="$program"
            return 0
        fi
    done
    return 1
}

find_terminal() {
    for candidate in "${TERMINAL:-}" foot kitty ghostty; do
        candidate="${candidate%% *}"
        case "${candidate##*/}" in
            foot | kitty | ghostty) ;;
            *) continue ;;
        esac
        if resolve_program "$candidate"; then
            terminal="$program"
            return 0
        fi
    done
    return 1
}

# Sets program to the full path of a name or absolute path: Thunderbird started from the desktop may not have this
# shell's PATH. Links stay unresolved, because a package upgrade can move their target. A path that cannot sit between
# double quotes in TOML is refused.
resolve_program() {
    case "$1" in
        /*) program="$1" ;;
        */*) return 1 ;;
        *) program=$(command -v "$1") || return 1 ;;
    esac
    case "$program" in
        *[\"\\]*) return 1 ;;
        /*) [ -f "$program" ] && [ -x "$program" ] ;;
        *) return 1 ;;
    esac
}

# Each terminal line must keep its process running until the editor quits: the host reads the text back when the
# process it started exits. The editor's commands are passed with -c, because ghostty drops every `+` argument of -e.
write_editor_toml() {
    case "${terminal##*/}" in
        foot) terminal_argv="\"$terminal\", \"--app-id\", \"desertfox-editor\"" ;;
        kitty) terminal_argv="\"$terminal\", \"--class\", \"desertfox-editor\"" ;;
        # Single-instance ghostty hands the window to a running one and exits at once. Its app id needs a dot.
        ghostty) terminal_argv="\"$terminal\", \"--gtk-single-instance=false\", \"--wait-after-command=false\", \"--class=desertfox.editor\", \"-e\"" ;;
    esac
    mkdir -p "${editor_toml%/*}" 2>/dev/null || return 1
    # noclobber: a file that appeared since the check is not overwritten.
    (
        set -C
        cat >"$editor_toml" <<TOML
# The editor the DesertFox host opens for Ctrl+E. Written by DesertBird's install_host.sh; change it as you like.
argv = [$terminal_argv, "$editor", "-n", "-c", "set noundofile nobackup", "-c", "autocmd BufWritePost <buffer> quit", "{file}"]
insert_argv = ["-c", "normal! G", "-c", "startinsert!"]
TOML
    ) 2>/dev/null || return 1
    echo "Wrote $editor_toml: Ctrl+E opens ${editor##*/} in ${terminal##*/}."
}

# Called on the last line, so a download cut off mid-way runs nothing. Under `curl | sh` stdin is this script, so
# nothing it starts may read it.
main </dev/null
