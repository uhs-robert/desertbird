// The native host this release is meant for, and whether a host is older. The background and the Settings page share it.

/** Equals `desertfox_version` in `tools/install_host.sh`, so the shown command can reach it. A test holds them equal. */
export const HOST_TARGET_VERSION = "1.2.0";

/** The README's line. A test holds them equal. */
export const HOST_INSTALL_COMMAND = "curl -fsSL https://raw.githubusercontent.com/uhs-robert/desertbird/main/tools/install_host.sh | sh";

// DesertFox's pattern for a release version: "1.2.3", or "1.2.3.4" for the fourth beta after 1.2.3.
const RELEASE_VERSION_PATTERN = /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(?:\.[1-9][0-9]{0,5})?$/;
// What a host run from a repo checkout sends.
const DEVELOPMENT_VERSION = "dev";

/** The `release_version` of a host reply, or null when the host sent none that can be read, as hosts from before releases carried a version do. */
export function readable_host_version(value: unknown): string | null {
    return typeof value === "string" && (value === DEVELOPMENT_VERSION || RELEASE_VERSION_PATTERN.test(value)) ? value : null;
}

const parts_of = (version: string): number[] => version.split(".").map(Number);

/** DesertFox's rule: no readable version is outdated, and an equal, newer or development host is not. */
export function is_host_outdated(version: string | null): boolean {
    if (version === null) return true;
    if (version === DEVELOPMENT_VERSION) return false;
    const installed = parts_of(version);
    const wanted = parts_of(HOST_TARGET_VERSION);
    for (let index = 0; index < 4; index++) {
        const difference = (installed[index] ?? 0) - (wanted[index] ?? 0);
        if (difference !== 0) return difference < 0;
    }
    return false;
}
