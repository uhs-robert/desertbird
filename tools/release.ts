// Publishes the version in src/manifest.json as a GitHub release with the unsigned xpi, its sha256 and the updates.json that installed copies read, then fetches the last two as they do. Run it through `just release <notes file>`; RELEASE_DRY_RUN=1 stops before the tag.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

class Refusal extends Error {}

const REPO_URL = "https://github.com/uhs-robert/desertbird";
// Every installed copy keeps the update_url it was built with, so a release with another address strands whoever installs it.
const UPDATE_URL = `${REPO_URL}/releases/latest/download/updates.json`;
// GitHub can serve the previous release as the latest one for a short while after publishing.
const CHECK_ATTEMPTS = 6;
const CHECK_WAIT_SECONDS = 10;

interface Manifest {
    readonly version?: string;
    readonly browser_specific_settings?: { readonly gecko?: { readonly id?: string; readonly strict_min_version?: string; readonly update_url?: string } };
}

interface UpdateEntry {
    readonly version?: string;
    readonly update_link?: string;
    readonly update_hash?: string;
    readonly applications?: { readonly gecko?: { readonly strict_min_version?: string } };
}

/** The add-on as installed copies know it, from the manifest of the release. */
interface Gecko {
    readonly id: string;
    readonly strict_min_version: string;
}

interface CheckFailure {
    /** A slow GitHub and a missing file look alike, so either may pass on a later run. Otherwise what was fetched does not match the release. */
    readonly may_pass_later: boolean;
    readonly why: string;
}

interface Release {
    readonly isDraft: boolean;
}

interface Published {
    readonly local_tag: string | null;
    readonly remote_tag: string | null;
    readonly release: Release | null;
}

const output_of = (command: string, args: readonly string[]): string => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const run_shown = (command: string, args: readonly string[], cwd?: string): void => void execFileSync(command, args, { cwd, stdio: "inherit" });
const stderr_of = (error: unknown): string => String((error as { stderr?: unknown }).stderr ?? error).trim();
const sha256_of = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");
const read_json = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
const checked_line = (version: string): string => `checked: installed copies are offered ${version}`;
const xpi_name_of = (version: string): string => `desertbird-${version}.xpi`;
const xpi_link_of = (version: string): string => `${REPO_URL}/releases/download/v${version}/${xpi_name_of(version)}`;

function read_version(): string {
    const [manifest, package_json] = ["src/manifest.json", "package.json"].map((file) => read_json<{ version: string }>(file).version);
    if (manifest !== package_json) throw new Refusal(`src/manifest.json has version ${manifest} and package.json has ${package_json}. They must agree.`);
    if (!/^\d+\.\d+\.\d+$/.test(manifest!)) throw new Refusal(`version '${manifest}' is not x.y.z.`);
    return manifest!;
}

function release_files(version: string, commit: string) {
    const dir = `release-assets/v${version}-${commit.slice(0, 7)}`;
    const xpi_name = xpi_name_of(version);
    return { dir, xpi_name, xpi: `${dir}/${xpi_name}`, sha256: `${dir}/${xpi_name}.sha256`, updates: `${dir}/updates.json`, notes: `${dir}/notes.md` };
}

function create_command(tag: string, files: ReturnType<typeof release_files>): string[] {
    // --verify-tag: gh must use the pushed tag and never make one of its own.
    // gh uploads every file to a draft before it publishes, so updates.json is never public without the xpi it names.
    // --latest: UPDATE_URL reads the latest release.
    return ["release", "create", tag, files.xpi, files.sha256, files.updates, "--verify-tag", "--latest", "--title", tag, "--notes-file", files.notes];
}

function read_release(tag: string): Release | null {
    try {
        // `gh release view` also finds a draft, which the releases/tags API does not.
        return JSON.parse(output_of("gh", ["release", "view", tag, "--json", "isDraft"])) as Release;
    } catch (error) {
        if (stderr_of(error).includes("release not found")) return null;
        throw new Refusal(`could not look up release ${tag}: ${stderr_of(error)}`);
    }
}

function is_higher(version: string, other: string): boolean {
    const [ours, theirs] = [version, other].map((each) => each.split(".").map(Number));
    const first_difference = ours!.map((part, index) => part - theirs![index]!).find((difference) => difference !== 0) ?? 0;
    return first_difference > 0;
}

/** The version of the release UPDATE_URL reads. A release is already public, so "release not found" is a failed lookup like any other. */
function read_latest_version(): string {
    let tag: string;
    try {
        tag = (JSON.parse(output_of("gh", ["release", "view", "--json", "tagName"])) as { tagName: string }).tagName;
    } catch (error) {
        throw new Refusal(`could not look up the latest release: ${stderr_of(error)}`);
    }
    const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
    if (version === undefined) throw new Refusal(`the latest release is '${tag}', not v<x.y.z>. Installed copies read their updates from it.`);
    return version;
}

