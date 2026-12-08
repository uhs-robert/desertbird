// Checks that DesertBird's mail tab keys differ from the DesertFox normal mode keys only where tools/key_parity.json says so.
// Usage: node tools/check_key_parity.ts [<desertfox-checkout>] [--ref <rev>]   (the checkout may also come from DESERTFOX_DIR)
// It reads the table at the pin (or --ref) with `git archive`, never the checkout's working tree. Without a checkout it skips loudly and exits 0, which is the CI case.
// It compares which keys are bound, not what they run: command ids differ by design (`motion.down` against `scroll`).

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pinned_sha } from "./check_default_settings.ts";

export const ALLOW_KINDS = ["keep", "desertbird_only", "desertfox_only", "owner"] as const;
export type AllowKind = (typeof ALLOW_KINDS)[number];

/** One reason shared by a set of keys. `desertfox_only` and `desertbird_only` name which side lacks the key and why. */
export interface AllowEntry {
    keys: readonly string[];
    kind: AllowKind;
    reason: string;
}

export interface KeyDriftInput {
    /** Keys bound in the DesertFox normal mode. */
    desertfox: ReadonlySet<string>;
    /** Keys bound in the DesertBird mail tab. */
    desertbird: ReadonlySet<string>;
    allowed: readonly AllowEntry[];
}

/** One line per drift. An empty list means every difference is on the allow list and every entry still differs. */
export function find_key_drift({ desertfox, desertbird, allowed }: KeyDriftInput): string[] {
    const problems: string[] = [];
    const listed = new Map<string, AllowEntry>();
    for (const entry of allowed) {
        if (!ALLOW_KINDS.includes(entry.kind)) problems.push(`allow list entry ${entry.keys.join(" ")} has kind ${entry.kind}, not one of ${ALLOW_KINDS.join(", ")}`);
        if (entry.reason.trim() === "") problems.push(`allow list entry ${entry.keys.join(" ")} has no reason`);
        for (const key of entry.keys) {
            if (listed.has(key)) problems.push(`allow list names ${key} twice`);
            listed.set(key, entry);
        }
    }
    for (const key of [...desertfox].filter((candidate) => !desertbird.has(candidate)).sort()) {
        const entry = listed.get(key);
        if (!entry) problems.push(`${key} is bound in DesertFox only and not on the allow list`);
        else if (entry.kind === "desertbird_only") problems.push(`${key} is on the allow list as desertbird_only but only DesertFox binds it`);
    }
    for (const key of [...desertbird].filter((candidate) => !desertfox.has(candidate)).sort()) {
        const entry = listed.get(key);
        if (!entry) problems.push(`${key} is bound in DesertBird only and not on the allow list`);
        else if (entry.kind === "desertfox_only") problems.push(`${key} is on the allow list as desertfox_only but only DesertBird binds it`);
    }
    for (const key of [...listed.keys()].sort()) {
        if (desertfox.has(key) === desertbird.has(key)) problems.push(`${key} is on the allow list but no longer differs (stale entry)`);
    }
    return problems;
}

/** The keys of the DesertFox `normal` mode at `ref`. The table imports its siblings, so the whole `src/shared` folder is extracted to a scratch folder and imported from there. A `null` row removes a key and does not bind one. */
export async function load_desertfox_keys(checkout: string, ref: string): Promise<Set<string>> {
    const scratch = mkdtempSync(join(tmpdir(), "desertfox-keys-"));
    try {
        const archive = execFileSync("git", ["-C", checkout, "archive", ref, "src/shared"], { maxBuffer: 256 * 1024 * 1024 });
        execFileSync("tar", ["-x", "-C", scratch], { input: archive });
        const module = (await import(pathToFileURL(join(scratch, "src/shared/keys/default_keymap.ts")).href)) as { DEFAULT_KEYMAP: { normal: Record<string, unknown> } };
        return new Set(Object.entries(module.DEFAULT_KEYMAP.normal).filter(([, binding]) => binding !== null).map(([key]) => key));
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

/** The ref to read: the one after `--ref`, else the pin. */
export function ref_of(args: readonly string[], pin: string): string {
    const at = args.indexOf("--ref");
    if (at === -1) return pin;
    const ref = args[at + 1];
    if (!ref) throw new Error("--ref needs a revision");
    return ref;
}

/** The checkout is the first argument that is not `--ref` or its value, so the flag may come first. */
export function checkout_of(args: readonly string[]): string | undefined {
    return args.find((arg, at) => arg !== "--ref" && args[at - 1] !== "--ref");
}

async function main(): Promise<number> {
    const args = process.argv.slice(2);
    const checkout = checkout_of(args) ?? process.env.DESERTFOX_DIR;
    if (!checkout) {
        console.warn("SKIPPED: key parity check not run. Pass a DesertFox checkout or set DESERTFOX_DIR.");
        return 0;
    }
    const repo_root = join(import.meta.dirname, "..");
    const pin = pinned_sha(readFileSync(join(repo_root, "tools/vendor_desertfox.sh"), "utf8"));
    const ref = ref_of(args, pin);
    const desertfox = await load_desertfox_keys(checkout, ref);
    const { DEFAULT_KEYMAP } = await import("../src/background/commands/index.ts");
    const desertbird = new Set(Object.keys(DEFAULT_KEYMAP.normal ?? {}));
    const allowed = (JSON.parse(readFileSync(join(repo_root, "tools/key_parity.json"), "utf8")) as { entries: AllowEntry[] }).entries;
    const problems = find_key_drift({ desertfox, desertbird, allowed });
    for (const problem of problems) console.error(problem);
    if (problems.length) return 1;
    console.log(`mail tab keys match DesertFox ${ref.slice(0, 7)} apart from the ${allowed.length} allow list entries`);
    return 0;
}

if (import.meta.main) process.exitCode = await main();
