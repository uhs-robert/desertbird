#!/bin/sh
# Downloads the pinned Thunderbird ESR tarball into its own new directory and checks its published SHA-256.
# The checksum is the linux-x86_64/en-US line of https://archive.mozilla.org/pub/thunderbird/releases/153.7.0esr/SHA256SUMS.
set -eu
version=153.7.0esr
sha256=dbdda16e00f09c5a61ddad607517014b9e3364bef3499a1a2f64f0a3e575bcb6
dir="${MEASURE_DIR:-/tmp/desertbird-measure}/thunderbird-$version"

# Without this policy the copy updates itself, and the tests then run a version nobody pinned.
# A policy file that is already there is kept, and the script fails when it does not turn updates off.
disable_app_updates() {
  policy_file="$1/distribution/policies.json"
  if [ ! -e "$policy_file" ]; then
    mkdir -p "$1/distribution"
    printf '{"policies": {"DisableAppUpdate": true}}\n' >"$policy_file"
  elif ! node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).policies?.DisableAppUpdate === true ? 0 : 1)' "$policy_file"; then
    echo "$policy_file does not set DisableAppUpdate; fix or remove it" >&2
    exit 1
  fi
}

if [ -x "$dir/thunderbird/thunderbird" ]; then
  # A copy that updated itself before it had the policy would otherwise be held on the wrong version.
  copy_version=$(sed -n 's/^Version=//p' "$dir/thunderbird/application.ini") || copy_version=
  if [ "$copy_version" != "${version%esr}" ]; then
    echo "$dir holds version ${copy_version:-unknown}, not the pinned $version; remove it and run this again" >&2
    exit 1
  fi
  disable_app_updates "$dir/thunderbird"
  echo "$dir is already fetched, with app updates off"
  exit 0
fi
[ ! -e "$dir" ] || { echo "$dir exists without a copy; remove it first" >&2; exit 1; }
mkdir -p "$dir"
cd "$dir"
curl -fsSO "https://archive.mozilla.org/pub/thunderbird/releases/$version/linux-x86_64/en-US/thunderbird-$version.tar.xz"
echo "$sha256  thunderbird-$version.tar.xz" | sha256sum -c -
# The copy moves into place only when whole and with its policy, so a rerun never accepts an interrupted unpack.
mkdir unpacking
tar xf "thunderbird-$version.tar.xz" -C unpacking
disable_app_updates unpacking/thunderbird
mv unpacking/thunderbird thunderbird
rmdir unpacking