// An app never moves to a lower version, and publishing one as latest would take the newer one away from everyone still behind it.
function refuse_unless_newer(version: string): void {
    const latest = read_latest_version();
    if (!is_higher(version, latest)) throw new Refusal(`version ${version} is not higher than the latest release ${latest}. A release needs a higher one.`);
}

function read_published(tag: string): Published {
    const local_tag = output_of("git", ["for-each-ref", "--format=%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)", `refs/tags/${tag}`]) || null;
    // An annotated tag lists its own object first and the commit, as ^{}, after it.
    const remote_lines = output_of("git", ["ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).split("\n").filter(Boolean);
    const remote_tag = remote_lines.at(-1)?.split("\t")[0] ?? null;
    return { local_tag, remote_tag, release: read_release(tag) };
}

/** The commit whose release is still to be made, or why an existing tag or release leaves nothing to finish. */
function unfinished_commit(tag: string, { local_tag, remote_tag, release }: Published): { readonly commit: string } | { readonly stop: string } {
    if (release !== null && !release.isDraft) return { stop: `${tag} is already released. A new release needs a new version.` };
    const commit = remote_tag ?? local_tag;
    if (commit === null) return { stop: `A release ${tag} exists without a tag. Look at 'gh release view ${tag}' and remove or publish it by hand.` };
    if (local_tag !== null && remote_tag !== null && local_tag !== remote_tag) {
        return { stop: `The local tag ${tag} is on ${local_tag} and origin's is on ${remote_tag}. Find out which is right before anything else.` };
    }
    return { commit };
}

/** The commands that publish the files already built for `commit`. */
function finish_advice(version: string, commit: string, { remote_tag, release }: Published): string {
    const tag = `v${version}`;
    const files = release_files(version, commit);
    const delete_draft = `gh release delete ${tag} --yes`;
    const steps: string[] = [];
    const lines = [`To finish ${tag} (commit ${commit}), run in ${process.cwd()}:`];
    if (remote_tag === null) steps.push(`git push origin refs/tags/${tag}`);
    // A draft was never public and may hold a partial asset, so it is made again whole. Without --cleanup-tag the tag stays.
    if (release !== null) steps.push(delete_draft);
    // gh can report "release not found" when the lookup itself failed.
    else lines.unshift(`First look for a draft ${tag} in 'gh release list', and delete one with '${delete_draft}'.`);
    steps.push(`gh ${create_command(tag, files).join(" ")}`);
    return [...lines, ...steps.map((step) => `  ${step}`), "Then run 'just release <notes file>' again, which checks what installed copies get."].join("\n");
}

function check_checkout(): string {
    if (output_of("git", ["status", "--porcelain"]) !== "") throw new Refusal("the tree has uncommitted or untracked files.");
    const branch = output_of("git", ["branch", "--show-current"]);
    if (branch !== "main") throw new Refusal(`the branch is '${branch || "(detached HEAD)"}', not main.`);
    run_shown("git", ["fetch", "--quiet", "origin", "main"]);
    const head = output_of("git", ["rev-parse", "HEAD"]);
    const origin_head = output_of("git", ["rev-parse", "FETCH_HEAD"]);
    if (head !== origin_head) throw new Refusal(`main (${head}) is not level with origin/main (${origin_head}).`);
    return head;
}

// A clone holds the committed files only, so nothing ignored or left over in this checkout can reach the xpi.
function build_xpi(commit: string, destination: string): Manifest {
    const scratch = mkdtempSync(join(tmpdir(), "desertbird-release-"));
    try {
        const tree = join(scratch, "tree");
        run_shown("git", ["clone", "--quiet", process.cwd(), tree]);
        run_shown("git", ["checkout", "--quiet", "--detach", commit], tree);
        run_shown("just", ["test"], tree);
        run_shown("just", ["build"], tree);
        copyFileSync(join(tree, "dist", "desertbird.xpi"), destination);
        return read_json<Manifest>(join(tree, "dist", "manifest.json"));
    } catch (error) {
        throw new Refusal(`the check or build failed, so nothing was published: ${(error as Error).message}`);
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

function read_notes(path: string): string {
    const notes = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (notes.trim() === "") throw new Refusal(`the notes file ${path} is missing or empty.`);
    return notes;
}

function gecko_of(manifest: Manifest): Gecko {
    const { id, strict_min_version } = manifest.browser_specific_settings?.gecko ?? {};
    if (id === undefined || strict_min_version === undefined) throw new Refusal("the manifest has no gecko id or strict_min_version.");
    return { id, strict_min_version };
}

// The one entry is enough while strict_min_version has not been raised. After a raise, the last entry for the older apps stays too.
function updates_of(version: string, manifest: Manifest, hash: string) {
    const { update_url } = manifest.browser_specific_settings?.gecko ?? {};
    if (manifest.version !== version) throw new Refusal(`the built manifest has version ${manifest.version}, not ${version}.`);
    if (update_url !== UPDATE_URL) throw new Refusal(`the built manifest has update_url '${update_url ?? "(none)"}', not ${UPDATE_URL}.`);
    const { id, strict_min_version } = gecko_of(manifest);
    const entry = { version, update_link: xpi_link_of(version), update_hash: `sha256:${hash}`, applications: { gecko: { strict_min_version } } };
    return { addons: { [id]: { updates: [entry] } } };
}

function write_release_files(version: string, commit: string, notes: string) {
    const files = release_files(version, commit);
    mkdirSync(files.dir, { recursive: true });
    // An earlier run's files must not survive a run that stops half way: a command it printed would upload an updates.json that does not match the xpi.
    for (const file of [files.xpi, files.sha256, files.updates]) rmSync(file, { force: true });
    writeFileSync(files.notes, notes);
    const manifest = build_xpi(commit, files.xpi);
    const hash = sha256_of(files.xpi);
    const updates = updates_of(version, manifest, hash);
    writeFileSync(files.sha256, `${hash}  ${files.xpi_name}\n`);
    writeFileSync(files.updates, `${JSON.stringify(updates, null, 2)}\n`);
    return { files, hash, gecko: gecko_of(manifest) };
}

// An anonymous request that follows redirects, as the app's own is. It only reads.
function fetch_public(url: string, destination: string, max_seconds: number): CheckFailure | null {
    try {
        output_of("curl", ["-q", "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--max-time", String(max_seconds), "--output", destination, url]);
        return null;
    } catch (error) {
        return { may_pass_later: true, why: `could not fetch ${url}: ${stderr_of(error)}` };
    }
}

/** Without `built_hash` the published updates.json and xpi are only held against each other, since a later build of the same commit has other bytes. */
function check_once(scratch: string, gecko: Gecko, version: string, built_hash: string | null): CheckFailure | null {
    const differs = (why: string): CheckFailure => ({ may_pass_later: false, why });
    const [updates_file, xpi_file] = [join(scratch, "updates.json"), join(scratch, "published.xpi")];
    const no_updates = fetch_public(UPDATE_URL, updates_file, 30);
    if (no_updates) return no_updates;
    let published: { addons?: Record<string, { updates?: unknown } | null> | null } | null;
    try {
        published = read_json(updates_file);
    } catch {
        return differs(`${UPDATE_URL} is not JSON.`);
    }
    const updates = published?.addons?.[gecko.id]?.updates;
    if (!Array.isArray(updates) || !updates.every((each) => typeof each === "object" && each !== null)) return differs(`${UPDATE_URL} has no list of updates for ${gecko.id}.`);
    const entries = updates as readonly UpdateEntry[];
    const entry = entries.length === 1 ? entries[0] : undefined;
    if (entry?.version !== version) {
        const offers = `${UPDATE_URL} offers ${entries.map((each) => each.version).join(", ") || "nothing"}, not ${version}.`;
        // An older version is what the previous release still being served looks like.
        return { may_pass_later: entry?.version !== undefined && is_higher(version, entry.version), why: offers };
    }
    if (entry.update_link !== xpi_link_of(version)) return differs(`updates.json names ${entry.update_link}, not ${xpi_link_of(version)}.`);
    const min_version = entry.applications?.gecko?.strict_min_version;
    if (min_version !== gecko.strict_min_version) return differs(`updates.json has strict_min_version ${min_version ?? "(none)"}, not ${gecko.strict_min_version}.`);
    if (built_hash !== null && entry.update_hash !== `sha256:${built_hash}`) return differs(`updates.json has ${entry.update_hash}, and the xpi built here is sha256:${built_hash}.`);
    const no_xpi = fetch_public(entry.update_link, xpi_file, 120);
    if (no_xpi) return no_xpi;
    const published_hash = `sha256:${sha256_of(xpi_file)}`;
    if (published_hash !== entry.update_hash) return differs(`updates.json has ${entry.update_hash}, and the published xpi is ${published_hash}.`);
    return null;
}

/** Throws unless an installed copy would be offered `version` and the download would pass its hash check. It changes nothing on GitHub. */
function check_published(gecko: Gecko, version: string, built_hash: string | null): void {
    const tag = `v${version}`;
    const scratch = mkdtempSync(join(tmpdir(), "desertbird-release-check-"));
    let failure: CheckFailure | null = null;
    try {
        for (let attempt = 1; attempt <= CHECK_ATTEMPTS; attempt++) {
            if (attempt > 1) run_shown("sleep", [String(CHECK_WAIT_SECONDS)]);
            failure = check_once(scratch, gecko, version, built_hash);
            if (failure === null) break;
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
    if (failure === null) return console.log(`${checked_line(version)}, and the published xpi matches its hash.`);
    const withdraw = `stop offering it while you look: gh release edit ${tag} --prerelease --latest=false`;
    if (failure.may_pass_later) throw new Refusal(`${tag} is published, but it could not be confirmed within the wait: ${failure.why}\nNothing was changed. Run 'just release <notes file>' again in a few minutes. It exits with an error either way, since the release exists. If that run does not print '${checked_line(version)}', ${withdraw}`);
    throw new Refusal(`${tag} is published, but installed copies do NOT get what it should give them: ${failure.why}\nNothing was changed. To ${withdraw}`);
}

// The checkout may have moved on since the release, so its manifest is not the one that was published.
function tagged_manifest(tag: string): Manifest {
    run_shown("git", ["fetch", "--quiet", "origin", `refs/tags/${tag}`]);
    return JSON.parse(output_of("git", ["show", "FETCH_HEAD:src/manifest.json"])) as Manifest;
}

// An earlier run stopped, or someone else tagged. The files are built again rather than trusted, and publishing them is left to the person.
function refuse_existing(version: string, published: Published, notes_source: string): never {
    const tag = `v${version}`;
    const exists = `the tag or release ${tag} already exists.`;
    const unfinished = unfinished_commit(tag, published);
    if ("stop" in unfinished) {
        // A run that stopped after publishing, or a release finished by hand, has not been checked yet.
        if (published.release?.isDraft === false) {
            const latest = read_latest_version();
            if (latest === version) check_published(gecko_of(tagged_manifest(tag)), version, null);
            else console.error(`release: not checked: the latest release is ${latest}, so installed copies read that one.`);
        }
        throw new Refusal(`${exists}\n${unfinished.stop}`);
    }
    refuse_unless_newer(version);
    const notes = read_notes(notes_source);
    console.error(`release: ${exists} Building its files again from commit ${unfinished.commit}.`);
    // A tag that is only on origin can name a commit this checkout does not have yet.
    if (published.remote_tag !== null) run_shown("git", ["fetch", "--quiet", "origin", `refs/tags/${tag}`]);
    write_release_files(version, unfinished.commit, notes);
    throw new Refusal(finish_advice(version, unfinished.commit, published));
}

function release(notes_argument: string | undefined, dry_run: boolean): void {
    if (notes_argument === undefined) throw new Refusal("give the release notes file: just release <notes file>");
    const notes_source = resolve(process.env["RELEASE_FROM"] ?? process.cwd(), notes_argument);
    process.chdir(output_of("git", ["rev-parse", "--show-toplevel"]));
    const version = read_version();
    const tag = `v${version}`;

    try {
        output_of("gh", ["auth", "status"]);
    } catch (error) {
        throw new Refusal(`gh is missing or not logged in: ${stderr_of(error)}`);
    }
    // Before the checkout rules: a run that stopped half way must learn how to finish even after main has moved on.
    const published = read_published(tag);
    if (published.local_tag !== null || published.remote_tag !== null || published.release !== null) {
        refuse_existing(version, published, notes_source);
    }
    const commit = check_checkout();
    refuse_unless_newer(version);
    const { files, hash, gecko } = write_release_files(version, commit, read_notes(notes_source));

    if (dry_run) {
        console.log(`dry run: nothing was tagged, pushed or published. A real run would do this for commit ${commit}:`);
        console.log(`  git tag ${tag} ${commit}\n  git push origin refs/tags/${tag}\n  gh ${create_command(tag, files).join(" ")}`);
        console.log(`  sha256: ${hash}  ${files.xpi_name}`);
        return;
    }

    // Again, since the build takes minutes.
    refuse_unless_newer(version);
    run_shown("git", ["tag", tag, commit]);
    try {
        run_shown("git", ["push", "origin", `refs/tags/${tag}`]);
        run_shown("gh", create_command(tag, files));
    } catch (error) {
        let state: Published;
        try {
            state = read_published(tag);
        } catch (lookup_error) {
            console.error(`release: ${(lookup_error as Error).message}`);
            state = { local_tag: commit, remote_tag: null, release: null };
        }
        // gh can report a failure after GitHub has published.
        if (state.release?.isDraft !== false) {
            const unfinished = unfinished_commit(tag, state);
            const advice = "stop" in unfinished ? unfinished.stop : finish_advice(version, unfinished.commit, state);
            throw new Refusal(`publishing ${tag} failed: ${(error as Error).message}\n${advice}`);
        }
        console.error(`release: gh reported a failure, but ${tag} is published: ${(error as Error).message}`);
    }
    console.log(`released ${tag}`);
    check_published(gecko, version, hash);
}

try {
    release(process.argv[2], process.env["RELEASE_DRY_RUN"] === "1");
} catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(`release: ${error.message}`);
    process.exitCode = 1;
}
